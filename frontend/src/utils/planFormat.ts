/**
 * 执行计划里数字的展示格式（纯函数）。
 */

/** 带一位小数的缩写数字：120.0k 写成 120k，12.3k 保持 */
function abbreviate(value: number, unit: string): string {
  return `${Number(value.toFixed(1))}${unit}`;
}

/** 行数、代价这类数字：大了用 k / M / B，小的最多留两位小数 */
export function formatPlanNumber(value: number | undefined, digits = 2): string {
  if (value === undefined || !Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 1e9) return abbreviate(value / 1e9, 'B');
  if (abs >= 1e6) return abbreviate(value / 1e6, 'M');
  if (abs >= 1e4) return abbreviate(value / 1e3, 'k');
  if (abs >= 100) return value.toFixed(0);
  return String(Number(value.toFixed(digits)));
}

/**
 * 毫秒：不到一秒写成毫秒，否则写成秒。毫秒位数跟着量级走——
 * 计划里的耗时常常是 0.045 ms 这种，只留两位小数就看不出差别了
 */
export function formatPlanMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  if (ms >= 1000) return `${Number((ms / 1000).toFixed(2))} s`;
  if (ms >= 100) return `${ms.toFixed(0)} ms`;
  if (ms >= 10) return `${Number(ms.toFixed(1))} ms`;
  return `${Number(ms.toFixed(3))} ms`;
}

/** 代价占整棵树的比例到了哪一档：0.8 以上红的、0.5 以上黄的；没有占比返回空串 */
export function costShareLevel(share: number | undefined): '' | 'is-warn' | 'is-bad' {
  if (share === undefined || !Number.isFinite(share)) return '';
  if (share >= 0.8) return 'is-bad';
  if (share >= 0.5) return 'is-warn';
  return '';
}
