/**
 * NoSQL 工作台和 AI 助手之间的桥：各类库的「命令长什么样」、控制台登记表、REST 请求文本的编解码。
 *
 * 每种 NoSQL 的查询页是一个命令控制台（Mongo / Redis / Memcached / InfluxDB 是一个文本框，
 * Elasticsearch / Meilisearch / CouchDB 是「方法 + 路径 + 请求体」三件套）。AI 助手要能：
 *   - 按这类库的语法出题、作答（提示词取这里的 profile）；
 *   - 读当前控制台里的命令（「引用当前命令」）；
 *   - 把生成的命令写回控制台（ai-nosql-inject 事件，按 tabKey 定位）。
 * REST 控制台对外统一成一段文本：第一行「方法 路径」，空一行，接请求体。
 */
import type { SqlInjectMode } from './activeSqlRegistry';
import {
  isCouchDBType,
  isElasticsearchType,
  isInfluxDBType,
  isMemcachedType,
  isMeilisearchType,
  isMongoDBType,
  isRedisType,
} from './dbTypes';

/** 文本框型控制台 / REST 三件套型控制台 */
export type NosqlConsoleShape = 'text' | 'rest';

export interface NosqlProfile {
  /** 产品名，进提示词 */
  product: string;
  shape: NosqlConsoleShape;
  /** 命令输入框只有一行、一次执行一条：没有「追加」可谈，只能替换 */
  singleLine: boolean;
  /** 命令代码块的语言标记：第一个是让 AI 用的写法，其余是同样认的 */
  fences: string[];
  /** 控制台接受的语法（给 AI 看的说明，按界面语言取） */
  syntax: { zh: string; en: string };
  /** 「库」在这类库里叫什么；memcached 没有这个概念 */
  scopeLabel: { zh: string; en: string } | null;
}

const REST_SYNTAX = {
  zh: '一条 HTTP 请求：第一行写「方法 路径」（方法大写，如 GET、POST、PUT、DELETE；路径开头的 / 可省略），空一行后接 JSON 请求体；没有请求体就只写第一行。',
  en: 'One HTTP request: the first line is "METHOD /path" (uppercase method such as GET, POST, PUT, DELETE; the leading / is optional), then a blank line and the JSON body. Omit the body when there is none.',
};

const PROFILES: NosqlProfile[] = [
  {
    product: 'MongoDB',
    shape: 'text',
    singleLine: false,
    fences: ['javascript', 'js', 'json', 'mongo'],
    syntax: {
      zh: '一次一条命令，支持两种写法：① 数据库命令的 JSON 文档，如 {"ping": 1}、{"listCollections": 1}、{"collStats": "users"}；② mongosh 风格 db.<集合>.<方法>(...)，方法是 find / aggregate / countDocuments / insertOne / insertMany / updateOne / updateMany / deleteOne / deleteMany / getIndexes 之一，find 和 aggregate 后面可以再接 .limit(n) / .skip(n)，例如 db.users.find({"age": {"$gt": 18}}, {"name": 1}).limit(20)。条件和投影写成 JSON（ObjectID 写成 {"$oid": "…"}，时间写成 {"$date": "…"}）。不支持变量、脚本语句和上面之外的链式调用。',
      en: 'One command at a time, in one of two forms: (1) a database command as a JSON document, e.g. {"ping": 1}, {"listCollections": 1}, {"collStats": "users"}; (2) mongosh style db.<collection>.<method>(...) where the method is one of find / aggregate / countDocuments / insertOne / insertMany / updateOne / updateMany / deleteOne / deleteMany / getIndexes, with an optional .limit(n) / .skip(n) after find or aggregate, e.g. db.users.find({"age": {"$gt": 18}}, {"name": 1}).limit(20). Write filters and projections as JSON (ids as {"$oid": "..."}, dates as {"$date": "..."}). No variables, no script statements, and no chaining beyond that.',
    },
    scopeLabel: { zh: '数据库', en: 'database' },
  },
  {
    product: 'Redis',
    shape: 'text',
    singleLine: true,
    fences: ['bash', 'sh', 'shell', 'redis'],
    syntax: {
      zh: '一行一条 Redis 命令，参数用空格分隔（如 GET key、HGETALL key、ZRANGE key 0 -1 WITHSCORES）；带空格的参数用双引号包起来。一次只给一条命令。',
      en: 'One Redis command per line with space-separated arguments (e.g. GET key, HGETALL key, ZRANGE key 0 -1 WITHSCORES); quote arguments that contain spaces. Give exactly one command at a time.',
    },
    scopeLabel: { zh: '库', en: 'database' },
  },
  {
    product: 'Memcached',
    shape: 'text',
    singleLine: true,
    fences: ['bash', 'sh', 'shell'],
    syntax: {
      zh: '一次一条 Memcached 命令（如 get key、gets key、delete key、touch key 60、stats、stats items、flush_all）。写入用便捷单行格式 set <key> <flags> <过期秒数> <值>（如 set name 0 0 hello），或标准两行格式：第一行 set <key> <flags> <过期秒数> <字节数>，第二行是值。',
      en: 'One Memcached command at a time (e.g. get key, gets key, delete key, touch key 60, stats, stats items, flush_all). Writes use the short one-line form set <key> <flags> <ttl seconds> <value> (e.g. set name 0 0 hello), or the standard two-line form: set <key> <flags> <ttl seconds> <byte count> on the first line and the value on the second.',
    },
    scopeLabel: null,
  },
  {
    product: 'InfluxDB',
    shape: 'text',
    singleLine: false,
    fences: ['flux', 'influxdb'],
    syntax: {
      zh: 'InfluxDB 2.x 的 Flux 查询语言，一次一条完整查询，如 from(bucket: "metrics") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "cpu")。',
      en: 'The Flux query language of InfluxDB 2.x, one complete query at a time, e.g. from(bucket: "metrics") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "cpu").',
    },
    scopeLabel: { zh: 'bucket', en: 'bucket' },
  },
  {
    product: 'Elasticsearch',
    shape: 'rest',
    singleLine: false,
    fences: ['http', 'rest', 'json'],
    syntax: {
      zh: `${REST_SYNTAX.zh} 路径如 /<索引>/_search、/_cat/indices?v、/<索引>/_doc/<id>；查询用 Query DSL。`,
      en: `${REST_SYNTAX.en} Paths look like /<index>/_search, /_cat/indices?v, /<index>/_doc/<id>; queries use the Query DSL.`,
    },
    scopeLabel: { zh: '索引', en: 'index' },
  },
  {
    product: 'Meilisearch',
    shape: 'rest',
    singleLine: false,
    fences: ['http', 'rest', 'json'],
    syntax: {
      zh: `${REST_SYNTAX.zh} 路径如 indexes/<uid>/search、indexes/<uid>/documents、indexes/<uid>/settings；搜索请求体是 {"q": "...", "limit": 20} 这样的 JSON。`,
      en: `${REST_SYNTAX.en} Paths look like indexes/<uid>/search, indexes/<uid>/documents, indexes/<uid>/settings; a search body is JSON like {"q": "...", "limit": 20}.`,
    },
    scopeLabel: { zh: '索引', en: 'index' },
  },
  {
    product: 'CouchDB',
    shape: 'rest',
    singleLine: false,
    fences: ['http', 'rest', 'json'],
    syntax: {
      zh: `${REST_SYNTAX.zh} 路径如 /<库>/_find（Mango 查询）、/<库>/_all_docs?include_docs=true、/<库>/<文档 id>。`,
      en: `${REST_SYNTAX.en} Paths look like /<db>/_find (Mango queries), /<db>/_all_docs?include_docs=true, /<db>/<doc id>.`,
    },
    scopeLabel: { zh: '数据库', en: 'database' },
  },
];

/** 这类连接是不是 NoSQL 工作台；是的话给出它的 profile（语法、代码块标记、库的叫法） */
export function getNosqlProfile(dbType?: string | null): NosqlProfile | null {
  if (isMongoDBType(dbType)) return PROFILES[0];
  if (isRedisType(dbType)) return PROFILES[1];
  if (isMemcachedType(dbType)) return PROFILES[2];
  if (isInfluxDBType(dbType)) return PROFILES[3];
  if (isElasticsearchType(dbType)) return PROFILES[4];
  if (isMeilisearchType(dbType)) return PROFILES[5];
  if (isCouchDBType(dbType)) return PROFILES[6];
  return null;
}

// ── REST 请求文本 ──

export interface RestRequest {
  method: string;
  path: string;
  body: string;
}

const METHOD_LINE_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S*)\s*$/i;

/** REST 控制台的内容对外统一成一段文本：第一行「方法 路径」，空一行，接请求体 */
export function formatRestRequest(req: RestRequest): string {
  const head = `${req.method} ${req.path}`.trim();
  const body = req.body.trim();
  return body ? `${head}\n\n${body}` : head;
}

/** 按 shell 的规则把一行命令切成参数：单引号、双引号包起来的算一个，双引号里 \\ 可转义 */
function tokenizeShell(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        current += text[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) tokens.push(current);
  return tokens;
}

const CURL_DATA_FLAGS = new Set([
  '-d',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-ascii',
  '--json',
]);
const CURL_VALUELESS_FLAGS = new Set([
  '-s',
  '-S',
  '-k',
  '-L',
  '--silent',
  '--show-error',
  '--insecure',
  '--location',
  '-g',
  '--globoff',
]);
const CURL_VALUE_FLAGS = new Set([
  '-H',
  '--header',
  '-u',
  '--user',
  '-A',
  '--user-agent',
  '-e',
  '--referer',
  '--content-type',
]);

/** URL 里的路径部分：去掉协议和主机（端口），开头的 / 也去掉 */
function pathOfUrl(url: string): string {
  let rest = url;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.exec(rest);
  if (scheme) {
    rest = rest.slice(scheme[0].length);
  } else {
    // 没写协议的 host:port/...
    const host = /^[^/]+:\d+(?=\/)/.exec(rest);
    if (host) rest = rest.slice(host[0].length);
  }
  return rest.replace(/^\/+/, '');
}

/** curl 命令 → REST 请求。认不出的参数一律跳过；URL 只取路径部分 */
function parseCurl(text: string): { method?: string; path?: string; body: string } | null {
  const tokens = tokenizeShell(text);
  if (tokens[0] !== 'curl') return null;
  let method: string | undefined;
  let path: string | undefined;
  let body: string | undefined;
  for (let i = 1; i < tokens.length; i++) {
    const eq = tokens[i].indexOf('=');
    const flag = tokens[i].startsWith('--') && eq > 0 ? tokens[i].slice(0, eq) : tokens[i];
    const inline = tokens[i].startsWith('--') && eq > 0 ? tokens[i].slice(eq + 1) : undefined;
    if (flag === '-X' || flag === '--request') {
      method = tokens[++i];
    } else if (flag.startsWith('-X') && flag.length > 2) {
      // 连写：-XDELETE
      method = flag.slice(2);
    } else if (CURL_DATA_FLAGS.has(flag)) {
      body = inline ?? tokens[++i];
    } else if (CURL_VALUE_FLAGS.has(flag)) {
      i += 1;
    } else if (CURL_VALUELESS_FLAGS.has(flag)) {
      // 无参数的开关
    } else if (!tokens[i].startsWith('-') && path === undefined) {
      path = pathOfUrl(tokens[i]);
    }
  }
  if (path === undefined && body === undefined) return null;
  return { method: method?.toUpperCase(), path, body: body ?? '' };
}

/**
 * 把一段文本解成 REST 请求。四种情况：
 * - 首行是「方法 路径」：后面是请求体（可空）
 * - curl 命令：取 -X 的方法、URL 的路径部分、-d 的数据
 * - 整段只是一个 JSON 对象 / 数组：只有请求体（方法、路径沿用控制台里现有的）
 * - 别的：认不出，返回 null
 * 路径开头的 / 一律去掉，和各 REST 控制台的默认写法一致。
 */
export function parseRestRequest(
  text: string
): { method?: string; path?: string; body: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const eol = trimmed.indexOf('\n');
  const firstLine = (eol < 0 ? trimmed : trimmed.slice(0, eol)).trim();
  const rest = eol < 0 ? '' : trimmed.slice(eol + 1).trim();
  const m = METHOD_LINE_RE.exec(firstLine);
  if (m) {
    if (!m[2]) return null;
    return { method: m[1].toUpperCase(), path: m[2].replace(/^\/+/, ''), body: rest };
  }
  if (/^curl\b/.test(firstLine)) return parseCurl(trimmed);
  try {
    const value: unknown = JSON.parse(trimmed);
    if (value && typeof value === 'object') return { body: trimmed };
  } catch {
    // 不是 JSON
  }
  return null;
}

// ── 控制台登记表 ──

export interface NosqlConsoleHandle {
  /** 查询页的 tab key；没挂在标签页上的工作台没有 */
  tabKey?: string;
  connectionId: string;
  dbType: string;
  /** 当前所在的库 / 索引 / bucket */
  database?: string;
  /** 当前聚焦的集合 / 索引 / 键前缀（工作台有的话就带上） */
  target?: string;
  /** 控制台里的命令；REST 控制台是 formatRestRequest 的形式 */
  getText: () => string;
}

const consoles = new Map<string, NosqlConsoleHandle>();

/** 登记一个控制台，key 用 tabKey（没有就用 `conn:<连接 id>`）。返回注销函数 */
export function registerNosqlConsole(key: string, handle: NosqlConsoleHandle): () => void {
  consoles.set(key, handle);
  return () => {
    if (consoles.get(key) === handle) consoles.delete(key);
  };
}

export function getNosqlConsole(key: string): NosqlConsoleHandle | undefined {
  return consoles.get(key);
}

/** 清空登记表（测试之间隔离用） */
export function clearNosqlConsoles(): void {
  consoles.clear();
}

export function listNosqlConsoles(): NosqlConsoleHandle[] {
  return [...consoles.values()];
}

/** 某个连接已挂载的控制台里，当前文本非空的那一个的 tabKey */
export function findNosqlConsoleTab(connectionId: string): string | undefined {
  for (const c of consoles.values()) {
    if (c.connectionId === connectionId && c.tabKey && c.getText().trim()) return c.tabKey;
  }
  return undefined;
}

/** 读取某个查询页里当前的命令；没有内容返回 null */
export function readNosqlCommand(tabKey: string): { sql: string; selection: string } | null {
  const handle = consoles.get(tabKey);
  if (!handle) return null;
  const sql = handle.getText().trim();
  return sql ? { sql, selection: '' } : null;
}

export const NOSQL_INJECT_EVENT = 'ai-nosql-inject';

export interface NosqlInjectDetail {
  /** 写到哪个查询页；不传时按 connectionId 找该连接已挂载的控制台 */
  tabKey?: string;
  connectionId?: string;
  command: string;
  mode: SqlInjectMode;
}

/** 一条命令只能由一个控制台接住：派发时打开认领，第一个认领的监听器处理，其余的让开 */
let injectClaimOpen = false;
let injectHits = 0;
let injectApplied = true;
let injectReason = '';

/**
 * 控制台的监听器认领这条命令。返回 true 表示由它处理（本次派发里第一个认领的），
 * false 表示已经有别的控制台接了。只处理发给自己（tabKey 或连接对得上）的监听器才来认领。
 */
export function claimNosqlInject(): boolean {
  if (!injectClaimOpen) return false;
  injectClaimOpen = false;
  injectHits += 1;
  return true;
}

/**
 * 把 AI 生成的命令写进控制台。返回 false 表示没有控制台接住
 * （查询页没开着，或连接对不上）。
 */
export interface NosqlInjectOutcome {
  /** 有控制台接住了这条命令 */
  handled: boolean;
  /** 控制台认得这个写法、内容已写进去 */
  applied: boolean;
  /** 没写进去的原因（给用户看的文案，已翻译） */
  reason: string;
}

/** 控制台写完之后报告结果：认不出这个写法时带上原因 */
export function reportNosqlInjectResult(applied: boolean, reason = ''): void {
  if (applied) return;
  injectApplied = false;
  if (!injectReason) injectReason = reason;
}

/**
 * 把 AI 生成的命令写进控制台。事件派发是同步的，监听器跑完就能知道结果：
 * handled=false 表示没有控制台接住（查询页没开着，或连接对不上）；
 * applied=false 表示接住了但认不出这个写法。
 */
export function injectCommandToConsole(detail: NosqlInjectDetail): NosqlInjectOutcome {
  injectHits = 0;
  injectClaimOpen = true;
  injectApplied = true;
  injectReason = '';
  window.dispatchEvent(new CustomEvent(NOSQL_INJECT_EVENT, { detail }));
  return {
    handled: injectHits > 0,
    applied: injectHits > 0 && injectApplied,
    reason: injectReason,
  };
}

/**
 * 文本型控制台收到一条命令后的新内容：replace 换掉全部；append 接在现有命令后面
 * （控制台本来就是空的就直接用新命令）。
 */
export function joinCommand(prev: string, command: string, mode: SqlInjectMode): string {
  const current = prev.trimEnd();
  if (mode === 'replace' || !current.trim()) return command;
  return `${current}\n${command}`;
}

// ── 写入哪个查询页 ──

export interface NosqlApplyTarget {
  /** active：当前就在这个连接的查询页上；existing：该连接已有查询页，切过去再写；new：还没有，新建一个 */
  kind: 'active' | 'existing' | 'new';
  tabKey?: string;
}

/**
 * AI 助手给某个 NoSQL 连接写命令时，该落到哪个查询页。
 * 命令只能由已经挂载的控制台接住：当前活动页就是它的查询页就直接写；否则找该连接已有的查询页
 *（取最早打开的那个），切过去再写；都没有就新建。
 */
export function planNosqlApply(args: {
  aiConnectionId: string;
  activeTab?: { type: string; key?: string; connectionId?: string };
  openTabs: Array<{ key: string; connectionId?: string }>;
}): NosqlApplyTarget {
  const { aiConnectionId, activeTab, openTabs } = args;
  if (activeTab?.type === 'sql' && activeTab.key && activeTab.connectionId === aiConnectionId) {
    return { kind: 'active', tabKey: activeTab.key };
  }
  const existing = openTabs.find((tab) => tab.connectionId === aiConnectionId);
  if (existing?.key) return { kind: 'existing', tabKey: existing.key };
  return { kind: 'new' };
}

// ── 文档样本 → 字段线索 ──

/** 值的类型名；数组带元素类型，嵌套对象记 object */
function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const inner = value.length > 0 ? typeName(value[0]) : 'any';
    return inner === 'object' ? 'array<object>' : `array<${inner}>`;
  }
  if (typeof value === 'object') {
    // 单个 $ 开头键的对象是类型标记（Mongo 的 Extended JSON：{"$oid": "..."}、{"$date": "..."}）
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0].startsWith('$')) {
      const tag = keys[0].slice(1);
      return tag === 'oid' ? 'objectId' : tag;
    }
    return 'object';
  }
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'string') return 'string';
  return typeof value;
}

/**
 * 从若干文档里归纳字段（点路径 + 类型），给 AI 当「表结构」用。
 * 同一字段类型不一致时列出前几种；嵌套对象展开到 maxDepth 层，再深写成 object。
 */
export function inferDocFields(
  docs: Array<Record<string, unknown>>,
  maxDepth = 2,
  maxFields = 60
): string[] {
  const types = new Map<string, Map<string, number>>();
  const walk = (value: unknown, name: string, depth: number) => {
    let bag = types.get(name);
    if (!bag) {
      bag = new Map();
      types.set(name, bag);
    }
    const t = typeName(value);
    bag.set(t, (bag.get(t) ?? 0) + 1);
    if (t === 'object' && value && depth < maxDepth) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        walk(v, `${name}.${k}`, depth + 1);
      }
    }
  };
  for (const doc of docs) {
    for (const [key, value] of Object.entries(doc)) walk(value, key, 1);
  }
  return [...types.entries()].slice(0, maxFields).map(([name, bag]) => {
    const list = [...bag.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
    return `${name}: ${list.slice(0, 2).join(' | ')}`;
  });
}
