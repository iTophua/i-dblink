/**
 * useTransferTask：导入 / 导出这类后端长操作的运行状态。
 * 1. 跑完 → done，用时取结果的 duration_ms
 * 2. 取消 → 通知后端停，之后晚到的结果 / CancelError 都不再改状态
 * 3. 失败；start() 自己抛错
 * 4. 连续 run 两次：前一次晚回来的结果不认
 * 5. 卸载时取消还在跑的任务
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { CancellableTask } from '../../types/api';

interface Result {
  rows: number;
  duration_ms: number;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const cancelError = () => Object.assign(new Error('cancelled'), { name: 'CancelError' });

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useTransferTask', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('空闲 → 运行中（用时在走）→ 完成，用时取结果里的 duration_ms，计时器停掉', async () => {
    const d = deferred<Result>();
    const cancel = vi.fn();
    const task = Object.assign(d.promise, { cancel }) as CancellableTask<Result>;
    const { result } = renderHook(() => useTransferTask<Result>());

    expect(result.current.phase).toBe('idle');
    expect(result.current.running).toBe(false);
    expect(result.current.finished).toBe(false);

    act(() => {
      result.current.run(() => task);
    });
    expect(result.current.phase).toBe('running');
    expect(result.current.running).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(result.current.elapsedMs).toBe(1000);

    await act(async () => {
      d.resolve({ rows: 42, duration_ms: 250 });
      await d.promise;
    });
    expect(result.current.phase).toBe('done');
    expect(result.current.result).toEqual({ rows: 42, duration_ms: 250 });
    expect(result.current.elapsedMs).toBe(250);
    // 计时器已清：再走时间也不会再变
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.elapsedMs).toBe(250);
  });

  it('取消：调用任务的 cancel，状态变 cancelled，之后的 CancelError 拒绝不再改状态', async () => {
    const d = deferred<Result>();
    const cancel = vi.fn();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(() => Object.assign(d.promise, { cancel }) as CancellableTask<Result>);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    act(() => {
      result.current.cancel();
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe('cancelled');
    expect(result.current.finished).toBe(true);
    expect(result.current.result).toBeNull();

    // 后端那边的 promise 这时才以 CancelError 拒绝（也可能是正常返回）：都不算数
    await act(async () => {
      d.reject(cancelError());
      await d.promise.catch(() => undefined);
    });
    expect(result.current.phase).toBe('cancelled');
    expect(result.current.error).toBe('');

    // 取消之后后端那一侧其实做完了、结果晚到：也不算数（界面上已经按取消收尾）
    const late = deferred<Result>();
    act(() => {
      result.current.run(() => Object.assign(late.promise, { cancel }) as CancellableTask<Result>);
    });
    act(() => {
      result.current.cancel();
    });
    await act(async () => {
      late.resolve({ rows: 1, duration_ms: 1 });
      await late.promise;
    });
    expect(result.current.phase).toBe('cancelled');
    expect(result.current.result).toBeNull();
  });

  it('任务自己以 CancelError 结束（没有点取消）：也按取消处理', async () => {
    const d = deferred<Result>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(
        () => Object.assign(d.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      d.reject(cancelError());
      await d.promise.catch(() => undefined);
    });
    expect(result.current.phase).toBe('cancelled');
  });

  it('失败：phase=failed，error 是错误信息；之后再跑成功会清掉', async () => {
    const d = deferred<Result>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(
        () => Object.assign(d.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      d.reject(new Error('disk full'));
      await d.promise.catch(() => undefined);
    });
    expect(result.current.phase).toBe('failed');
    expect(result.current.error).toBe('disk full');

    const ok = deferred<Result>();
    act(() => {
      result.current.run(
        () => Object.assign(ok.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      ok.resolve({ rows: 1, duration_ms: 5 });
      await ok.promise;
    });
    expect(result.current.phase).toBe('done');
    expect(result.current.error).toBe('');
  });

  it('绑定的 promise 没有 cancel（比如老运行时）时取消也不会抛错', () => {
    const d = deferred<Result>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(() => d.promise as CancellableTask<Result>);
    });
    act(() => {
      result.current.cancel();
    });
    expect(result.current.phase).toBe('cancelled');
  });

  it('连续 run 两次：前一个任务被取消，它晚回来的结果不会盖掉后一个的结果', async () => {
    const first = deferred<Result>();
    const firstCancel = vi.fn();
    const second = deferred<Result>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(
        () => Object.assign(first.promise, { cancel: firstCancel }) as CancellableTask<Result>
      );
    });
    act(() => {
      result.current.run(
        () => Object.assign(second.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    expect(firstCancel).toHaveBeenCalledTimes(1);

    // 先回来的旧结果被丢弃
    await act(async () => {
      first.resolve({ rows: 999, duration_ms: 999 });
      await first.promise;
    });
    expect(result.current.phase).toBe('running');
    expect(result.current.result).toBeNull();

    await act(async () => {
      second.resolve({ rows: 7, duration_ms: 9 });
      await second.promise;
    });
    expect(result.current.phase).toBe('done');
    expect(result.current.result).toEqual({ rows: 7, duration_ms: 9 });
  });

  it('被取代的旧任务晚到的拒绝（CancelError / 报错）不会改新一轮的状态', async () => {
    const first = deferred<Result>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(
        () => Object.assign(first.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    act(() => {
      result.current.run(
        () =>
          Object.assign(deferred<Result>().promise, {
            cancel: vi.fn(),
          }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      first.reject(cancelError());
      await first.promise.catch(() => undefined);
    });
    expect(result.current.phase).toBe('running');

    // 换成普通报错再试一次
    const second = deferred<Result>();
    act(() => {
      result.current.run(
        () => Object.assign(second.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    act(() => {
      result.current.run(
        () =>
          Object.assign(deferred<Result>().promise, {
            cancel: vi.fn(),
          }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      second.reject(new Error('old failure'));
      await second.promise.catch(() => undefined);
    });
    expect(result.current.phase).toBe('running');
    expect(result.current.error).toBe('');
  });

  it('start() 同步抛错：直接 failed，不会停在运行中', () => {
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(() => {
        throw new Error('not connected');
      });
    });
    expect(result.current.phase).toBe('failed');
    expect(result.current.error).toBe('not connected');
    expect(result.current.running).toBe(false);
  });

  it('绑定返回空结果：按失败处理，不会一直转', async () => {
    const d = deferred<Result | null>();
    const { result } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(
        () => Object.assign(d.promise, { cancel: vi.fn() }) as CancellableTask<Result>
      );
    });
    await act(async () => {
      d.resolve(null);
      await d.promise;
    });
    expect(result.current.phase).toBe('failed');
  });

  it('卸载时取消还在跑的任务，之后不再 setState', async () => {
    const d = deferred<Result>();
    const cancel = vi.fn();
    const { result, unmount } = renderHook(() => useTransferTask<Result>());
    act(() => {
      result.current.run(() => Object.assign(d.promise, { cancel }) as CancellableTask<Result>);
    });
    await flush();
    unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => {
      d.resolve({ rows: 1, duration_ms: 1 });
      await d.promise;
    });
  });
});
