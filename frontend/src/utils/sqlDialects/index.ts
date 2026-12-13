/**
 * SQL 方言引擎 - 统一入口
 * 
 * 使用方式：
 * ```typescript
 * import { getDialect } from '@/utils/sqlDialects';
 * 
 * const dialect = getDialect('postgresql');
 * const sql = dialect.buildPaginationQuery('SELECT * FROM users', { offset: 0, limit: 10 });
 * ```
 */

import { isMySQLFamilyType, isPostgresFamilyType } from '../dbTypes';
import type { DatabaseType } from '../../types/api';
import type { SqlDialect } from './types';
import { mysqlDialect } from './mysql';
import { postgresDialect } from './postgres';
import { sqliteDialect } from './sqlite';
import { sqlserverDialect } from './sqlserver';
import { oracleDialect } from './oracle';

// 方言注册表（仅 SQL 方言；NoSQL 如 Redis 不在此列）
const dialectRegistry: Partial<Record<DatabaseType, SqlDialect>> = {
  mysql: mysqlDialect,
  postgresql: postgresDialect,
  sqlite: sqliteDialect,
  sqlserver: sqlserverDialect,
  oracle: oracleDialect,
  mariadb: mysqlDialect, // MariaDB 兼容 MySQL
  tidb: mysqlDialect, // TiDB 兼容 MySQL
  oceanbase: mysqlDialect, // OceanBase MySQL 兼容模式
  dameng: oracleDialect, // Dameng 兼容 Oracle
  kingbase: postgresDialect, // Kingbase 兼容 PostgreSQL
  highgo: postgresDialect, // HighGo 兼容 PostgreSQL
  vastbase: postgresDialect, // VastBase 兼容 PostgreSQL
  cockroachdb: postgresDialect, // CockroachDB 兼容 PostgreSQL
  opengauss: postgresDialect, // openGauss 兼容 PostgreSQL
  gaussdb: postgresDialect, // GaussDB 兼容 PostgreSQL
  redshift: postgresDialect, // Redshift 兼容 PostgreSQL
  greenplum: postgresDialect, // Greenplum 兼容 PostgreSQL
  timescaledb: postgresDialect, // TimescaleDB 基于 PostgreSQL
  // ClickHouse/TDengine：分页都是 MySQL 风格 LIMIT offset, limit
  // （TDengine 语法大量沿用 MySQL），标识符同为反引号
  clickhouse: mysqlDialect,
  tdengine: mysqlDialect,
  doris: mysqlDialect,
  starrocks: mysqlDialect,
};

/**
 * 获取指定数据库类型的方言实例
 * @param dbType 数据库类型
 * @returns SQL 方言实例
 */
export function getDialect(dbType: DatabaseType | string | undefined): SqlDialect {
  if (isMySQLFamilyType(dbType)) return mysqlDialect;
  if (isPostgresFamilyType(dbType)) return postgresDialect;
  const key = (dbType || 'mysql') as DatabaseType;
  const dialect = dialectRegistry[key];
  if (!dialect) {
    console.warn(`[sqlDialects] Unknown database type "${dbType}", falling back to mysql`);
    return mysqlDialect;
  }
  return dialect;
}

/**
 * 检查是否支持某种数据库类型
 * @param dbType 数据库类型
 */
export function isSupported(dbType: string): boolean {
  return dbType in dialectRegistry;
}

/**
 * 获取所有支持的数据库类型
 */
export function getSupportedTypes(): DatabaseType[] {
  return Object.keys(dialectRegistry) as DatabaseType[];
}

// 导出类型和具体方言
export type { SqlDialect } from './types';
export type {
  PaginationOptions,
  CreateTableOptions,
  AlterTableOptions,
  DialectColumn,
  DialectIndex,
  DialectForeignKey,
} from './types';

// 导出具体方言实例（用于测试或特殊需求）
export { mysqlDialect } from './mysql';
export { postgresDialect } from './postgres';
export { sqliteDialect } from './sqlite';
export { sqlserverDialect } from './sqlserver';
export { oracleDialect } from './oracle';
