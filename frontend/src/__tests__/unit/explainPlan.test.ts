/**
 * 执行计划解析：五种 EXPLAIN 格式 + 瓶颈标签的阈值边界。
 * 表驱动：每种格式给若干样本，统一断言树骨架（outline）、关键数值、flags。
 */
import { describe, it, expect } from 'vitest';
import { parsePlan, walkPlan, findPlanNode } from '../../utils/explainPlan';
import type {
  ParsedPlan,
  PlanFlag,
  PlanFlagInfo,
  PlanNode,
  PlanNodeKind,
} from '../../utils/explainPlan';

// ───────── 小工具 ─────────

function flagsOf(node: PlanNode | undefined): PlanFlag[] {
  return node?.flags.map((item) => item.flag) ?? [];
}

function flagOf(node: PlanNode | undefined, flag: PlanFlag): PlanFlagInfo | undefined {
  return node?.flags.find((item) => item.flag === flag);
}

/** 树的骨架：「缩进 + kind title」，结构断言一行搞定（不走被测的 walkPlan） */
function outline(roots: PlanNode[]): string[] {
  const lines: string[] = [];
  const walk = (node: PlanNode, depth: number) => {
    lines.push(`${'  '.repeat(depth)}${node.kind} ${node.title}`);
    node.children.forEach((child) => walk(child, depth + 1));
  };
  roots.forEach((root) => walk(root, 0));
  return lines;
}

function at(node: PlanNode, ...path: number[]): PlanNode {
  let current: PlanNode | undefined = node;
  for (const index of path) current = current?.children[index];
  if (!current) throw new Error(`路径 ${path.join('/')} 不存在`);
  return current;
}

/** hotspots 摘要成「节点标题:flag:严重度」（不走被测的 findPlanNode） */
function hotspotKeys(plan: ParsedPlan): string[] {
  const titles = new Map<string, string>();
  const collect = (node: PlanNode) => {
    titles.set(node.id, node.title);
    node.children.forEach(collect);
  };
  plan.roots.forEach(collect);
  return plan.hotspots.map(
    (item) => `${titles.get(item.nodeId)}:${item.flag.flag}:${item.flag.severity}`
  );
}

function expectIdsUnique(roots: PlanNode[]): void {
  const ids: string[] = [];
  const collect = (node: PlanNode) => {
    ids.push(node.id);
    node.children.forEach(collect);
  };
  roots.forEach(collect);
  expect(new Set(ids).size).toBe(ids.length);
}

const EXPLAIN = ['EXPLAIN'];
const QUERY_PLAN = ['QUERY PLAN'];
const SQLITE_COLS = ['id', 'parent', 'notused', 'detail'];
const TAB_COLS = [
  'id',
  'select_type',
  'table',
  'partitions',
  'type',
  'possible_keys',
  'key',
  'key_len',
  'ref',
  'rows',
  'filtered',
  'Extra',
];

/** MySQL 传统表格的一行：不关心的列（partitions / key_len）留 NULL */
function tab(
  id: unknown,
  selectType: unknown,
  table: unknown,
  type: unknown,
  possibleKeys: unknown,
  key: unknown,
  ref: unknown,
  rows: unknown,
  filtered: unknown,
  extra: unknown
): unknown[] {
  return [
    id,
    selectType,
    table,
    'NULL',
    type,
    possibleKeys,
    key,
    'NULL',
    ref,
    rows,
    filtered,
    extra,
  ];
}

/** 文本 / JSON 计划：每个元素一行一个结果行 */
const asRows = (lines: string[]): unknown[][] => lines.map((line) => [line]);

// ───────── 1. MySQL JSON ─────────

describe('MySQL JSON（EXPLAIN FORMAT=JSON）', () => {
  it('单表全表扫描：块 → 表，字符串数字转成 number，没走索引给 no-index', () => {
    const single = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '100.00' },
        table: {
          table_name: 'orders',
          access_type: 'ALL',
          possible_keys: null,
          rows_examined_per_scan: 3,
          rows_produced_per_join: 3,
          filtered: '100.00',
          cost_info: {
            read_cost: '0.30',
            eval_cost: '0.30',
            prefix_cost: '0.60',
            data_read_per_join: '144',
          },
          used_columns: ['id', 'user_id', 'amount'],
          attached_condition: '(`db`.`orders`.`amount` > 10)',
        },
      },
    };
    // dbType 故意给错：判定以数据本身为准
    const plan = parsePlan(EXPLAIN, [[JSON.stringify(single)]], 'postgresql');

    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #1', '  table orders']);
    const block = plan.roots[0];
    expect(block.subtitle).toBe('SIMPLE');
    expect(block.costTotal).toBe(100);

    const orders = at(block, 0);
    expect(orders).toMatchObject({
      kind: 'table',
      title: 'orders',
      subtitle: 'ALL',
      accessType: 'ALL',
      rows: 3,
      costTotal: 0.6,
    });
    expect(orders.index).toBeUndefined();
    expect(orders.children).toEqual([]);
    // 前几项按固定顺序输出，其余（used_columns、cost_info 里的明细）保持 JSON 的键序
    expect(orders.details).toEqual([
      'rows_produced_per_join: 3',
      'filtered: 100.00%',
      'attached_condition: (`db`.`orders`.`amount` > 10)',
      'read_cost: 0.30',
      'eval_cost: 0.30',
      'data_read_per_join: 144',
      'used_columns: id, user_id, amount',
    ]);
    // 3 行的小表：只提示没走索引，不算全表扫描
    expect(orders.flags).toEqual([
      { flag: 'no-index', severity: 'warn', detail: 'access_type: ALL' },
    ]);

    expect(plan.summary).toEqual({
      totalCost: 100,
      estimatedRows: 3,
      hasActual: false,
    });
    expect(hotspotKeys(plan)).toEqual(['orders:no-index:warn']);
    expectIdsUnique(plan.roots);
  });

  it('两表 eq_ref：nested_loop 的顺序即嵌套顺序，high-cost 用 prefix_cost 的增量', () => {
    const join = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '2.00' },
        nested_loop: [
          {
            table: {
              table_name: 'orders',
              access_type: 'ALL',
              possible_keys: null,
              rows_examined_per_scan: 3,
              rows_produced_per_join: 3,
              filtered: '100.00',
              cost_info: { read_cost: '0.30', eval_cost: '0.30', prefix_cost: '0.60' },
              used_columns: ['id', 'user_id', 'amount'],
              attached_condition: '(`db`.`orders`.`amount` > 10)',
            },
          },
          {
            table: {
              table_name: 'users',
              access_type: 'eq_ref',
              possible_keys: ['PRIMARY'],
              key: 'PRIMARY',
              used_key_parts: ['id'],
              key_length: '4',
              ref: ['db.orders.user_id'],
              rows_examined_per_scan: 1,
              rows_produced_per_join: 1,
              filtered: '100.00',
              cost_info: { prefix_cost: '1.80' },
            },
          },
        ],
      },
    };
    const plan = parsePlan(EXPLAIN, [[JSON.stringify(join)]], 'mysql');

    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #1', '  table orders', '  table users']);

    const users = at(plan.roots[0], 1);
    expect(users).toMatchObject({
      kind: 'table',
      subtitle: 'eq_ref',
      accessType: 'eq_ref',
      index: 'PRIMARY',
      costTotal: 1.8,
      rows: 1,
    });
    expect(users.details).toEqual([
      'possible_keys: PRIMARY',
      'key: PRIMARY',
      'key_length: 4',
      'ref: db.orders.user_id',
      'rows_produced_per_join: 1',
      'filtered: 100.00%',
      'used_key_parts: id',
    ]);

    const orders = at(plan.roots[0], 0);
    // orders 自身 0.60 / 块代价 2.00 = 30%，不到 50%；users 的增量是 1.80 − 0.60 = 1.20，占 60%
    expect(flagsOf(orders)).toEqual(['no-index']);
    expect(flagOf(users, 'high-cost')).toEqual({
      flag: 'high-cost',
      severity: 'warn',
      detail: 'cost=1.2 of 2 (60%)',
    });

    // 最外层表是 users
    expect(plan.summary).toEqual({ totalCost: 2, estimatedRows: 1, hasActual: false });
    // 同为 warn：代价占比大的在前
    expect(hotspotKeys(plan)).toEqual(['users:high-cost:warn', 'orders:no-index:warn']);
  });

  it('ordering_operation 是套在外面的 Sort，use_filesort 进 details 和 flags；总代价取更外层的', () => {
    const sorted = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '25.20' },
        ordering_operation: {
          use_filesort: true,
          // 外层步骤里另有一个 query_cost：它嵌套得更深，总代价仍以 query_block 的为准
          cost_info: { query_cost: '30.00', sort_cost: '25.00' },
          nested_loop: [
            {
              table: {
                table_name: 't1',
                access_type: 'index',
                key: 'idx_b',
                possible_keys: ['idx_b'],
                key_length: '5',
                rows_examined_per_scan: 1000,
                rows_produced_per_join: 1000,
                filtered: '100.00',
                cost_info: { read_cost: '98', eval_cost: '220', prefix_cost: '0.20' },
              },
            },
          ],
        },
      },
    };
    const plan = parsePlan(EXPLAIN, [[JSON.stringify(sorted)]]);

    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #1', '  sort Sort', '    table t1']);
    expect(plan.roots[0].costTotal).toBe(25.2);

    const sort = at(plan.roots[0], 0);
    expect(sort.details).toEqual(['use_filesort: true', 'sort_cost: 25.00']);
    // 步骤节点自己的 query_cost 留在它身上；根（更靠外层的查询块）和 summary 用 25.2
    expect(sort.costTotal).toBe(30);
    expect(sort.flags).toEqual([
      { flag: 'filesort', severity: 'warn', detail: 'use_filesort: true' },
    ]);

    // access_type 是 index 且带 key：整条索引扫描，不算没走索引
    expect(flagsOf(at(sort, 0))).toEqual([]);
    expect(plan.summary).toEqual({ totalCost: 25.2, estimatedRows: 1000, hasActual: false });
    expect(hotspotKeys(plan)).toEqual(['Sort:filesort:warn']);
  });

  it('grouping_operation / duplicates_removal / sorted_order 各自的节点类型', () => {
    const table = {
      table_name: 't1',
      access_type: 'index',
      key: 'idx_b',
      rows_examined_per_scan: 10,
      rows_produced_per_join: 10,
      filtered: '100.00',
      cost_info: { prefix_cost: '1.00' },
    };
    const build = (wrapper: Record<string, unknown>) => ({
      query_block: { select_id: 1, cost_info: { query_cost: '1.00' }, ...wrapper },
    });
    const loop = { nested_loop: [{ table }] };

    const grouped = parsePlan(EXPLAIN, [
      [JSON.stringify(build({ grouping_operation: { using_temporary_table: true, ...loop } }))],
    ]);
    expect(outline(grouped.roots)).toEqual(['block #1', '  aggregate Group', '    table t1']);
    expect(flagsOf(at(grouped.roots[0], 0))).toEqual(['temporary']);

    const distinct = parsePlan(EXPLAIN, [[JSON.stringify(build({ duplicates_removal: loop }))]]);
    expect(outline(distinct.roots)).toEqual(['block #1', '  aggregate Distinct', '    table t1']);

    // MariaDB：sorted_order 和 nested_loop 并列在 query_block 里（扫描是排序的兄弟）
    const mariadb = parsePlan(EXPLAIN, [
      [
        JSON.stringify(
          build({
            sorted_order: { sort_key: ['a'] },
            ...loop,
          })
        ),
      ],
    ]);
    expect(mariadb.engine).toBe('mysql-json');
    expect(outline(mariadb.roots)).toEqual(['block #1', '  sort Sort', '    table t1']);
    expect(at(mariadb.roots[0], 0).details).toEqual(['sort_key: a']);
    expect(mariadb.summary).toEqual({ totalCost: 1, estimatedRows: 10, hasActual: false });

    // 外层步骤包着 query_block 的形状：排序节点是根
    const wrapped = parsePlan(EXPLAIN, [
      [
        JSON.stringify({
          ordering_operation: {
            using_filesort: true,
            cost_info: { query_cost: '25.20' },
            query_block: { select_id: 1, cost_info: { query_cost: '1.20' }, ...loop },
          },
        }),
      ],
    ]);
    expect(outline(wrapped.roots)).toEqual(['sort Sort', '  block #1', '    table t1']);
    expect(wrapped.roots[0].costTotal).toBe(25.2);
    expect(at(wrapped.roots[0], 0).costTotal).toBe(1.2);
    expect(wrapped.summary).toEqual({ totalCost: 25.2, estimatedRows: 10, hasActual: false });
  });

  it('派生表（materialized_from_subquery）：表节点下面挂 DERIVED 查询块，占位表不算 no-index', () => {
    const derived = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '2.40' },
        nested_loop: [
          {
            table: {
              table_name: '<derived2>',
              access_type: 'ALL',
              rows_examined_per_scan: 3,
              rows_produced_per_join: 3,
              filtered: '100.00',
              cost_info: { read_cost: '0.30', eval_cost: '0.30', prefix_cost: '0.60' },
              materialized_from_subquery: {
                query_block: {
                  select_id: 2,
                  cost_info: { query_cost: '1.80' },
                  table: {
                    table_name: 'items',
                    access_type: 'ALL',
                    rows_examined_per_scan: 1200,
                    rows_produced_per_join: 100,
                    filtered: '8.33',
                    cost_info: { read_cost: '0.35', eval_cost: '1.32', prefix_cost: '1.67' },
                    attached_condition: '(`db`.`items`.`qty` > 3)',
                  },
                },
              },
            },
          },
          {
            table: {
              table_name: 'users',
              access_type: 'eq_ref',
              possible_keys: ['PRIMARY'],
              key: 'PRIMARY',
              key_length: '4',
              ref: ['db.<derived2>.user_id'],
              rows_examined_per_scan: 1,
              rows_produced_per_join: 1,
              filtered: '100.00',
              cost_info: { prefix_cost: '2.40' },
            },
          },
        ],
      },
    };
    const plan = parsePlan(EXPLAIN, [[JSON.stringify(derived)]]);

    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  table <derived2>',
      '    block #2',
      '      table items',
      '  table users',
    ]);
    const placeholder = at(plan.roots[0], 0);
    expect(placeholder.subtitle).toBe('DERIVED');
    // <derived2> 的 access_type 是 ALL，但派生表上没有索引，不算没走索引
    expect(flagsOf(placeholder)).toEqual([]);

    const inner = at(placeholder, 0);
    expect(inner.subtitle).toBe('DERIVED');
    expect(inner.costTotal).toBe(1.8);

    // items：全表扫描（行数 ≥ 1000，代价占整条语句 70% → bad）+ 自身代价占所在查询块 93% → bad
    //       + 扫描 1200 只产出 100。节点上的 flags 是 bad 在前、同 severity 按声明顺序
    const items = at(inner, 0);
    expect(items.flags.map((item) => [item.flag, item.severity, item.detail])).toEqual([
      ['full-scan', 'bad', 'rows=1200 cost=70%'],
      ['high-cost', 'bad', 'cost=1.67 of 1.8 (93%)'],
      ['no-index', 'warn', 'access_type: ALL'],
      ['row-amplification', 'warn', 'scanned=1200 kept=100 (12x)'],
    ]);
    expect(flagOf(at(plan.roots[0], 1), 'high-cost')).toEqual({
      flag: 'high-cost',
      severity: 'warn',
      detail: 'cost=1.8 of 2.4 (75%)',
    });

    expect(plan.summary).toEqual({ totalCost: 2.4, estimatedRows: 1, hasActual: false });
    // bad 在前（同严重度按节点代价占整条语句的比例降序），没有 flags 的节点不出现。
    // users 自身代价占块 75%，是 warn；同 severity 里它占整条语句 100%，排在最前
    expect(hotspotKeys(plan)).toEqual([
      'items:full-scan:bad',
      'items:high-cost:bad',
      'users:high-cost:warn',
      'items:no-index:warn',
      'items:row-amplification:warn',
    ]);
  });

  it('select_list 里的子查询挂在表节点下：相关 / 可缓存 / 不可缓存', () => {
    const subqueryBlock = {
      select_id: 2,
      cost_info: { query_cost: '1.20' },
      table: {
        table_name: 't2',
        access_type: 'eq_ref',
        possible_keys: ['PRIMARY'],
        key: 'PRIMARY',
        key_length: '4',
        ref: ['db.t1.id'],
        rows_examined_per_scan: 1,
        rows_produced_per_join: 1,
        filtered: '100.00',
        cost_info: { prefix_cost: '1.20' },
      },
    };
    const build = (queryBlock: unknown, ...flags: unknown[]) =>
      parsePlan(EXPLAIN, [
        [
          JSON.stringify({
            query_block: {
              select_id: 1,
              cost_info: { query_cost: '2.40' },
              select_list: [
                { subquery: { query_block: queryBlock, ...Object.assign({}, ...flags) } },
              ],
              table: {
                table_name: 't1',
                access_type: 'index',
                key: 'idx_a',
                possible_keys: ['idx_a'],
                key_length: '4',
                rows_examined_per_scan: 1,
                rows_produced_per_join: 1,
                filtered: '100.00',
                cost_info: { prefix_cost: '1.20' },
              },
            },
          }),
        ],
      ]);

    const dependent = build(subqueryBlock, { dependent: true, cacheable: false });
    expect(outline(dependent.roots)).toEqual([
      'block #1',
      '  table t1',
      '    block #2',
      '      table t2',
    ]);
    // 顶层块里有子查询 → PRIMARY
    expect(dependent.roots[0].subtitle).toBe('PRIMARY');
    expect(at(dependent.roots[0], 0, 0).subtitle).toBe('DEPENDENT SUBQUERY');
    expect(at(dependent.roots[0], 0, 0).costTotal).toBe(1.2);
    expect(dependent.summary).toEqual({ totalCost: 2.4, estimatedRows: 1, hasActual: false });

    expect(at(build(subqueryBlock, { cacheable: true }).roots[0], 0, 0).subtitle).toBe('SUBQUERY');
    expect(at(build(subqueryBlock).roots[0], 0, 0).subtitle).toBe('SUBQUERY');
    expect(at(build(subqueryBlock, { cacheable: false }).roots[0], 0, 0).subtitle).toBe(
      'UNCACHEABLE SUBQUERY'
    );
  });

  it('UNION：union_result 是 materialize 节点，各分支查询块是它的子节点', () => {
    const branch = (id: number, name: string) => ({
      query_block: {
        select_id: id,
        cost_info: { query_cost: '1.80' },
        table: {
          table_name: name,
          access_type: 'ALL',
          rows_examined_per_scan: 3,
          rows_produced_per_join: 3,
          filtered: '100.00',
          cost_info: { prefix_cost: '1.80' },
        },
      },
    });
    const union = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '3.60' },
        union_result: {
          use_temp_table: true,
          table_name: '<union1,2>',
          access_type: 'ALL',
          query_specifications: [branch(1, 't1'), branch(2, 't2')],
        },
      },
    };
    const plan = parsePlan(EXPLAIN, [[JSON.stringify(union)]]);

    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  materialize <union1,2>',
      '    block #1',
      '      table t1',
      '    block #2',
      '      table t2',
    ]);
    // 标题会重复，id 必须各不相同
    expectIdsUnique(plan.roots);

    const result = at(plan.roots[0], 0);
    expect(result.subtitle).toBe('UNION RESULT');
    expect(result.accessType).toBe('ALL');
    expect(result.details).toEqual(['use_temp_table: true']);
    expect(result.flags).toEqual([
      { flag: 'temporary', severity: 'warn', detail: 'use_temp_table: true' },
    ]);
    expect(at(result, 0).subtitle).toBe('UNION');
    expect(at(result, 1).subtitle).toBe('UNION');
    expect(plan.summary).toEqual({ totalCost: 3.6, hasActual: false });
  });

  it('数字是字符串、字段缺失或类型不对：能认的照常解析，不崩', () => {
    const odd = {
      query_block: {
        select_id: 'x',
        cost_info: { query_cost: 5 },
        nested_loop: [
          {
            table: {
              table_name: 'a',
              access_type: 'ALL',
              possible_keys: 'PRIMARY',
              key: 7,
              key_length: 4,
              ref: 'db.a.id',
              rows_examined_per_scan: 'abc',
              rows_produced_per_join: null,
              filtered: 100,
              cost_info: null,
              attached_condition: {},
            },
          },
          'garbage',
          { table: 'not an object' },
          {
            table: {
              table_name: 42,
              access_type: 'ref',
              key: 'idx',
              rows_examined_per_scan: '12',
              cost_info: { prefix_cost: '3.5' },
            },
          },
        ],
        select_list: 'oops',
        union_result: [],
        ordering_operation: 'str',
      },
    };
    // 单元格已经是解开的对象也一样
    const plan = parsePlan(EXPLAIN, [[odd]]);

    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #?', '  table a', '  table 42']);
    const block = plan.roots[0];
    expect(block.costTotal).toBe(5);
    expect(block.subtitle).toBe('SIMPLE');

    const a = at(block, 0);
    expect(a.rows).toBeUndefined();
    expect(a.costTotal).toBeUndefined();
    expect(a.index).toBe('7');
    expect(a.details).toEqual([
      'possible_keys: PRIMARY',
      'key: 7',
      'key_length: 4',
      'ref: db.a.id',
      'filtered: 100%',
    ]);

    const b = at(block, 1);
    expect(b).toMatchObject({
      subtitle: 'ref',
      accessType: 'ref',
      index: 'idx',
      rows: 12,
      costTotal: 3.5,
    });
    expect(plan.summary).toEqual({ totalCost: 5, hasActual: false });
  });

  it('多语句：每个结果行各是一份 JSON', () => {
    const block = (id: number, name: string, cost: string, produced: number) => ({
      query_block: {
        select_id: id,
        cost_info: { query_cost: cost },
        table: {
          table_name: name,
          access_type: 'ALL',
          rows_examined_per_scan: produced,
          rows_produced_per_join: produced,
        },
      },
    });
    const plan = parsePlan(EXPLAIN, [
      [JSON.stringify(block(1, 't1', '10.00', 5))],
      [JSON.stringify(block(1, 't2', '20.00', 7))],
    ]);
    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #1', '  table t1', 'block #1', '  table t2']);
    expect(plan.summary).toEqual({ totalCost: 30, estimatedRows: 12, hasActual: false });
  });

  it('查询块上的 message（Impossible WHERE 等）进块的 details', () => {
    const plan = parsePlan(EXPLAIN, [
      [JSON.stringify({ query_block: { select_id: 1, message: 'Impossible WHERE' } })],
    ]);
    expect(plan.engine).toBe('mysql-json');
    expect(outline(plan.roots)).toEqual(['block #1']);
    expect(plan.roots[0].details).toEqual(['message: Impossible WHERE']);
    expect(plan.roots[0].costTotal).toBeUndefined();
  });
});

// ───────── 2. MySQL 传统表格 ─────────

describe('MySQL 传统表格（EXPLAIN）', () => {
  it('单块多表：同一 id 的行是一个块，值是数字或字符串都行', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'SIMPLE', 'orders', 'ALL', 'NULL', 'NULL', 'NULL', 120000, '10.00', 'Using where'),
        tab(
          '1',
          'SIMPLE',
          'users',
          'eq_ref',
          'PRIMARY',
          'PRIMARY',
          'db.orders.user_id',
          '1',
          '100.00',
          'NULL'
        ),
      ],
      'mysql'
    );

    expect(plan.engine).toBe('mysql-tabular');
    expect(outline(plan.roots)).toEqual(['block #1', '  table orders', '  table users']);
    expect(plan.roots[0].subtitle).toBe('SIMPLE');

    const orders = at(plan.roots[0], 0);
    expect(orders).toMatchObject({ subtitle: 'ALL', accessType: 'ALL', rows: 120000 });
    expect(orders.index).toBeUndefined();
    // possible_keys / key_len / ref 是 NULL：不输出
    expect(orders.details).toEqual(['filtered: 10.00%', 'Extra: Using where']);
    // ALL + 没 key → no-index；行数 ≥ 10000 → full-scan bad；filtered 10% + 大 rows → row-amplification
    expect(orders.flags.map((item) => [item.flag, item.severity, item.detail])).toEqual([
      ['full-scan', 'bad', 'rows=120000'],
      ['row-amplification', 'bad', 'rows=120000 filtered=10% (10x)'],
      ['no-index', 'warn', 'access_type: ALL'],
    ]);

    const users = at(plan.roots[0], 1);
    expect(users).toMatchObject({ accessType: 'eq_ref', index: 'PRIMARY', rows: 1 });
    expect(users.details).toEqual([
      'possible_keys: PRIMARY',
      'ref: db.orders.user_id',
      'filtered: 100.00%',
    ]);
    expect(users.flags).toEqual([]);

    // 表格版没有代价：summary 只有 hasActual，hotspots 里没有代价的按出现顺序
    expect(plan.summary).toEqual({ hasActual: false });
    expect(hotspotKeys(plan)).toEqual([
      'orders:full-scan:bad',
      'orders:row-amplification:bad',
      'orders:no-index:warn',
    ]);
  });

  it('DERIVED 嵌套：id 递增再回落', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', '<derived2>', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(2, 'DERIVED', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 100, '100.00', 'NULL'),
        tab(1, 'PRIMARY', 't3', 'ref', 'idx_b', 'idx_b', 'db.t3.b', 10, '100.00', 'NULL'),
      ],
      'mysql'
    );

    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  table <derived2>',
      '    block #2',
      '      table t1',
      '  table t3',
    ]);
    const derived = at(plan.roots[0], 0);
    expect(derived.subtitle).toBe('DERIVED');
    expect(flagsOf(derived)).toEqual([]);
    expect(at(derived, 0).subtitle).toBe('DERIVED');
    expect(at(plan.roots[0], 1).title).toBe('t3');
  });

  it('id 回落：中间隔着子查询的行回到栈里同 id 的块', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'Using where'),
        tab(2, 'SUBQUERY', 't2', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
        tab(1, 'PRIMARY', 't3', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
      ],
      'mysql'
    );
    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  table t1',
      '    block #2',
      '      table t2',
      '  table t3',
    ]);
    expect(at(plan.roots[0], 0, 0).subtitle).toBe('SUBQUERY');
  });

  it('<subqueryN> 占位行：物化子查询挂到引用它的那一行，而不是上一行', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'SIMPLE', '<subquery2>', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
        tab(1, 'SIMPLE', 't3', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
        tab(1, 'SIMPLE', '<subquery3>', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
        tab(2, 'MATERIALIZED', 't2', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
        tab(3, 'MATERIALIZED', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
      ],
      'mysql'
    );
    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  table <subquery2>',
      '    block #2',
      '      table t2',
      '  table t3',
      '  table <subquery3>',
      '    block #3',
      '      table t1',
    ]);
  });

  it('UNION + UNION RESULT：结果节点挂在 id 最小的分支原来的位置，各分支是它的子节点', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(2, 'UNION', 't2', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(
          null,
          'UNION RESULT',
          '<union1,2>',
          'ALL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'Using temporary'
        ),
      ],
      'mysql'
    );

    expect(plan.engine).toBe('mysql-tabular');
    expect(outline(plan.roots)).toEqual([
      'materialize <union1,2>',
      '  block #1',
      '    table t1',
      '  block #2',
      '    table t2',
    ]);
    const result = plan.roots[0];
    expect(result.subtitle).toBe('UNION RESULT');
    expect(result.details).toEqual(['Extra: Using temporary']);
    expect(result.flags).toEqual([
      { flag: 'temporary', severity: 'warn', detail: 'Extra: Using temporary' },
    ]);
    // 分支 2 不是分支 1 的表 t1 的子节点
    expect(at(result, 0, 0).children).toEqual([]);
    expect(at(result, 0).subtitle).toBe('PRIMARY');
    expect(at(result, 1).subtitle).toBe('UNION');

    // 有的客户端会给 UNION RESULT 行补上 id：按 select_type 照样认出来
    const withId = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(2, 'UNION', 't2', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(
          1,
          'UNION RESULT',
          '<union1,2>',
          'ALL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'Using temporary'
        ),
      ],
      'mysql'
    );
    expect(outline(withId.roots)).toEqual([
      'materialize <union1,2>',
      '  block #1',
      '    table t1',
      '  block #2',
      '    table t2',
    ]);
  });

  it('嵌在派生表里的 UNION，之后外层查询继续', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', '<derived2>', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(
          2,
          'DERIVED',
          '<union3,4>',
          'ALL',
          'NULL',
          'NULL',
          'NULL',
          3,
          '100.00',
          'Using temporary'
        ),
        tab(3, 'UNION', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(4, 'UNION', 't2', 'ALL', 'NULL', 'NULL', 'NULL', 3, '100.00', 'NULL'),
        tab(
          null,
          'UNION RESULT',
          '<union3,4>',
          'ALL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'Using temporary'
        ),
        tab(1, 'PRIMARY', 't5', 'ref', 'idx_b', 'idx_b', 'db.t5.b', 10, '100.00', 'NULL'),
      ],
      'mysql'
    );
    expect(outline(plan.roots)).toEqual([
      'block #1',
      '  table <derived2>',
      '    block #2',
      '      table <union3,4>',
      '        materialize <union3,4>',
      '          block #3',
      '            table t1',
      '          block #4',
      '            table t2',
      '  table t5',
    ]);
    expectIdsUnique(plan.roots);
  });

  it('table 为 NULL（No tables used）的行跳过', () => {
    expect(
      parsePlan(TAB_COLS, [
        tab(1, 'SIMPLE', null, null, null, null, null, null, null, 'No tables used'),
      ])
    ).toMatchObject({ engine: 'mysql-tabular', roots: [] });
    // 驱动也可能把 NULL 给成字面量 "NULL"
    expect(
      parsePlan(TAB_COLS, [
        tab(1, 'SIMPLE', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'No tables used'),
      ])
    ).toMatchObject({ engine: 'mysql-tabular', roots: [] });
    // 跳过的行不算「上一行」
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(1, 'PRIMARY', null, null, null, null, null, null, null, 'No tables used'),
        tab(2, 'SUBQUERY', 't1', 'ALL', 'NULL', 'NULL', 'NULL', 10, '100.00', 'NULL'),
      ],
      'mysql'
    );
    expect(outline(plan.roots)).toEqual(['block #2', '  table t1']);
    expect(plan.roots[0].subtitle).toBe('SUBQUERY');
  });

  it('type=ALL 且 possible_keys 非空：有索引可用却没用上，detail 写出候选索引', () => {
    const plan = parsePlan(
      TAB_COLS,
      [tab(1, 'SIMPLE', 't', 'ALL', 'idx_a,idx_b', 'NULL', 'NULL', 50, '100.00', 'NULL')],
      'mysql'
    );
    const node = at(plan.roots[0], 0);
    expect(node.flags).toEqual([
      { flag: 'no-index', severity: 'warn', detail: 'possible_keys: idx_a,idx_b' },
    ]);
    // 行数不够：没有 full-scan
    expect(node.details).toEqual(['possible_keys: idx_a,idx_b', 'filtered: 100.00%']);
  });

  it('Extra 里的 Using filesort / Using temporary', () => {
    const plan = parsePlan(
      TAB_COLS,
      [
        tab(
          1,
          'SIMPLE',
          't',
          'range',
          'idx_a',
          'idx_a',
          'NULL',
          10,
          '100.00',
          'Using index condition; Using temporary; Using filesort'
        ),
      ],
      'mysql'
    );
    expect(flagsOf(at(plan.roots[0], 0))).toEqual(['filesort', 'temporary']);
    expect(at(plan.roots[0], 0).details).toContain(
      'Extra: Using index condition; Using temporary; Using filesort'
    );
  });

  it('行比列多 / 列名大小写不同 / 列序不同', () => {
    const plan = parsePlan(
      ['TABLE', 'select_type', 'type', 'ID', 'Extra'],
      [
        ['t1', 'SIMPLE', 'ALL', 1, 'extra junk', 'ignored'],
        ['t2', 'SIMPLE', 'ref', 1],
      ],
      'mariadb'
    );
    expect(plan.engine).toBe('mysql-tabular');
    expect(outline(plan.roots)).toEqual(['block #1', '  table t1', '  table t2']);
    expect(at(plan.roots[0], 0).details).toEqual(['Extra: extra junk']);
  });
});

// ───────── 3. PostgreSQL JSON ─────────

describe('PostgreSQL JSON（EXPLAIN (FORMAT JSON)）', () => {
  it('简单 Seq Scan：根节点 kind 为 root，数值和 summary', () => {
    const doc = [
      {
        Plan: {
          'Node Type': 'Seq Scan',
          'Startup Cost': 0,
          'Total Cost': 16,
          'Plan Rows': 400,
          'Plan Width': 12,
          'Relation Name': 'invoice_stores',
          Alias: 's',
        },
        'Planning Time': 0.061,
        'Execution Time': 0.04,
      },
    ];
    const plan = parsePlan(QUERY_PLAN, [[JSON.stringify(doc, null, 2)]], 'postgresql');

    expect(plan.engine).toBe('pg-json');
    expect(outline(plan.roots)).toEqual(['root Seq Scan']);
    expect(plan.roots[0]).toEqual({
      id: 'n1',
      kind: 'root',
      title: 'Seq Scan',
      subtitle: 'invoice_stores s',
      costStart: 0,
      costTotal: 16,
      rows: 400,
      details: ['Plan Width: 12'],
      flags: [],
      children: [],
    });
    expect(plan.summary).toEqual({
      totalCost: 16,
      estimatedRows: 400,
      planningTimeMs: 0.061,
      actualTimeMs: 0.04,
      hasActual: false,
    });
    expect(plan.hotspots).toEqual([]);

    // 多行文本拼起来是同一个 JSON
    const split = parsePlan(
      QUERY_PLAN,
      JSON.stringify(doc, null, 2)
        .split('\n')
        .map((line) => [line])
    );
    expect(split.engine).toBe('pg-json');
    expect(outline(split.roots)).toEqual(['root Seq Scan']);
    expect(split.summary).toEqual(plan.summary);
  });

  it('副标题：别名同关系名只写关系名；没有关系名用 using 索引名；都没有用 Join Type', () => {
    const node = (fields: Record<string, unknown>) => ({ Plan: { 'Node Type': 'X', ...fields } });
    const subtitleOf = (fields: Record<string, unknown>) =>
      parsePlan(QUERY_PLAN, [[JSON.stringify(node(fields))]]).roots[0].subtitle;

    expect(subtitleOf({ 'Relation Name': 'users', Alias: 'users' })).toBe('users');
    expect(subtitleOf({ 'Relation Name': 'users' })).toBe('users');
    expect(subtitleOf({ 'Index Name': 'idx_x' })).toBe('using idx_x');
    expect(subtitleOf({ 'Join Type': 'Left' })).toBe('Left');
    expect(subtitleOf({})).toBeUndefined();

    // 关系名和索引名都有：留关系名，索引名在 index 字段
    const scan = parsePlan(QUERY_PLAN, [
      [
        JSON.stringify(
          node({
            'Node Type': 'Index Scan',
            'Index Name': 'invoices_pkey',
            'Relation Name': 'invoices',
            Alias: 'i',
          })
        ),
      ],
    ]).roots[0];
    expect(scan.subtitle).toBe('invoices i');
    expect(scan.index).toBe('invoices_pkey');
  });

  it('Node Type → kind', () => {
    const cases: Array<[string, PlanNodeKind]> = [
      ['Seq Scan', 'table'],
      ['Parallel Seq Scan', 'table'],
      ['Index Scan', 'table'],
      ['Index Only Scan', 'table'],
      ['Bitmap Heap Scan', 'table'],
      ['Bitmap Index Scan', 'table'],
      ['Tid Scan', 'table'],
      ['Nested Loop', 'join'],
      ['Nested Loop Left Join', 'join'],
      ['Hash Join', 'join'],
      ['Merge Join', 'join'],
      ['Sort', 'sort'],
      ['Incremental Sort', 'sort'],
      ['Aggregate', 'aggregate'],
      ['HashAggregate', 'aggregate'],
      ['GroupAggregate', 'aggregate'],
      ['WindowAgg', 'aggregate'],
      ['Unique', 'aggregate'],
      ['SetOp Except', 'aggregate'],
      ['Materialize', 'materialize'],
      ['Subquery Scan', 'materialize'],
      ['CTE Scan', 'materialize'],
      ['WorkTable Scan', 'materialize'],
      ['Function Scan', 'materialize'],
      ['Values Scan', 'materialize'],
      ['Result', 'materialize'],
      ['Limit', 'limit'],
      ['Gather', 'other'],
      ['Gather Merge', 'other'],
      ['Hash', 'other'],
      ['Append', 'other'],
      ['Memoize', 'other'],
    ];
    const doc = [
      {
        Plan: {
          'Node Type': 'Gather',
          Plans: cases.map(([nodeType]) => ({ 'Node Type': nodeType })),
        },
      },
    ];
    const plan = parsePlan(QUERY_PLAN, [[JSON.stringify(doc)]]);
    expect(plan.engine).toBe('pg-json');
    expect(plan.roots[0].kind).toBe('root');
    expect(plan.roots[0].children.map((node) => [node.title, node.kind])).toEqual(cases);
  });

  it('EXPLAIN ANALYZE 多层计划：actual 值、属性展平、行放大、Hash Batches 落盘', () => {
    const doc = [
      {
        Plan: {
          'Node Type': 'Hash Join',
          'Startup Cost': 1.5,
          'Total Cost': 923,
          'Plan Rows': 6,
          'Plan Width': 40,
          'Actual Startup Time': 0.05,
          'Actual Total Time': 12.34,
          'Actual Rows': 6,
          'Actual Loops': 1,
          'Hash Cond': '(o.user_id = u.id)',
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Parent Relationship': 'Outer',
              'Startup Cost': 0,
              'Total Cost': 13.5,
              'Plan Rows': 350,
              'Plan Width': 20,
              'Actual Startup Time': 0.01,
              'Actual Total Time': 0.4,
              'Actual Rows': 60,
              'Actual Loops': 1,
              'Relation Name': 'orders',
              Alias: 'o',
              Filter: '(status = 2)',
              'Rows Removed by Filter': 940,
              'Shared Hit Blocks': 2,
            },
            {
              'Node Type': 'Hash',
              'Parent Relationship': 'Inner',
              'Startup Cost': 900,
              'Total Cost': 900,
              'Plan Rows': 5000,
              'Plan Width': 20,
              'Actual Startup Time': 11.8,
              'Actual Total Time': 11.9,
              'Actual Rows': 5000,
              'Actual Loops': 1,
              Output: ['u.id', 'u.name'],
              Hash: {
                'Hash Buckets': 8192,
                'Original Hash Buckets': 8192,
                'Hash Batches': 4,
                'Original Hash Batches': 4,
                'Peak Memory Usage': 431,
              },
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Parent Relationship': 'Outer',
                  'Startup Cost': 0,
                  'Total Cost': 880,
                  'Plan Rows': 5000,
                  'Plan Width': 20,
                  'Actual Startup Time': 0.01,
                  'Actual Total Time': 3.2,
                  'Actual Rows': 5000,
                  'Actual Loops': 1,
                  'Relation Name': 'users',
                  Alias: 'u',
                },
              ],
            },
          ],
        },
        'Planning Time': 0.3,
        'Execution Time': 12.5,
      },
    ];
    const plan = parsePlan(QUERY_PLAN, [[JSON.stringify(doc)]], 'postgresql');

    expect(plan.engine).toBe('pg-json');
    expect(outline(plan.roots)).toEqual([
      'root Hash Join',
      '  table Seq Scan',
      '  other Hash',
      '    table Seq Scan',
    ]);

    const root = plan.roots[0];
    expect(root).toMatchObject({
      kind: 'root',
      title: 'Hash Join',
      costStart: 1.5,
      costTotal: 923,
      rows: 6,
      actualRows: 6,
      loops: 1,
      actualTimeTotal: 12.34,
    });
    expect(root.subtitle).toBeUndefined();
    // 已消费的字段不再重复
    expect(root.details).toEqual(['Plan Width: 40', 'Hash Cond: (o.user_id = u.id)']);

    const orders = at(root, 0);
    expect(orders).toMatchObject({
      kind: 'table',
      subtitle: 'orders o',
      actualTimeTotal: 0.4,
      actualRows: 60,
    });
    expect(orders.details).toEqual([
      'Parent Relationship: Outer',
      'Plan Width: 20',
      'Filter: (status = 2)',
      'Rows Removed by Filter: 940',
      'Shared Hit Blocks: 2',
    ]);
    // (60 + 940) × 1 = 1000 行扫描，只留下 60：16.67 倍
    expect(orders.flags).toEqual([
      {
        flag: 'row-amplification',
        severity: 'warn',
        detail: 'scanned=1000 kept=60 (16.67x)',
      },
    ]);

    const hash = at(root, 1);
    expect(hash.details).toEqual([
      'Parent Relationship: Inner',
      'Plan Width: 20',
      'Output: u.id, u.name',
      'Hash Buckets: 8192',
      'Original Hash Buckets: 8192',
      'Hash Batches: 4',
      'Original Hash Batches: 4',
      'Peak Memory Usage: 431',
    ]);
    // Batches > 1：哈希表落盘
    expect(hash.flags).toEqual([{ flag: 'spill', severity: 'bad', detail: 'Hash Batches: 4' }]);

    const users = at(hash, 0);
    expect(users.flags.map((item) => [item.flag, item.severity, item.detail])).toEqual([
      ['full-scan', 'bad', 'rows=5000 cost=95%'],
      ['high-cost', 'bad', 'cost=880 of 923 (95%)'],
      ['no-index', 'warn', 'rows=5000'],
    ]);

    expect(plan.summary).toEqual({
      totalCost: 923,
      estimatedRows: 6,
      planningTimeMs: 0.3,
      actualTimeMs: 12.5,
      hasActual: true,
    });
    // 12ms 的语句不标慢节点
    expect(plan.roots.flatMap((node) => flagsOf(node))).not.toContain('slow-actual');
    expect(hotspotKeys(plan)).toEqual([
      'Hash:spill:bad',
      'Seq Scan:full-scan:bad',
      'Seq Scan:high-cost:bad',
      'Seq Scan:no-index:warn',
      'Seq Scan:row-amplification:warn',
    ]);
  });

  it('Sort Method: external merge → spill + 大排序 filesort；慢节点只标最深的', () => {
    const doc = [
      {
        Plan: {
          'Node Type': 'Sort',
          'Startup Cost': 19004.5,
          'Total Cost': 22005.33,
          'Plan Rows': 120000,
          'Plan Width': 12,
          'Actual Startup Time': 90.1,
          'Actual Total Time': 190.2,
          'Actual Rows': 120000,
          'Actual Loops': 1,
          'Sort Key': ['a', 'b'],
          'Sort Method': 'external merge',
          'Sort Space Used': 20480,
          'Sort Space Type': 'Disk',
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Startup Cost': 0,
              'Total Cost': 2500,
              'Plan Rows': 120000,
              'Plan Width': 12,
              'Actual Startup Time': 0.01,
              'Actual Total Time': 150,
              'Actual Rows': 120000,
              'Actual Loops': 1,
              'Relation Name': 'events',
              Alias: 'e',
            },
          ],
        },
        'Planning Time': 0.2,
        'Execution Time': 190.5,
      },
    ];
    const plan = parsePlan(QUERY_PLAN, [[JSON.stringify(doc)]]);
    const sort = plan.roots[0];
    // 属性行保持 Plan 对象里的键序
    expect(sort.details).toEqual([
      'Plan Width: 12',
      'Sort Key: a, b',
      'Sort Method: external merge',
      'Sort Space Used: 20480',
      'Sort Space Type: Disk',
    ]);
    expect(sort.flags.map((item) => [item.flag, item.severity])).toEqual([
      ['spill', 'bad'],
      ['filesort', 'warn'],
    ]);
    expect(flagOf(sort, 'spill')?.detail).toBe('Sort Method: external merge');

    const scan = at(sort, 0);
    expect(scan.flags.map((item) => [item.flag, item.severity, item.detail])).toEqual([
      ['full-scan', 'bad', 'rows=120000 cost=11%'],
      ['slow-actual', 'bad', 'actual=150ms of 190.2ms (79%)'],
      ['no-index', 'warn', 'rows=120000'],
    ]);
    // 根节点自己也够慢，但子节点里有更深的慢节点：不标根
    expect(flagsOf(sort)).not.toContain('slow-actual');
  });

  it('多条语句：数组两个元素 → 两棵树，summary 取和', () => {
    const doc = [
      {
        Plan: {
          'Node Type': 'Seq Scan',
          'Startup Cost': 0,
          'Total Cost': 16,
          'Plan Rows': 400,
          'Relation Name': 'a',
        },
        'Planning Time': 0.05,
        'Execution Time': 0.1,
      },
      {
        Plan: {
          'Node Type': 'Limit',
          'Startup Cost': 0.29,
          'Total Cost': 8,
          'Plan Rows': 5,
          Plans: [
            {
              'Node Type': 'Index Scan',
              'Index Name': 't_pkey',
              'Startup Cost': 0.29,
              'Total Cost': 8,
              'Plan Rows': 5,
              'Relation Name': 't',
            },
          ],
        },
        'Planning Time': 0.07,
        'Execution Time': 0.03,
      },
    ];
    const plan = parsePlan(QUERY_PLAN, [[JSON.stringify(doc)]]);
    expect(plan.engine).toBe('pg-json');
    expect(outline(plan.roots)).toEqual(['root Seq Scan', 'root Limit', '  table Index Scan']);
    expect(plan.roots[1].children[0]).toMatchObject({ subtitle: 't', index: 't_pkey' });
    expect(plan.summary).toEqual({
      totalCost: 24,
      estimatedRows: 405,
      planningTimeMs: expect.closeTo(0.12, 8),
      actualTimeMs: expect.closeTo(0.13, 8),
      hasActual: false,
    });
    expectIdsUnique(plan.roots);
  });
});

// ───────── 4. PostgreSQL 文本 ─────────

describe('PostgreSQL 文本（EXPLAIN / EXPLAIN ANALYZE）', () => {
  const SAMPLE = [
    'Limit  (cost=0.29..8.33 rows=5 width=40) (actual time=0.030..0.031 rows=5 loops=1)',
    '  ->  Nested Loop Left Join  (cost=0.29..8.31 rows=5 width=44) (actual time=0.028..0.029 rows=5 loops=1)',
    '        Join Filter: (i.id = s.invoice_id)',
    '        Rows Removed by Join Filter: 0',
    '        ->  Index Scan using invoices_pkey on invoices i  (cost=0.29..8.30 rows=1 width=44) (actual time=0.017..0.018 rows=1 loops=5)',
    '              Index Cond: (id = 2)',
    "              Filter: ((status)::text = 'paid'::text)",
    '              Rows Removed by Filter: 0',
    '        ->  Seq Scan on invoice_stores s  (cost=0.00..16.00 rows=400 width=12) (actual time=0.002..0.002 rows=0 loops=5)',
    'Planning Time: 0.123 ms',
    'Execution Time: 0.045 ms',
  ];

  it('多层缩进：层级、数值、属性行、summary', () => {
    const plan = parsePlan(QUERY_PLAN, asRows(SAMPLE), 'postgresql');

    expect(plan.engine).toBe('pg-text');
    expect(outline(plan.roots)).toEqual([
      'root Limit',
      '  join Nested Loop Left Join',
      '    table Index Scan',
      '    table Seq Scan',
    ]);

    const root = plan.roots[0];
    expect(root).toMatchObject({
      costStart: 0.29,
      costTotal: 8.33,
      rows: 5,
      actualTimeTotal: 0.031,
      actualRows: 5,
      loops: 1,
    });
    expect(root.details).toEqual(['Plan Width: 40']);

    const join = at(root, 0);
    expect(join.subtitle).toBeUndefined();
    expect(join.costTotal).toBe(8.31);
    expect(join.details).toEqual([
      'Plan Width: 44',
      'Join Filter: (i.id = s.invoice_id)',
      'Rows Removed by Join Filter: 0',
    ]);

    const indexScan = at(join, 0);
    expect(indexScan).toMatchObject({
      kind: 'table',
      title: 'Index Scan',
      subtitle: 'invoices i',
      index: 'invoices_pkey',
      costStart: 0.29,
      costTotal: 8.3,
      rows: 1,
      actualTimeTotal: 0.018,
      actualRows: 1,
      loops: 5,
    });
    expect(indexScan.details).toEqual([
      'Plan Width: 44',
      'Index Cond: (id = 2)',
      "Filter: ((status)::text = 'paid'::text)",
      'Rows Removed by Filter: 0',
    ]);

    const seqScan = at(join, 1);
    expect(seqScan).toMatchObject({
      title: 'Seq Scan',
      subtitle: 'invoice_stores s',
      costStart: 0,
      costTotal: 16,
      rows: 400,
      actualTimeTotal: 0.002,
      loops: 5,
    });
    expect(seqScan.index).toBeUndefined();
    // 400 行的 Seq Scan：不到 1000，不给 full-scan / no-index
    expect(flagsOf(seqScan)).not.toContain('full-scan');
    // 但它是叶子，代价 16 已经是整条语句（8.33）的 192%：high-cost bad。
    // 嵌套循环里侧的代价是按「每次循环」算的，叶子的代价超过根在 PG 里很常见，这里如实标出
    expect(seqScan.flags).toEqual([
      { flag: 'high-cost', severity: 'bad', detail: 'cost=16 of 8.33 (192%)' },
    ]);
    expect(indexScan.flags).toEqual([
      { flag: 'high-cost', severity: 'bad', detail: 'cost=8.3 of 8.33 (100%)' },
    ]);

    expect(plan.summary).toEqual({
      totalCost: 8.33,
      estimatedRows: 5,
      planningTimeMs: 0.123,
      actualTimeMs: 0.045,
      hasActual: true,
    });
    // 同为 bad：代价占比大的在前
    expect(hotspotKeys(plan)).toEqual(['Seq Scan:high-cost:bad', 'Index Scan:high-cost:bad']);
  });

  it('整段文本在一个单元格里 / CRLF 换行 / psql 的 3 空格缩进，结果一样', () => {
    const oneCell = parsePlan(QUERY_PLAN, [[SAMPLE.join('\n')]]);
    expect(outline(oneCell.roots)).toEqual([
      'root Limit',
      '  join Nested Loop Left Join',
      '    table Index Scan',
      '    table Seq Scan',
    ]);

    const crlf = parsePlan(QUERY_PLAN, [[SAMPLE.join('\r\n')]]);
    expect(crlf.summary).toEqual(oneCell.summary);

    // 真实 psql 输出每层 6 列，根下面从第 3 列起；每个节点行只有一个 `->`，层级靠缩进
    const psql = SAMPLE.map((line) =>
      line.replace(/^( +)->/, (_m, lead: string) => ' '.repeat((lead.length / 2) * 3) + '->')
    );
    const shifted = parsePlan(QUERY_PLAN, asRows(psql));
    expect(psql[1].startsWith('   ->')).toBe(true);
    expect(outline(shifted.roots)).toEqual(outline(oneCell.roots));
    expect(at(shifted.roots[0], 0, 0).title).toBe('Index Scan');
  });

  it('同一个计划的 JSON 版和文本版解析出同样的树', () => {
    const node = (
      nodeType: string,
      startup: number,
      total: number,
      rows: number,
      width: number,
      actual: [number, number, number, number],
      extra: Record<string, unknown> = {}
    ) => ({
      'Node Type': nodeType,
      'Startup Cost': startup,
      'Total Cost': total,
      'Plan Rows': rows,
      'Plan Width': width,
      'Actual Startup Time': actual[0],
      'Actual Total Time': actual[1],
      'Actual Rows': actual[2],
      'Actual Loops': actual[3],
      ...extra,
    });
    const doc = [
      {
        Plan: node('Limit', 0.29, 8.33, 5, 40, [0.03, 0.031, 5, 1], {
          Plans: [
            node('Nested Loop Left Join', 0.29, 8.31, 5, 44, [0.028, 0.029, 5, 1], {
              'Join Filter': '(i.id = s.invoice_id)',
              'Rows Removed by Join Filter': 0,
              Plans: [
                node('Index Scan', 0.29, 8.3, 1, 44, [0.017, 0.018, 1, 5], {
                  'Index Name': 'invoices_pkey',
                  'Relation Name': 'invoices',
                  Alias: 'i',
                  'Index Cond': '(id = 2)',
                  Filter: "((status)::text = 'paid'::text)",
                  'Rows Removed by Filter': 0,
                }),
                node('Seq Scan', 0, 16, 400, 12, [0.002, 0.002, 0, 5], {
                  'Relation Name': 'invoice_stores',
                  Alias: 's',
                }),
              ],
            }),
          ],
        }),
        'Planning Time': 0.123,
        'Execution Time': 0.045,
      },
    ];
    /** 先序列出各节点上所有被解析出来的字段 */
    const pick = (plan: ParsedPlan): unknown[] => {
      const out: unknown[] = [];
      const walk = (n: PlanNode) => {
        out.push({
          kind: n.kind,
          title: n.title,
          subtitle: n.subtitle,
          costStart: n.costStart,
          costTotal: n.costTotal,
          rows: n.rows,
          loops: n.loops,
          actualRows: n.actualRows,
          actualTimeTotal: n.actualTimeTotal,
          index: n.index,
          details: n.details,
        });
        n.children.forEach(walk);
      };
      plan.roots.forEach(walk);
      return out;
    };

    const fromJson = parsePlan(QUERY_PLAN, [[JSON.stringify(doc)]]);
    const fromText = parsePlan(QUERY_PLAN, asRows(SAMPLE));
    expect(fromJson.engine).toBe('pg-json');
    expect(pick(fromJson)).toEqual(pick(fromText));
    expect(fromJson.summary).toEqual(fromText.summary);
    expect(fromJson.hotspots).toEqual(fromText.hotspots);
  });

  it('一行多个键值的属性行被拆开（flags 才读得到 Batches）', () => {
    const lines = [
      'Hash Join  (cost=1.00..5.00 rows=10 width=8)',
      '   Hash Cond: (a.id = b.id)',
      '   ->  Seq Scan on a  (cost=0.00..1.00 rows=1 width=4)',
      '   ->  Hash  (cost=1.00..1.00 rows=1 width=4)',
      '         Buckets: 1024  Batches: 1  Memory Usage: 8kB',
      '         ->  Seq Scan on b  (cost=0.00..1.00 rows=1 width=4)',
    ];
    const plan = parsePlan(QUERY_PLAN, asRows(lines));
    const hash = at(plan.roots[0], 1);
    expect(hash.kind).toBe('other');
    expect(hash.details).toEqual([
      'Plan Width: 4',
      'Buckets: 1024',
      'Batches: 1',
      'Memory Usage: 8kB',
    ]);
    expect(hash.flags).toEqual([]);

    // 真实 psql 里 Buffers 是一行多个 k=v，保持一行不拆
    const buffers = parsePlan(
      QUERY_PLAN,
      asRows([
        'Seq Scan on t  (cost=0.00..1.00 rows=1 width=4)',
        '   Buffers: shared hit=3 read=1 dirtied=0',
      ])
    );
    expect(at(buffers.roots[0]).details).toEqual([
      'Plan Width: 4',
      'Buffers: shared hit=3 read=1 dirtied=0',
    ]);
  });

  it('Sort Key: a, b 不被拆行规则拆坏', () => {
    const lines = [
      'Sort  (cost=182.36..184.11 rows=700 width=18)',
      '   Sort Key: a, b',
      '   Sort Method: quicksort  Memory: 25kB',
      '   ->  Seq Scan on t  (cost=0.00..147.00 rows=700 width=18)',
    ];
    const plan = parsePlan(QUERY_PLAN, asRows(lines));
    const sort = plan.roots[0];
    expect(sort.kind).toBe('root');
    expect(sort.details).toEqual([
      'Plan Width: 18',
      'Sort Key: a, b',
      'Sort Method: quicksort',
      'Memory: 25kB',
    ]);
    // 700 行的排序很正常，不标
    expect(sort.flags).toEqual([]);
  });

  it('Planning Time / Execution Time 进 summary', () => {
    const plan = parsePlan(
      QUERY_PLAN,
      asRows([
        'Aggregate  (cost=16.01..16.02 rows=1 width=8)',
        '   ->  Seq Scan on t  (cost=0.00..14.00 rows=1600 width=4)',
        'Planning Time: 0.123 ms',
        'Execution Time: 0.045 ms',
      ])
    );
    expect(plan.summary).toEqual({
      totalCost: 16.02,
      estimatedRows: 1,
      planningTimeMs: 0.123,
      actualTimeMs: 0.045,
      // 没有 (actual time=…)：Execution Time 不代表节点带实测值
      hasActual: false,
    });
    expect(plan.roots[0].actualTimeTotal).toBeUndefined();
  });

  it('EXPLAIN ANALYZE：external merge Disk → spill，慢节点只标最深的', () => {
    const lines = [
      'Limit  (cost=0.00..100.00 rows=10 width=10) (actual time=249.500..250.010 rows=10 loops=1)',
      '   ->  Sort  (cost=95.00..95.50 rows=10 width=10) (actual time=249.000..249.500 rows=10 loops=1)',
      '         Sort Key: a',
      '         Sort Method: external merge  Disk: 1048kB',
      '         ->  Seq Scan on big  (cost=0.00..90.00 rows=500000 width=10) (actual time=0.010..240.000 rows=500000 loops=1)',
      'Planning Time: 0.200 ms',
      'Execution Time: 250.100 ms',
    ];
    const plan = parsePlan(QUERY_PLAN, asRows(lines));
    const sort = at(plan.roots[0], 0);
    // 「Sort Method: …  Disk: …」两个键被拆成两行，证据行是 external merge 那一行
    expect(sort.details).toEqual([
      'Plan Width: 10',
      'Sort Key: a',
      'Sort Method: external merge',
      'Disk: 1048kB',
    ]);
    expect(sort.flags).toEqual([
      { flag: 'spill', severity: 'bad', detail: 'Sort Method: external merge' },
    ]);
    expect(flagsOf(plan.roots[0])).toEqual([]);

    const scan = at(sort, 0);
    expect(scan.flags.map((item) => [item.flag, item.severity, item.detail])).toEqual([
      ['full-scan', 'bad', 'rows=500000 cost=90%'],
      ['high-cost', 'bad', 'cost=90 of 100 (90%)'],
      ['slow-actual', 'bad', 'actual=240ms of 250.01ms (96%)'],
      ['no-index', 'warn', 'rows=500000'],
    ]);
    expect(plan.summary).toEqual({
      totalCost: 100,
      estimatedRows: 10,
      planningTimeMs: 0.2,
      actualTimeMs: 250.1,
      hasActual: true,
    });
  });

  it('两条语句：上一条的 Execution Time 之后还有内容就另起一棵树；Trigger / JIT 行归到各自的根', () => {
    const lines = [
      'Seq Scan on a  (cost=0.00..16.00 rows=400 width=12)',
      'Planning Time: 0.050 ms',
      'Trigger for constraint o_a_fkey: time=1.234 calls=100',
      'Execution Time: 0.020 ms',
      'Limit  (cost=0.29..8.33 rows=5 width=40) (actual time=0.030..0.031 rows=5 loops=1)',
      '  ->  Index Scan using t_pkey on t  (cost=0.29..8.30 rows=1 width=44) (actual time=0.017..0.018 rows=1 loops=1)',
      'Planning Time: 0.123 ms',
      'Execution Time: 0.045 ms',
      'JIT:',
      '  Functions: 3',
      '  Options: Inlining false, Optimization false, Expressions true, Deforming true',
    ];
    const plan = parsePlan(QUERY_PLAN, asRows(lines));

    expect(plan.engine).toBe('pg-text');
    expect(outline(plan.roots)).toEqual(['root Seq Scan', 'root Limit', '  table Index Scan']);
    expect(plan.roots[0].details).toEqual([
      'Plan Width: 12',
      'Trigger for constraint o_a_fkey: time=1.234 calls=100',
    ]);
    expect(plan.roots[1].details).toEqual([
      'Plan Width: 40',
      'JIT:',
      'Functions: 3',
      'Options: Inlining false, Optimization false, Expressions true, Deforming true',
    ]);
    expect(at(plan.roots[1], 0).details).toEqual(['Plan Width: 44']);
    // 两种格式是先序编号：同一个节点在两边 id 相同
    expect(at(plan.roots[1], 0).id).toBe('n3');
    expect(at(plan.roots[1], 0).kind).toBe('table');
    expect(plan.summary).toEqual({
      totalCost: expect.closeTo(24.33, 8),
      estimatedRows: 405,
      planningTimeMs: expect.closeTo(0.173, 8),
      actualTimeMs: expect.closeTo(0.065, 8),
      hasActual: true,
    });
  });

  it('psql 输出的表头和尾巴不是语句', () => {
    const plan = parsePlan(
      QUERY_PLAN,
      asRows([
        'QUERY PLAN',
        '----------------------------------------------------------',
        'Seq Scan on t  (cost=0.00..1.00 rows=1 width=4)',
        'Planning Time: 0.050 ms',
        'Execution Time: 0.010 ms',
        '(1 row)',
      ])
    );
    expect(plan.engine).toBe('pg-text');
    expect(outline(plan.roots)).toEqual(['root Seq Scan']);
    expect(plan.roots[0].details).toEqual(['Plan Width: 4', '(1 row)']);
  });

  it('标题的各种变体：Parallel / Index Only / 带引号的名字 / 没有 using', () => {
    const lines = [
      'Gather  (cost=1000.00..1.00 rows=1 width=4)',
      '  ->  Parallel Seq Scan on t  (cost=0.00..1.00 rows=1 width=4)',
      '  ->  Index Only Scan using "my idx" on "my table" mt  (cost=0.29..8.30 rows=1 width=4)',
      '  ->  Bitmap Index Scan on idx_t_a  (cost=0.00..8.15 rows=4 width=0)',
      '  ->  Incremental Sort  (cost=1.00..2.00 rows=1 width=4)',
      '        Sort Key: a',
      '        Presorted Key: b',
      '        ->  Subquery Scan on sub  (cost=0.00..1.00 rows=1 width=4)',
      '  ->  Nested Loop  (cost=0.00..1.00 rows=1 width=4)',
    ];
    const plan = parsePlan(QUERY_PLAN, asRows(lines));
    expect(outline(plan.roots)).toEqual([
      'root Gather',
      '  table Parallel Seq Scan',
      '  table Index Only Scan',
      '  table Bitmap Index Scan',
      '  sort Incremental Sort',
      '    materialize Subquery Scan',
      '  join Nested Loop',
    ]);
    const [seq, only, bitmap, incSort] = plan.roots[0].children;
    const subquery = incSort.children[0];
    expect(seq).toMatchObject({ title: 'Parallel Seq Scan', subtitle: 't' });
    expect(seq.index).toBeUndefined();
    expect(only).toMatchObject({
      title: 'Index Only Scan',
      subtitle: 'my table mt',
      index: 'my idx',
    });
    expect(bitmap).toMatchObject({ title: 'Bitmap Index Scan', subtitle: 'idx_t_a' });
    expect(incSort?.details).toEqual(['Plan Width: 4', 'Sort Key: a', 'Presorted Key: b']);
    expect(subquery).toMatchObject({ kind: 'materialize', subtitle: 'sub' });
  });

  it('(never executed)、COSTS OFF、非 PG 文本', () => {
    const never = parsePlan(
      QUERY_PLAN,
      asRows([
        'Result  (cost=0.29..8.33 rows=1 width=4) (actual time=0.010..0.010 rows=0 loops=1)',
        '  ->  Index Scan using i on t  (cost=0.29..8.30 rows=1 width=4) (never executed)',
      ])
    );
    const scan = at(never.roots[0], 0);
    expect(scan.title).toBe('Index Scan');
    expect(scan.actualTimeTotal).toBeUndefined();
    expect(scan.details).toEqual(['Plan Width: 4', 'Never Executed: true']);

    // 扩展自定义的节点类型不在关键字清单里：带 cost 注记就认作节点行，kind 归 other
    const extension = parsePlan(
      QUERY_PLAN,
      asRows([
        'TimescaleDB Normalize Query  (cost=0.00..1.00 rows=1 width=4)',
        '  ->  Result  (cost=0.00..0.01 rows=1 width=0)',
      ])
    );
    expect(outline(extension.roots)).toEqual([
      'root TimescaleDB Normalize Query',
      '  materialize Result',
    ]);

    // EXPLAIN (COSTS OFF)：没有任何注记，靠 dbType + 节点类型关键字
    const bare = ['Nested Loop', '  ->  Seq Scan on a', '  ->  Index Scan using i on b'];
    const costsOff = parsePlan(QUERY_PLAN, asRows(bare), 'postgresql');
    expect(costsOff.engine).toBe('pg-text');
    expect(outline(costsOff.roots)).toEqual([
      'root Nested Loop',
      '  table Seq Scan',
      '  table Index Scan',
    ]);
    expect(costsOff.summary).toEqual({ hasActual: false });
    // 带表头 / 分隔线的 COSTS OFF 输出：看第一行非空行是不是节点
    const costsOffHeader = parsePlan(
      QUERY_PLAN,
      asRows([
        'QUERY PLAN',
        '----------------------------------',
        'Nested Loop',
        '  ->  Seq Scan on a',
      ]),
      'postgresql'
    );
    expect(outline(costsOffHeader.roots)).toEqual(['root Nested Loop', '  table Seq Scan']);
    // COSTS OFF 的多语句：第二个顶层节点行另起一棵树
    const costsOffMulti = parsePlan(
      QUERY_PLAN,
      asRows(['Limit', '  ->  Seq Scan on a', 'Limit', '  ->  Seq Scan on b']),
      'postgresql'
    );
    expect(outline(costsOffMulti.roots)).toEqual([
      'root Limit',
      '  table Seq Scan',
      'root Limit',
      '  table Seq Scan',
    ]);
    // 上一条的 Execution Time 之后还有内容：同样另起一棵树
    const analyzedTwice = parsePlan(
      QUERY_PLAN,
      asRows([
        'Result  (actual time=0.010..0.020 rows=1 loops=1)',
        '  ->  Seq Scan on a',
        'Execution Time: 0.030 ms',
        'Result  (actual time=0.010..0.020 rows=1 loops=1)',
        '  ->  Seq Scan on b',
        'Execution Time: 0.040 ms',
      ])
    );
    expect(outline(analyzedTwice.roots)).toEqual([
      'root Result',
      '  table Seq Scan',
      'root Result',
      '  table Seq Scan',
    ]);
    expect(analyzedTwice.summary).toEqual({
      actualTimeMs: expect.closeTo(0.07, 8),
      hasActual: true,
    });
    expect(parsePlan(QUERY_PLAN, asRows(bare)).engine).toBe('unknown');
    expect(parsePlan(QUERY_PLAN, asRows(bare), 'mysql').engine).toBe('unknown');

    // MySQL 的 TREE 格式（cost 只有一个数）不认
    expect(
      parsePlan(
        EXPLAIN,
        asRows([
          '-> Nested loop inner join  (cost=1.20 rows=3)',
          '    ->  Table scan on orders  (cost=0.30 rows=3)',
        ]),
        'mysql'
      ).engine
    ).toBe('unknown');
  });
});

// ───────── 5. SQLite ─────────

describe('SQLite（EXPLAIN QUERY PLAN）', () => {
  it('两层 SCAN / SEARCH + USE TEMP B-TREE FOR ORDER BY', () => {
    const plan = parsePlan(
      SQLITE_COLS,
      [
        [2, 0, 0, 'SEARCH t1 USING INDEX idx_t1_a (a=?)'],
        [3, 2, 0, 'SEARCH t2 USING COVERING INDEX idx_t2_b (b=?)'],
        [4, 0, 0, 'USE TEMP B-TREE FOR ORDER BY'],
      ],
      'sqlite'
    );

    expect(plan.engine).toBe('sqlite');
    expect(outline(plan.roots)).toEqual([
      'table SEARCH t1 USING INDEX idx_t1_a (a=?)',
      '  table SEARCH t2 USING COVERING INDEX idx_t2_b (b=?)',
      'sort USE TEMP B-TREE FOR ORDER BY',
    ]);
    const root = plan.roots[0];
    // 信息都在 title 里，details 留空
    expect(root.details).toEqual([]);
    expect(root.subtitle).toBe('idx_t1_a');
    expect(root.index).toBe('idx_t1_a');
    expect(root.flags).toEqual([]);

    const covering = at(root, 0);
    expect(covering.subtitle).toBe('COVERING INDEX');
    expect(covering.index).toBe('idx_t2_b');

    const sort = plan.roots[1];
    expect(sort.flags).toEqual([{ flag: 'filesort', severity: 'warn', detail: 'ORDER BY' }]);
    expect(plan.summary).toEqual({ hasActual: false });
    expect(hotspotKeys(plan)).toEqual(['USE TEMP B-TREE FOR ORDER BY:filesort:warn']);
  });

  it('id 在两个子查询间重复：parent 指向最近出现的那个', () => {
    const plan = parsePlan(SQLITE_COLS, [
      [4, 0, 0, 'CORRELATED SCALAR SUBQUERY 1'],
      [5, 4, 0, 'SEARCH t2 USING INDEX idx_t2_a (a=?)'],
      [4, 0, 0, 'CORRELATED LIST SUBQUERY 2'],
      [5, 4, 0, 'SCAN t3'],
    ]);
    expect(plan.engine).toBe('sqlite');
    expect(outline(plan.roots)).toEqual([
      'materialize CORRELATED SCALAR SUBQUERY 1',
      '  table SEARCH t2 USING INDEX idx_t2_a (a=?)',
      'materialize CORRELATED LIST SUBQUERY 2',
      '  table SCAN t3',
    ]);
    // 第二个 id=5 挂在第二个 id=4 下面，而不是第一个
    expect(plan.roots[0].children.map((node) => node.title)).toEqual([
      'SEARCH t2 USING INDEX idx_t2_a (a=?)',
    ]);
    expect(plan.roots[1].children.map((node) => node.title)).toEqual(['SCAN t3']);
    expect(plan.roots[1].children[0].flags).toEqual([
      { flag: 'no-index', severity: 'warn', detail: 'SCAN t3' },
    ]);
  });

  it('detail 关键字 → kind / flags', () => {
    const cases: Array<[string, PlanNodeKind, PlanFlag[]]> = [
      ['SCAN t', 'table', ['no-index']],
      ['SCAN t USING COVERING INDEX idx_t_ab', 'table', []],
      ['SCAN t USING INTEGER PRIMARY KEY', 'table', []],
      ['SEARCH t USING INTEGER PRIMARY KEY (rowid=?)', 'table', []],
      ['USE TEMP B-TREE FOR GROUP BY', 'sort', ['temporary']],
      ['USE TEMP B-TREE FOR DISTINCT', 'sort', ['temporary']],
      ['USE TEMP B-TREE FOR RIGHT PART OF ORDER BY', 'sort', ['filesort']],
      ['SCAN 4 SUBQUERY 1', 'materialize', []],
      ['CO-ROUTINE x', 'materialize', []],
      ['MATERIALIZE y', 'materialize', []],
      ['CORRELATED SCALAR SUBQUERY 1', 'materialize', []],
      ['SCAN CONSTANT ROW', 'table', ['no-index']],
    ];
    const plan = parsePlan(
      SQLITE_COLS,
      cases.map(([detail], index) => [index + 2, 0, 0, detail])
    );
    expect(plan.engine).toBe('sqlite');
    expect(plan.roots.map((node) => [node.title, node.kind])).toEqual(
      cases.map(([detail, kind]) => [detail, kind])
    );
    expect(plan.roots.map((node) => flagsOf(node))).toEqual(cases.map(([, , flags]) => flags));
  });

  it('父节点找不到按根处理；值是字符串也行', () => {
    const plan = parsePlan(SQLITE_COLS, [
      ['2', '7', '0', 'SCAN t'],
      ['3', '0', '0', 'SEARCH u USING INDEX i (a=?)'],
    ]);
    expect(outline(plan.roots)).toEqual(['table SCAN t', 'table SEARCH u USING INDEX i (a=?)']);
    // 列名大小写、列序不同
    const reordered = parsePlan(['DETAIL', 'parent', 'notused', 'ID'], [['SCAN t', 0, 0, 2]]);
    expect(reordered.engine).toBe('sqlite');
    expect(reordered.roots[0].title).toBe('SCAN t');
  });
});

// ───────── 6. 未知 / 垃圾输入 ─────────

describe('未知 / 垃圾输入', () => {
  it('engine 为 unknown、roots 为空，不抛异常', () => {
    const cases: Array<[string[], unknown[][], string | undefined]> = [
      [[], [], undefined],
      [['EXPLAIN'], [], undefined],
      [['a', 'b'], [['1', '2']], 'mysql'],
      [['a', 'b'], [['1', '2']], 'postgresql'],
      [EXPLAIN, [['not json at all']], 'mysql'],
      [EXPLAIN, [['{broken']], 'mysql'],
      [EXPLAIN, [['[1,2,3]']], 'mysql'],
      [EXPLAIN, [['{"foo": 1}']], 'mysql'],
      [EXPLAIN, [['{"query_block": []}']], 'mysql'],
      [EXPLAIN, [['{"Plan": "x"}']], 'postgresql'],
      [QUERY_PLAN, [['   ']], 'postgresql'],
      [QUERY_PLAN, [['随便一段文字']], 'postgresql'],
      [QUERY_PLAN, [['Selectivity of P1 : 50%'], ['->  Nested Loop', 'zzz']], 'oracle'],
      [SQLITE_COLS, [], undefined],
    ];
    for (const [columns, rows, dbType] of cases) {
      const plan = parsePlan(columns, rows, dbType);
      expect(plan).toEqual({
        engine: 'unknown',
        roots: [],
        summary: { hasActual: false },
        hotspots: [],
      });
    }
  });

  it('认得出格式但值不合法：尽力解析，不退回 unknown', () => {
    // id 不是数字：归到一个 #? 块里
    const tabular = parsePlan(TAB_COLS, [
      ['x', 'SIMPLE', 't', 'NULL', 'ALL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL'],
    ]);
    expect(tabular.engine).toBe('mysql-tabular');
    expect(outline(tabular.roots)).toEqual(['block #?', '  table t']);
    // 行比列短：缺的单元格当没有值
    const short = parsePlan(EXPLAIN, [
      ['{"query_block":{"select_id":1,"table":{"table_name":"t"}}}'],
      [],
    ]);
    expect(short.engine).toBe('mysql-json');
    expect(outline(short.roots)).toEqual(['block #1', '  table t']);
  });

  it('入参本身不是数组 / 行不是数组 / 单元格是对象，也不抛异常', () => {
    const weird = [
      () => parsePlan(null as never, null as never),
      () => parsePlan(undefined as never, [['x']], 'mysql'),
      () => parsePlan(EXPLAIN, 'nope' as never),
      // 行不是数组、单元格不是字符串：靠断言绕过签名，模拟 JS 调用方
      () => parsePlan(EXPLAIN, [null, 42, ['{}'], { EXPLAIN: '{}' }] as never, 'mysql'),
      () =>
        parsePlan(
          [null, 1, 'EXPLAIN'] as never,
          [[Symbol('x'), '{'], [], undefined] as never,
          'mysql'
        ),
      () => parsePlan(EXPLAIN, [[{ nested: { deep: true } }]]),
      () => parsePlan(TAB_COLS, [{ length: 12 }] as never, 'mysql'),
      () => parsePlan(SQLITE_COLS, [[{}, [], null]], 'sqlite'),
      () => parsePlan(['EXPLAIN'], [[Symbol('x')]], 'mysql'),
    ];
    for (const run of weird) {
      let plan: ParsedPlan | undefined;
      expect(() => {
        plan = run();
      }).not.toThrow();
      expect(plan?.engine === 'unknown' || Array.isArray(plan?.roots)).toBe(true);
    }
  });

  it('畸形但不越界的结构：有环、嵌套很深，都止得住', () => {
    // MySQL JSON：ordering_operation 指向自己
    const op: Record<string, unknown> = {};
    op.ordering_operation = op;
    const mysql = parsePlan(EXPLAIN, [[{ query_block: { select_id: 1, ordering_operation: op } }]]);
    expect(mysql.engine).toBe('mysql-json');
    expect(outline(mysql.roots).length).toBeLessThanOrEqual(203);

    // PG JSON：Plans 里有环
    const planNode: Record<string, unknown> = { 'Node Type': 'X' };
    planNode.Plans = [planNode];
    const pg = parsePlan(QUERY_PLAN, [[{ Plan: planNode }]]);
    expect(pg.engine).toBe('pg-json');
    const count = (nodes: PlanNode[]): number =>
      nodes.reduce((sum, node) => sum + 1 + count(node.children), 0);
    expect(count(pg.roots)).toBeLessThanOrEqual(202);

    // 属性里的对象嵌套很深
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 5000; i += 1) deep = { inner: deep };
    const deepPlan = parsePlan(QUERY_PLAN, [[{ Plan: { 'Node Type': 'X', Extra: deep } }]]);
    expect(deepPlan.engine).toBe('pg-json');

    // JSON 文本本身嵌套很深（JSON.parse 可能拒绝，拒绝了就是 unknown）
    const deepText = `${'{"a":['.repeat(4000)}${']}'.repeat(4000)}`;
    expect(() => parsePlan(EXPLAIN, [[deepText]], 'mysql')).not.toThrow();

    // 表格：几千行同一个 id
    const many = parsePlan(
      TAB_COLS,
      Array.from({ length: 3000 }, (_, index) =>
        tab(1, 'SIMPLE', `t${index}`, 'ALL', 'NULL', 'NULL', 'NULL', 1, '100.00', 'NULL')
      ),
      'mysql'
    );
    expect(at(many.roots[0], 2999).title).toBe('t2999');
  });
});

// ───────── 7. 阈值边界 ─────────

/** PG：根（代价 rootCost）下一个 Seq Scan 叶子 */
function pgSeqScan(planRows: number, totalCost: number, rootCost = 1000): ParsedPlan {
  return parsePlan(QUERY_PLAN, [
    [
      JSON.stringify({
        Plan: {
          'Node Type': 'Aggregate',
          'Startup Cost': rootCost,
          'Total Cost': rootCost,
          'Plan Rows': 1,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Startup Cost': 0,
              'Total Cost': totalCost,
              'Plan Rows': planRows,
              'Relation Name': 't',
            },
          ],
        },
      }),
    ],
  ]);
}

describe('阈值边界', () => {
  it('full-scan：行数 999 / 1000 / 9999 / 10000，代价占比 39% / 40%', () => {
    expect(flagsOf(at(pgSeqScan(999, 100).roots[0], 0))).toEqual([]);
    expect(flagsOf(at(pgSeqScan(1000, 100).roots[0], 0))).toEqual(['full-scan', 'no-index']);
    expect(flagOf(at(pgSeqScan(1000, 100).roots[0], 0), 'full-scan')).toEqual({
      flag: 'full-scan',
      severity: 'warn',
      detail: 'rows=1000 cost=10%',
    });
    expect(flagOf(at(pgSeqScan(9999, 300).roots[0], 0), 'full-scan')?.severity).toBe('warn');
    // 行数 ≥ 10000 → bad
    expect(flagOf(at(pgSeqScan(10000, 100).roots[0], 0), 'full-scan')?.severity).toBe('bad');
    // 代价占比 ≥ 40% → bad
    expect(flagOf(at(pgSeqScan(1000, 390).roots[0], 0), 'full-scan')?.severity).toBe('warn');
    expect(flagOf(at(pgSeqScan(1000, 400).roots[0], 0), 'full-scan')?.severity).toBe('bad');
  });

  it('MySQL 表格版 full-scan 没有代价，只看行数', () => {
    const scan = (rows: number) =>
      at(
        parsePlan(TAB_COLS, [
          tab(1, 'SIMPLE', 't', 'ALL', 'NULL', 'NULL', 'NULL', rows, '100.00', 'NULL'),
        ]).roots[0],
        0
      );
    expect(flagsOf(scan(999))).toEqual(['no-index']);
    expect(flagOf(scan(1000), 'full-scan')).toEqual({
      flag: 'full-scan',
      severity: 'warn',
      detail: 'rows=1000',
    });
    expect(flagOf(scan(9999), 'full-scan')?.severity).toBe('warn');
    expect(flagOf(scan(10000), 'full-scan')?.severity).toBe('bad');

    // JSON 版看 rows_examined_per_scan，同一个临界值
    const jsonScan = (examined: number) =>
      at(
        parsePlan(EXPLAIN, [
          [
            JSON.stringify({
              query_block: {
                select_id: 1,
                cost_info: { query_cost: '1000.00' },
                table: {
                  table_name: 't',
                  access_type: 'ALL',
                  rows_examined_per_scan: examined,
                  rows_produced_per_join: examined,
                  filtered: '100.00',
                  cost_info: { prefix_cost: '10.00' },
                },
              },
            }),
          ],
        ]).roots[0],
        0
      );
    expect(flagsOf(jsonScan(999))).toEqual(['no-index']);
    expect(flagOf(jsonScan(1000), 'full-scan')).toEqual({
      flag: 'full-scan',
      severity: 'warn',
      detail: 'rows=1000 cost=1%',
    });
    expect(flagOf(jsonScan(9999), 'full-scan')?.severity).toBe('warn');
    expect(flagOf(jsonScan(10000), 'full-scan')?.severity).toBe('bad');
  });

  it('high-cost：叶子自身代价占比 49.99% / 50% / 79.99% / 80%；非叶子和根不标', () => {
    const leaf = (cost: number) => flagOf(at(pgSeqScan(10, cost).roots[0], 0), 'high-cost');
    expect(leaf(499.99)).toBeUndefined();
    expect(leaf(500)).toEqual({
      flag: 'high-cost',
      severity: 'warn',
      detail: 'cost=500 of 1000 (50%)',
    });
    expect(leaf(799.99)?.severity).toBe('warn');
    expect(leaf(800)?.severity).toBe('bad');

    // join / aggregate 这类非叶子不标（代价是子节点累加的）
    const nested = parsePlan(QUERY_PLAN, [
      [
        JSON.stringify({
          Plan: {
            'Node Type': 'Nested Loop',
            'Startup Cost': 0,
            'Total Cost': 1000,
            'Plan Rows': 10,
            Plans: [
              {
                'Node Type': 'Limit',
                'Startup Cost': 0,
                'Total Cost': 900,
                'Plan Rows': 10,
                Plans: [
                  { 'Node Type': 'Result', 'Startup Cost': 0, 'Total Cost': 900, 'Plan Rows': 10 },
                ],
              },
            ],
          },
        }),
      ],
    ]);
    const limit = at(nested.roots[0], 0);
    expect(limit.costTotal).toBe(900);
    expect(flagsOf(limit)).toEqual([]);
    expect(flagOf(at(limit, 0), 'high-cost')?.severity).toBe('bad');

    // 根自己就是整棵树：不标
    const alone = parsePlan(QUERY_PLAN, [
      [
        JSON.stringify({
          Plan: { 'Node Type': 'Result', 'Startup Cost': 0, 'Total Cost': 900, 'Plan Rows': 10 },
        }),
      ],
    ]);
    expect(alone.roots[0].costTotal).toBe(900);
    expect(alone.roots[0].flags).toEqual([]);
  });

  it('MySQL JSON 的 high-cost 用 prefix_cost 的增量，占所在查询块的 query_cost', () => {
    const table = (name: string, prefix: string) => ({
      table: {
        table_name: name,
        access_type: 'ref',
        key: 'k',
        rows_examined_per_scan: 10,
        rows_produced_per_join: 10,
        filtered: '100.00',
        cost_info: { prefix_cost: prefix },
      },
    });
    const plan = parsePlan(EXPLAIN, [
      [
        JSON.stringify({
          query_block: {
            select_id: 1,
            cost_info: { query_cost: '100.00' },
            nested_loop: [table('a', '40.00'), table('b', '90.00'), table('c', '100.00')],
          },
        }),
      ],
    ]);
    const [a, b, c] = plan.roots[0].children;
    // a 40%；b 的增量是 90 − 40 = 50；c 的增量是 100 − 90 = 10
    expect(a.costTotal).toBe(40);
    expect(flagsOf(a)).toEqual([]);
    expect(flagOf(b, 'high-cost')).toEqual({
      flag: 'high-cost',
      severity: 'warn',
      detail: 'cost=50 of 100 (50%)',
    });
    expect(flagsOf(c)).toEqual([]);
  });

  it('filesort：PG Sort 节点预估行数 9999 / 10000', () => {
    const sort = (planRows: number) =>
      parsePlan(QUERY_PLAN, [
        [
          JSON.stringify({
            Plan: {
              'Node Type': 'Sort',
              'Startup Cost': 1,
              'Total Cost': 1000,
              'Plan Rows': planRows,
              'Sort Method': 'quicksort',
              'Sort Space Used': 25,
              'Sort Space Type': 'Memory',
              Plans: [
                {
                  'Node Type': 'Result',
                  'Startup Cost': 0,
                  'Total Cost': 1,
                  'Plan Rows': planRows,
                },
              ],
            },
          }),
        ],
      ]).roots[0];
    expect(flagsOf(sort(9999))).toEqual([]);
    expect(flagOf(sort(10000), 'filesort')).toEqual({
      flag: 'filesort',
      severity: 'warn',
      detail: 'rows=10000',
    });
    // 增量排序（Incremental Sort）同样算排序节点
    expect(flagsOf(pgNode({ 'Node Type': 'Incremental Sort', 'Plan Rows': 20000 }))).toContain(
      'filesort'
    );
  });

  it('spill：Batches 1 / 2、Disk 0 / 正数、external merge', () => {
    const flags = (details: Record<string, unknown>) =>
      flagsOf(pgNode({ 'Node Type': 'Hash', ...details }));
    expect(flags({ Hash: { 'Hash Batches': 1 } })).toEqual([]);
    expect(flagOf(pgNode({ 'Node Type': 'Hash', Hash: { 'Hash Batches': 2 } }), 'spill')).toEqual({
      flag: 'spill',
      severity: 'bad',
      detail: 'Hash Batches: 2',
    });
    expect(
      flagOf(pgNode({ 'Node Type': 'Sort', 'Sort Method': 'external merge' }), 'spill')
    ).toEqual({
      flag: 'spill',
      severity: 'bad',
      detail: 'Sort Method: external merge',
    });
    expect(
      flags({ 'Sort Method': 'quicksort', 'Sort Space Used': 25, 'Sort Space Type': 'Memory' })
    ).toEqual([]);

    // 文本版的 Disk: NkB / Disk Usage: NkB / Batches: N
    const text = (property: string) =>
      parsePlan(
        QUERY_PLAN,
        asRows([
          'Sort  (cost=1.00..2.00 rows=10 width=4)',
          `   ${property}`,
          '   ->  Seq Scan on t  (cost=0.00..1.00 rows=10 width=4)',
        ])
      ).roots[0];
    expect(flagOf(text('Sort Method: external merge  Disk: 1048kB'), 'spill')?.detail).toBe(
      'Sort Method: external merge'
    );
    expect(text('Sort Method: external merge  Disk: 1048kB').details).toEqual([
      'Plan Width: 4',
      'Sort Method: external merge',
      'Disk: 1048kB',
    ]);
    // 只写 Disk:（没有 external merge）同样算落盘
    expect(flagOf(text('Disk: 1048kB'), 'spill')?.detail).toBe('Disk: 1048kB');
    expect(flagOf(text('Disk Usage: 40kB'), 'spill')?.detail).toBe('Disk Usage: 40kB');
    expect(flagsOf(text('Disk Usage: 0kB'))).toEqual([]);
    expect(flagsOf(text('Sort Method: top-N heapsort  Memory: 25kB'))).toEqual([]);
    const hash = (batches: number) =>
      at(
        parsePlan(
          QUERY_PLAN,
          asRows([
            'Hash Join  (cost=1.00..5.00 rows=10 width=8)',
            '   Hash Cond: (a = b)',
            '   ->  Seq Scan on x  (cost=0.00..1.00 rows=1 width=4)',
            `   ->  Hash  (cost=1.00..1.00 rows=1 width=4) (actual time=1.000..1.000 rows=1 loops=1)`,
            `         Buckets: 1024  Batches: ${batches}  Memory Usage: 8kB`,
            '         ->  Seq Scan on y  (cost=0.00..1.00 rows=1 width=4)',
          ])
        ).roots[0],
        1
      );
    expect(flagsOf(hash(1))).toEqual([]);
    expect(flagsOf(hash(2))).toEqual(['spill']);
  });

  it('row-amplification（PG，仅 ANALYZE）：倍数 9.9 / 10 / 100，扫描行数 999 / 1000 / 100000，乘 loops', () => {
    const scan = (actualRows: number, removed: number, loops = 1, key = 'Rows Removed by Filter') =>
      flagOf(
        pgNode({
          'Node Type': 'Seq Scan',
          'Plan Rows': 1,
          'Actual Rows': actualRows,
          'Actual Loops': loops,
          [key]: removed,
        }),
        'row-amplification'
      );
    // 扫描行数不够 1000：不标
    expect(scan(100, 899)).toBeUndefined();
    expect(scan(1, 99)).toBeUndefined();
    // 9.9 倍：不标
    expect(scan(100, 890)).toBeUndefined();
    expect(scan(100, 900)).toEqual({
      flag: 'row-amplification',
      severity: 'warn',
      detail: 'scanned=1000 kept=100 (10x)',
    });
    // 倍数 ≥ 100 → bad
    expect(scan(10, 990)?.severity).toBe('bad');
    // 扫描行数 ≥ 100000 → bad
    expect(scan(1000, 9000)?.severity).toBe('warn');
    expect(scan(10000, 90000)?.severity).toBe('bad');
    // 乘上 loops
    expect(scan(20, 180, 1)).toBeUndefined();
    expect(scan(20, 180, 5)).toEqual({
      flag: 'row-amplification',
      severity: 'warn',
      detail: 'scanned=1000 kept=100 (10x)',
    });
    // Join Filter 同理
    expect(scan(10, 990, 1, 'Rows Removed by Join Filter')?.severity).toBe('bad');
    // 一行都没留下
    expect(scan(0, 5000)).toEqual({
      flag: 'row-amplification',
      severity: 'bad',
      detail: 'scanned=5000 kept=0',
    });
    // 没有 ANALYZE 的实测值：不标
    expect(
      flagOf(
        pgNode({ 'Node Type': 'Seq Scan', 'Plan Rows': 1000, 'Rows Removed by Filter': 9000 }),
        'row-amplification'
      )
    ).toBeUndefined();
  });

  it('row-amplification（MySQL）：JSON 看 examined / produced，表格版看 filtered', () => {
    const jsonTable = (examined: number, produced: number) =>
      at(
        parsePlan(EXPLAIN, [
          [
            JSON.stringify({
              query_block: {
                select_id: 1,
                cost_info: { query_cost: '1000.00' },
                table: {
                  table_name: 't',
                  access_type: 'ref',
                  key: 'k',
                  rows_examined_per_scan: examined,
                  rows_produced_per_join: produced,
                  filtered: '10.00',
                  cost_info: { prefix_cost: '10.00' },
                },
              },
            }),
          ],
        ]).roots[0],
        0
      );
    expect(flagOf(jsonTable(1000, 100), 'row-amplification')).toEqual({
      flag: 'row-amplification',
      severity: 'warn',
      detail: 'scanned=1000 kept=100 (10x)',
    });
    expect(flagOf(jsonTable(1000, 101), 'row-amplification')).toBeUndefined();
    expect(flagOf(jsonTable(999, 1), 'row-amplification')).toBeUndefined();
    expect(flagOf(jsonTable(10000, 100), 'row-amplification')?.severity).toBe('bad');
    expect(flagOf(jsonTable(100000, 1000), 'row-amplification')?.severity).toBe('bad');
    expect(flagOf(jsonTable(100000, 50000), 'row-amplification')).toBeUndefined();

    const tabTable = (rows: number, filtered: string) =>
      at(
        parsePlan(TAB_COLS, [
          tab(1, 'SIMPLE', 't', 'range', 'k', 'k', 'NULL', rows, filtered, 'NULL'),
        ]).roots[0],
        0
      );
    expect(flagOf(tabTable(1000, '10.00'), 'row-amplification')?.severity).toBe('warn');
    expect(flagOf(tabTable(1000, '10.01'), 'row-amplification')).toBeUndefined();
    expect(flagOf(tabTable(999, '10.00'), 'row-amplification')).toBeUndefined();
    expect(flagOf(tabTable(50000, '0.50'), 'row-amplification')?.severity).toBe('bad');
    expect(flagOf(tabTable(100000, '1.00'), 'row-amplification')?.severity).toBe('bad');
    expect(flagOf(tabTable(100000, '2.00'), 'row-amplification')?.severity).toBe('bad');
    expect(flagOf(tabTable(99999, '2.00'), 'row-amplification')?.severity).toBe('warn');
  });

  it('slow-actual：根节点 99.99ms / 100ms，子节点 49.99% / 50%，只标最深的', () => {
    // 子节点代价只占根的 1%，不会带上 high-cost，好单独看 slow-actual
    const plan = (rootMs: number, childMs: number) =>
      parsePlan(
        QUERY_PLAN,
        asRows([
          `Result  (cost=0.00..1.00 rows=1 width=0) (actual time=0.010..${rootMs} rows=1 loops=1)`,
          `  ->  Seq Scan on t  (cost=0.00..0.01 rows=1 width=0) (actual time=0.010..${childMs} rows=1 loops=1)`,
        ])
      );
    // 整条语句不到 100ms：都不标
    expect(plan(99.99, 99).hotspots).toEqual([]);
    // 根够慢、子节点不到一半：根自己是最深的慢节点
    expect(plan(100, 49.99).roots[0].flags).toEqual([
      { flag: 'slow-actual', severity: 'bad', detail: 'actual=100ms of 100ms (100%)' },
    ]);
    expect(flagsOf(at(plan(100, 49.99).roots[0], 0))).toEqual([]);
    // 子节点到一半：只标子节点
    const half = plan(100, 50);
    expect(half.roots[0].flags).toEqual([]);
    expect(at(half.roots[0], 0).flags).toEqual([
      { flag: 'slow-actual', severity: 'bad', detail: 'actual=50ms of 100ms (50%)' },
    ]);

    // 整条链都够慢：只标最深的那一个；分叉里只标够慢的那一支的最深处
    const chain = parsePlan(
      QUERY_PLAN,
      asRows([
        'Limit  (cost=0.00..100.00 rows=10 width=10) (actual time=0.000..300.000 rows=2 loops=1)',
        '  ->  Aggregate  (cost=99.00..99.50 rows=1 width=10) (actual time=0.010..290.000 rows=1 loops=1)',
        '        ->  Seq Scan on t  (cost=0.00..1.00 rows=10 width=10) (actual time=0.010..280.000 rows=10 loops=1)',
      ])
    );
    expect(flagsOf(chain.roots[0])).toEqual([]);
    expect(flagsOf(at(chain.roots[0], 0))).toEqual([]);
    expect(flagOf(at(chain.roots[0], 0, 0), 'slow-actual')?.detail).toBe(
      'actual=280ms of 300ms (93%)'
    );

    const fork = parsePlan(
      QUERY_PLAN,
      asRows([
        'Limit  (cost=0.00..100.00 rows=10 width=10) (actual time=0.000..200.000 rows=2 loops=1)',
        '  ->  Nested Loop  (cost=99.00..99.50 rows=2 width=10) (actual time=0.010..150.000 rows=2 loops=1)',
        '        ->  Seq Scan on a  (cost=0.00..1.00 rows=1 width=10) (actual time=0.010..140.000 rows=1 loops=1)',
        '        ->  Seq Scan on b  (cost=0.00..1.00 rows=1 width=10) (actual time=0.010..9.000 rows=1 loops=1)',
      ])
    );
    // 标题是节点类型，副标题是「关系名 别名」
    const slow = (nodes: PlanNode[]): string[] => [
      ...nodes.flatMap((node) =>
        flagsOf(node).includes('slow-actual') ? [`${node.title} ${node.subtitle}`] : []
      ),
      ...nodes.map((node) => slow(node.children)).flat(),
    ];
    expect(slow(fork.roots)).toEqual(['Seq Scan a']);
  });

  it('no-index：MySQL ALL / index 且没有 key；派生表不算；PG 的 Seq Scan 不到 1000 行不给', () => {
    const mysql = (type: string, key: string, table = 't') =>
      flagsOf(
        at(
          parsePlan(TAB_COLS, [
            tab(1, 'SIMPLE', table, type, 'NULL', key, 'NULL', 10, '100.00', 'NULL'),
          ]).roots[0],
          0
        )
      );
    expect(mysql('ALL', 'NULL')).toEqual(['no-index']);
    expect(mysql('index', 'NULL')).toEqual(['no-index']);
    expect(mysql('index', 'idx')).toEqual([]);
    expect(mysql('ALL', 'NULL', '<derived2>')).toEqual([]);

    // JSON 版同一条规则：access_type 为 ALL / index 且 key 为空
    const mysqlJson = (accessType: string, key: string | null, table = 't') =>
      parsePlan(EXPLAIN, [
        [
          JSON.stringify({
            query_block: {
              select_id: 1,
              table: {
                table_name: table,
                access_type: accessType,
                key,
                rows_examined_per_scan: 10,
              },
            },
          }),
        ],
      ]).roots[0].children[0];
    expect(flagsOf(mysqlJson('ALL', null))).toEqual(['no-index']);
    expect(flagsOf(mysqlJson('index', null))).toEqual(['no-index']);
    expect(flagsOf(mysqlJson('index', 'idx'))).toEqual([]);
    expect(flagsOf(mysqlJson('ALL', null, '<derived2>'))).toEqual([]);
    expect(flagsOf(pgSeqScan(999, 100).roots[0].children[0])).toEqual([]);
    expect(flagsOf(pgSeqScan(1000, 100).roots[0].children[0])).toEqual(['full-scan', 'no-index']);
  });
});

/** 只有一个节点（根）的 PG JSON 计划 */
function pgNode(fields: Record<string, unknown>): PlanNode {
  return parsePlan(QUERY_PLAN, [[JSON.stringify({ Plan: fields })]]).roots[0];
}

// ───────── 8. walkPlan / findPlanNode ─────────

describe('walkPlan / findPlanNode', () => {
  const leaf = (id: string): PlanNode => ({
    id,
    kind: 'other',
    title: id,
    details: [],
    flags: [],
    children: [],
  });
  const tree: PlanNode[] = [
    {
      id: 'a',
      kind: 'root',
      title: 'a',
      details: [],
      flags: [],
      children: [
        { id: 'b', kind: 'join', title: 'b', details: [], flags: [], children: [leaf('d')] },
        { id: 'c', kind: 'join', title: 'c', details: [], flags: [], children: [] },
      ],
    },
    leaf('e'),
  ];

  it('walkPlan：先序、深度正确、多个根依次访问', () => {
    const visited: Array<[string, number]> = [];
    walkPlan(tree, (node, depth) => visited.push([node.id, depth]));
    expect(visited).toEqual([
      ['a', 0],
      ['b', 1],
      ['d', 2],
      ['c', 1],
      ['e', 0],
    ]);
    expect(walkPlan([], () => undefined)).toBeUndefined();
  });

  it('walkPlan：环不会转不出来', () => {
    const loop: PlanNode = leaf('x');
    loop.children.push(loop, leaf('y'));
    const seen: string[] = [];
    expect(() => walkPlan([loop], (node) => seen.push(node.id))).not.toThrow();
    expect(seen).toEqual(['x', 'y']);
  });

  it('findPlanNode：按 id 找，找不到返回 undefined', () => {
    expect(findPlanNode(tree, 'd')?.title).toBe('d');
    expect(findPlanNode(tree, 'e')?.title).toBe('e');
    expect(findPlanNode(tree, 'zzz')).toBeUndefined();
    expect(findPlanNode([], 'a')).toBeUndefined();

    // 解析结果里的 hotspots.nodeId 能找回对应节点
    const plan = parsePlan(TAB_COLS, [
      tab(1, 'SIMPLE', 't', 'ALL', 'NULL', 'NULL', 'NULL', 1000, '100.00', 'NULL'),
    ]);
    expect(plan.hotspots.length).toBeGreaterThan(0);
    for (const item of plan.hotspots) {
      expect(findPlanNode(plan.roots, item.nodeId)?.title).toBe('t');
    }
  });
});
