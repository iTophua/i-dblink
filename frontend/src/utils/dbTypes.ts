import type { DatabaseType } from '../types/api';

/** 是否为 Redis 协议家族（Redis / Valkey） */
export function isRedisType(dbType?: string | null): boolean {
  return dbType === 'redis' || dbType === 'valkey';
}

/** 是否为 MongoDB */
export function isMongoDBType(dbType?: string | null): boolean {
  return dbType === 'mongodb';
}

/** 是否为 Elasticsearch / OpenSearch */
export function isElasticsearchType(dbType?: string | null): boolean {
  return dbType === 'elasticsearch';
}

/** 是否为 InfluxDB 时序数据库 */
export function isInfluxDBType(dbType?: string | null): boolean {
  return dbType === 'influxdb';
}

/** 是否为 Memcached 缓存服务 */
export function isMemcachedType(dbType?: string | null): boolean {
  return dbType === 'memcached';
}

/** 是否为 CouchDB 文档数据库 */
export function isCouchDBType(dbType?: string | null): boolean {
  return dbType === 'couchdb';
}

/** 是否为 Meilisearch 全文搜索引擎 */
export function isMeilisearchType(dbType?: string | null): boolean {
  return dbType === 'meilisearch';
}

/** 是否为 NoSQL（非 SQL 工作台）数据库 */
export function isNoSQLType(dbType?: string | null): boolean {
  return (
    isRedisType(dbType) ||
    isMongoDBType(dbType) ||
    isElasticsearchType(dbType) ||
    isInfluxDBType(dbType) ||
    isMemcachedType(dbType) ||
    isCouchDBType(dbType) ||
    isMeilisearchType(dbType)
  );
}

/**
 * 是否为「库/索引/Bucket 直接作为树叶子节点」的 NoSQL 数据库。
 * 这类数据库的树子节点不再展开为 SQL 表/视图/例程，而是点击或双击直接打开对应原生工作台。
 */
export function isLeafDatabaseNoSQLType(dbType?: string | null): boolean {
  return (
    isRedisType(dbType) ||
    isElasticsearchType(dbType) ||
    isInfluxDBType(dbType) ||
    isMemcachedType(dbType) ||
    isCouchDBType(dbType) ||
    isMeilisearchType(dbType)
  );
}

/**
 * 是否支持整库备份与恢复（全部 SQL 数据库 + MongoDB，内置纯 Go 引擎零依赖开箱可用）。
 */
export function isBackupSupportedType(dbType?: string | null): boolean {
  if (!dbType) return false;
  if (isMongoDBType(dbType)) return true;
  return !isNoSQLType(dbType);
}

/**
 * 能否从连接树上直接删库（和后端 dropDatabaseSupported 保持一致）。
 * SQLite 的库是本地文件，Oracle / 达梦的删库要走挂载等步骤，都不提供
 */
export function canDropDatabase(dbType?: string | null): boolean {
  return (
    isMySQLFamilyType(dbType) ||
    isPostgresFamilyType(dbType) ||
    isMongoDBType(dbType) ||
    dbType === 'sqlserver' ||
    dbType === 'clickhouse' ||
    dbType === 'tdengine'
  );
}

/**
 * 是否为数据库实例自带的系统库 / 系统索引。树里置灰显示。
 * 按库类型判断：「admin」在 MongoDB 里是系统库，在 MySQL / PG 里却经常是业务库。
 */
export function isSystemDatabaseName(database: string | undefined | null, dbType?: string | null): boolean {
  if (!database) return false;
  const name = database.toLowerCase();
  if (isMySQLFamilyType(dbType)) {
    return ['mysql', 'information_schema', 'performance_schema', 'sys', '__internal_schema'].includes(name);
  }
  if (isPostgresFamilyType(dbType)) {
    if (name.startsWith('crdb_')) return true;
    return ['template0', 'template1', 'information_schema', 'pg_catalog'].includes(name);
  }
  if (dbType === 'sqlserver') {
    return ['master', 'tempdb', 'model', 'msdb'].includes(name);
  }
  if (isMongoDBType(dbType)) {
    return ['admin', 'local', 'config'].includes(name);
  }
  if (isElasticsearchType(dbType)) {
    return name.startsWith('.');
  }
  if (isInfluxDBType(dbType)) {
    return name.startsWith('_');
  }
  if (isCouchDBType(dbType)) {
    // _users / _replicator / _global_changes 是 CouchDB 的系统库
    return name.startsWith('_');
  }
  return false;
}

/** 是否为 MySQL 协议家族 */
export function isMySQLFamilyType(dbType?: string | null): boolean {
  return (
    dbType === 'mysql' ||
    dbType === 'mariadb' ||
    dbType === 'tidb' ||
    dbType === 'oceanbase' ||
    dbType === 'doris' ||
    dbType === 'starrocks'
  );
}

/** 是否为 PostgreSQL 协议家族 */
export function isPostgresFamilyType(dbType?: string | null): boolean {
  return (
    dbType === 'postgresql' ||
    dbType === 'kingbase' ||
    dbType === 'highgo' ||
    dbType === 'vastbase' ||
    dbType === 'cockroachdb' ||
    dbType === 'opengauss' ||
    dbType === 'gaussdb' ||
    dbType === 'redshift' ||
    dbType === 'greenplum' ||
    dbType === 'timescaledb'
  );
}

/** 用户名可留空的数据库类型（本地文件、Redis 传统无 ACL 模式、无鉴权 MongoDB 等） */
export function isUsernameOptionalType(dbType?: string | null): boolean {
  return dbType === 'sqlite' || isNoSQLType(dbType);
}

/** 新建连接时密码可留空的数据库类型 */
export function isPasswordOptionalType(dbType?: string | null): boolean {
  return dbType === 'sqlite' || dbType === 'cockroachdb' || isNoSQLType(dbType);
}

/** 解析 Redis 逻辑库编号："" -> 0，"db3" -> 3，"3" -> 3 */
export function parseRedisDbIndex(database?: string | null): number {
  if (!database) return 0;
  const cleaned = database.trim().toLowerCase().replace(/^db/, '');
  const n = Number.parseInt(cleaned, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 返回数据库类型的标准默认端口 */
export const DB_DEFAULT_PORTS: Record<DatabaseType, number> = {
  mysql: 3306,
  postgresql: 5432,
  sqlite: 0,
  sqlserver: 1433,
  oracle: 1521,
  mariadb: 3306,
  dameng: 5236,
  kingbase: 5432,
  highgo: 5866,
  vastbase: 5432,
  clickhouse: 8123,
  tdengine: 6041,
  redis: 6379,
  mongodb: 27017,
  tidb: 4000,
  cockroachdb: 26257,
  oceanbase: 2881,
  opengauss: 5432,
  doris: 9030,
  starrocks: 9030,
  valkey: 6379,
  elasticsearch: 9200,
  influxdb: 8086,
  gaussdb: 8000,
  redshift: 5439,
  greenplum: 5432,
  timescaledb: 5432,
  memcached: 11211,
  couchdb: 5984,
  meilisearch: 7700,
};
