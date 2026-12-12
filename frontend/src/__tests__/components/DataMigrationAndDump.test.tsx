import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import {
  mockGetDatabases,
  mockGetTables,
  mockGetTablesCategorized,
  mockDumpDatabaseToFile,
} from '../setupTests';
import { useAppStore } from '../../stores/appStore';
import { api } from '../../api';
import { DataMigrationDialog } from '../../components/DataMigrationDialog';
import { DumpDialog } from '../../components/DumpDialog';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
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
});

function renderWithApp(ui: React.ReactElement) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ConfigProvider>
        <App>{ui}</App>
      </ConfigProvider>
    </I18nextProvider>
  );
}

async function pickSelectOption(testId: string, optionText: string) {
  const root = screen.getByTestId(testId);
  await act(async () => {
    fireEvent.mouseDown(root.querySelector('input[role="combobox"]') ?? root);
  });
  const options = await screen.findAllByText(
    (content) => typeof content === 'string' && content.includes(optionText),
    {
      selector:
        '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
    }
  );
  await act(async () => {
    fireEvent.click(options[options.length - 1]);
  });
}

describe('DataMigrationDialog', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    mockGetDatabases.mockReset().mockResolvedValue(['db_src', 'db_dst']);
    mockGetTables.mockReset().mockResolvedValue([
      { table_name: 'users', row_count: 120 },
      { table_name: 'orders', row_count: 540 },
    ]);
    useAppStore.getState().setConnections([
      {
        id: 'c1',
        name: 'MySQL 实例',
        db_type: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        username: 'root',
        status: 'connected',
      },
      {
        id: 'c2',
        name: '离线 PG',
        db_type: 'postgresql',
        host: '127.0.0.1',
        port: 5432,
        username: 'postgres',
        status: 'disconnected',
      },
    ]);
  });

  it('allows migrating between two databases on the same connection and blocks identical db', async () => {
    renderWithApp(
      <DataMigrationDialog
        open
        onClose={vi.fn()}
        preset={{ connectionId: 'c1', database: 'db_src' }}
      />
    );

    const nextBtn = screen.getByTestId('migration-next-step0');
    expect(nextBtn).toBeDisabled();

    // 目标连接可以选择同一个连接 c1（此前 filter(c => c.id !== sourceConnId) 导致选不到！）
    await pickSelectOption('migration-target-conn', 'MySQL 实例');
    await waitFor(() => {
      expect(mockGetDatabases).toHaveBeenCalledWith('c1');
    });

    // 选成同一个库时警告并禁用下一步
    await pickSelectOption('migration-target-db', 'db_src');
    expect(await screen.findByText(/源数据库与目标数据库相同/)).toBeInTheDocument();
    expect(nextBtn).toBeDisabled();

    // 改为不同目标库后可以进入下一步选表
    await pickSelectOption('migration-target-db', 'db_dst');
    await waitFor(() => {
      expect(nextBtn).not.toBeDisabled();
    });

    fireEvent.click(nextBtn);
    expect(await screen.findByText('users')).toBeInTheDocument();
    expect(screen.getByText('orders')).toBeInTheDocument();
  });

  it('offers one-click connect prompt when picking a disconnected target connection', async () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    renderWithApp(
      <DataMigrationDialog
        open
        onClose={vi.fn()}
        preset={{ connectionId: 'c1', database: 'db_src' }}
        onConnectConnection={onConnect}
      />
    );

    await pickSelectOption('migration-target-conn', '离线 PG');
    expect(await screen.findByText(/当前连接未建立/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /连接/ }));
    expect(onConnect).toHaveBeenCalledWith('c2');
  });
});

describe('DumpDialog (Database SQL Dump)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    mockGetDatabases.mockReset().mockResolvedValue(['shop_db']);
    mockGetTablesCategorized.mockReset().mockResolvedValue({
      tables: [{ table_name: 'users' }, { table_name: 'orders' }],
      views: [{ table_name: 'v_active_users' }],
    });
    mockDumpDatabaseToFile.mockReset().mockResolvedValue({
      path: '/tmp/shop_db_structure.sql',
      tables_dumped: 2,
      views_dumped: 1,
      rows_written: 0,
      bytes_written: 2048,
      elapsed_ms: 45,
    });
    useAppStore.getState().setConnections([
      {
        id: 'c1',
        name: 'MySQL 主库',
        db_type: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        username: 'root',
        status: 'connected',
      },
    ]);
  });

  it('dumps an entire database in structure-only mode via native save path and shows summary', async () => {
    const saveSpy = vi
      .spyOn(api, 'saveSqlFileDialog')
      .mockResolvedValue('/tmp/shop_db_structure.sql');
    const onSuccess = vi.fn();

    try {
      renderWithApp(
        <DumpDialog
          open
          connectionId="c1"
          database="shop_db"
          initialMode="structure_only"
          onCancel={vi.fn()}
          onSuccess={onSuccess}
        />
      );

      expect(await screen.findByText('users')).toBeInTheDocument();
      expect(screen.getByText('orders')).toBeInTheDocument();
      expect(screen.getByText('包含视图 (1)')).toBeInTheDocument();

      const startBtn = screen.getByTestId('dump-sql-start');
      expect(startBtn).not.toBeDisabled();
      fireEvent.click(startBtn);

      await waitFor(() => {
        expect(mockDumpDatabaseToFile).toHaveBeenCalledWith(
          expect.objectContaining({
            connection_id: 'c1',
            database: 'shop_db',
            tables: [],
            include_create: true,
            include_data: false,
            include_views: true,
            path: '/tmp/shop_db_structure.sql',
          })
        );
      });

      expect(await screen.findByTestId('dump-sql-result')).toHaveTextContent('SQL 文件转储完成');
      expect(onSuccess).toHaveBeenCalledTimes(1);
    } finally {
      saveSpy.mockRestore();
    }
  });
});
