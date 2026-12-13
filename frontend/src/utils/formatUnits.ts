/**
 * 导入导出、BigKey、监控共用的数字格式（纯函数，不依赖界面语言：单位是国际通用的写法）。
 */

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** 字节数：0 → `0 B`，`1536` → `1.5 KB`，`1048576` → `1 MB`；负数或非有限值按 0 处理 */
export function formatBytes(bytes: number | null | undefined): string {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) ? bytes : 0;
  if (value < 1024) return `${Math.max(0, Math.round(value))} B`;
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${Number(size.toFixed(2))} ${BYTE_UNITS[unit]}`;
}

/**
 * 字节数的紧凑写法（表格里用）：`1.5 KB`、`12.3 MB`，最多一位小数
 * 空值 / 0 返回空串，方便调用方直接拼「大小」列
 */
export function formatBytesShort(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '';
  return formatBytes(bytes);
}

/** 千分位的整数：`1234567` → `1,234,567`；小数保留最多 `digits` 位 */
export function formatCount(value: number | null | undefined, digits = 0): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return value.toLocaleString('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

/**
 * 时长：`12 ms`、`1.2 s`、`1m 05s`、`2h 03m`。
 * 负数、非有限值按 0 处理
 */
export function formatDurationMs(ms: number | null | undefined): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (value < 1000) return `${Math.round(value)} ms`;
  const totalSeconds = value / 1000;
  if (totalSeconds < 60) return `${Number(totalSeconds.toFixed(2))} s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const rest = totalSeconds - totalMinutes * 60;
    return rest > 0
      ? `${totalMinutes}m ${String(Math.round(rest)).padStart(2, '0')}s`
      : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${hours}h`;
}

/** 百分比：0..1 的比例 → `12.3%`（越过 100% 的照实显示，比如连接数超了 max） */
export function formatRatio(ratio: number | null | undefined, digits = 1): string {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return '-';
  return `${(ratio * 100).toFixed(digits)}%`;
}
