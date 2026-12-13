/**
 * 取执行计划：能拿到结构化格式的库先用结构化格式（能画出统一的计划树、标瓶颈），
 * 不支持时退回各家传统的 EXPLAIN。
 *
 * MySQL 传统表格只有访问类型和大致行数，没有代价；PostgreSQL 的文本计划要靠缩进猜层级。
 * 两家的 JSON 格式都是机器可读的，所以优先用它。老版本 / 兼容分支不一定支持，报错就退回去。
 */
import { isPostgresFamilyType } from '../../../utils/dbTypes';
import { getDialect } from '../../../utils/sqlDialects';

export interface ExplainQueryResult {
  columns?: string[];
  rows?: unknown[][];
  error?: string;
}

export type ExplainRunner = (
  connectionId: string,
  sql: string,
  database?: string
) => Promise<ExplainQueryResult>;

export type ExplainVariant = 'structured' | 'classic';

/** 一份取回来的执行计划（列名 + 行），解析和展示都从它出发 */
export interface ExplainPlanData {
  columns: string[];
  rows: unknown[][];
  /** structured：拿到了结构化格式（JSON）；classic：传统的 EXPLAIN（表格或文本） */
  variant: ExplainVariant;
}

export interface FetchedExplain extends ExplainPlanData {
  error?: string;
}

/** 这些 MySQL 家族成员确认支持 EXPLAIN FORMAT=JSON；其余（TiDB / OceanBase / Doris …）直接走传统格式，省一次往返 */
const MYSQL_JSON_TYPES = new Set(['mysql', 'mariadb']);

/**
 * 生成结构化 EXPLAIN 语句；这个库类型没有（或不确定有）结构化格式时返回 null。
 * 输入是去掉结尾分号的一条语句。
 */
export function structuredExplainSql(dbType: string | undefined, sql: string): string | null {
  const body = sql.trim().replace(/;+\s*$/, '');
  if (!body) return null;
  if (dbType && MYSQL_JSON_TYPES.has(dbType)) return `EXPLAIN FORMAT=JSON ${body}`;
  if (isPostgresFamilyType(dbType)) return `EXPLAIN (FORMAT JSON) ${body}`;
  return null;
}

/**
 * 执行 EXPLAIN 并取回结果。先试结构化格式：报错或没有返回行就退回传统的 EXPLAIN。
 * 只有两次都失败才带 error（以传统格式的报错为准——它更能说明语句本身的问题）。
 */
export async function fetchExplainPlan(
  run: ExplainRunner,
  connectionId: string,
  database: string | undefined,
  dbType: string | undefined,
  sql: string
): Promise<FetchedExplain> {
  const classicSql = getDialect(dbType).buildExplainQuery(sql.trim().replace(/;+\s*$/, ''));
  /** 执行层正常总是返回对象；万一拿到空值，当作「没有返回行」而不是让它抛异常 */
  const call = async (sqlText: string): Promise<ExplainQueryResult> => {
    const result = await run(connectionId, sqlText, database);
    return result ?? { columns: [], rows: [] };
  };

  const classic = async (): Promise<FetchedExplain> => {
    const result = await call(classicSql);
    return {
      columns: Array.isArray(result.columns) ? result.columns : [],
      rows: Array.isArray(result.rows) ? result.rows : [],
      error: result.error,
      variant: 'classic',
    };
  };

  const structuredSql = structuredExplainSql(dbType, sql);
  if (!structuredSql) return classic();
  const first = await call(structuredSql);
  if (!first.error && (first.rows ?? []).length > 0) {
    return {
      columns: Array.isArray(first.columns) ? first.columns : [],
      rows: first.rows ?? [],
      variant: 'structured',
    };
  }
  return classic();
}
