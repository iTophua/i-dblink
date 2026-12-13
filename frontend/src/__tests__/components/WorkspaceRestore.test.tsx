/**
 * 工作现场持久化与恢复：
 * 1. 重启后恢复 SQL 草稿内容，且 activeKey / 分屏 secondaryTabKeys 按新旧 key 映射还原
 * 2. 重启后恢复视图定义标签页
 * 3. SQL 正文变更通过防抖和 pagehide 写回 workspaceStore
 * 4. useConnectionManager 恢复上次选中的连接，但连接已删掉时按未选中处理
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { App } from 'antd';
import type { Connection } from '../../stores/appStore';
import { useAppStore } from '../../stores/appStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

vi.mock('../../components/SQLEditor', () => ({
  SQLEditor: ({
    tabKey,
    defaultQuery,
    onDraftChange,
  }: {
    tabKey?: string;
    defaultQuery?: string;
    onDraftChange?: (sql: string) => void;
  }) => (
    <textarea
      data-testid={`mock-sql-editor-${tabKey}`}
      defaultValue={defaultQuery || ''}
      onChange={(e) => onDraftChange?.(e.target.value)}
    />
  ),
}));

vi.mock('../../components/ViewDefinition', () => ({
  ViewDefinition: ({ viewName }: { viewName: string }) => (
    <div data-testid={`mock-view-def-${viewName}`}>{viewName}</div>
  ),
}));

import { TabPanel } from '../../components/TabPanel';
import { useConnectionManager } from '../../components/MainLayout/hooks/useConnectionManager';
import '../../i18n';

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.getState().clearWorkspace();
  useAppStore.getState().setConnections([]);
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const makeConn = (id: string, name: string): Connection =>
  ({
    id,
    name,
    db_type: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    username: 'root',
    status: 'disconnected',
    tables: {},
  }) as unknown as Connection;

describe('TabPanel 工作现场恢复与草稿保存', () => {
  it('恢复 SQL 草稿、视图定义页、激活的 SQL 标签页及分屏映射，编辑后防抖/卸载落盘', () => {
    vi.useFakeTimers();
    useAppStore.getState().setConnections([makeConn('c1', '订单库')]);
    useWorkspaceStore.getState().updateWorkspace({
      openedSqlTabs: [
        {
          key: 'sql-old-1',
          title: '查询订单',
          connectionId: 'c1',
          database: 'shop',
          content: 'SELECT * FROM orders WHERE id = 42',
        },
        {
          key: 'sql-old-2',
          title: '统计报表',
          connectionId: 'c1',
          database: 'shop',
          content: 'SELECT COUNT(*) FROM orders',
        },
      ],
      openedViewDefTabs: [
        {
          title: '视图定义: v_active_orders',
          connectionId: 'c1',
          database: 'shop',
          viewName: 'v_active_orders',
        },
      ],
      activeKey: 'sql-old-1',
      splitMode: 'horizontal',
      secondaryTabKeys: ['sql-old-2'],
      secondaryActiveKey: 'sql-old-2',
    });

    const onActiveTabChange = vi.fn();
    render(
      <App>
        <TabPanel
          selectedConnectionId="c1"
          selectedConnectionName="订单库"
          selectedTable={null}
          selectedDatabase="shop"
          onActiveTabChange={onActiveTabChange}
        />
      </App>
    );

    // 恢复出来的 SQL 草稿都原样传给了编辑器
    const editors = screen.getAllByTestId(/^mock-sql-editor-/) as HTMLTextAreaElement[];
    expect(editors.map((el) => el.value)).toContain('SELECT * FROM orders WHERE id = 42');
    expect(editors.map((el) => el.value)).toContain('SELECT COUNT(*) FROM orders');

    // 视图定义标签页标题已恢复
    expect(screen.getByText('视图定义: v_active_orders')).toBeInTheDocument();

    // 激活的仍是 sql-old-1 映射后的 SQL 标签页，没有退回 objects
    const lastActive = onActiveTabChange.mock.calls.at(-1)?.[0];
    expect(lastActive).toMatchObject({ type: 'sql', title: '查询订单' });

    // 修改草稿后超过 500ms 自动落盘到 workspaceStore，分屏 key 也换成新 key 且未被误清
    const firstEditor = editors.find((el) => el.value.includes('WHERE id = 42'))!;
    fireEvent.change(firstEditor, { target: { value: 'SELECT * FROM orders LIMIT 5' } });
    act(() => {
      vi.advanceTimersByTime(600);
    });

    const saved = useWorkspaceStore.getState();
    expect(saved.openedSqlTabs[0]?.content).toBe('SELECT * FROM orders LIMIT 5');
    expect(saved.openedViewDefTabs).toHaveLength(1);
    expect(saved.openedViewDefTabs[0]?.viewName).toBe('v_active_orders');
    expect(saved.secondaryTabKeys).toEqual([saved.openedSqlTabs[1]?.key]);
    expect(saved.secondaryActiveKey).toBe(saved.openedSqlTabs[1]?.key);
    expect(saved.activeKey).toBe(saved.openedSqlTabs[0]?.key);

    // 刚修改还没到 500ms 就触发 pagehide：立即落盘不丢最后几字
    fireEvent.change(firstEditor, { target: { value: 'SELECT NOW()' } });
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(useWorkspaceStore.getState().openedSqlTabs[0]?.content).toBe('SELECT NOW()');
  });
});

describe('useConnectionManager 恢复上次选中的连接', () => {
  it('连接仍在列表里时恢复选中；连接已删掉时按未选中处理', () => {
    useWorkspaceStore.getState().updateWorkspace({ selectedConnectionId: 'c-keep' });
    useAppStore.getState().setConnections([makeConn('c-keep', '主库')]);

    const { result, rerender } = renderHook(
      () => useConnectionManager({ tabPanelRef: { current: null } }),
      { wrapper: App }
    );
    expect(result.current.selectedConnectionId).toBe('c-keep');

    // 连接列表更新且不再包含 c-keep → 自动回退为 null
    act(() => {
      useAppStore.getState().setConnections([makeConn('c-other', '备库')]);
    });
    rerender();
    expect(result.current.selectedConnectionId).toBeNull();
  });
});
