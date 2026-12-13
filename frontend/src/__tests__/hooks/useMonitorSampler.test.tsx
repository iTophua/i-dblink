/**
 * useMonitorSampler：连接监控的采样循环。
 * 1. 激活后先采一次，按间隔续采；间隔 0 只采一次，手动 refresh 随时可以
 * 2. 不在前台（active=false）不采；窗口在后台时停住、切回来接着采
 * 3. 采样失败：留着之前的点，error 有值；下一次成功清掉
 * 4. 换库：旧库的采样点不再显示；旧库晚回来的结果不会串进新库
 * 5. 容量上限；卸载后不再请求
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMonitorSampler } from '../../hooks/useMonitorSampler';
import { mockGetMonitorSample } from '../setupTests';
import type { MonitorSample } from '../../types/api';

function sample(atMs: number, value: number): MonitorSample {
  return {
    dbType: 'redis',
    sampledAtMs: atMs,
    supported: true,
    gauges: [{ key: 'keys.total', value, unit: '' }],
    counters: [],
    info: [],
    warnings: [],
  };
}

async function tick(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderSampler(overrides: Partial<Parameters<typeof useMonitorSampler>[0]> = {}) {
  return renderHook(
    (props: Partial<Parameters<typeof useMonitorSampler>[0]>) =>
      useMonitorSampler({
        connectionId: 'c1',
        database: undefined,
        active: true,
        intervalMs: 2000,
        ...props,
      }),
    { initialProps: overrides }
  );
}

describe('useMonitorSampler', () => {
  let seq: number;
  beforeEach(() => {
    vi.useFakeTimers();
    seq = 0;
    mockGetMonitorSample.mockReset();
    mockGetMonitorSample.mockImplementation(async () => sample(Date.now() + seq++ * 10, seq));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('激活后先采一次，之后按间隔续采；库参数原样传给接口', async () => {
    const { result } = renderSampler({ database: 'appdb' });
    expect(mockGetMonitorSample).not.toHaveBeenCalled();
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
    expect(mockGetMonitorSample).toHaveBeenCalledWith('c1', 'appdb');
    expect(result.current.latest?.gauges[0].value).toBe(1);
    expect(result.current.inFlight).toBe(false);
    expect(result.current.error).toBe('');

    await tick(2000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(2);
    expect(result.current.samples).toHaveLength(2);
    await tick(6000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(5);
    expect(result.current.samples).toHaveLength(5);
  });

  it('间隔 0：只采一次，手动 refresh 再采', async () => {
    const { result } = renderSampler({ intervalMs: 0 });
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
    await tick(10_000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.refresh();
    });
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(2);
    expect(result.current.samples).toHaveLength(2);
  });

  it('不在前台（active=false）完全不采；切回前台再开始', async () => {
    const { result, rerender } = renderSampler({ active: false });
    await tick(5000);
    expect(mockGetMonitorSample).not.toHaveBeenCalled();
    expect(result.current.latest).toBeNull();

    rerender({ active: true });
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    await tick(10_000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
  });

  it('窗口切到后台时停住，切回前台立刻采一次并继续', async () => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    try {
      renderSampler();
      await tick(0);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await tick(10_000);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await tick(0);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(2);
      await tick(2000);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(3);
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    }
  });

  it('采样进行中窗口切到后台：这次回来之后不再排下一次，切回前台再继续', async () => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    try {
      let resolvePending!: (value: MonitorSample) => void;
      mockGetMonitorSample.mockImplementationOnce(
        () =>
          new Promise<MonitorSample>((resolve) => {
            resolvePending = resolve;
          })
      );
      renderSampler();
      await tick(0);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

      // 请求还在途时切走：此刻没有排着的定时器，只能靠「回来之后不再排」这一步挡住
      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => {
        resolvePending(sample(1000, 1));
        await Promise.resolve();
      });
      await tick(10_000);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await tick(0);
      expect(mockGetMonitorSample).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    }
  });

  it('采样失败：之前的点留着并给出 error，下一次成功清掉 error', async () => {
    mockGetMonitorSample.mockImplementation(async () => sample(1000, 1));
    const { result } = renderSampler({ intervalMs: 0 });
    await tick(0);
    expect(result.current.samples).toHaveLength(1);

    mockGetMonitorSample.mockRejectedValueOnce(new Error('connection lost'));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBe('connection lost');
    expect(result.current.samples).toHaveLength(1);
    expect(result.current.inFlight).toBe(false);

    mockGetMonitorSample.mockResolvedValueOnce(sample(3000, 2));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBe('');
    expect(result.current.samples).toHaveLength(2);
  });

  it('换库：采样点先清空，旧库晚回来的结果不会被当成新库的数据', async () => {
    let resolveOld!: (value: MonitorSample) => void;
    mockGetMonitorSample.mockImplementationOnce(
      () =>
        new Promise<MonitorSample>((resolve) => {
          resolveOld = resolve;
        })
    );
    const { result, rerender } = renderSampler({ intervalMs: 0, database: 'a' });
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledWith('c1', 'a');
    expect(result.current.inFlight).toBe(true);

    rerender({ database: 'b' });
    expect(result.current.samples).toEqual([]);
    expect(result.current.latest).toBeNull();
    mockGetMonitorSample.mockResolvedValueOnce(sample(2000, 22));
    await tick(0);
    expect(result.current.latest?.gauges[0].value).toBe(22);

    // a 库的请求这时才回来：丢弃
    await act(async () => {
      resolveOld(sample(1000, 11));
      await Promise.resolve();
    });
    expect(result.current.latest?.gauges[0].value).toBe(22);
    expect(result.current.samples).toHaveLength(1);
  });

  it('旧库的请求在新库请求之前回来：也不显示（ belonged to another key）', async () => {
    const { result, rerender } = renderSampler({ intervalMs: 0, database: 'a' });
    await tick(0);
    expect(result.current.latest?.gauges[0].value).toBe(1);

    rerender({ database: 'b' });
    // 新库的采样还没回来（下一拍才发）：界面不显示 a 库的点
    expect(result.current.samples).toEqual([]);
    await tick(0);
    expect(result.current.samples).toHaveLength(1);
    expect(mockGetMonitorSample).toHaveBeenLastCalledWith('c1', 'b');
  });

  it('库不支持实时采样（supported=false）：采一次就停，不反复问', async () => {
    mockGetMonitorSample.mockImplementation(async () => ({ ...sample(1000, 1), supported: false }));
    const { result } = renderSampler();
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
    expect(result.current.latest?.supported).toBe(false);
    await tick(10_000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('只保留最近 capacity 个采样点', async () => {
    mockGetMonitorSample.mockImplementation(async () => sample(seq++ * 1000, seq));
    const { result } = renderSampler({ intervalMs: 1000, capacity: 3 });
    await tick(0);
    for (let i = 0; i < 5; i += 1) await tick(1000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(6);
    expect(result.current.samples).toHaveLength(3);
    expect(result.current.samples.map((s) => s.gauges[0].value)).toEqual([4, 5, 6]);
  });

  it('卸载后不再请求', async () => {
    const { unmount } = renderSampler();
    await tick(0);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
    unmount();
    // 定时器也一并清掉，不留一个空转的
    expect(vi.getTimerCount()).toBe(0);
    await tick(10_000);
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);
  });
});
