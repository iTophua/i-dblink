import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { BackupRestoreDialog } from '../../components/BackupRestoreDialog';
import { useAppStore } from '../../stores/appStore';
import {
  mockCheckBackupTool,
  mockBackupDatabaseWithOptions,
  mockRestoreDatabaseWithOptions,
  mockSaveBackupFileDialog,
  mockOpenBackupFileDialog,
  mockGetDatabases,
  mockGetTablesCategorized,
} from '../setupTests';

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
  useAppStore.setState({
    connections: [
      {
        id: 'tidb-1',
        name: 'Prod TiDB',
        db_type: 'tidb',
        host: '127.0.0.1',
        port: 4000,
        username: 'root',
        database: 'shop',
        status: 'connected',
      },
      {
        id: 'mongo-1',
        name: 'Local Mongo',
        db_type: 'mongodb',
        host: '127.0.0.1',
        port: 27017,
        username: '',
        database: 'app',
        status: 'connected',
      },
    ],
  });
});

describe('BackupRestoreDialog', () => {
  it('supports TiDB with built-in engine without requiring manual CLI check, picks native save path, and runs compressed backup', async () => {
    mockCheckBackupTool.mockResolvedValue({
      available: true,
      builtin_supported: true,
      cli_available: false,
      cli_tool_name: 'mysqldump',
      default_ext: '.sql',
    });
    mockGetDatabases.mockResolvedValue(['shop', 'test']);
    mockGetTablesCategorized.mockResolvedValue({
      tables: [
        { table_name: 'users', table_type: 'BASE TABLE' },
        { table_name: 'orders', table_type: 'BASE TABLE' },
      ],
      views: [],
    });
    mockSaveBackupFileDialog.mockResolvedValue('/tmp/shop.sql.gz');

    const onSuccess = vi.fn();
    render(
      <App>
        <BackupRestoreDialog
          open
          mode="backup"
          connectionId="tidb-1"
          dbType="tidb"
          database="shop"
          onCancel={vi.fn()}
          onSuccess={onSuccess}
        />
      </App>
    );

    // 打开即自动就绪，展示内置引擎与勾选压缩后调用原生保存对话框
    await waitFor(() => {
      expect(mockCheckBackupTool).toHaveBeenCalledWith('tidb');
    });

    fireEvent.click(screen.getByTestId('backup-compress-checkbox'));
    fireEvent.click(screen.getByTestId('backup-pick-file-btn'));

    await waitFor(() => {
      expect(mockSaveBackupFileDialog).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByTestId('backup-restore-submit'));

    await waitFor(() => {
      expect(mockBackupDatabaseWithOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          connection_id: 'tidb-1',
          database: 'shop',
          compress: true,
          engine: 'builtin',
          file_path: '/tmp/shop.sql.gz',
        })
      );
      expect(onSuccess).toHaveBeenCalled();
    });
  });

  it('supports MongoDB restore with native file picker and restoreWithOptions', async () => {
    mockCheckBackupTool.mockResolvedValue({
      available: true,
      builtin_supported: true,
      default_ext: '.json.gz',
    });
    mockGetDatabases.mockResolvedValue(['app']);
    mockOpenBackupFileDialog.mockResolvedValue('/tmp/app.json.gz');

    const onSuccess = vi.fn();
    render(
      <App>
        <BackupRestoreDialog
          open
          mode="restore"
          connectionId="mongo-1"
          dbType="mongodb"
          database="app"
          onCancel={vi.fn()}
          onSuccess={onSuccess}
        />
      </App>
    );

    fireEvent.click(screen.getByTestId('backup-pick-file-btn'));
    await waitFor(() => {
      expect(mockOpenBackupFileDialog).toHaveBeenCalledWith('mongodb');
    });

    fireEvent.click(screen.getByTestId('backup-restore-submit'));
    await waitFor(() => {
      expect(mockRestoreDatabaseWithOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          connection_id: 'mongo-1',
          database: 'app',
          file_path: '/tmp/app.json.gz',
          engine: 'builtin',
        })
      );
      expect(onSuccess).toHaveBeenCalled();
    });
  });
});
