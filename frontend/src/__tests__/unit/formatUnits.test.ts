/**
 * 导入导出 / BigKey / 监控共用的数字格式。
 */
import { describe, it, expect } from 'vitest';
import {
  formatBytes,
  formatBytesShort,
  formatCount,
  formatDurationMs,
  formatRatio,
} from '../../utils/formatUnits';

describe('formatBytes', () => {
  it('按量级选单位，最多两位小数', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576)).toBe('1 MB');
    expect(formatBytes(12.3 * 1024 * 1024)).toBe('12.3 MB');
    expect(formatBytes(3 * 1024 ** 4)).toBe('3 TB');
  });

  it('1024 的整数次幂不出现多余的 .0', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1024 ** 3)).toBe('1 GB');
  });

  it('空值、负数、非有限值按 0 处理', () => {
    expect(formatBytes(null)).toBe('0 B');
    expect(formatBytes(undefined)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });
});

describe('formatBytesShort', () => {
  it('空值 / 0 / 负数返回空串，方便表格里直接留白', () => {
    expect(formatBytesShort(0)).toBe('');
    expect(formatBytesShort(-1)).toBe('');
    expect(formatBytesShort(undefined)).toBe('');
    expect(formatBytesShort(2048)).toBe('2 KB');
  });
});

describe('formatCount', () => {
  it('千分位；小数按需要保留', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(12.345, 2)).toBe('12.35');
    expect(formatCount(12, 2)).toBe('12');
  });

  it('不是数字时显示 -', () => {
    expect(formatCount(null)).toBe('-');
    expect(formatCount(Number.NaN)).toBe('-');
  });
});

describe('formatDurationMs', () => {
  it('毫秒 → 秒 → 分秒 → 小时', () => {
    expect(formatDurationMs(0)).toBe('0 ms');
    expect(formatDurationMs(12.4)).toBe('12 ms');
    expect(formatDurationMs(1234)).toBe('1.23 s');
    expect(formatDurationMs(65_000)).toBe('1m 05s');
    expect(formatDurationMs(120_000)).toBe('2m');
    expect(formatDurationMs(2 * 3_600_000 + 3 * 60_000)).toBe('2h 03m');
    expect(formatDurationMs(4 * 3_600_000)).toBe('4h');
  });

  it('负数、空值按 0 处理', () => {
    expect(formatDurationMs(-3)).toBe('0 ms');
    expect(formatDurationMs(undefined)).toBe('0 ms');
  });
});

describe('formatRatio', () => {
  it('0..1 的比例写成百分数；超过 100% 照实显示', () => {
    expect(formatRatio(0.123)).toBe('12.3%');
    expect(formatRatio(1)).toBe('100.0%');
    expect(formatRatio(0.5, 0)).toBe('50%');
    expect(formatRatio(1.2)).toBe('120.0%');
  });

  it('不是数字时显示 -', () => {
    expect(formatRatio(null)).toBe('-');
    expect(formatRatio(Number.NaN)).toBe('-');
  });
});
