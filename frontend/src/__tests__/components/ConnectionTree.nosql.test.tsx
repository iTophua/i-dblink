import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { App } from 'antd';
import { EnhancedConnectionTree } from '../../components/ConnectionTree/EnhancedConnectionTree';
import type { ConnectionTreeProps } from '../../components/ConnectionTree/types';
import type { Connection } from '../../stores/appStore';

beforeEach(() => {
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
    name: 'Test Conn',
    db_type: 'redis',
    host: '127.0.0.1',
    port: 6379,
    username: '',
    status: 'connected',
    ...overrides,
  };
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    connections: [] as Connection[],
    groups: [],
    selectedId: null as string | null,
    selectedTableId: null as string | null,
    onSelect: vi.fn(),
    onTableSelect: vi.fn(),
    onObjectTypeSelect: vi.fn(),
    onTableOpen: vi.fn(),
    onExpand: vi.fn(),
    collapsed: false,
    searchText: '',
    expandedKeys: [] as string[],
    onExpandKeys: vi.fn(),
    connectionDatabases: {} as ConnectionTreeProps['connectionDatabases'],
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
  };
}

describe('ConnectionTree NoSQL & context menu behavior', () => {
  it('clicking a Redis DB leaf node selects both connection and database', () => {
    const props = baseProps({
      connections: [makeConn({ id: 'r1', name: 'Local Redis', db_type: 'redis' })],
      expandedKeys: ['r1'],
      connectionDatabases: {
        r1: [
          { database: 'db0', tables: [], loaded: false },
          { database: 'db1', tables: [], loaded: false },
        ],
      },
    });

    render(
      <App>
        <EnhancedConnectionTree {...props} />
      </App>
    );

    const db1Node = screen.getByTestId('database-node-db1');
    fireEvent.click(db1Node);

    expect(props.onSelect).toHaveBeenCalledWith('r1');
    expect(props.onTableSelect).toHaveBeenCalledWith(null, 'db1');
    expect(props.onObjectTypeSelect).toHaveBeenCalledWith('all', 'db1');
  });

  it('double-clicking an Elasticsearch index opens browse tab without triggering SQL table load', () => {
    const props = baseProps({
      connections: [makeConn({ id: 'es1', name: 'Prod ES', db_type: 'elasticsearch', port: 9200 })],
      expandedKeys: ['es1'],
      connectionDatabases: {
        es1: [{ database: 'orders', tables: [], loaded: false }],
      },
    });

    render(
      <App>
        <EnhancedConnectionTree {...props} />
      </App>
    );

    fireEvent.doubleClick(screen.getByTestId('database-node-orders'));

    expect(props.onBrowseDatabase).toHaveBeenCalledWith('es1', 'orders');
    expect(props.onDatabaseExpand).not.toHaveBeenCalled();
  });

  it('renders MongoDB collections folder label and hides SQL routine folders', () => {
    const props = baseProps({
      connections: [makeConn({ id: 'm1', name: 'Local Mongo', db_type: 'mongodb', port: 27017 })],
      expandedKeys: ['m1', 'db::m1::shop', 'tables::m1::shop'],
      connectionDatabases: {
        m1: [
          {
            database: 'shop',
            loaded: true,
            tables: [
              { table_name: 'users', table_type: 'COLLECTION', row_count: 10 },
              { table_name: 'orders', table_type: 'COLLECTION', row_count: 25 },
            ],
          },
        ],
      },
    });

    render(
      <App>
        <EnhancedConnectionTree {...props} />
      </App>
    );

    expect(screen.getByText(/集合 \(2\)|Collections \(2\)/)).toBeTruthy();
    expect(screen.getByTestId('table-node-users')).toBeTruthy();
    expect(screen.queryByText(/存储过程|Procedures/i)).toBeNull();
    expect(screen.queryByText(/触发器|Triggers/i)).toBeNull();
  });

  it('right-clicking a Redis DB passes dbName to onNewQuery when opening console', () => {
    const props = baseProps({
      connections: [makeConn({ id: 'r1', name: 'Local Redis', db_type: 'redis' })],
      expandedKeys: ['r1'],
      connectionDatabases: {
        r1: [{ database: 'db3', tables: [], loaded: false }],
      },
    });

    render(
      <App>
        <EnhancedConnectionTree {...props} />
      </App>
    );

    fireEvent.contextMenu(screen.getByTestId('database-node-db3').firstElementChild!);
    const openConsole = screen.getByText(/打开 Redis 控制台|Open Redis Console/i);
    fireEvent.click(openConsole);

    expect(props.onNewQuery).toHaveBeenCalledWith('r1', 'db3');
  });

  it('right-clicking a MongoDB collection shows MongoDB menu without SQL designer/dump items', () => {
    const props = baseProps({
      connections: [makeConn({ id: 'm1', name: 'Local Mongo', db_type: 'mongodb', port: 27017 })],
      expandedKeys: ['m1', 'db::m1::shop', 'tables::m1::shop'],
      connectionDatabases: {
        m1: [
          {
            database: 'shop',
            loaded: true,
            tables: [{ table_name: 'users', table_type: 'COLLECTION', row_count: 10 }],
          },
        ],
      },
    });

    render(
      <App>
        <EnhancedConnectionTree {...props} />
      </App>
    );

    fireEvent.contextMenu(screen.getByTestId('table-node-users'));

    expect(screen.getByText(/浏览文档|Browse Documents/i)).toBeTruthy();
    expect(screen.getByText(/重命名集合|Rename Collection/i)).toBeTruthy();
    expect(screen.getByText(/清空集合|Clear Collection/i)).toBeTruthy();
    expect(screen.queryByText(/设计表|Design Table/i)).toBeNull();
    expect(screen.queryByText(/转储 SQL|Dump SQL/i)).toBeNull();
  });
});
