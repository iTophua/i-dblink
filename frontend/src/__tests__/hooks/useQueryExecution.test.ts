/**
 * 查询执行的生命周期：执行中再次触发、停止、关闭标签页（卸载）时，
 * 后端还在跑的批次必须被取消，被取代的那一轮不能再改共享状态；
 * 脚本执行时记下每条失败的语句（「AI 诊断」要用）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  executeScriptBatch: vi.fn(),
  cancelScriptBatch: vi.fn(),
  executeQuery: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('antd', () => ({
  App: { useApp: () => ({ message: mocks.message }) },
}));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock('../../api', () => ({
  api: { executeScriptBatch: mocks.executeScriptBatch, cancelScriptBatch: mocks.cancelScriptBatch },
}));
vi.mock('../../hooks/useApi', () => ({
  useDatabase: () => ({ executeQuery: mocks.executeQuery }),
}));

import { useQueryExecution } from '../../components/SQLEditor/hooks/useQueryExecution';

type ScriptResult = { results: Array<{ columns: string[]; rows: unknown[][]; error?: string }> };

interface PendingRun {
  token: string;
  resolve: (value: ScriptResult) => void;
}

const renderExecution = (onQueryStatusChange = vi.fn(), sql = 'SELECT 1') => {
  const hook = renderHook(() =>
    useQueryExecution({
      connectionId: 'c1',
      database: 'db',
      sql,
      dbType: 'mysql',
      highlightError: vi.fn(),
      clearErrorMarkers: vi.fn(),
      onQueryStatusChange,
    })
  );
  return { ...hook, onQueryStatusChange };
};

/** 开始一次执行并等它真正发出绑定调用（取消令牌已登记） */
const startRun = async (result: { current: ReturnType<typeof useQueryExecution> }) => {
  let promise: Promise<void> | undefined;
  let pending!: PendingRun;
  mocks.executeScriptBatch.mockImplementationOnce(
    (_c: string, _s: string[], _d: string, _signal: AbortSignal, opts: { cancelToken: string }) =>
      new Promise<ScriptResult>((resolve) => {
        pending = { token: opts.cancelToken, resolve };
      })
  );
  act(() => {
    promise = result.current.handleExecuteQuery();
  });
  await waitFor(() => expect(mocks.executeScriptBatch).toHaveBeenCalled());
  return { promise: promise!, pending };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useQueryExecution', () => {
  it('执行中再次触发：取消上一轮的后端批次，上一轮的收尾不动新一轮的状态', async () => {
    const { result, onQueryStatusChange } = renderExecution();
    const first = await startRun(result);
    expect(result.current.loading).toBe(true);

    const second = await startRun(result);
    expect(mocks.cancelScriptBatch).toHaveBeenCalledWith(first.pending.token);

    await act(async () => {
      second.pending.resolve({ results: [{ columns: ['1'], rows: [[2]] }] });
      await second.promise;
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.result?.rows).toEqual([[2]]);
    expect(onQueryStatusChange).toHaveBeenLastCalledWith(false);
    const statusCalls = onQueryStatusChange.mock.calls.length;
    const messages = result.current.messages;

    // 旧一轮的结果这时才回来：必须被丢弃（它已被取代）
    await act(async () => {
      first.pending.resolve({ results: [{ columns: ['1'], rows: [[1]] }] });
      await first.promise;
    });
    expect(result.current.result?.rows).toEqual([[2]]);
    expect(result.current.messages).toEqual(messages);
    expect(result.current.loading).toBe(false);
    expect(onQueryStatusChange.mock.calls).toHaveLength(statusCalls);
    expect(mocks.message.error).not.toHaveBeenCalled();
  });

  it('旧一轮晚返回时不清掉新一轮的取消令牌：之后点「停止」取消的仍是新一轮', async () => {
    const { result } = renderExecution();
    const first = await startRun(result);
    const second = await startRun(result);

    // 旧一轮的结果先回来，新一轮还在跑
    await act(async () => {
      first.pending.resolve({ results: [{ columns: ['1'], rows: [[1]] }] });
      await first.promise;
    });
    expect(result.current.loading).toBe(true);

    act(() => {
      result.current.stopQuery();
    });
    expect(mocks.cancelScriptBatch).toHaveBeenLastCalledWith(second.pending.token);

    await act(async () => {
      second.pending.resolve({ results: [{ columns: ['1'], rows: [[2]] }] });
      await second.promise;
    });
    expect(result.current.loading).toBe(false);
  });

  it('停止：取消后端批次并中止界面等待', async () => {
    const { result } = renderExecution();
    const run = await startRun(result);

    act(() => {
      result.current.stopQuery();
    });
    expect(mocks.cancelScriptBatch).toHaveBeenCalledWith(run.pending.token);
    expect(result.current.loading).toBe(false);
    expect(mocks.message.warning).toHaveBeenCalledWith('common.queryStopped');

    await act(async () => {
      run.pending.resolve({ results: [{ columns: ['1'], rows: [[1]] }] });
      await run.promise;
    });
    expect(result.current.loading).toBe(false);
  });

  // 绑定调用本身没法中断：不取消的话一条长查询会在标签页关掉之后继续占着连接跑到结束
  it('卸载（关闭标签页）：取消后端还在跑的批次', async () => {
    const { result, unmount } = renderExecution();
    const run = await startRun(result);

    unmount();
    expect(mocks.cancelScriptBatch).toHaveBeenCalledWith(run.pending.token);

    await act(async () => {
      run.pending.resolve({ results: [{ columns: ['1'], rows: [[1]] }] });
      await run.promise;
    });
    expect(mocks.message.success).not.toHaveBeenCalled();
  });

  it('查询正常结束时不取消任何批次', async () => {
    const { result } = renderExecution();
    const run = await startRun(result);
    await act(async () => {
      run.pending.resolve({ results: [{ columns: ['1'], rows: [[1]] }] });
      await run.promise;
    });
    expect(result.current.loading).toBe(false);
    expect(mocks.cancelScriptBatch).not.toHaveBeenCalled();
    expect(result.current.result?.rows).toEqual([[1]]);
  });

  // EXPLAIN 只能解释一条语句：有选区用选区，否则取全文里的第一条
  it('执行计划：有选区用选区；MySQL 先取 JSON 格式，不支持时退回传统 EXPLAIN', async () => {
    const editor = {
      getModel: () => ({ getValueInRange: () => 'SELECT a FROM t1;\n' }),
      getSelection: () => ({}),
      getAction: () => undefined,
    };
    const { result } = renderHook(() =>
      useQueryExecution({
        connectionId: 'c1',
        database: 'db',
        sql: 'SELECT x FROM nowhere;\nSELECT y FROM elsewhere;',
        dbType: 'mysql',
        highlightError: vi.fn(),
        clearErrorMarkers: vi.fn(),
        editorRef: { current: editor } as never,
      })
    );
    mocks.executeQuery
      .mockResolvedValueOnce({ columns: [], rows: [], error: 'Unknown format type' })
      .mockResolvedValueOnce({
        columns: ['id', 'select_type', 'table'],
        rows: [[1, 'SIMPLE', 't1']],
      });
    let promise!: Promise<void>;
    act(() => {
      promise = result.current.showExplainPlan();
    });
    await promise;
    await waitFor(() => expect(result.current.explainPlan).not.toBeNull());
    expect(mocks.executeQuery.mock.calls.map((call) => call.slice(0, 3))).toEqual([
      ['c1', 'EXPLAIN FORMAT=JSON SELECT a FROM t1', 'db'],
      ['c1', 'EXPLAIN SELECT a FROM t1', 'db'],
    ]);
    expect(result.current.explainPlan).toEqual({
      columns: ['id', 'select_type', 'table'],
      rows: [[1, 'SIMPLE', 't1']],
      variant: 'classic',
    });
    expect(result.current.activeTab).toBe('explain');
    expect(result.current.loading).toBe(false);
  });

  it('执行计划：没选库也能解释；PG 取到 JSON 格式就不再发第二次；重新执行时清掉旧计划', async () => {
    const { result } = renderHook(() =>
      useQueryExecution({
        connectionId: 'c1',
        sql: 'SELECT 1',
        dbType: 'postgresql',
        highlightError: vi.fn(),
        clearErrorMarkers: vi.fn(),
      })
    );
    mocks.executeQuery.mockResolvedValueOnce({
      columns: ['QUERY PLAN'],
      rows: [['[{"Plan":{"Node Type":"Seq Scan"}}]']],
    });
    let promise!: Promise<void>;
    act(() => {
      promise = result.current.showExplainPlan();
    });
    await promise;
    await waitFor(() => expect(result.current.explainPlan?.variant).toBe('structured'));
    expect(mocks.executeQuery).toHaveBeenCalledTimes(1);
    expect(mocks.executeQuery.mock.calls[0][0]).toBe('c1');
    expect(mocks.executeQuery.mock.calls[0][1]).toBe('EXPLAIN (FORMAT JSON) SELECT 1');
    expect(result.current.explainPlan?.variant).toBe('structured');
    expect(mocks.message.success).toHaveBeenCalledWith('common.explainPlanGenerated');

    // 取到空结果（JSON 格式和传统格式都没有返回行）：不报错，提示没有数据，旧计划已清掉
    mocks.executeQuery.mockResolvedValue({ columns: [], rows: [] });
    act(() => {
      promise = result.current.showExplainPlan();
    });
    await promise;
    // 空结果时旧计划已被清掉、新计划没有存进去
    await waitFor(() => expect(result.current.explainPlan).toBeNull());
    expect(mocks.message.error).not.toHaveBeenCalled();
    expect(mocks.message.info).toHaveBeenCalled();
  });

  // 消息面板里的「AI 诊断」要拿到出错的那一句：批量执行时第 N 条消息对应第 N 条语句
  it('脚本执行：记下失败语句的原文和报错，按语句序号；重新执行时清空', async () => {
    const { result } = renderExecution(vi.fn(), 'SELECT 1;\nSELECT x FROM t;\nSELECT 3;');
    const run = await startRun(result);
    await act(async () => {
      run.pending.resolve({
        results: [
          { columns: ['1'], rows: [[1]] },
          { columns: [], rows: [], error: "Unknown column 'x' in 'field list'" },
          { columns: ['3'], rows: [[3]] },
        ],
      });
      await run.promise;
    });
    expect(result.current.messages).toHaveLength(3);
    expect(result.current.messages[1]).toBe('common.statementFailed');
    expect(result.current.batchErrors).toEqual({
      1: { sql: 'SELECT x FROM t', error: "Unknown column 'x' in 'field list'" },
    });

    // 再执行一次、这次全部成功：上一次的失败记录不能留着
    const again = await startRun(result);
    // 重置和绑定调用在同一个同步段里，状态要等 React 提交后才看得到
    await waitFor(() => expect(result.current.batchErrors).toEqual({}));
    await act(async () => {
      again.pending.resolve({
        results: [
          { columns: ['1'], rows: [[1]] },
          { columns: ['x'], rows: [[2]] },
          { columns: ['3'], rows: [[3]] },
        ],
      });
      await again.promise;
    });
    expect(result.current.batchErrors).toEqual({});
  });
});
