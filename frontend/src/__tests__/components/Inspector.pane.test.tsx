/**
 * 网格旁边的面板在两个宿主里的接线：
 * 单元格检视器：
 * 1. 默认关闭、开关状态记在 localStorage；打开后跟随网格上报的活动单元格
 * 2. 检视器里改值走和内联编辑同一条路（待提交编辑 → SQL 预览 / 脏状态），不直接写库
 * 3. 只读结果集没有编辑入口；活动单元格越界（换了结果集）回到空态
 * Glide 是画布网格，这里换成记录 props 的桩，通过回调驱动。
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, waitFor, act, cleanup, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

interface CapturedGlideProps {
  editable: boolean;
  onActiveCellChange?: (cell: { col: number; row: number } | null) => void;
  onCellEdited: (col: number, row: number, value: string) => void;
}

const getColumns = vi.fn();
const executeQuery = vi.fn();
const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
let glideProps: CapturedGlideProps | null = null;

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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
  };
});

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return { ...actual, App: { ...actual.App, useApp: () => ({ message }) } };
});

vi.mock('../../hooks/useApi', () => ({
  useDatabase: () => ({ getColumns, executeQuery }),
}));

vi.mock('../../components/DataTable/GlideDataTable', () => ({
  GlideDataTable: (props: CapturedGlideProps) => {
    glideProps = props;
    return <div data-testid="glide-grid" />;
  },
}));

import { ResultGrid } from '../../components/SQLEditor/ResultGrid';
import { DataTable } from '../../components/DataTable';

const setActiveCell = (col: number, row: number) => {
  act(() => {
    glideProps!.onActiveCellChange?.({ col, row });
  });
};

const editInInspector = async (text: string) => {
  await userEvent.click(screen.getByTestId('inspector-edit'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  await userEvent.click(screen.getByTestId('inspector-apply'));
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  glideProps = null;
  getColumns.mockReset().mockResolvedValue([
    { column_name: 'id', data_type: 'int', column_key: 'PRI' },
    { column_name: 'name', data_type: 'varchar(20)', column_key: '' },
    { column_name: 'note', data_type: 'varchar(20)', column_key: '' },
  ]);
  executeQuery.mockReset().mockResolvedValue({ columns: [], rows: [], rows_affected: 1 });
});

describe('ResultGrid 的检视器', () => {
  const baseResult = (
    executedSql: string,
    rows: unknown[][] = [
      [1, 'a', null],
      [2, 'b', 'c'],
    ]
  ) => ({
    columns: ['id', 'name', 'note'],
    rows,
    executedSql,
  });

  it('默认关闭；打开后跟随活动单元格，开关状态记在 localStorage', async () => {
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users')}
      />
    );
    await waitFor(() => expect(screen.getByTestId('glide-grid')).toBeInTheDocument());
    expect(screen.queryByTestId('value-inspector')).toBeNull();

    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    expect(screen.getByTestId('inspector-empty')).toBeInTheDocument();
    expect(localStorage.getItem('idblink-value-inspector-open')).toBe('1');
    expect(screen.getByTestId('result-inspector-toggle').getAttribute('aria-pressed')).toBe('true');

    setActiveCell(1, 0);
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('name');
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('a');
    // 行列位置从 1 开始
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('common.inspector.position');

    setActiveCell(2, 1);
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('note');
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('c');
  });

  it('在检视器里改值：记成待提交编辑，SQL 预览出现，检视器显示改后的值', async () => {
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users WHERE id <= 2')}
      />
    );
    await waitFor(() => expect(glideProps?.editable).toBe(true));
    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    setActiveCell(1, 0);

    await editInInspector('z');

    // 和内联编辑一样：先生成待提交的 SQL，提交才写库
    await waitFor(() =>
      expect(
        screen.getByText("UPDATE `shop`.`users` SET `name` = 'z' WHERE `id` = 1;")
      ).toBeInTheDocument()
    );
    expect(executeQuery).not.toHaveBeenCalled();
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('z');
  });

  it('设为 NULL 走同一条路，写出的 SQL 带 NULL', async () => {
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users WHERE id <= 2')}
      />
    );
    await waitFor(() => expect(glideProps?.editable).toBe(true));
    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    setActiveCell(1, 1);
    await userEvent.click(screen.getByTestId('inspector-edit'));
    await userEvent.click(screen.getByTestId('inspector-set-null'));
    await waitFor(() =>
      expect(
        screen.getByText('UPDATE `shop`.`users` SET `name` = NULL WHERE `id` = 2;')
      ).toBeInTheDocument()
    );
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent('common.inspector.kinds.null');
  });

  it('编辑途中点了别的单元格：改过的内容仍记在原来那一格上', async () => {
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users WHERE id <= 2')}
      />
    );
    await waitFor(() => expect(glideProps?.editable).toBe(true));
    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    setActiveCell(1, 0);
    await userEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'z' } });
    // 没点应用，直接点到第 2 行 note 列
    setActiveCell(2, 1);
    await waitFor(() =>
      expect(
        screen.getByText("UPDATE `shop`.`users` SET `name` = 'z' WHERE `id` = 1;")
      ).toBeInTheDocument()
    );
    // 检视器已经跟着新单元格走了
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('note');
    expect(executeQuery).not.toHaveBeenCalled();
  });

  it('只读结果集（定位不到唯一的表）没有编辑入口', async () => {
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM users u JOIN orders o ON o.uid = u.id')}
      />
    );
    await waitFor(() => expect(screen.getByTestId('glide-grid')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    setActiveCell(1, 0);
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('a');
    expect(screen.queryByTestId('inspector-edit')).toBeNull();
  });

  it('换了结果集后活动单元格越界：回到空态，不显示上一份结果的值', async () => {
    const { rerender } = render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users')}
      />
    );
    await waitFor(() => expect(screen.getByTestId('glide-grid')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('result-inspector-toggle'));
    setActiveCell(1, 1);
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('b');

    rerender(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={baseResult('SELECT * FROM shop.users', [[9, 'only', null]])}
      />
    );
    expect(screen.getByTestId('inspector-empty')).toBeInTheDocument();
  });
});

describe('ResultGrid 的结果图表', () => {
  const rows: unknown[][] = [
    ['苹果', 12],
    ['梨', 30],
    ['橙子', 7],
  ];
  const chartResult = {
    columns: ['name', 'amount'],
    rows,
    executedSql: 'SELECT name, amount FROM fruits',
  };

  it('点工具栏的图表按钮在网格上方展开图表面板，数据就是结果集；再点收起，开关状态记在 localStorage', async () => {
    localStorage.setItem('idblink-result-chart-open', '0');
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={chartResult}
      />
    );
    await waitFor(() => expect(screen.getByTestId('glide-grid')).toBeInTheDocument());
    expect(screen.queryByTestId('result-chart-pane')).toBeNull();

    await userEvent.click(screen.getByTestId('result-chart-toggle'));
    const pane = screen.getByTestId('result-chart-pane');
    expect(within(pane).getByTestId('quick-chart')).toBeInTheDocument();
    // 默认配置：维度取第一个字符串列，指标取数值列
    expect(within(pane).getByText('name')).toBeInTheDocument();
    expect(within(pane).getByText('amount')).toBeInTheDocument();
    expect(screen.getByTestId('result-chart-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('idblink-result-chart-open')).toBe('1');
    // 网格还在
    expect(screen.getByTestId('glide-grid')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('result-chart-toggle'));
    expect(screen.queryByTestId('result-chart-pane')).toBeNull();
    expect(localStorage.getItem('idblink-result-chart-open')).toBe('0');
  });

  it('上次开着图表：下次直接展开；没有结果列（只有影响行数）时不画', async () => {
    localStorage.setItem('idblink-result-chart-open', '1');
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={chartResult}
      />
    );
    await waitFor(() => expect(screen.getByTestId('result-chart-pane')).toBeInTheDocument());

    cleanup();
    render(
      <ResultGrid
        isDark={false}
        connectionId="c1"
        database="hr"
        dbType="mysql"
        queryResult={{ columns: [], rows: [], rows_affected: 3 }}
      />
    );
    await waitFor(() => expect(screen.getByTestId('result-chart-toggle')).toBeInTheDocument());
    expect(screen.queryByTestId('result-chart-pane')).toBeNull();
  });
});

describe('DataTable 的检视器', () => {
  it('打开后跟随活动单元格；改值记成待提交编辑（上报脏状态），不直接写库', async () => {
    const onDirtyChange = vi.fn();
    executeQuery.mockResolvedValue({ columns: ['id', 'name'], rows: [[1, 'x']] });
    render(
      <DataTable connectionId="c1" tableName="t1" database="db1" onDirtyChange={onDirtyChange} />
    );
    await waitFor(() => expect(screen.getByTestId('glide-grid')).toBeInTheDocument());
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    await userEvent.click(screen.getByTestId('table-inspector-toggle'));
    setActiveCell(1, 0);
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('name');
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('x');

    await editInInspector('changed');
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    expect(executeQuery.mock.calls.filter(([, sql]) => /UPDATE/i.test(sql))).toHaveLength(0);
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('changed');
  });
});
