import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});

import { SaveExportFileDialog, OpenInFolder } from '../../../bindings/idblink/backend/app';
import {
  mockESCancelTaskCtx,
  mockESExportIndexToFileCtx,
  mockESGetTaskStatusCtx,
  mockESListIndices,
  mockESReindexCtx,
  mockESSearch,
  withCancel,
} from '../setupTests';
import { ElasticsearchBrowser } from '../../components/ElasticsearchBrowser';
import { ESExportDialog } from '../../components/ElasticsearchBrowser/ESExportDialog';
import { ESReindexDialog } from '../../components/ElasticsearchBrowser/ESReindexDialog';
import { POLL_INTERVAL_MS } from '../../components/ElasticsearchBrowser/esTransfer';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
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

const SAMPLE_INDICES = [
  { index: 'orders', docsCount: 1250 },
  { index: 'logs-2026', docsCount: 400 },
];

describe('ESExportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SaveExportFileDialog).mockReset().mockResolvedValue('/tmp/orders-out.jsonl');
    vi.mocked(OpenInFolder).mockReset().mockResolvedValue(undefined);
    mockESExportIndexToFileCtx.mockReset().mockResolvedValue({
      path: '/tmp/orders-out.jsonl',
      rows: 250,
      bytes: 8192,
      duration_ms: 420,
      truncated: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('picks save path with index stem, submits export options, and renders truncated outcome', async () => {
    const onExported = vi.fn();
    mockESExportIndexToFileCtx.mockResolvedValue({
      path: '/tmp/orders-out.jsonl',
      rows: 100,
      bytes: 2048,
      duration_ms: 1500,
      truncated: true,
    });

    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
          onExported={onExported}
        />
      </AntdApp>
    );

    expect(screen.getByTestId('es-export-dialog')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('es-export-query'), {
      target: { value: '{"term":{"status":"paid"}}' },
    });
    fireEvent.click(screen.getByTestId('es-export-source-only'));
    fireEvent.change(screen.getByTestId('es-export-max-docs'), {
      target: { value: '100' },
    });
    fireEvent.change(screen.getByTestId('es-export-batch'), {
      target: { value: '250' },
    });

    fireEvent.click(screen.getByTestId('es-export-pick-path'));
    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalledWith(
        expect.stringMatching(/^orders-\d{8}-\d{6}\.jsonl$/),
        'jsonl'
      );
    });
    expect(screen.getByTestId('es-export-path')).toHaveValue('/tmp/orders-out.jsonl');

    fireEvent.click(screen.getByTestId('es-export-run'));

    await waitFor(() => {
      expect(mockESExportIndexToFileCtx).toHaveBeenCalledWith(
        'es-1',
        'orders',
        {
          query: '{"term":{"status":"paid"}}',
          sourceOnly: true,
          maxDocs: 100,
          batchSize: 250,
        },
        '/tmp/orders-out.jsonl'
      );
    });

    const outcome = await screen.findByTestId('es-export-outcome');
    expect(within(outcome).getByText('100')).toBeInTheDocument();
    expect(within(outcome).getByText('2 KB')).toBeInTheDocument();
    expect(within(outcome).getByText('1.5 s')).toBeInTheDocument();
    expect(within(outcome).getByText('common.transfer.truncatedNote')).toBeInTheDocument();
    expect(screen.getByTestId('es-export-path')).toHaveTextContent('/tmp/orders-out.jsonl');
    expect(onExported).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/tmp/orders-out.jsonl', rows: 100, truncated: true })
    );
  });

  it('opens save dialog when running without a chosen path and aborts silently on cancel', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValueOnce('');

    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('es-export-run'));
    await waitFor(() => {
      expect(SaveExportFileDialog).toHaveBeenCalledTimes(1);
    });
    expect(mockESExportIndexToFileCtx).not.toHaveBeenCalled();

    // 第二次选了路径后直接继续导出
    vi.mocked(SaveExportFileDialog).mockResolvedValueOnce('/tmp/auto-picked.jsonl');
    fireEvent.click(screen.getByTestId('es-export-run'));
    await waitFor(() => {
      expect(mockESExportIndexToFileCtx).toHaveBeenCalledWith(
        'es-1',
        'orders',
        { query: '', sourceOnly: false, maxDocs: 0, batchSize: 1000 },
        '/tmp/auto-picked.jsonl'
      );
    });
  });

  it('clears the chosen path when switching to another index', async () => {
    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('es-export-pick-path'));
    await waitFor(() => {
      expect(screen.getByTestId('es-export-path')).toHaveValue('/tmp/orders-out.jsonl');
    });

    const selectRoot = screen.getByTestId('es-export-index');
    const combobox = selectRoot.querySelector('input[role="combobox"]') as HTMLElement;
    fireEvent.mouseDown(combobox);
    const options = await screen.findAllByText('logs-2026');
    fireEvent.click(options[options.length - 1]);

    await waitFor(() => {
      expect(screen.getByTestId('es-export-path')).toHaveValue('');
    });
  });

  it('disables export when query JSON or batchSize is invalid', () => {
    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    const runBtn = screen.getByTestId('es-export-run');
    expect(runBtn).not.toBeDisabled();

    fireEvent.change(screen.getByTestId('es-export-query'), {
      target: { value: '{not-json' },
    });
    expect(runBtn).toBeDisabled();
    expect(screen.getByText('common.transfer.invalidJsonObject')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('es-export-query'), {
      target: { value: '{"match_all":{}}' },
    });
    expect(runBtn).not.toBeDisabled();

    fireEvent.change(screen.getByTestId('es-export-batch'), {
      target: { value: '20000' },
    });
    expect(runBtn).toBeDisabled();
  });

  it('cancels a running export via CancellableTask.cancel', async () => {
    let rejectPending!: (err: unknown) => void;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectPending = reject;
    });
    // 取消时按真实运行时的约定让 promise 以 CancelError 拒绝
    const cancel = vi.fn(() => {
      const err = new Error('cancelled');
      err.name = 'CancelError';
      rejectPending(err);
    });
    mockESExportIndexToFileCtx.mockReturnValue(withCancel(pending, cancel));

    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('es-export-pick-path'));
    await waitFor(() => {
      expect(screen.getByTestId('es-export-path')).toHaveValue('/tmp/orders-out.jsonl');
    });

    fireEvent.click(screen.getByTestId('es-export-run'));
    const cancelBtn = await screen.findByTestId('es-export-cancel-run');
    fireEvent.click(cancelBtn);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('common.transfer.cancelled')).toBeInTheDocument();
  });

  it('shows an error alert when export fails', async () => {
    mockESExportIndexToFileCtx.mockRejectedValueOnce(new Error('disk full'));

    render(
      <AntdApp>
        <ESExportDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('es-export-run'));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
  });
});

describe('ESReindexDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockESReindexCtx.mockReset().mockResolvedValue({ taskId: 'node-a:101' });
    mockESGetTaskStatusCtx.mockReset().mockResolvedValue({
      taskId: 'node-a:101',
      completed: false,
      total: 100,
      created: 25,
      updated: 5,
      noops: 0,
      versionConflicts: 0,
      failures: 0,
      tookMs: 0,
      runningTimeMs: 1200,
      error: '',
    });
    mockESCancelTaskCtx.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('validates destination index name, warns if dest exists, and disables start on invalid input', () => {
    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    const destInput = screen.getByTestId('es-reindex-dest');
    const startBtn = screen.getByTestId('es-reindex-run');

    // 未填目标索引时禁用
    expect(startBtn).toBeDisabled();

    // 大写 / 特殊字符均视为非法
    fireEvent.change(destInput, { target: { value: 'OrdersV2' } });
    expect(startBtn).toBeDisabled();
    expect(screen.getByText('common.esTransfer.invalidIndexName')).toBeInTheDocument();

    fireEvent.change(destInput, { target: { value: '-bad' } });
    expect(startBtn).toBeDisabled();

    // 与源索引相同也不允许
    fireEvent.change(destInput, { target: { value: 'orders' } });
    expect(startBtn).toBeDisabled();
    expect(screen.getByText('common.esTransfer.sameIndexError')).toBeInTheDocument();

    // 已存在的其他索引给出覆盖提示但允许启动
    fireEvent.change(destInput, { target: { value: 'logs-2026' } });
    expect(startBtn).not.toBeDisabled();
    expect(screen.getByText('common.esTransfer.destExistsNote')).toBeInTheDocument();
  });

  it('submits reindex options, polls until completed, and stops polling thereafter', async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();

    mockESGetTaskStatusCtx
      .mockResolvedValueOnce({
        taskId: 'node-a:101',
        completed: false,
        total: 100,
        created: 40,
        updated: 10,
        noops: 0,
        versionConflicts: 0,
        failures: 0,
        tookMs: 0,
        runningTimeMs: 1400,
        error: '',
      })
      .mockResolvedValueOnce({
        taskId: 'node-a:101',
        completed: true,
        total: 100,
        created: 80,
        updated: 15,
        noops: 5,
        versionConflicts: 0,
        failures: 0,
        tookMs: 3100,
        runningTimeMs: 3100,
        error: '',
      });

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
          onFinished={onFinished}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    fireEvent.change(screen.getByTestId('es-reindex-query'), {
      target: { value: '{"term":{"region":"cn"}}' },
    });
    fireEvent.click(within(screen.getByTestId('es-reindex-op-type')).getByText('create'));
    fireEvent.click(within(screen.getByTestId('es-reindex-conflicts')).getByText('abort'));
    fireEvent.change(screen.getByTestId('es-reindex-pipeline'), {
      target: { value: 'geo-enrich' },
    });
    fireEvent.click(screen.getByTestId('es-reindex-require-alias'));
    fireEvent.change(screen.getByTestId('es-reindex-batch'), {
      target: { value: '500' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockESReindexCtx).toHaveBeenCalledWith('es-1', 'orders', 'orders-v2', {
      query: '{"term":{"region":"cn"}}',
      destOpType: 'create',
      pipeline: 'geo-enrich',
      conflicts: 'abort',
      batchSize: 500,
      requireAlias: true,
    });

    // 第一次轮询未完成：展示 50% 与进行中的统计
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('es-reindex-progress')).toHaveTextContent('50%');
    expect(within(screen.getByTestId('es-reindex-stats')).getByText('40')).toBeInTheDocument();
    expect(within(screen.getByTestId('es-reindex-stats')).getByText('10')).toBeInTheDocument();

    // 推进一个轮询间隔：第二次返回 completed=true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(2);
    expect(within(screen.getByTestId('es-reindex-stats')).getByText('80')).toBeInTheDocument();
    expect(within(screen.getByTestId('es-reindex-stats')).getByText('15')).toBeInTheDocument();
    expect(within(screen.getByTestId('es-reindex-stats')).getByText('3.1 s')).toBeInTheDocument();
    expect(screen.getByTestId('es-reindex-close')).toBeInTheDocument();
    expect(onFinished).toHaveBeenCalledTimes(1);

    // 再推进多个轮询周期，已完成任务不应再继续轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(2);
  });

  it('displays backend error note and stops polling when task completes with an error', async () => {
    vi.useFakeTimers();
    mockESGetTaskStatusCtx.mockResolvedValueOnce({
      taskId: 'node-a:101',
      completed: true,
      total: 10,
      created: 2,
      updated: 0,
      noops: 0,
      versionConflicts: 1,
      failures: 1,
      tookMs: 600,
      runningTimeMs: 600,
      error: 'version_conflict_engine_exception: doc 3',
    });

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });

    const statsBox = screen.getByTestId('es-reindex-stats');
    expect(
      within(statsBox).getByText('version_conflict_engine_exception: doc 3')
    ).toBeInTheDocument();
    expect(
      within(statsBox).getByText('common.esTransfer.versionConflictsNote')
    ).toBeInTheDocument();
    expect(screen.getByTestId('es-reindex-close')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
  });

  it('calls ESCancelTaskCtx on cancel click, refreshes status, and displays cancelRequested', async () => {
    vi.useFakeTimers();
    mockESGetTaskStatusCtx
      .mockResolvedValueOnce({
        taskId: 'node-a:101',
        completed: false,
        total: 100,
        created: 10,
        updated: 0,
        noops: 0,
        versionConflicts: 0,
        failures: 0,
        tookMs: 0,
        runningTimeMs: 800,
        error: '',
      })
      .mockResolvedValueOnce({
        taskId: 'node-a:101',
        completed: true,
        total: 100,
        created: 12,
        updated: 0,
        noops: 0,
        versionConflicts: 0,
        failures: 0,
        tookMs: 900,
        runningTimeMs: 900,
        error: 'task cancelled',
      });

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-cancel-run'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockESCancelTaskCtx).toHaveBeenCalledWith('es-1', 'node-a:101');
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(2);
    expect(screen.getByText('common.esTransfer.cancelRequested')).toBeInTheDocument();
  });

  it('keeps polling and shows error if ESCancelTaskCtx fails', async () => {
    vi.useFakeTimers();
    mockESCancelTaskCtx.mockRejectedValueOnce(new Error('cancel forbidden'));

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-cancel-run'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('cancel forbidden')).toBeInTheDocument();

    // 取消接口报错不应中断原有轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(2);
  });

  it('stays on form and shows error when ESReindexCtx fails to start', async () => {
    mockESReindexCtx.mockRejectedValueOnce(new Error('source index missing'));

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    fireEvent.click(screen.getByTestId('es-reindex-run'));

    expect(await screen.findByText('source index missing')).toBeInTheDocument();
    expect(screen.getByTestId('es-reindex-dest')).toBeInTheDocument();
    expect(mockESGetTaskStatusCtx).not.toHaveBeenCalled();
  });

  it('stops polling on poll error and resumes when clicking retry', async () => {
    vi.useFakeTimers();
    mockESGetTaskStatusCtx
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({
        taskId: 'node-a:101',
        completed: true,
        total: 50,
        created: 50,
        updated: 0,
        noops: 0,
        versionConflicts: 0,
        failures: 0,
        tookMs: 500,
        runningTimeMs: 500,
        error: '',
      });

    render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(screen.getByText('network timeout')).toBeInTheDocument();
    const retryBtn = screen.getByTestId('es-reindex-retry');

    // 出错后不应继续自动轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);

    // 点击重试恢复轮询并拿到完成结果
    await act(async () => {
      fireEvent.click(retryBtn);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('es-reindex-close')).toBeInTheDocument();
  });

  it('stops polling without cancelling the server task when closed or unmounted while running', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();

    const { unmount } = render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={onClose}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(screen.getByText('common.esTransfer.taskKeepsRunning')).toBeInTheDocument();

    // 通过关闭按钮关闭（即便父组件未立即卸载也不再轮询、不取消服务端任务）
    fireEvent.click(screen.getByTestId('es-reindex-dismiss'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockESCancelTaskCtx).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(mockESCancelTaskCtx).not.toHaveBeenCalled();

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(mockESCancelTaskCtx).not.toHaveBeenCalled();
  });

  it('also stops polling when unmounted directly without clicking close button', async () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <AntdApp>
        <ESReindexDialog
          connectionId="es-1"
          indices={SAMPLE_INDICES}
          defaultIndex="orders"
          onClose={vi.fn()}
        />
      </AntdApp>
    );

    fireEvent.change(screen.getByTestId('es-reindex-dest'), {
      target: { value: 'orders-v2' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('es-reindex-run'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    });
    expect(mockESGetTaskStatusCtx).toHaveBeenCalledTimes(1);
    expect(mockESCancelTaskCtx).not.toHaveBeenCalled();
  });
});

describe('ElasticsearchBrowser transfer toolbar integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockESListIndices.mockResolvedValue([
      {
        index: 'articles',
        health: 'green',
        status: 'open',
        docs_count: 12,
        store_size: '24kb',
        pri_shards: 1,
        rep_shards: 0,
        is_system: false,
      },
    ]);
    mockESSearch.mockResolvedValue({
      hits: [],
      columns: ['_id'],
      total: 0,
      took_ms: 2,
      execution_time_ms: 4,
    });
  });

  it('opens ESExportDialog and ESReindexDialog from the toolbar buttons', async () => {
    render(
      <AntdApp>
        <ElasticsearchBrowser connectionId="es-1" initialIndex="articles" />
      </AntdApp>
    );

    const exportBtn = await screen.findByTestId('es-export-btn');
    const reindexBtn = screen.getByTestId('es-reindex-btn');

    fireEvent.click(exportBtn);
    expect(await screen.findByTestId('es-export-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('es-export-dismiss'));
    await waitFor(() => {
      expect(screen.queryByTestId('es-export-dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(reindexBtn);
    expect(await screen.findByTestId('es-reindex-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('es-reindex-dismiss'));
    await waitFor(() => {
      expect(screen.queryByTestId('es-reindex-dialog')).not.toBeInTheDocument();
    });
  });
});
