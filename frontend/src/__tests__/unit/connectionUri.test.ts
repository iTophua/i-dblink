import { describe, it, expect } from 'vitest';
import { parseConnectionUri } from '../../utils/connectionUri';
import type { ParsedConnectionUri } from '../../utils/connectionUri';

type Case = {
  name: string;
  input: string;
  want: Partial<ParsedConnectionUri> | { ok: false; reason: 'not_uri' | 'unsupported' };
};

const cases: Case[] = [
  // ── URL 写法：协议名就是类型名 ──
  {
    name: 'PostgreSQL：账号密码、库名、sslmode',
    input: 'postgres://app:p%40ss@db.example.com:5432/orders?sslmode=require',
    want: {
      dbType: 'postgresql',
      host: 'db.example.com',
      port: 5432,
      username: 'app',
      password: 'p@ss',
      database: 'orders',
      ssl: true,
    },
  },
  {
    name: 'PostgreSQL：没写端口和账号，用默认端口',
    input: 'postgresql://localhost/mydb',
    want: {
      dbType: 'postgresql',
      host: 'localhost',
      port: 5432,
      username: '',
      password: '',
      database: 'mydb',
      ssl: false,
    },
  },
  {
    name: 'Oracle 风格的查询参数 service_name',
    input: 'oracle://user:pw@host:1521/?service_name=XE',
    want: { dbType: 'oracle', host: 'host', port: 1521, database: 'XE' },
  },
  {
    name: '密码里的 + 是字面量，不是空格',
    input: 'mysql://u:p+q@host/db',
    want: { dbType: 'mysql', username: 'u', password: 'p+q', port: 3306, database: 'db' },
  },
  {
    name: 'IPv6 地址去掉方括号',
    input: 'postgres://user:pw@[2001:db8::1]:5432/db',
    want: { dbType: 'postgresql', host: '2001:db8::1', port: 5432 },
  },
  {
    name: '参数名不分大小写：sslMode=DISABLE',
    input: 'mysql://root@localhost/db?sslMode=DISABLE',
    want: { dbType: 'mysql', ssl: false },
  },
  {
    name: '首尾的引号和空白不影响',
    input: '  "postgres://u:p@h/db"  ',
    want: { dbType: 'postgresql', host: 'h', username: 'u', password: 'p' },
  },

  // ── 各家别名 ──
  {
    name: 'mariadb',
    input: 'mariadb://root:pw@127.0.0.1:3306/test',
    want: { dbType: 'mariadb', port: 3306 },
  },
  { name: 'tidb', input: 'tidb://root@host:4000/test', want: { dbType: 'tidb', port: 4000 } },
  {
    name: 'crdb → CockroachDB',
    input: 'crdb://root@h:26257/bank',
    want: { dbType: 'cockroachdb', database: 'bank' },
  },
  {
    name: 'timescale → TimescaleDB',
    input: 'timescale://postgres:pw@h:5432/tsdb',
    want: { dbType: 'timescaledb' },
  },
  {
    name: 'opensearch → Elasticsearch',
    input: 'opensearch://admin:admin@localhost:9200',
    want: { dbType: 'elasticsearch' },
  },
  {
    name: 'rediss 要 TLS',
    input: 'rediss://cache.local',
    want: { dbType: 'redis', ssl: true, port: 6379 },
  },
  { name: 'valkey', input: 'valkey://h:6379', want: { dbType: 'valkey', port: 6379 } },
  {
    name: 'memcached',
    input: 'memcached://127.0.0.1:11211',
    want: { dbType: 'memcached', port: 11211, ssl: false },
  },

  // ── Redis：路径是逻辑库序号，密码也常写在参数里 ──
  {
    name: 'Redis：空账号 + 密码 + /2',
    input: 'redis://:secret@cache.local:6380/2',
    want: {
      dbType: 'redis',
      host: 'cache.local',
      port: 6380,
      username: '',
      password: 'secret',
      database: '2',
    },
  },
  {
    name: 'Redis：ACL 账号、密码在参数里',
    input: 'redis://host:6379/0?password=from-param',
    want: { dbType: 'redis', password: 'from-param', database: '0', ssl: false },
  },
  {
    name: 'Redis：路径不是序号时忽略',
    input: 'redis://host:6379/anything',
    want: { dbType: 'redis', database: '' },
  },

  // ── MongoDB ──
  {
    name: 'MongoDB 单节点按普通字段填',
    input: 'mongodb://localhost:27017',
    want: { dbType: 'mongodb', host: 'localhost', port: 27017, database: '', ssl: false },
  },
  {
    name: 'mongodb+srv：去掉账号密码的整条连接串放进主机地址，带 TLS',
    input: 'mongodb+srv://user:pass@cluster0.abcd.mongodb.net/mydb?retryWrites=true&w=majority',
    want: {
      dbType: 'mongodb',
      host: 'mongodb+srv://cluster0.abcd.mongodb.net/mydb?retryWrites=true&w=majority',
      port: 27017,
      username: 'user',
      password: 'pass',
      database: 'mydb',
      ssl: true,
    },
  },
  {
    name: 'MongoDB 多节点：同样整条放进主机地址',
    input: 'mongodb://h1:27017,h2:27017/?replicaSet=rs0',
    want: { dbType: 'mongodb', host: 'mongodb://h1:27017,h2:27017/?replicaSet=rs0', ssl: false },
  },
  {
    name: 'MongoDB 多节点：带账号密码时账号密码不留在连接串里',
    input: 'mongodb://app:s3cret@h1:27017,h2:27017/shop?replicaSet=rs0&authSource=admin',
    want: {
      dbType: 'mongodb',
      host: 'mongodb://h1:27017,h2:27017/shop?replicaSet=rs0&authSource=admin',
      username: 'app',
      password: 's3cret',
      database: 'shop',
    },
  },

  // ── 走 HTTP 的库：裸 http(s) 地址按端口认类型 ──
  {
    name: 'Elasticsearch Cloud 的 https 地址',
    input: 'https://elastic:pw@abc123.es.europe-west1.gcp.cloud.es.io:9243',
    want: {
      dbType: 'elasticsearch',
      host: 'abc123.es.europe-west1.gcp.cloud.es.io',
      port: 9243,
      username: 'elastic',
      password: 'pw',
      ssl: true,
    },
  },
  {
    name: 'http + 9200 → Elasticsearch，不要 TLS',
    input: 'http://localhost:9200',
    want: { dbType: 'elasticsearch', ssl: false, port: 9200 },
  },
  {
    name: 'https + 7700 → Meilisearch，账号位置的 key 挪到 API Key',
    input: 'https://master-key@search.example.com:7700',
    want: { dbType: 'meilisearch', username: '', password: 'master-key', ssl: true },
  },
  {
    name: 'CouchDB：带协议名',
    input: 'couchdb://admin:pw@127.0.0.1:5984',
    want: { dbType: 'couchdb', username: 'admin', password: 'pw', port: 5984, ssl: false },
  },
  {
    name: 'https + 5984 → CouchDB',
    input: 'https://admin:pw@couch.example.com:5984',
    want: { dbType: 'couchdb', ssl: true },
  },

  // ── jdbc: 前缀的 URL 写法 ──
  {
    name: 'jdbc:mysql + useSSL',
    input: 'jdbc:mysql://root:secret@127.0.0.1:3306/shop?useSSL=true&serverTimezone=UTC',
    want: {
      dbType: 'mysql',
      host: '127.0.0.1',
      username: 'root',
      password: 'secret',
      database: 'shop',
      ssl: true,
    },
  },
  {
    name: 'jdbc:kingbase8',
    input: 'jdbc:kingbase8://system:pw@kbhost:54321/app',
    want: { dbType: 'kingbase', port: 54321, database: 'app' },
  },
  {
    name: 'jdbc:dm：schema 在查询参数里',
    input: 'jdbc:dm://SYSDBA:SYSDBA001@dmhost:5236?schema=ERP',
    want: {
      dbType: 'dameng',
      username: 'SYSDBA',
      password: 'SYSDBA001',
      database: 'ERP',
      port: 5236,
    },
  },
  {
    name: 'jdbc:TAOS-RS（大写协议名）',
    input: 'jdbc:TAOS-RS://root:taosdata@tdhost:6041/meters',
    want: { dbType: 'tdengine', port: 6041, database: 'meters' },
  },
  {
    name: 'clickhouse 的 secure 参数',
    input: 'clickhouse://default:pw@host:8123/analytics?secure=1',
    want: { dbType: 'clickhouse', database: 'analytics', ssl: true },
  },

  // ── SQL Server ──
  {
    name: 'SQL Server：URL 写法',
    input: 'sqlserver://sa:Passw0rd@10.0.0.5:1433/Sales?encrypt=true',
    want: {
      dbType: 'sqlserver',
      host: '10.0.0.5',
      port: 1433,
      username: 'sa',
      password: 'Passw0rd',
      database: 'Sales',
      ssl: true,
    },
  },
  {
    name: 'SQL Server：JDBC 的分号写法，实例名在主机里',
    input:
      'jdbc:sqlserver://10.0.0.5\\SQLEXPRESS:1433;databaseName=Sales;user=sa;password=P%40ss;encrypt=false',
    want: {
      dbType: 'sqlserver',
      host: '10.0.0.5\\SQLEXPRESS',
      port: 1433,
      username: 'sa',
      password: 'P%40ss',
      database: 'Sales',
      ssl: false,
    },
  },
  {
    name: 'SQL Server：实例名写成参数，没写 encrypt 默认不加密',
    input: 'jdbc:sqlserver://localhost;instanceName=SQLEXPRESS;integratedSecurity=true',
    want: {
      dbType: 'sqlserver',
      host: 'localhost\\SQLEXPRESS',
      port: 1433,
      username: '',
      password: '',
      database: '',
      ssl: false,
    },
  },
  {
    name: 'SQL Server：JDBC 写法的 User ID',
    input: 'jdbc:sqlserver://db.corp:1433;DatabaseName=AdventureWorks;User ID=app;Password=secret',
    want: {
      dbType: 'sqlserver',
      host: 'db.corp',
      username: 'app',
      password: 'secret',
      database: 'AdventureWorks',
    },
  },
  {
    name: 'SQL Server：IPv6 带实例名和端口',
    input: 'jdbc:sqlserver://[2001:db8::1\\SQLEXPRESS:1433];databaseName=Sales',
    want: { dbType: 'sqlserver', host: '2001:db8::1\\SQLEXPRESS', port: 1433, database: 'Sales' },
  },
  {
    name: 'SQL Server：URL 写法里主机带实例名（标准 URL 解析不接受，走兜底拆分）',
    input: 'sqlserver://sa:pw@db.corp\\SQLEXPRESS:1433/Sales',
    want: {
      dbType: 'sqlserver',
      host: 'db.corp\\SQLEXPRESS',
      port: 1433,
      database: 'Sales',
      username: 'sa',
      password: 'pw',
    },
  },

  // ── Oracle：JDBC thin 与 EZConnect ──
  {
    name: 'Oracle thin：服务名',
    input: 'jdbc:oracle:thin:@//dbhost:1521/ORCLPDB1',
    want: {
      dbType: 'oracle',
      host: 'dbhost',
      port: 1521,
      database: 'ORCLPDB1',
      username: '',
      password: '',
    },
  },
  {
    name: 'Oracle thin：带账号密码',
    input: 'jdbc:oracle:thin:scott/tiger@//dbhost:1521/ORCLPDB1',
    want: { dbType: 'oracle', username: 'scott', password: 'tiger', database: 'ORCLPDB1' },
  },
  {
    name: 'Oracle thin：SID 写法 host:port:sid',
    input: 'jdbc:oracle:thin:@dbhost:1521:XE',
    want: { dbType: 'oracle', host: 'dbhost', port: 1521, database: 'XE' },
  },
  {
    name: 'Oracle thin：没写端口用默认端口',
    input: 'jdbc:oracle:thin:@//dbhost/ORCLPDB1',
    want: { dbType: 'oracle', host: 'dbhost', port: 1521, database: 'ORCLPDB1' },
  },
  {
    name: 'EZConnect：user/password@//host:port/service',
    input: 'scott/tiger@//dbhost:1521/ORCLPDB1',
    want: {
      dbType: 'oracle',
      username: 'scott',
      password: 'tiger',
      database: 'ORCLPDB1',
      host: 'dbhost',
    },
  },
  {
    name: 'EZConnect：SID 写法',
    input: 'scott/tiger@dbhost:1521:XE',
    want: { dbType: 'oracle', database: 'XE', host: 'dbhost' },
  },

  // ── SQLite ──
  {
    name: 'SQLite：绝对路径',
    input: 'sqlite:///Users/me/data/app.db',
    want: { dbType: 'sqlite', host: '/Users/me/data/app.db', port: 0 },
  },
  {
    name: 'SQLite：file:/// + Windows 盘符',
    input: 'file:///C:/Users/me/app.db',
    want: { dbType: 'sqlite', host: 'C:/Users/me/app.db' },
  },
  {
    name: 'SQLite：sqlite:/// + Windows 盘符',
    input: 'sqlite:///D:/data/x.db',
    want: { dbType: 'sqlite', host: 'D:/data/x.db' },
  },
  {
    name: 'SQLite：相对路径',
    input: 'sqlite:./relative.db',
    want: { dbType: 'sqlite', host: './relative.db' },
  },

  // ── 认不出的输入 ──
  { name: '裸主机名不是连接串', input: 'localhost', want: { ok: false, reason: 'not_uri' } },
  { name: '主机加端口不是连接串', input: '127.0.0.1:3306', want: { ok: false, reason: 'not_uri' } },
  { name: '空串', input: '   ', want: { ok: false, reason: 'not_uri' } },
  { name: '随便一句话', input: 'some random text', want: { ok: false, reason: 'not_uri' } },
  { name: '不认识的协议', input: 'ftp://host/x', want: { ok: false, reason: 'unsupported' } },
  {
    name: 'Oracle 的 DESCRIPTION 长串不支持',
    input: 'jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=h)(PORT=1521)))',
    want: { ok: false, reason: 'unsupported' },
  },
];

describe('parseConnectionUri', () => {
  for (const c of cases) {
    it(c.name, () => {
      const got = parseConnectionUri(c.input);
      if ('ok' in c.want && c.want.ok === false) {
        expect(got).toEqual(c.want);
        return;
      }
      expect(got).toMatchObject(c.want);
    });
  }

  it('解析成功时每个字段都有值，可以整份写进表单', () => {
    const got = parseConnectionUri('postgres://h/db');
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(Object.keys(got).sort()).toEqual(
      ['database', 'dbType', 'host', 'ok', 'password', 'port', 'ssl', 'username'].sort()
    );
    for (const key of ['host', 'username', 'password', 'database'] as const) {
      expect(typeof got[key]).toBe('string');
    }
    expect(typeof got.port).toBe('number');
    expect(typeof got.ssl).toBe('boolean');
  });
});
