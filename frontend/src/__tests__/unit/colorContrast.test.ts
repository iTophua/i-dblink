import { describe, it, expect } from 'vitest';
import {
  badgeColorsFor,
  contrastRatio,
  ensureIconContrast,
  iconColorFor,
  parseHexColor,
  readableOn,
} from '../../utils/colorContrast';

/** GroupDialog 里给用户挑的 8 个分组色 */
const GROUP_PALETTE = [
  '#3B82F6',
  '#059669',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#06B6D4',
  '#EC4899',
  '#6B7280',
];
/** 旧版本存的 antd 色值，色板里没有但还能显示 */
const LEGACY_PALETTE = [
  '#1677FF',
  '#52C41A',
  '#FAAD14',
  '#F5222D',
  '#722ED1',
  '#13C2C2',
  '#EB2F96',
  '#6d6d6d',
];

describe('parseHexColor / contrastRatio', () => {
  it('认 3 位和 6 位十六进制，其余返回 null', () => {
    expect(parseHexColor('#abc')).toEqual([170, 187, 204]);
    expect(parseHexColor('#6366F1')).toEqual([99, 102, 241]);
    expect(parseHexColor('rgba(0,0,0,0.5)')).toBeNull();
    expect(parseHexColor('var(--x)')).toBeNull();
    expect(parseHexColor('#12345')).toBeNull();
  });

  it('对比度与 WCAG 的参考值一致（黑白 21:1，白与 #767676 约 4.54:1）', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 1);
    expect(contrastRatio('#767676', '#FFFFFF')!).toBeCloseTo(4.54, 2);
    expect(contrastRatio('#fff', '#FFF')).toBe(1);
    expect(contrastRatio('not-a-color', '#FFF')).toBeNull();
  });
});

describe('readableOn / badgeColorsFor', () => {
  // 分组徽标是「用户自选颜色 + 数字」：色板里每个颜色都要读得出来
  it.each([...GROUP_PALETTE, ...LEGACY_PALETTE])('分组色 %s 上的徽标文字对比度 ≥ 4.5', (color) => {
    const { bg, fg, ratio } = readableOn(color);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(bg, fg)).toBeCloseTo(ratio, 5);
  });

  it('已经达标的颜色原样保留，不推色', () => {
    // 深红配白字本来就够，不该被改
    expect(readableOn('#B91C1C')).toMatchObject({ bg: '#B91C1C', fg: '#FFFFFF' });
    // 浅黄配深字够，也不改
    expect(readableOn('#FACC15').bg).toBe('#FACC15');
  });

  it('推色时取改动最小的方向：橙色配白字只有 2.2，这里改用深字而不是把橙压黑', () => {
    const { fg, bg } = readableOn('#F59E0B');
    expect(fg).not.toBe('#FFFFFF');
    expect(bg.toUpperCase()).toBe('#F59E0B');
  });

  it('认不出的写法原样返回、用白字，不乱猜', () => {
    expect(readableOn('rgba(1,2,3,0.5)')).toEqual({
      bg: 'rgba(1,2,3,0.5)',
      fg: '#FFFFFF',
      ratio: 0,
    });
  });

  it('badgeColorsFor 对同一个入参返回同一个对象（缓存）', () => {
    expect(badgeColorsFor('#EF4444')).toBe(badgeColorsFor('#EF4444'));
  });
});

describe('iconColorFor', () => {
  // 侧栏底色：Pro 浅 / Pro 深
  const SURFACES = ['#F2F3F8', '#101118'];

  it.each(GROUP_PALETTE.flatMap((color) => SURFACES.map((surface) => [color, surface] as const)))(
    '分组色 %s 作为图标色在底色 %s 上 ≥ 3:1',
    (color, surface) => {
      const { color: icon, ratio } = iconColorFor(color, surface);
      expect(ratio).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(icon, surface)!).toBeGreaterThanOrEqual(3);
    }
  );

  it('已经够深的颜色不动：深色底上的红本来就是 3.9:1', () => {
    expect(iconColorFor('#EF4444', '#101118').color).toBe('#EF4444');
  });

  it('认不出的颜色原样返回', () => {
    expect(ensureIconContrast('var(--group-color)', '#FFFFFF')).toEqual({
      color: 'var(--group-color)',
      ratio: 0,
    });
  });
});
