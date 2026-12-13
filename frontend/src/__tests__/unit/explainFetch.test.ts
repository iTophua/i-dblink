/**
 * 取执行计划：能用结构化格式的库先试 JSON（能画统一的计划树），不支持就退回传统的 EXPLAIN。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  fetchExplainPlan,
  structuredExplainSql,
  type ExplainQueryResult,
} from '../../components/SQLEditor/utils/explainFetch';

const ok = (rows: unknown[][], columns = ['EXPLAIN']): ExplainQueryResult => ({ columns, rows });
const fail = (error: string): ExplainQueryResult => ({ columns: [], rows: [], error });

describe('structuredExplainSql', () => {
  it('MySQL / MariaDB 和 PG 系有结构化格式；其余 MySQL 家族成员和别的库没有', () => {
    expect(structuredExplainSql('mysql', 'SELECT 1;')).toBe('EXPLAIN FORMAT=JSON SELECT 1');
    expect(structuredExplainSql('mariadb', '  SELECT 1 ')).toBe('EXPLAIN FORMAT=JSON SELECT 1');
    expect(structuredExplainSql('postgresql', 'SELECT 1')).toBe('EXPLAIN (FORMAT JSON) SELECT 1');
    expect(structuredExplainSql('timescaledb', 'SELECT 1')).toBe('EXPLAIN (FORMAT JSON) SELECT 1');
    // TiDB / OceanBase / ClickHouse 等：不确定支持，直接走传统格式省一次往返
    expect(structuredExplainSql('tidb', 'SELECT 1')).toBeNull();
    expect(structuredExplainSql('clickhouse', 'SELECT 1')).toBeNull();
    expect(structuredExplainSql('sqlite', 'SELECT 1')).toBeNull();
    expect(structuredExplainSql(undefined, 'SELECT 1')).toBeNull();
    expect(structuredExplainSql('mysql', '  ;  ')).toBeNull();
  });
});

describe('fetchExplainPlan', () => {
  it('MySQL：先取 JSON，成功就用它', async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<ExplainQueryResult>>()
      .mockResolvedValueOnce(ok([['{"query_block":{}}']]));
    const got = await fetchExplainPlan(run as never, 'c1', 'db', 'mysql', 'SELECT 1;');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('c1', 'EXPLAIN FORMAT=JSON SELECT 1', 'db');
    expect(got).toEqual({
      columns: ['EXPLAIN'],
      rows: [['{"query_block":{}}']],
      variant: 'structured',
    });
    expect(got.error).toBeUndefined();
  });

  it('MySQL：JSON 格式报错或没有返回行时退回传统 EXPLAIN，结果标记为 classic', async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<ExplainQueryResult>>()
      .mockResolvedValueOnce(fail('Unknown format type'))
      .mockResolvedValueOnce(ok([['1', 'SIMPLE', 'users']], ['id', 'select_type', 'table']));
    const got = await fetchExplainPlan(run as never, 'c1', 'db', 'mysql', 'SELECT * FROM users');
    expect(run.mock.calls.map((c) => c[1])).toEqual([
      'EXPLAIN FORMAT=JSON SELECT * FROM users',
      'EXPLAIN SELECT * FROM users',
    ]);
    expect(got.variant).toBe('classic');
    expect(got.columns).toEqual(['id', 'select_type', 'table']);

    // JSON 成功返回但一行都没有：也退回去
    run.mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([['1']], ['id']));
    const empty = await fetchExplainPlan(run as never, 'c1', 'db', 'mysql', 'SELECT 1');
    expect(empty.variant).toBe('classic');
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('PG：先取 EXPLAIN (FORMAT JSON)，失败退回文本计划', async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<ExplainQueryResult>>()
      .mockResolvedValueOnce(ok([['[{"Plan":{}}']], ['QUERY PLAN']));
    const got = await fetchExplainPlan(run as never, 'c1', 'db', 'postgresql', 'SELECT 1');
    expect(run).toHaveBeenCalledWith('c1', 'EXPLAIN (FORMAT JSON) SELECT 1', 'db');
    expect(got.variant).toBe('structured');
    expect(got.columns).toEqual(['QUERY PLAN']);

    run
      .mockResolvedValueOnce(fail('syntax error'))
      .mockResolvedValueOnce(
        ok([['Seq Scan on t  (cost=0.00..1.00 rows=1 width=4)']], ['QUERY PLAN'])
      );
    const fallback = await fetchExplainPlan(run as never, 'c1', 'db', 'kingbase', 'SELECT 1');
    expect(fallback.variant).toBe('classic');
    expect(fallback.columns).toEqual(['QUERY PLAN']);
  });

  it('没有结构化格式的库只发一次传统 EXPLAIN（按各自的方言）', async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<ExplainQueryResult>>()
      .mockResolvedValue(ok([['1', '0', '0', 'SCAN t']], ['id', 'parent', 'notused', 'detail']));
    const got = await fetchExplainPlan(run as never, 'c1', 'db', 'sqlite', 'SELECT * FROM t;');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('c1', 'EXPLAIN QUERY PLAN SELECT * FROM t', 'db');
    expect(got.variant).toBe('classic');
  });

  it('执行层返回空值：当作没有返回行，不抛异常', async () => {
    const run =
      vi.fn<
        (
          connectionId: string,
          sql: string,
          database?: string
        ) => Promise<ExplainQueryResult | undefined>
      >();
    run.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    const mysql = await fetchExplainPlan(run as never, 'c1', 'db', 'mysql', 'SELECT 1');
    expect(mysql).toEqual({ columns: [], rows: [], variant: 'classic' });

    run.mockResolvedValueOnce(undefined);
    const sqlite = await fetchExplainPlan(run as never, 'c1', 'db', 'sqlite', 'SELECT 1');
    expect(sqlite).toEqual({ columns: [], rows: [], variant: 'classic' });
  });

  it('两次都失败：以传统格式的报错为准', async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<ExplainQueryResult>>()
      .mockResolvedValueOnce(fail('format not supported'))
      .mockResolvedValueOnce(fail("Table 'db.t' doesn't exist"));
    const got = await fetchExplainPlan(run as never, 'c1', 'db', 'mysql', 'SELECT * FROM t');
    expect(got.error).toBe("Table 'db.t' doesn't exist");
    expect(got.rows).toEqual([]);
  });
});
