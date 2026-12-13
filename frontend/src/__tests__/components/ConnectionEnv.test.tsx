/**
 * 连接的环境标签与只读保护在界面上的三处落点，以及右键菜单里的只读快捷开关。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { EnhancedConnectionTree } from '../../components/ConnectionTree/EnhancedConnectionTree';
import { StatusBar } from '../../components/StatusBar';
import type { ConnectionTreeProps } from '../../components/ConnectionTree/types';
import type { Connection } from '../../stores/appStore';
import { useAppStore } from '../../stores/appStore';
import { mockSetConnectionOptions } from '../setupTests';

const t = (key: string) => key;
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});

beforeEach(() => {
  vi.clearAllMocks();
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

function makeConn(overrides: Partial<Connection>): Connection {
  return {
    id: 'conn-1',
    name: '主库',
    db_type: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    username: 'u',
    status: 'connected',
    ...overrides,
  };
}

function treeProps(overrides: Partial<ConnectionTreeProps> = {}): ConnectionTreeProps {
  return {
    connections: [] as Connection[],
    groups: [],
    selectedId: null,
    selectedTableId: null,
    onSelect: vi.fn(),
    onTableSelect: vi.fn(),
    onObjectTypeSelect: vi.fn(),
    onTableOpen: vi.fn(),
    onExpand: vi.fn(),
    collapsed: false,
    searchText: '',
    expandedKeys: [],
    onExpandKeys: vi.fn(),
    connectionDatabases: {},
    isLoading: false,
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onEditConnection: vi.fn(),
    onDeleteConnection: vi.fn(),
    onNewQuery: vi.fn(),
    onBrowseDatabase: vi.fn(),
    onDatabaseExpand: vi.fn(),
    onDatabaseRefresh: vi.fn(),
    onTableExpand: vi.fn(),
    onSaveConnection: vi.fn().mockResolvedValue(undefined),
    onSaveGroup: vi.fn(),
    onDeleteGroup: vi.fn(),
    ...overrides,
  } as unknown as ConnectionTreeProps;
}

const renderTree = (connections: Connection[]) => {
  const props = treeProps({ connections });
  render(
    <App>
      <EnhancedConnectionTree {...props} />
    </App>
  );
  return props;
};

describe('连接树上的环境徽标与只读锁', () => {
  it('生产环境 + 只读：名称后面跟着环境徽标和锁', () => {
    renderTree([makeConn({ environment: 'prod', read_only: true })]);
    const row = screen.getByTestId('connection-item-conn-1');
    expect(row.textContent).toContain('common.connectionEnv.prodShort');
    expect(row.querySelector('[aria-label="common.connectionEnv.readOnly"]')).toBeTruthy();
  });

  it('没设环境、不是只读：两个标记都不出现', () => {
    renderTree([makeConn({})]);
    const row = screen.getByTestId('connection-item-conn-1');
    expect(row.textContent).not.toContain('common.connectionEnv.');
    expect(row.querySelector('[aria-label="common.connectionEnv.readOnly"]')).toBeNull();
  });

  it('设了环境但可写：只有徽标，没有锁', () => {
    renderTree([makeConn({ environment: 'dev', read_only: false })]);
    const row = screen.getByTestId('connection-item-conn-1');
    expect(row.textContent).toContain('common.connectionEnv.devShort');
    expect(row.querySelector('[aria-label="common.connectionEnv.readOnly"]')).toBeNull();
  });
});

describe('右键菜单里的只读快捷开关', () => {
  it('只读连接上显示「关闭只读模式」，点了调接口并更新本地连接', async () => {
    const conn = makeConn({ id: 'ro', name: '生产只读', environment: 'prod', read_only: true });
    useAppStore.getState().setConnections([conn]);
    renderTree([conn]);

    fireEvent.contextMenu(screen.getByTestId('connection-item-ro').firstElementChild!);
    const turnOff = await screen.findByText('common.connectionEnv.disableReadOnly');
    await act(async () => {
      fireEvent.click(turnOff);
    });

    await waitFor(() => {
      expect(mockSetConnectionOptions).toHaveBeenCalledWith('ro', 'prod', false);
    });
    expect(useAppStore.getState().connections.find((c) => c.id === 'ro')?.read_only).toBe(false);
  });

  it('可写连接上显示「开启只读模式」', async () => {
    const conn = makeConn({ id: 'rw', environment: '', read_only: false });
    useAppStore.getState().setConnections([conn]);
    renderTree([conn]);

    fireEvent.contextMenu(screen.getByTestId('connection-item-rw').firstElementChild!);
    const turnOn = await screen.findByText('common.connectionEnv.enableReadOnly');
    await act(async () => {
      fireEvent.click(turnOn);
    });

    await waitFor(() => {
      expect(mockSetConnectionOptions).toHaveBeenCalledWith('rw', '', true);
    });
    expect(useAppStore.getState().connections.find((c) => c.id === 'rw')?.read_only).toBe(true);
  });
});

describe('状态栏', () => {
  const renderStatusBar = (conn: Connection) =>
    render(
      <App>
        <StatusBar
          selectedConnectionId={conn.id}
          connections={[conn]}
          selectedTable={null}
          appVersion="0.1.3"
        />
      </App>
    );

  it('选中生产只读连接时显示环境标签和只读标签', async () => {
    renderStatusBar(makeConn({ environment: 'prod', read_only: true }));
    expect((await screen.findByTestId('status-environment')).textContent).toBe(
      'common.connectionEnv.prod'
    );
    expect(screen.getByTestId('status-read-only').textContent).toContain(
      'common.connectionEnv.readOnly'
    );
  });

  it('没设环境、不是只读时两个标签都不出现', () => {
    renderStatusBar(makeConn({}));
    expect(screen.queryByTestId('status-environment')).toBeNull();
    expect(screen.queryByTestId('status-read-only')).toBeNull();
  });
});
