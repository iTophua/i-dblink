import { describe, it, expect, beforeEach, vi } from 'vitest';
// 断言按 i18n key 找文案：i18n 是模块级单例，别的测试文件会把它初始化成真实词条，
// 这里的文案翻不翻译取决于执行顺序。把 t 固定成「原样返回 key」，和界面语言、加载顺序都无关
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { Dialogs } from '@wailsio/runtime';
import { OpenInFolder, SaveExportFileDialog } from '../../../bindings/idblink/backend/app';
import { MongoBrowser } from '../../components/MongoBrowser';
import { MongoExportDialog } from '../../components/MongoBrowser/MongoExportDialog';
import { MongoImportDialog } from '../../components/MongoBrowser/MongoImportDialog';
import {
  mockMongoExportCollectionToFileCtx,
  mockMongoFindDocuments,
  mockMongoImportFileCtx,
  withCancel,
} from '../setupTests';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView = vi.fn();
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

describe('MongoExportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/tmp/users.jsonl');
    vi.mocked(OpenInFolder).mockResolvedValue(undefined);
    mockMongoExportCollectionToFileCtx.mockResolvedValue({
      path: '/tmp/users.jsonl',
      rows: 1250,
      bytes: 2048,
      duration_ms: 350,
      truncated: false,
    });
  });

  it('opens save dialog when running without a chosen path and passes options to backend', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/tmp/export_no_ext');
    const onExported = vi.fn();
    render(
      <AntdApp>
        <MongoExportDialog
          connectionId="m1"
          database="shop"
          collection="users"
          onClose={vi.fn()}
          onExported={onExported}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalledWith(
        expect.stringMatching(/^users-\d{8}-\d{6}\.jsonl$/),
        'jsonl'
      );
      expect(mockMongoExportCollectionToFileCtx).toHaveBeenCalledWith(
        'm1',
        'shop',
        'users',
        {
          filter: '',
          projection: '',
          sort: '',
          limit: 0,
          format: 'jsonl',
        },
        '/tmp/export_no_ext.jsonl'
      );
    });

    expect(await screen.findByTestId('mongo-export-outcome')).toBeInTheDocument();
    expect(onExported).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/tmp/users.jsonl', rows: 1250 })
    );
  });

  it('does nothing when the user cancels the save dialog on one-click run', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValue('');
    render(
      <AntdApp>
        <MongoExportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalledTimes(1);
    });
    expect(mockMongoExportCollectionToFileCtx).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mongo-export-outcome')).not.toBeInTheDocument();
  });

  it('disables run button and shows validation hint when filter is not a valid JSON object', () => {
    render(
      <AntdApp>
        <MongoExportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    const filterInput = screen.getByTestId('mongo-export-filter');
    fireEvent.change(filterInput, { target: { value: '[1, 2]' } });

    expect(screen.getByTestId('mongo-export-run')).toBeDisabled();
    expect(screen.getByTestId('mongo-export-filter-error')).toBeInTheDocument();

    fireEvent.change(filterInput, { target: { value: '{"active": true}' } });
    expect(screen.getByTestId('mongo-export-run')).not.toBeDisabled();
    expect(screen.queryByTestId('mongo-export-filter-error')).not.toBeInTheDocument();
  });

  it('switches format to csv, clears previous path, and requests .csv file stem', async () => {
    vi.mocked(SaveExportFileDialog)
      .mockResolvedValueOnce('/tmp/first.jsonl')
      .mockResolvedValueOnce('/tmp/second.csv');

    render(
      <AntdApp>
        <MongoExportDialog
          connectionId="m1"
          database="shop"
          collection="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-export-pick-path'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-export-path')).toHaveValue('/tmp/first.jsonl');
    });

    const formatSegmented = screen.getByTestId('mongo-export-format');
    fireEvent.click(within(formatSegmented).getByText('common.mongoTransfer.formatCsv'));

    expect(screen.getByTestId('mongo-export-path')).toHaveValue('');

    fireEvent.click(screen.getByTestId('mongo-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenLastCalledWith(
        expect.stringMatching(/^orders-\d{8}-\d{6}\.csv$/),
        'csv'
      );
      expect(mockMongoExportCollectionToFileCtx).toHaveBeenCalledWith(
        'm1',
        'shop',
        'orders',
        expect.objectContaining({ format: 'csv' }),
        '/tmp/second.csv'
      );
    });
  });

  it('renders export stats, truncated note, path, and reveals file in folder', async () => {
    mockMongoExportCollectionToFileCtx.mockResolvedValue({
      path: '/tmp/limited.jsonl',
      rows: 1250,
      bytes: 2048,
      duration_ms: 1500,
      truncated: true,
    });
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/tmp/limited.jsonl');

    render(
      <AntdApp>
        <MongoExportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-export-run'));

    const outcome = await screen.findByTestId('mongo-export-outcome');
    expect(outcome).toHaveTextContent('1,250');
    expect(outcome).toHaveTextContent('2 KB');
    expect(outcome).toHaveTextContent('1.5 s');
    expect(outcome).toHaveTextContent('common.mongoTransfer.exportTruncatedNote');
    expect(screen.getByTestId('mongo-export-path')).toHaveTextContent('/tmp/limited.jsonl');

    fireEvent.click(screen.getByTestId('mongo-export-reveal'));
    await waitFor(() => {
      expect(OpenInFolder).toHaveBeenCalledWith('/tmp/limited.jsonl');
    });
  });

  it('cancels an in-flight export via task cancel spy and shows cancelled alert', async () => {
    const cancelSpy = vi.fn();
    mockMongoExportCollectionToFileCtx.mockImplementation(() =>
      withCancel(new Promise(() => {}), cancelSpy)
    );
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/tmp/slow.jsonl');

    render(
      <AntdApp>
        <MongoExportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-export-run'));

    const cancelBtn = await screen.findByTestId('mongo-export-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('mongo-export-cancelled')).toBeInTheDocument();
    expect(screen.queryByTestId('mongo-export-outcome')).not.toBeInTheDocument();
  });
});

describe('MongoImportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/tmp/users.jsonl');
    mockMongoImportFileCtx.mockResolvedValue({
      path: '/tmp/users.jsonl',
      read: 10,
      inserted: 10,
      modified: 0,
      failed: 0,
      duration_ms: 120,
      errors: [],
      aborted: false,
    });
  });

  it('keeps run disabled until a file is picked and detects csv vs auto format', async () => {
    vi.mocked(Dialogs.OpenFile)
      .mockResolvedValueOnce('/tmp/users.csv')
      .mockResolvedValueOnce('/tmp/users.dump');

    render(
      <AntdApp>
        <MongoImportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    expect(screen.getByTestId('mongo-import-run')).toBeDisabled();

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-file')).toHaveValue('users.csv');
    });
    expect(screen.getByTestId('mongo-import-format-tag')).toHaveTextContent('CSV');
    expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-file')).toHaveValue('users.dump');
    });
    expect(screen.getByTestId('mongo-import-format-tag')).toHaveTextContent(
      'common.mongoTransfer.formatAuto'
    );
  });

  it('sends configured mode, upsert keys, dropFirst, stopOnError, batch size, and target collection', async () => {
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/tmp/orders.csv');

    render(
      <AntdApp>
        <MongoImportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-file')).toHaveValue('orders.csv');
    });

    fireEvent.change(screen.getByTestId('mongo-import-collection'), {
      target: { value: 'orders_v2' },
    });

    const modeSegmented = screen.getByTestId('mongo-import-mode');
    fireEvent.click(within(modeSegmented).getByText('common.mongoTransfer.modeUpsert'));

    fireEvent.change(screen.getByTestId('mongo-import-upsert-keys'), {
      target: { value: 'email, tenant_id, email' },
    });

    fireEvent.click(screen.getByTestId('mongo-import-stop-on-error'));
    fireEvent.click(screen.getByTestId('mongo-import-drop-first'));

    const batchInput = screen.getByTestId('mongo-import-batch');
    fireEvent.change(batchInput, { target: { value: '1000' } });

    fireEvent.click(screen.getByTestId('mongo-import-run'));

    await waitFor(() => {
      expect(mockMongoImportFileCtx).toHaveBeenCalledWith('m1', 'shop', 'orders_v2', {
        path: '/tmp/orders.csv',
        format: 'csv',
        mode: 'upsert',
        upsertKeys: ['email', 'tenant_id'],
        stopOnError: true,
        dropFirst: true,
        batchSize: 1000,
      });
    });
  });

  it('renders partial failure errors with danger stat tone and warning note', async () => {
    mockMongoImportFileCtx.mockResolvedValue({
      path: '/tmp/users.jsonl',
      read: 10,
      inserted: 8,
      modified: 0,
      failed: 2,
      duration_ms: 90,
      errors: ['line 3: invalid json', 'line 8: duplicate _id'],
      aborted: false,
    });

    render(
      <AntdApp>
        <MongoImportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('mongo-import-run'));

    const outcome = await screen.findByTestId('mongo-import-outcome');
    expect(outcome).toHaveTextContent('common.mongoTransfer.importFailedNote');
    expect(outcome.querySelector('.xf-stat.is-danger')).toHaveTextContent('2');
    const errorsEl = screen.getByTestId('mongo-import-errors');
    expect(errorsEl).toHaveTextContent('line 3: invalid json');
    expect(errorsEl).toHaveTextContent('line 8: duplicate _id');
  });

  it('renders aborted note when dropFirst import aborts', async () => {
    mockMongoImportFileCtx.mockResolvedValue({
      path: '/tmp/users.jsonl',
      read: 5,
      inserted: 0,
      modified: 0,
      failed: 1,
      duration_ms: 60,
      errors: ['aborted: 1 document failed, original collection untouched'],
      aborted: true,
    });

    render(
      <AntdApp>
        <MongoImportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('mongo-import-run'));

    const outcome = await screen.findByTestId('mongo-import-outcome');
    expect(outcome).toHaveTextContent('common.transfer.abortedNote');
    // 中止时的失败明细也照常列出
    expect(screen.getByTestId('mongo-import-errors').textContent).toContain(
      'original collection untouched'
    );
  });

  it('calls onImported with result and notifies onClose(true) when closing after done', async () => {
    const result = {
      path: '/tmp/users.jsonl',
      read: 4,
      inserted: 4,
      modified: 0,
      failed: 0,
      duration_ms: 45,
      errors: [],
      aborted: false,
    };
    mockMongoImportFileCtx.mockResolvedValue(result);
    const onImported = vi.fn();
    const onClose = vi.fn();

    render(
      <AntdApp>
        <MongoImportDialog
          connectionId="m1"
          database="shop"
          collection="users"
          onClose={onClose}
          onImported={onImported}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('mongo-import-run'));
    const closeBtn = await screen.findByTestId('mongo-import-close');
    fireEvent.click(closeBtn);

    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(result);
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('cancels an in-flight import and displays dropFirst-aware cancel note', async () => {
    const cancelSpy = vi.fn();
    mockMongoImportFileCtx.mockImplementation(() => withCancel(new Promise(() => {}), cancelSpy));

    render(
      <AntdApp>
        <MongoImportDialog connectionId="m1" database="shop" collection="users" onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('mongo-import-drop-first'));
    fireEvent.click(screen.getByTestId('mongo-import-run'));

    const cancelBtn = await screen.findByTestId('mongo-import-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    const cancelled = await screen.findByTestId('mongo-import-cancelled');
    expect(cancelled).toHaveTextContent('common.mongoTransfer.cancelDropFirstNote');
  });
});

describe('MongoBrowser toolbar transfer wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMongoFindDocuments.mockResolvedValue({
      documents: [],
      columns: [],
      total: 0,
      execution_time_ms: 2,
    });
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/tmp/users.jsonl');
    mockMongoImportFileCtx.mockResolvedValue({
      path: '/tmp/users.jsonl',
      read: 2,
      inserted: 2,
      modified: 0,
      failed: 0,
      duration_ms: 20,
      errors: [],
      aborted: false,
    });
  });

  it('opens export and import dialogs from toolbar and refreshes after import closes', async () => {
    render(
      <AntdApp>
        <MongoBrowser connectionId="m1" database="shop" collection="users" />
      </AntdApp>
    );

    await waitFor(() => {
      expect(mockMongoFindDocuments).toHaveBeenCalledTimes(1);
    });

    // 打开导出弹窗并关闭：不刷新文档列表
    fireEvent.click(screen.getByTestId('mongo-export-btn'));
    expect(await screen.findByTestId('mongo-export-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mongo-export-dismiss'));
    await waitFor(() => {
      expect(screen.queryByTestId('mongo-export-dialog')).not.toBeInTheDocument();
    });
    expect(mockMongoFindDocuments).toHaveBeenCalledTimes(1);

    // 打开导入弹窗、执行完成后关闭：触发刷新
    fireEvent.click(screen.getByTestId('mongo-import-btn'));
    expect(await screen.findByTestId('mongo-import-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mongo-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('mongo-import-run')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('mongo-import-run'));
    fireEvent.click(await screen.findByTestId('mongo-import-close'));

    await waitFor(() => {
      expect(mockMongoFindDocuments).toHaveBeenCalledTimes(2);
    });
  });
});
