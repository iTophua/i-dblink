import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { Dialogs } from '@wailsio/runtime';
import { SaveExportFileDialog } from '../../../bindings/idblink/backend/app';
import { RedisBrowser } from '../../components/RedisBrowser';
import { RedisExportDialog } from '../../components/RedisBrowser/RedisExportDialog';
import { RedisImportDialog } from '../../components/RedisBrowser/RedisImportDialog';
import { RedisBigKeyDialog } from '../../components/RedisBrowser/RedisBigKeyDialog';
import {
  mockRedisAnalyzeBigKeysCtx,
  mockRedisExportKeysToFileCtx,
  mockRedisGetKey,
  mockRedisImportFileCtx,
  mockRedisListDatabases,
  mockRedisScanKeys,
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

const writeTextMock = vi.fn().mockResolvedValue(undefined);
Object.defineProperty(navigator, 'clipboard', {
  writable: true,
  configurable: true,
  value: { writeText: writeTextMock },
});

const SAMPLE_DBS = [
  { index: 0, label: 'db0 (12)' },
  { index: 1, label: 'db1 (3)' },
];

/** antd 6 Select：展开点击 combobox，按可见选项索引选择（与界面语言无关） */
async function selectAntdOptionByIndex(testId: string, optionIndex: number) {
  const selectRoot = screen.getByTestId(testId);
  const combobox = within(selectRoot).getByRole('combobox');
  fireEvent.mouseDown(combobox);
  await waitFor(() => {
    const dropdowns = Array.from(document.querySelectorAll('.ant-select-dropdown')).filter(
      (d) => !d.classList.contains('ant-select-dropdown-hidden')
    );
    expect(dropdowns.length).toBeGreaterThan(0);
    const items = dropdowns[dropdowns.length - 1].querySelectorAll('.ant-select-item-option');
    expect(items.length).toBeGreaterThan(optionIndex);
    fireEvent.click(items[optionIndex]);
  });
}

/** antd 6 Segmented：按选项索引切换（与界面语言无关） */
function clickSegmentedByIndex(testId: string, optionIndex: number) {
  const root = screen.getByTestId(testId);
  const items = root.querySelectorAll('.ant-segmented-item-label');
  expect(items.length).toBeGreaterThan(optionIndex);
  fireEvent.click(items[optionIndex] as HTMLElement);
}

describe('RedisExportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/tmp/redis-out.json');
    mockRedisExportKeysToFileCtx.mockResolvedValue({
      path: '/tmp/redis-out.json',
      rows: 1234,
      bytes: 2048,
      duration_ms: 85,
      truncated: false,
    });
  });

  it('opens save dialog when path is empty, passes export options, and renders outcome', async () => {
    const onExported = vi.fn();
    render(
      <AntdApp>
        <RedisExportDialog
          connectionId="r1"
          db={0}
          defaultPattern="user:*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
          onExported={onExported}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalledWith(
        expect.stringMatching(/^redis-db0-\d{8}-\d{6}\.json$/),
        'json'
      );
      expect(mockRedisExportKeysToFileCtx).toHaveBeenCalledWith(
        'r1',
        {
          db: 0,
          pattern: 'user:*',
          keys: null,
          format: 'json',
          includeTtl: true,
          limit: 0,
          maxElementsPerKey: 0,
        },
        '/tmp/redis-out.json'
      );
    });

    expect(await screen.findByTestId('redis-export-outcome')).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('2 KB')).toBeInTheDocument();
    expect(screen.getByTestId('redis-export-path')).toHaveTextContent('/tmp/redis-out.json');
    expect(onExported).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/tmp/redis-out.json', rows: 1234 })
    );
  });

  it('treats cancelled save dialog as no-op', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValue('');
    render(
      <AntdApp>
        <RedisExportDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalled();
    });
    expect(mockRedisExportKeysToFileCtx).not.toHaveBeenCalled();
    expect(screen.getByTestId('redis-export-run')).toBeInTheDocument();
  });

  it('switching format to commands clears picked path and uses redis format', async () => {
    vi.mocked(SaveExportFileDialog)
      .mockResolvedValueOnce('/tmp/first.json')
      .mockResolvedValueOnce('/tmp/commands-out.redis');
    mockRedisExportKeysToFileCtx.mockResolvedValue({
      path: '/tmp/commands-out.redis',
      rows: 5,
      bytes: 512,
      duration_ms: 12,
      truncated: true,
    });

    render(
      <AntdApp>
        <RedisExportDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    // 先选一个 json 路径
    fireEvent.click(screen.getByTestId('redis-export-pick-path'));
    await waitFor(() => {
      expect(screen.getByTestId('redis-export-path')).toHaveValue('/tmp/first.json');
    });

    // 切到 commands：旧路径被清空
    clickSegmentedByIndex('redis-export-format', 1);
    expect(screen.getByTestId('redis-export-path')).toHaveValue('');

    // 关闭 TTL 并设置 limit / maxElementsPerKey
    fireEvent.click(screen.getByTestId('redis-export-ttl'));
    fireEvent.change(screen.getByTestId('redis-export-limit'), { target: { value: '50' } });
    fireEvent.change(screen.getByTestId('redis-export-max-elements'), { target: { value: '20' } });

    fireEvent.click(screen.getByTestId('redis-export-run'));

    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenLastCalledWith(
        expect.stringMatching(/^redis-db0-\d{8}-\d{6}\.redis$/),
        'redis'
      );
      expect(mockRedisExportKeysToFileCtx).toHaveBeenCalledWith(
        'r1',
        {
          db: 0,
          pattern: '*',
          keys: null,
          format: 'commands',
          includeTtl: false,
          limit: 50,
          maxElementsPerKey: 20,
        },
        '/tmp/commands-out.redis'
      );
    });
  });

  it('disables run button when limit is invalid', () => {
    render(
      <AntdApp>
        <RedisExportDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    const runBtn = screen.getByTestId('redis-export-run');
    expect(runBtn).not.toBeDisabled();

    const limitInput = screen.getByTestId('redis-export-limit');
    fireEvent.change(limitInput, { target: { value: '-1' } });
    expect(runBtn).toBeDisabled();

    fireEvent.change(limitInput, { target: { value: 'abc' } });
    expect(runBtn).toBeDisabled();

    fireEvent.change(limitInput, { target: { value: '1.5' } });
    expect(runBtn).toBeDisabled();

    fireEvent.change(limitInput, { target: { value: '100' } });
    expect(runBtn).not.toBeDisabled();
  });

  it('cancels running export and invokes cancel spy', async () => {
    const cancelSpy = vi.fn();
    mockRedisExportKeysToFileCtx.mockReturnValue(withCancel(new Promise(() => {}), cancelSpy));

    render(
      <AntdApp>
        <RedisExportDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-export-run'));
    const cancelBtn = await screen.findByTestId('redis-export-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('redis-export-cancelled')).toBeInTheDocument();
  });
});

describe('RedisImportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/tmp/redis-export.json');
    mockRedisImportFileCtx.mockResolvedValue({
      path: '/tmp/redis-export.json',
      read: 10,
      inserted: 8,
      modified: 2,
      failed: 0,
      duration_ms: 42,
      errors: [],
      aborted: false,
    });
  });

  it('disables run without a file and passes db / mode / ttlMode / batch options', async () => {
    render(
      <AntdApp>
        <RedisImportDialog connectionId="r1" db={0} dbs={SAMPLE_DBS} onClose={vi.fn()} />
      </AntdApp>
    );

    const runBtn = screen.getByTestId('redis-import-run');
    expect(runBtn).toBeDisabled();

    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('redis-import-file')).toHaveValue('redis-export.json');
    });
    expect(runBtn).not.toBeDisabled();

    // 非法批量大小会禁用提交
    const batchInput = screen.getByTestId('redis-import-batch');
    fireEvent.change(batchInput, { target: { value: '0' } });
    expect(runBtn).toBeDisabled();
    fireEvent.change(batchInput, { target: { value: '5001' } });
    expect(runBtn).toBeDisabled();
    fireEvent.change(batchInput, { target: { value: '500' } });
    expect(runBtn).not.toBeDisabled();

    await selectAntdOptionByIndex('redis-import-db', 1);
    clickSegmentedByIndex('redis-import-mode', 1);
    await selectAntdOptionByIndex('redis-import-ttl', 1);

    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(mockRedisImportFileCtx).toHaveBeenCalledWith('r1', {
        path: '/tmp/redis-export.json',
        db: 1,
        mode: 'skip',
        flushDb: false,
        ttlMode: 'keep',
        batchSize: 500,
      });
    });
  });

  it('requires confirm modal before calling backend when flushDb is enabled', async () => {
    render(
      <AntdApp>
        <RedisImportDialog connectionId="r1" db={0} dbs={SAMPLE_DBS} onClose={vi.fn()} />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => {
      expect(screen.getByTestId('redis-import-run')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('redis-import-flush'));
    fireEvent.click(screen.getByTestId('redis-import-run'));

    // 确认前绝不调后端
    expect(mockRedisImportFileCtx).not.toHaveBeenCalled();

    // 找到确认弹窗的危险主按钮并确认
    const confirmModal = await waitFor(() => {
      const el = document.querySelector('.ant-modal-confirm');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const okBtn = within(confirmModal)
      .getAllByRole('button')
      .find((b) => b.className.includes('ant-btn-dangerous'));
    expect(okBtn).toBeDefined();
    fireEvent.click(okBtn!);

    await waitFor(() => {
      expect(mockRedisImportFileCtx).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ flushDb: true, path: '/tmp/redis-export.json' })
      );
    });
  });

  it('renders error details for partial failure and calls onImported on close after done', async () => {
    const partialResult = {
      path: '/tmp/redis-export.json',
      read: 10,
      inserted: 7,
      modified: 0,
      failed: 3,
      duration_ms: 60,
      errors: ['line 2: bad key', 'line 5: invalid base64'],
      aborted: false,
    };
    mockRedisImportFileCtx.mockResolvedValue(partialResult);
    const onImported = vi.fn();
    const onClose = vi.fn();

    render(
      <AntdApp>
        <RedisImportDialog
          connectionId="r1"
          db={0}
          dbs={SAMPLE_DBS}
          onClose={onClose}
          onImported={onImported}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => expect(screen.getByTestId('redis-import-run')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('redis-import-run'));

    const errorsPre = await screen.findByTestId('redis-import-errors');
    expect(errorsPre).toHaveTextContent('line 2: bad key');
    expect(errorsPre).toHaveTextContent('line 5: invalid base64');
    expect(onImported).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('redis-import-close'));
    expect(onImported).toHaveBeenCalledWith(partialResult);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cancels running import and shows cancelled alert', async () => {
    const cancelSpy = vi.fn();
    mockRedisImportFileCtx.mockReturnValue(withCancel(new Promise(() => {}), cancelSpy));

    render(
      <AntdApp>
        <RedisImportDialog
          connectionId="r1"
          db={0}
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => expect(screen.getByTestId('redis-import-run')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('redis-import-run'));

    const cancelBtn = await screen.findByTestId('redis-import-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('redis-import-cancelled')).toBeInTheDocument();
  });

  it('没跑就关窗不通知外部；跑过（取消）之后关窗要刷新——取消前写进去的键还在', async () => {
    const onImported = vi.fn();
    mockRedisImportFileCtx.mockReturnValue(withCancel(new Promise(() => {}), vi.fn()));
    const { unmount } = render(
      <AntdApp>
        <RedisImportDialog
          connectionId="r1"
          db={0}
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
          onImported={onImported}
        />
      </AntdApp>
    );
    fireEvent.click(screen.getByTestId('redis-import-dismiss'));
    expect(onImported).not.toHaveBeenCalled();
    unmount();

    render(
      <AntdApp>
        <RedisImportDialog
          connectionId="r1"
          db={0}
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
          onImported={onImported}
        />
      </AntdApp>
    );
    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => expect(screen.getByTestId('redis-import-run')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('redis-import-run'));
    fireEvent.click(await screen.findByTestId('redis-import-cancel-run'));
    expect(onImported).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('redis-import-close'));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported.mock.calls[0][0]).toBeNull();
  });
});

describe('RedisBigKeyDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisAnalyzeBigKeysCtx.mockResolvedValue({
      keys: [
        {
          key: 'big:hash',
          type: 'hash',
          encoding: 'hashtable',
          elements: 5000,
          bytes: 120000,
          memory: 262144, // 256 KB
          ttl: -1,
        },
        {
          key: 'big:str',
          type: 'string',
          encoding: 'raw',
          elements: 2048,
          bytes: 2048, // 2 KB (memory=0 回落到 bytes)
          memory: 0,
          ttl: 90,
        },
      ],
      byType: [
        { type: 'hash', count: 1, bytes: 120000, memory: 262144 },
        { type: 'string', count: 1, bytes: 2048, memory: 0 },
      ],
      scanned: 1000,
      truncated: true,
      skipped: 2,
      duration_ms: 150,
      note: 'MEMORY USAGE unavailable on some keys',
    });
  });

  it('renders sorted rows, formatted memory/fallback sizes, truncated warning, and handles view/copy', async () => {
    const onViewKey = vi.fn();
    render(
      <AntdApp>
        <RedisBigKeyDialog
          connectionId="r1"
          db={0}
          defaultPattern="big:*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
          onViewKey={onViewKey}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('redis-bigkey-topn'), { target: { value: '50' } });
    fireEvent.change(screen.getByTestId('redis-bigkey-max-keys'), { target: { value: '1000' } });
    fireEvent.click(screen.getByTestId('redis-bigkey-run'));

    await waitFor(() => {
      expect(mockRedisAnalyzeBigKeysCtx).toHaveBeenCalledWith('r1', {
        db: 0,
        pattern: 'big:*',
        sampleCount: 0,
        topN: 50,
        useMemory: true,
        maxKeys: 1000,
      });
    });

    const tableWrap = await screen.findByTestId('redis-bigkey-table');
    expect(screen.getByTestId('redis-bigkey-summary')).toBeInTheDocument();
    expect(screen.getByTestId('redis-bigkey-truncated')).toBeInTheDocument();
    expect(screen.getByTestId('redis-bigkey-note')).toHaveTextContent(
      'MEMORY USAGE unavailable on some keys'
    );

    // 验证行顺序与大小格式化（memory > 0 取 256 KB，memory === 0 回落到 bytes 2 KB）
    const bodyRows = tableWrap.querySelectorAll('tbody tr.ant-table-row');
    expect(bodyRows).toHaveLength(2);
    expect(bodyRows[0]).toHaveTextContent('big:hash');
    expect(bodyRows[0]).toHaveTextContent('256 KB');
    expect(bodyRows[0]).toHaveTextContent('5,000');
    expect(bodyRows[1]).toHaveTextContent('big:str');
    expect(bodyRows[1]).toHaveTextContent('2 KB');
    expect(bodyRows[1]).toHaveTextContent('1m 30s');

    // 点击「查看」按钮
    fireEvent.click(within(tableWrap).getByTestId('redis-bigkey-view-big:hash'));
    expect(onViewKey).toHaveBeenCalledWith('big:hash', 0);

    // 点击复制按钮
    fireEvent.click(within(tableWrap).getByTestId('redis-bigkey-copy-big:str'));
    expect(writeTextMock).toHaveBeenCalledWith('big:str');
  });

  it('disables run button when topN is invalid', () => {
    render(
      <AntdApp>
        <RedisBigKeyDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    const runBtn = screen.getByTestId('redis-bigkey-run');
    const topNInput = screen.getByTestId('redis-bigkey-topn');
    expect(runBtn).not.toBeDisabled();

    fireEvent.change(topNInput, { target: { value: '0' } });
    expect(runBtn).toBeDisabled();

    fireEvent.change(topNInput, { target: { value: '1001' } });
    expect(runBtn).toBeDisabled();

    fireEvent.change(topNInput, { target: { value: '100' } });
    expect(runBtn).not.toBeDisabled();
  });

  it('shows empty state when no keys match', async () => {
    mockRedisAnalyzeBigKeysCtx.mockResolvedValue({
      keys: [],
      byType: [],
      scanned: 0,
      truncated: false,
      skipped: 0,
      duration_ms: 5,
      note: '',
    });

    render(
      <AntdApp>
        <RedisBigKeyDialog
          connectionId="r1"
          db={0}
          defaultPattern="none:*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-bigkey-run'));

    const empty = await screen.findByTestId('redis-bigkey-empty');
    expect(empty).toBeInTheDocument();
    expect(empty.textContent?.trim().length).toBeGreaterThan(0);
    expect(screen.queryByTestId('redis-bigkey-table')).not.toBeInTheDocument();
  });

  it('cancels running BigKey analysis', async () => {
    const cancelSpy = vi.fn();
    mockRedisAnalyzeBigKeysCtx.mockReturnValue(withCancel(new Promise(() => {}), cancelSpy));

    render(
      <AntdApp>
        <RedisBigKeyDialog
          connectionId="r1"
          db={0}
          defaultPattern="*"
          dbs={SAMPLE_DBS}
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('redis-bigkey-run'));
    const cancelBtn = await screen.findByTestId('redis-bigkey-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('redis-bigkey-cancelled')).toBeInTheDocument();
  });
});

describe('RedisBrowser tools wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisListDatabases.mockResolvedValue([
      { index: 0, name: 'db0', keys: 1, expires: 0 },
      { index: 1, name: 'db1', keys: 0, expires: 0 },
    ]);
    mockRedisScanKeys.mockResolvedValue({
      keys: [{ key: 'app:k1', type: 'string', ttl: -1 }],
      cursor: 0,
      has_more: false,
      db_size: 1,
    });
    mockRedisGetKey.mockResolvedValue({
      key: 'big:hash',
      type: 'hash',
      ttl: -1,
      length: 1,
      hash_entries: [{ field: 'f1', value: 'v1' }],
    });
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/tmp/in.json');
    mockRedisImportFileCtx.mockResolvedValue({
      path: '/tmp/in.json',
      read: 1,
      inserted: 1,
      modified: 0,
      failed: 0,
      duration_ms: 10,
      errors: [],
      aborted: false,
    });
    mockRedisAnalyzeBigKeysCtx.mockResolvedValue({
      keys: [
        {
          key: 'big:hash',
          type: 'hash',
          encoding: 'hashtable',
          elements: 100,
          bytes: 4096,
          memory: 8192,
          ttl: -1,
        },
      ],
      byType: [],
      scanned: 10,
      truncated: false,
      skipped: 0,
      duration_ms: 10,
      note: '',
    });
  });

  it('opens export, import, and bigkey dialogs from toolbar buttons and wires callbacks', async () => {
    render(
      <AntdApp>
        <RedisBrowser connectionId="r1" database="db0" />
      </AntdApp>
    );

    await waitFor(() => expect(mockRedisScanKeys).toHaveBeenCalled());

    // 打开并关闭导出弹窗
    fireEvent.click(screen.getByTestId('redis-export-btn'));
    expect(await screen.findByTestId('redis-export-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('redis-export-dismiss'));
    await waitFor(() => {
      expect(screen.queryByTestId('redis-export-dialog')).not.toBeInTheDocument();
    });

    // 打开导入弹窗，跑完后关闭触发刷新
    const scanCallsBeforeImport = mockRedisScanKeys.mock.calls.length;
    const dbCallsBeforeImport = mockRedisListDatabases.mock.calls.length;
    fireEvent.click(screen.getByTestId('redis-import-btn'));
    expect(await screen.findByTestId('redis-import-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('redis-import-pick-file'));
    await waitFor(() => expect(screen.getByTestId('redis-import-run')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('redis-import-run'));
    fireEvent.click(await screen.findByTestId('redis-import-close'));
    await waitFor(() => {
      expect(mockRedisListDatabases.mock.calls.length).toBeGreaterThan(dbCallsBeforeImport);
      expect(mockRedisScanKeys.mock.calls.length).toBeGreaterThan(scanCallsBeforeImport);
    });

    // 打开 BigKey 弹窗，点击「查看」关闭弹窗并加载键详情
    fireEvent.click(screen.getByTestId('redis-bigkey-btn'));
    expect(await screen.findByTestId('redis-bigkey-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('redis-bigkey-run'));
    const tableWrap = await screen.findByTestId('redis-bigkey-table');
    fireEvent.click(within(tableWrap).getByTestId('redis-bigkey-view-big:hash'));

    await waitFor(() => {
      expect(screen.queryByTestId('redis-bigkey-dialog')).not.toBeInTheDocument();
      expect(mockRedisGetKey).toHaveBeenCalledWith('r1', 0, 'big:hash');
    });
  });

  it('BigKey 分析选了别的库：点「查看」切到那个库再打开键', async () => {
    render(
      <AntdApp>
        <RedisBrowser connectionId="r1" database="db0" />
      </AntdApp>
    );
    await waitFor(() => expect(mockRedisScanKeys).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('redis-bigkey-btn'));
    expect(await screen.findByTestId('redis-bigkey-dialog')).toBeInTheDocument();
    await selectAntdOptionByIndex('redis-bigkey-db', 1);
    fireEvent.click(screen.getByTestId('redis-bigkey-run'));
    const tableWrap = await screen.findByTestId('redis-bigkey-table');
    expect(mockRedisAnalyzeBigKeysCtx.mock.calls[0][1].db).toBe(1);
    fireEvent.click(within(tableWrap).getByTestId('redis-bigkey-view-big:hash'));

    await waitFor(() => {
      expect(screen.queryByTestId('redis-bigkey-dialog')).not.toBeInTheDocument();
      // 键详情按分析时的库取，不是页面原来的 db0
      expect(mockRedisGetKey).toHaveBeenCalledWith('r1', 1, 'big:hash');
    });
    // 页面也切到了 db1：键列表按 db1 重扫
    await waitFor(() =>
      expect(mockRedisScanKeys.mock.calls.some((call) => call[0].db === 1)).toBe(true)
    );
  });
});
