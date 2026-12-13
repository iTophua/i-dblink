/**
 * 可视化执行计划：
 * 1. 认得出的格式默认画计划树：节点、代价、行数、瓶颈标签，顶部是汇总和瓶颈，点瓶颈定位到节点
 * 2. 节点可以收起子树、展开属性详情；可以切回表格
 * 3. 认不出的格式直接按原始输出展示
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';
import '../../i18n';
import { ExplainPlanView } from '../../components/SQLEditor/ExplainPlanView';
import type { ExplainPlanData } from '../../components/SQLEditor/utils/explainFetch';

const PG_ANALYZE = [
  'Limit  (cost=0.29..8.33 rows=5 width=40) (actual time=0.030..0.031 rows=5 loops=1)',
  '  ->  Nested Loop Left Join  (cost=0.29..8.31 rows=5 width=44) (actual time=0.028..0.029 rows=5 loops=1)',
  '        Join Filter: (i.id = s.invoice_id)',
  '        ->  Index Scan using invoices_pkey on invoices i  (cost=0.29..8.30 rows=1 width=44) (actual time=0.017..0.018 rows=1 loops=5)',
  '              Index Cond: (id = 2)',
  '        ->  Seq Scan on events e  (cost=0.00..1600.00 rows=50000 width=12) (actual time=0.002..0.002 rows=0 loops=5)',
  "              Filter: ((status)::text = 'paid'::text)",
  '              Rows Removed by Filter: 95000',
  'Planning Time: 0.123 ms',
  'Execution Time: 0.045 ms',
];
const pgPlan: ExplainPlanData = {
  columns: ['QUERY PLAN'],
  rows: PG_ANALYZE.map((line) => [line]),
  variant: 'classic',
};

const MYSQL_TABULAR: ExplainPlanData = {
  columns: [
    'id',
    'select_type',
    'table',
    'type',
    'possible_keys',
    'key',
    'rows',
    'filtered',
    'Extra',
  ],
  rows: [
    [1, 'SIMPLE', 'orders', 'ALL', 'idx_user', null, 120000, '10.00', 'Using where'],
    [1, 'SIMPLE', 'users', 'eq_ref', 'PRIMARY', 'PRIMARY', 1, '100.00', null],
  ],
  variant: 'classic',
};

const UNKNOWN: ExplainPlanData = {
  columns: ['Microsoft SQL Server 2000 XML Showplan'],
  rows: [['<ShowPlanXML>…'], ['</ShowPlanXML>']],
  variant: 'classic',
};

const nodes = () => screen.getAllByTestId('explain-node');

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

describe('ExplainPlanView', () => {
  it('PG 计划：默认画树，顶部有汇总和 ANALYZE 标记，节点带代价和行数', () => {
    const { container } = render(<ExplainPlanView data={pgPlan} dbType="postgresql" />);
    expect(screen.getByTestId('explain-view')).toHaveAttribute('data-engine', 'pg-text');
    expect(nodes()).toHaveLength(4);
    expect(screen.getByText('ANALYZE 实测')).toBeInTheDocument();
    const summary = screen.getByTestId('explain-summary');
    expect(summary).toHaveTextContent('总代价8.33');
    expect(summary).toHaveTextContent('预估行数5');
    expect(summary).toHaveTextContent('实际耗时0.045 ms');
    expect(summary).toHaveTextContent('规划耗时0.123 ms');

    const seq = nodes().find((el) => el.textContent?.includes('Seq Scan'))!;
    expect(within(seq).getByText('Seq Scan')).toBeInTheDocument();
    expect(within(seq).getByText('events e')).toBeInTheDocument();
    expect(seq).toHaveTextContent('行 50k');
    // 行放大：扫了 10 万行（含被过滤掉的）只出 0 行
    expect(
      within(seq)
        .getAllByTestId('explain-flag')
        .map((el) => el.getAttribute('data-flag'))
    ).toContain('row-amplification');
    // 代价条画的是「自身代价」的占比：根节点的代价是子节点累加出来的，自身几乎是 0，不该是满格红条
    const root = container.querySelector('[data-kind="root"]')!;
    expect(root.querySelector('.explain-costbar')).not.toHaveClass('is-bad');
    expect(root.querySelector('.explain-costbar')).not.toHaveClass('is-warn');
    // 全表扫描那张表才是代价集中的地方
    expect(seq.querySelector('.explain-costbar')).toHaveClass('is-bad');
    // 全表扫描和「未用索引」说的是同一件事：只显示前者
    expect(within(seq).queryByText('未用索引')).toBeNull();
    expect(
      screen
        .queryAllByTestId('explain-hotspot')
        .filter((el) => el.getAttribute('data-flag') === 'no-index')
    ).toHaveLength(0);
  });

  it('点瓶颈定位到节点并高亮', () => {
    vi.useFakeTimers();
    try {
      render(<ExplainPlanView data={pgPlan} dbType="postgresql" />);
      const hotspot = screen
        .getAllByTestId('explain-hotspot')
        .find((el) => el.getAttribute('data-flag') === 'row-amplification')!;
      expect(hotspot).toHaveTextContent('行放大');
      expect(hotspot).toHaveTextContent('Seq Scan events e');
      fireEvent.click(hotspot);
      const focused = nodes().filter((el) => el.classList.contains('is-focus'));
      expect(focused).toHaveLength(1);
      expect(focused[0]).toHaveTextContent('Seq Scan');
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
      // 高亮过一会儿自己退掉
      act(() => {
        vi.advanceTimersByTime(1700);
      });
      expect(nodes().filter((el) => el.classList.contains('is-focus'))).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('有子节点的可以收起 / 展开；属性默认收起，点「详情」展开', () => {
    render(<ExplainPlanView data={pgPlan} dbType="postgresql" />);
    expect(nodes()).toHaveLength(4);
    fireEvent.click(screen.getAllByTestId('explain-node-toggle')[0]); // Limit
    expect(nodes()).toHaveLength(1);
    fireEvent.click(screen.getAllByTestId('explain-node-toggle')[0]);
    expect(nodes()).toHaveLength(4);

    const seq = nodes().find((el) => el.textContent?.includes('Seq Scan'))!;
    expect(within(seq).queryByTestId('explain-details')).toBeNull();
    fireEvent.click(within(seq).getByTestId('explain-details-toggle'));
    expect(within(seq).getByTestId('explain-details')).toHaveTextContent(
      "Filter: ((status)::text = 'paid'::text)"
    );
    expect(within(seq).getByTestId('explain-details')).toHaveTextContent(
      'Rows Removed by Filter: 95000'
    );
  });

  it('收起的子树里点瓶颈：先把祖先展开再定位', () => {
    render(<ExplainPlanView data={pgPlan} dbType="postgresql" />);
    fireEvent.click(screen.getAllByTestId('explain-node-toggle')[0]);
    expect(nodes()).toHaveLength(1);
    const hotspot = screen
      .getAllByTestId('explain-hotspot')
      .find((el) => el.getAttribute('data-flag') === 'row-amplification')!;
    fireEvent.click(hotspot);
    expect(nodes()).toHaveLength(4);
    expect(nodes().filter((el) => el.classList.contains('is-focus'))).toHaveLength(1);
  });

  it('可以切回表格：列名取自结果集的列（以前把数组下标 0/1/2 当成了列名）', () => {
    render(<ExplainPlanView data={pgPlan} dbType="postgresql" />);
    fireEvent.click(screen.getByRole('radio', { name: '表格' }));
    // PG 文本计划在表格里是带缩进的单列视图
    expect(screen.queryByTestId('explain-tree')).toBeNull();
    expect(screen.getByText('QUERY PLAN')).toBeInTheDocument();
    expect(screen.getByText('Seq Scan on events e', { exact: false })).toBeInTheDocument();

    cleanup();
    render(<ExplainPlanView data={MYSQL_TABULAR} dbType="mysql" />);
    expect(screen.getByTestId('explain-view')).toHaveAttribute('data-engine', 'mysql-tabular');
    // 没有代价可画：不显示汇总
    expect(screen.queryByTestId('explain-summary')).toBeNull();
    const orders = nodes().find((el) => el.textContent?.includes('orders'))!;
    expect(orders).toHaveTextContent('行 120k');
    expect(
      within(orders)
        .getAllByTestId('explain-flag')
        .map((el) => el.getAttribute('data-flag'))
    ).toEqual(['full-scan', 'row-amplification']);
    // 索引信息归到详情里
    fireEvent.click(within(orders).getByTestId('explain-details-toggle'));
    expect(within(orders).getByTestId('explain-details')).toHaveTextContent('Using where');

    fireEvent.click(screen.getByRole('radio', { name: '表格' }));
    expect(screen.queryByTestId('explain-tree')).toBeNull();
    for (const header of ['id', 'select_type', 'table', 'type', 'possible_keys', 'key']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    expect(screen.getByText('orders')).toBeInTheDocument();
  });

  it('认不出的格式：没有图形 / 表格切换，直接按原始输出展示并说明原因', () => {
    render(<ExplainPlanView data={UNKNOWN} dbType="sqlserver" />);
    expect(screen.getByTestId('explain-view')).toHaveAttribute('data-engine', 'unknown');
    expect(screen.queryByTestId('explain-mode')).toBeNull();
    expect(screen.getByText('这个库不支持结构化的执行计划，按原始输出展示')).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: 'Microsoft SQL Server 2000 XML Showplan' })
    ).toBeInTheDocument();
    expect(screen.getByText('<ShowPlanXML>…')).toBeInTheDocument();
  });

  it('节点很多时先只画一部分，点「显示更多」接着画', () => {
    // 401 行扁平的 SQLite 计划
    const rows = Array.from({ length: 401 }, (_, i) => [1, 0, 0, `SCAN t${i}`]);
    render(
      <ExplainPlanView
        data={{ columns: ['id', 'parent', 'notused', 'detail'], rows, variant: 'classic' }}
        dbType="sqlite"
      />
    );
    expect(nodes()).toHaveLength(300);
    fireEvent.click(screen.getByRole('button', { name: /显示其余 101 个节点/ }));
    expect(nodes()).toHaveLength(401);
    expect(screen.queryByRole('button', { name: /显示其余/ })).toBeNull();
  });
});
