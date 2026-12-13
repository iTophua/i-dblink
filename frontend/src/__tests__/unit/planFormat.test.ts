import { describe, it, expect } from 'vitest';
import { costShareLevel, formatPlanMs, formatPlanNumber } from '../../utils/planFormat';

describe('planFormat', () => {
  it('数字：大数用 k / M / B，小数去掉多余的 0，非法值给空串', () => {
    expect(formatPlanNumber(0)).toBe('0');
    expect(formatPlanNumber(12.345)).toBe('12.35');
    // 不到 100 的保留小数，100 以上才取整
    expect(formatPlanNumber(99.6)).toBe('99.6');
    expect(formatPlanNumber(100)).toBe('100');
    expect(formatPlanNumber(999)).toBe('999');
    expect(formatPlanNumber(12345)).toBe('12.3k');
    expect(formatPlanNumber(120000)).toBe('120k');
    expect(formatPlanNumber(2_500_000)).toBe('2.5M');
    expect(formatPlanNumber(1.2e9)).toBe('1.2B');
    expect(formatPlanNumber(-42.5)).toBe('-42.5');
    expect(formatPlanNumber(undefined)).toBe('');
    expect(formatPlanNumber(Number.NaN)).toBe('');
    expect(formatPlanNumber(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('毫秒：不到一秒写成毫秒，否则写成秒', () => {
    expect(formatPlanMs(0.045)).toBe('0.045 ms');
    expect(formatPlanMs(0.5)).toBe('0.5 ms');
    expect(formatPlanMs(12.34)).toBe('12.3 ms');
    expect(formatPlanMs(456.7)).toBe('457 ms');
    expect(formatPlanMs(12.3)).toBe('12.3 ms');
    expect(formatPlanMs(1500)).toBe('1.5 s');
    expect(formatPlanMs(undefined)).toBe('');
  });

  it('代价占比分档：0.8 以上红的、0.5 以上黄的', () => {
    expect(costShareLevel(undefined)).toBe('');
    expect(costShareLevel(0.49)).toBe('');
    expect(costShareLevel(0.5)).toBe('is-warn');
    expect(costShareLevel(0.79)).toBe('is-warn');
    expect(costShareLevel(0.8)).toBe('is-bad');
    expect(costShareLevel(3)).toBe('is-bad');
  });
});
