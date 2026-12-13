import type { DatabaseType } from '../types/api';
import { DB_DEFAULT_PORTS } from './dbTypes';

/**
 * 连接串里解析出来的表单字段。每个字段都有值：连接串没写的按该类型的默认值补齐
 * （端口用默认端口、库为空），导入时可以整份写进表单。
 */
export interface ParsedConnectionUri {
  dbType: DatabaseType;
  /**
   * 主机地址。MongoDB 的多节点 / `mongodb+srv://` 连接串例外：驱动要靠整条连接串做节点发现，
   * 这里放的是去掉账号密码的连接串（后端见到 `mongodb://` / `mongodb+srv://` 前缀会原样交给驱动）。
   */
  host: string;
  port: number;
  username: string;
  password: string;
  /** 库名；Redis / Valkey 是逻辑库序号，Oracle 是服务名或 SID，达梦是 schema，SQLite 为空（文件路径在 host 里） */
  database: string;
  ssl: boolean;
}

export type ParseConnectionUriResult =
  | ({ ok: true } & ParsedConnectionUri)
  /** not_uri：不像连接串；unsupported：认得出是连接串，但不支持这种写法 */
  | { ok: false; reason: 'not_uri' | 'unsupported' };

/** 协议名 → 数据库类型。应用自己的类型名（mysql、postgresql…）直接就是协议名，这里只列别名 */
const SCHEME_ALIASES: Record<string, DatabaseType> = {
  postgres: 'postgresql',
  pgsql: 'postgresql',
  mariadb: 'mariadb',
  mysqlx: 'mysql',
  mongodb: 'mongodb',
  'mongodb+srv': 'mongodb',
  rediss: 'redis',
  valkeys: 'valkey',
  crdb: 'cockroachdb',
  timescale: 'timescaledb',
  opensearch: 'elasticsearch',
  ch: 'clickhouse',
  mssql: 'sqlserver',
  dm: 'dameng',
  taos: 'tdengine',
  'taos-rs': 'tdengine',
  kingbase8: 'kingbase',
};

/** 写了就表示要 TLS 的协议 */
const TLS_SCHEMES = new Set(['rediss', 'valkeys', 'mongodb+srv']);

/** 这些查询参数（不分大小写）为真值时表示 TLS；取值见 TRUE_VALUES / FALSE_VALUES */
const SSL_FLAGS = ['ssl', 'tls', 'usessl', 'use_ssl', 'sslmode', 'secure', 'encrypt'];
const TRUE_VALUES = new Set([
  '1',
  'true',
  'yes',
  'on',
  'require',
  'verify-ca',
  'verify-full',
  'strict',
]);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'off', 'disable', 'prefer', 'optional']);

/** 裸的 http(s):// 地址按端口认类型：这些都是走 HTTP 的库，其余一律当 Elasticsearch */
const HTTP_PORT_TYPES: Record<number, DatabaseType> = {
  7700: 'meilisearch',
  5984: 'couchdb',
};

function decodePart(raw: string): string {
  try {
    // 账号密码里的 + 是字面量，不是空格
    return decodeURIComponent(raw.replace(/\+/g, '%2B'));
  } catch {
    return raw;
  }
}

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function flagOf(params: Record<string, string>): boolean | undefined {
  for (const key of SSL_FLAGS) {
    const value = params[key]?.toLowerCase();
    if (value === undefined) continue;
    if (TRUE_VALUES.has(value)) return true;
    if (FALSE_VALUES.has(value)) return false;
  }
  return undefined;
}

/** 一个「主机[:端口]」→ 主机与端口；IPv6 在方括号里，端口没写时为 undefined */
function hostAndPort(part: string): { host: string; port?: number } {
  const text = part.trim();
  if (text.startsWith('[')) {
    const end = text.indexOf(']');
    const explicitPort = end >= 0 ? text.slice(end + 1) : '';
    return {
      host: end >= 0 ? text.slice(1, end) : text.slice(1),
      port: /^:\d+$/.test(explicitPort) ? Number(explicitPort.slice(1)) : undefined,
    };
  }
  const lastColon = text.lastIndexOf(':');
  if (lastColon >= 0 && /^\d+$/.test(text.slice(lastColon + 1))) {
    return { host: text.slice(0, lastColon), port: Number(text.slice(lastColon + 1)) };
  }
  return { host: text };
}

/** 第一段路径当库名 */
const firstPathSegment = (pathname: string): string =>
  decodePath(pathname).split('/').filter(Boolean)[0] || '';

/** Oracle / 达梦：服务名或 schema 可以带点，取整段路径 */
const wholePath = (pathname: string): string => decodePath(pathname).replace(/^\/+|\/+$/g, '');

function resolveType(scheme: string): DatabaseType | undefined {
  if (scheme in DB_DEFAULT_PORTS) return scheme as DatabaseType;
  return SCHEME_ALIASES[scheme];
}

/** 连接串拆开后的公共部分 */
interface UriParts {
  scheme: string;
  username: string;
  password: string;
  /** 主机（已去掉方括号和端口）；多节点连接串里不止一个 */
  hosts: string[];
  /** 第一个主机显式写了的端口；没写为 undefined */
  explicitPort?: number;
  pathname: string;
  /** 查询参数，参数名统一成小写（JDBC 驱动写 sslMode、databaseName，各家大小写不统一） */
  params: Record<string, string>;
  /** 主机与端口部分的原文，重建连接串用 */
  hostsText: string;
  /** 查询串原文（含 ?），没有为空串 */
  search: string;
}

/** 标准解析失败时的兜底：协议://[账号:密码@]主机[,主机…][/路径][?参数] */
const LOOSE_URI_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i;

/**
 * 拆连接串。优先用标准 URL 解析；主机里带逗号的写法（MongoDB 多节点连接串）
 * 标准解析不接受，这时按同样的形状手动拆。
 */
function splitUri(text: string): UriParts | null {
  const url = parseUrl(text);
  if (url) {
    return {
      scheme: url.protocol.replace(/:$/, '').toLowerCase(),
      username: decodePart(url.username),
      password: decodePart(url.password),
      hosts: [url.hostname.replace(/^\[|\]$/g, '')],
      explicitPort: url.port ? Number(url.port) : undefined,
      pathname: url.pathname,
      params: lowerParams(url.searchParams),
      hostsText: url.host,
      search: url.search,
    };
  }
  const m = LOOSE_URI_RE.exec(text);
  if (!m) return null;
  const [, rawScheme, authority, pathname = '', query = ''] = m;
  // 账号密码里可能有 @（编码后的除外），以最后一个 @ 为界
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hostsText = at >= 0 ? authority.slice(at + 1) : authority;
  const parts = hostsText.split(',').filter((part) => part.trim());
  if (parts.length === 0) return null;
  const colon = userinfo.indexOf(':');
  return {
    scheme: rawScheme.toLowerCase(),
    username: decodePart(colon >= 0 ? userinfo.slice(0, colon) : userinfo),
    password: decodePart(colon >= 0 ? userinfo.slice(colon + 1) : ''),
    hosts: parts.map((part) => hostAndPort(part).host),
    explicitPort: hostAndPort(parts[0]).port,
    pathname,
    params: lowerParams(new URLSearchParams(query)),
    hostsText,
    search: query ? `?${query}` : '',
  };
}

function lowerParams(searchParams: URLSearchParams): Record<string, string> {
  const params: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    params[key.toLowerCase()] = value;
  });
  return params;
}

/** sqlite:///path/to.db、file:///C:/app.db、sqlite:relative.db */
function parseSqlite(uri: UriParts): ParsedConnectionUri {
  // file:///C:/app.db 的路径是 /C:/app.db：盘符前面不该有斜杠
  const path = decodePath(uri.pathname).replace(/^\/+(?=[a-z]:)/i, '');
  return {
    dbType: 'sqlite',
    host: path,
    port: 0,
    username: '',
    password: '',
    database: '',
    ssl: false,
  };
}

/** Oracle 的 JDBC thin 与 sqlplus EZConnect 共用的地址部分 */
const ORACLE_THIN_RE = /^jdbc:oracle:thin:(?:(?:([^:/@\s]*)\/([^@\s]*))?@)?(.+)$/i;
const EZCONNECT_RE = /^([^:/@\s]+)\/([^@\s]*)@(.+)$/;
const SQLSERVER_JDBC_RE = /^jdbc:sqlserver:\/\/(.+)$/i;

/**
 * Oracle 的地址：//host[:port][/服务名]（服务名）或 host:port:sid（SID）。
 * 解析不了返回 null。
 */
function parseOracleAddress(
  address: string,
  username: string,
  password: string
): ParsedConnectionUri | null {
  const body = address.replace(/^\/\//, '');
  const slash = body.indexOf('/');
  const authority = slash >= 0 ? body.slice(0, slash) : body;
  const afterAuthority = slash >= 0 ? decodePath(body.slice(slash + 1)) : '';
  const parts = authority.split(':');
  if (parts.length > 2) {
    // host:port:sid
    const [host, port, ...sid] = parts;
    if (!host || !/^\d+$/.test(port)) return null;
    return {
      dbType: 'oracle',
      host,
      port: Number(port),
      username,
      password,
      database: sid.join(':'),
      ssl: false,
    };
  }
  const target = hostAndPort(authority);
  if (!target.host) return null;
  return {
    dbType: 'oracle',
    host: target.host,
    port: target.port ?? DB_DEFAULT_PORTS.oracle,
    username,
    password,
    database: afterAuthority,
    ssl: false,
  };
}

/** SQL Server JDBC 的主机部分：host[\instance][:port]；IPv6 时连同实例名、端口一起写在方括号里 */
function parseSqlServerAuthority(
  authority: string,
  instanceParam?: string
): { host: string; port: number } {
  const text = authority.trim();
  if (text.startsWith('[')) {
    // [地址\实例:端口]
    const close = text.indexOf(']');
    const inner = text.slice(1, close >= 0 ? close : undefined);
    const tail = /:(\d+)$/.exec(inner);
    const address = tail ? inner.slice(0, -tail[0].length) : inner;
    return { host: address, port: tail ? Number(tail[1]) : DB_DEFAULT_PORTS.sqlserver };
  }
  const target = hostAndPort(text);
  const backslash = target.host.indexOf('\\');
  const host = backslash >= 0 ? target.host.slice(0, backslash) : target.host;
  const instance = backslash >= 0 ? target.host.slice(backslash + 1) : instanceParam;
  return {
    host: instance ? `${host}\\${instance}` : host,
    port: target.port ?? DB_DEFAULT_PORTS.sqlserver,
  };
}

/**
 * 解析一条连接串，取出能填进「新建连接」表单的字段。
 *
 * 支持：
 * - URL 写法 `协议://[用户:密码@]主机[:端口][/库][?参数]`，协议名就是应用的数据库类型名，
 *   另认一批常见别名（postgres、rediss、mongodb+srv、opensearch…）和带 `jdbc:` 前缀的同款；
 * - 裸的 `http(s)://…`：走 HTTP 的库没有统一的连接串格式，按端口认（7700 Meilisearch、
 *   5984 CouchDB），其余当 Elasticsearch；
 * - SQL Server 的 JDBC 写法 `jdbc:sqlserver://host;databaseName=x;user=u;password=p`；
 * - Oracle 的 `jdbc:oracle:thin:@…` 和 sqlplus 的 `user/password@//host:1521/service`；
 * - SQLite 的 `sqlite:///path/to.db`、`file:///path/to.db`。
 *
 * 没写端口时用该类型的默认端口。`rediss://`、`mongodb+srv://`、`ssl=true`、`sslmode=require`、
 * `encrypt=true` 这些表示要 TLS。带 `+` 的账号密码不会被当成空格。
 */
export function parseConnectionUri(text: string): ParseConnectionUriResult {
  const input = text.trim().replace(/^["'`]|["'`]$/g, '');
  if (!input) return { ok: false, reason: 'not_uri' };

  // Oracle 的 JDBC thin：账号密码和地址之间用 @ 分隔，不是 URL
  const thin = ORACLE_THIN_RE.exec(input);
  if (thin) {
    const [, thinUser, thinPassword, thinAddress] = thin;
    if (thinAddress.startsWith('(')) return { ok: false, reason: 'unsupported' };
    const parsed = parseOracleAddress(thinAddress, thinUser ?? '', thinPassword ?? '');
    return parsed ? { ok: true, ...parsed } : { ok: false, reason: 'unsupported' };
  }

  // SQL Server 的 JDBC 用分号分隔参数，不是 URL
  const jdbcSql = SQLSERVER_JDBC_RE.exec(input);
  if (jdbcSql) {
    const semicolon = jdbcSql[1].indexOf(';');
    const authority = semicolon >= 0 ? jdbcSql[1].slice(0, semicolon) : jdbcSql[1];
    const props: Record<string, string> = {};
    for (const pair of (semicolon >= 0 ? jdbcSql[1].slice(semicolon + 1) : '').split(';')) {
      const eq = pair.indexOf('=');
      if (eq > 0) props[pair.slice(0, eq).trim().toLowerCase()] = pair.slice(eq + 1).trim();
    }
    const target = parseSqlServerAuthority(authority, props.instancename);
    const encrypt = props.encrypt?.toLowerCase();
    return {
      ok: true,
      dbType: 'sqlserver',
      host: target.host,
      port: target.port,
      username: props.user ?? props.username ?? props['user id'] ?? '',
      password: props.password ?? '',
      database: props.databasename ?? props.database ?? '',
      ssl: encrypt !== undefined && TRUE_VALUES.has(encrypt),
    };
  }

  if (!/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    // sqlplus 的 EZConnect：user/password@//host:port/service
    const ez = EZCONNECT_RE.exec(input);
    if (!ez) return { ok: false, reason: 'not_uri' };
    const parsed = parseOracleAddress(ez[3], ez[1], ez[2]);
    return parsed ? { ok: true, ...parsed } : { ok: false, reason: 'unsupported' };
  }

  // jdbc:postgresql://… 这类：去掉前缀按 URL 解析
  const uri = splitUri(input.replace(/^jdbc:/i, ''));
  if (!uri) return { ok: false, reason: 'unsupported' };

  const scheme = uri.scheme;
  if (scheme === 'sqlite' || scheme === 'file') {
    return { ok: true, ...parseSqlite(uri) };
  }

  const params = uri.params;
  let dbType = resolveType(scheme);
  if (!dbType && (scheme === 'http' || scheme === 'https')) {
    dbType = HTTP_PORT_TYPES[uri.explicitPort ?? 0] ?? 'elasticsearch';
  }
  if (!dbType) return { ok: false, reason: 'unsupported' };

  const result: ParsedConnectionUri = {
    dbType,
    host: uri.hosts[0],
    port: uri.explicitPort ?? DB_DEFAULT_PORTS[dbType],
    username: uri.username,
    password: uri.password,
    database: '',
    ssl: flagOf(params) ?? (TLS_SCHEMES.has(scheme) || scheme === 'https'),
  };

  switch (dbType) {
    case 'oracle':
    case 'dameng':
      result.database =
        wholePath(uri.pathname) || params.service_name || params.servicename || params.sid || '';
      // 达梦 JDBC 的 schema 是查询参数
      if (dbType === 'dameng') result.database ||= params.schema || '';
      break;
    case 'redis':
    case 'valkey':
      // 路径是逻辑库序号；密码也常写在参数里
      result.database = /^\/\d+\/?$/.test(uri.pathname) ? uri.pathname.replace(/\D/g, '') : '';
      result.password ||= params.password || '';
      break;
    case 'sqlserver':
      result.database =
        firstPathSegment(uri.pathname) || params.database || params.databasename || '';
      if (params.instancename && !result.host.includes('\\')) {
        result.host = `${result.host}\\${params.instancename}`;
      }
      break;
    case 'meilisearch':
      // 表单里只有「API Key」一个凭据字段：写在账号位置的 key 也挪过去
      result.password ||= result.username;
      result.username = '';
      break;
    case 'elasticsearch':
      break;
    default:
      result.database = firstPathSegment(uri.pathname);
  }

  // MongoDB 的多节点与 SRV 只能靠驱动按连接串发现节点：把去掉账号密码的连接串放进主机地址
  if (dbType === 'mongodb' && (scheme === 'mongodb+srv' || uri.hosts.length > 1)) {
    result.host = `${scheme}://${uri.hostsText}${uri.pathname}${uri.search}`;
  }
  return { ok: true, ...result };
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}
