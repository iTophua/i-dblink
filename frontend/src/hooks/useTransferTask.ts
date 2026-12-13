/**
 * 文件导入 / 导出 / BigKey 分析这类「后端长操作」的运行状态：开始、取消、结果、用时。
 *
 * 后端走的是 Ctx 绑定（api 里的 CancellableTask），cancel() 会通知后端停掉那一次调用；
 * 取消后 promise 以 CancelError 拒绝，不算失败。卸载时把还在跑的任务静默取消，
 * 免得关了弹窗、后端还在往文件里写。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CancellableTask } from '../types/api';
import { getErrorMessage } from '../utils/getErrorMessage';
import { isCancelError } from '../utils/transferFiles';

export type TransferPhase = 'idle' | 'running' | 'done' | 'cancelled' | 'failed';

/** 结果里带 duration_ms 的类型（TransferResult / ImportResult / RedisBigKeyResult） */
export interface HasDuration {
  duration_ms: number;
}

const ELAPSED_TICK_MS = 250;

export function useTransferTask<T extends HasDuration>() {
  const [phase, setPhase] = useState<TransferPhase>('idle');
  const [result, setResult] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const taskRef = useRef<CancellableTask<T> | null>(null);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** 放弃当前任务（不再接收它的结果）；notify=true 时同时请后端停下 */
  const abandon = useCallback(
    (notify: boolean) => {
      const task = taskRef.current;
      taskRef.current = null;
      stopTimer();
      if (notify) task?.cancel?.();
      return task;
    },
    [stopTimer]
  );

  const run = useCallback(
    (start: () => CancellableTask<T>) => {
      abandon(true);
      setPhase('running');
      setResult(null);
      setError('');
      startedAtRef.current = Date.now();
      setElapsedMs(0);
      timerRef.current = setInterval(() => {
        setElapsedMs(Date.now() - startedAtRef.current);
      }, ELAPSED_TICK_MS);
      let task: CancellableTask<T>;
      try {
        task = start();
      } catch (err) {
        stopTimer();
        setPhase('failed');
        setError(getErrorMessage(err));
        return;
      }
      taskRef.current = task;
      /** 这一次的结果还算不算数：取消后又开了新一轮的话，旧任务晚到的结果不认 */
      const settle = (): boolean => {
        if (taskRef.current !== task) return false;
        taskRef.current = null;
        stopTimer();
        return true;
      };
      task.then(
        (res) => {
          if (!settle()) return;
          if (!res) {
            // 绑定没返回结果：按失败处理，别让界面一直转
            setPhase('failed');
            setError('the backend returned an empty result');
            return;
          }
          setResult(res);
          setPhase('done');
          setElapsedMs(Math.round(res.duration_ms));
        },
        (err: unknown) => {
          if (!settle()) return;
          if (isCancelError(err)) {
            setPhase('cancelled');
            setElapsedMs(Date.now() - startedAtRef.current);
            return;
          }
          setPhase('failed');
          setError(getErrorMessage(err));
        }
      );
    },
    [abandon, stopTimer]
  );

  const cancel = useCallback(() => {
    abandon(true);
    setPhase('cancelled');
    setElapsedMs(Date.now() - startedAtRef.current);
  }, [abandon]);

  useEffect(
    () => () => {
      // 卸载：静默取消，不再 setState
      abandon(true);
    },
    [abandon]
  );

  return {
    phase,
    result,
    error,
    elapsedMs,
    running: phase === 'running',
    /** 已经跑过一次（完成 / 取消 / 失败）：表单收起，只看结果 */
    finished: phase !== 'idle' && phase !== 'running',
    run,
    cancel,
  };
}
