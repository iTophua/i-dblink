/**
 * 连接监控的采样循环：定时调 GetMonitorSample，攒最近的一些采样点画趋势。
 *
 * - 一个采样链同一时刻只有一个在途请求：这次采完才排下一次（setInterval 会在数据库慢的时候把请求堆起来）
 * - 采样按「连接 + 库」分桶存在 state 里，换库之后旧连接晚到的结果不会被当成新连接的数据
 * - 面板不在前台（不是当前标签页、窗口最小化 / 切到别的应用）时不采样；手动刷新随时可以
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { MonitorSample } from '../types/api';
import { getErrorMessage } from '../utils/getErrorMessage';

export interface MonitorSamplerOptions {
  connectionId: string;
  database?: string;
  /** 是不是当前显示的标签页：不是就不采样 */
  active: boolean;
  /** 自动刷新间隔（毫秒）；0 = 只手动刷新 */
  intervalMs: number;
  /** 最多留多少个采样点画趋势 */
  capacity?: number;
}

export interface MonitorSampler {
  /** 采样点，旧 → 新 */
  samples: MonitorSample[];
  latest: MonitorSample | null;
  /** 最近一次采样失败的原因；为空串 = 没失败。失败后之前的采样点还留着 */
  error: string;
  /** 有采样在途 */
  inFlight: boolean;
  /** 手动采一次；返回这次拿到的采样（被丢弃 / 失败时是 null） */
  refresh: () => Promise<MonitorSample | null>;
}

/** 趋势图最多画多少个点：2 秒间隔下约 4 分钟 */
export const DEFAULT_SAMPLE_CAPACITY = 120;

interface SampleBucket {
  key: string;
  samples: MonitorSample[];
  error: string;
}

const EMPTY_BUCKET: SampleBucket = { key: '', samples: [], error: '' };

export function useMonitorSampler({
  connectionId,
  database,
  active,
  intervalMs,
  capacity = DEFAULT_SAMPLE_CAPACITY,
}: MonitorSamplerOptions): MonitorSampler {
  const bucketKey = `${connectionId}\u0000${database ?? ''}`;
  const [bucket, setBucket] = useState<SampleBucket>(EMPTY_BUCKET);
  const [inFlight, setInFlight] = useState(false);
  // 最近一次发出的采样的序号：比它早发、晚回来的结果一律丢弃
  const seqRef = useRef(0);

  const takeSample = useCallback(async (): Promise<MonitorSample | null> => {
    const seq = ++seqRef.current;
    setInFlight(true);
    try {
      const sample = await api.getMonitorSample(connectionId, database);
      if (seq !== seqRef.current) return null;
      setBucket((prev) => ({
        key: bucketKey,
        error: '',
        samples: [...(prev.key === bucketKey ? prev.samples : []), sample].slice(-capacity),
      }));
      return sample;
    } catch (err: unknown) {
      if (seq !== seqRef.current) return null;
      setBucket((prev) => ({
        key: bucketKey,
        samples: prev.key === bucketKey ? prev.samples : [],
        error: getErrorMessage(err),
      }));
      return null;
    } finally {
      if (seq === seqRef.current) setInFlight(false);
    }
  }, [bucketKey, capacity, connectionId, database]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let ticking = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      timer = null;
      if (stopped || ticking) return;
      ticking = true;
      let sampled: MonitorSample | null;
      try {
        sampled = await takeSample();
      } finally {
        ticking = false;
      }
      // 不自动刷新、面板已停用、窗口在后台：不再排下一次，等手动刷新或切回前台。
      // 库不支持实时采样（老的状态页就够用）也不必反复问
      if (stopped || intervalMs <= 0 || document.hidden || (sampled && !sampled.supported)) return;
      schedule(intervalMs);
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else if (intervalMs > 0 && !timer && !ticking) {
        schedule(0);
      }
    };

    // 首次采样放到下一拍：effect 里不直接 setState。窗口已经在后台时不采
    if (!document.hidden) schedule(0);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (timer) clearTimeout(timer);
    };
  }, [active, intervalMs, takeSample]);

  const samples = bucket.key === bucketKey ? bucket.samples : [];
  const error = bucket.key === bucketKey ? bucket.error : '';
  return {
    samples,
    latest: samples.length > 0 ? samples[samples.length - 1] : null,
    error,
    inFlight,
    refresh: takeSample,
  };
}
