/**
 * WCAG 对比度的小工具。
 *
 * 用在「用户自选的颜色上还要叠文字 / 图标」的地方（分组的徽标和图标）：色板是给用户挑的，
 * 不能指望每个颜色配白字都读得出来——橙色配白字只有 2.2:1。运行时按对比度挑字色、必要时
 * 把底色往深或往浅推一点。只认 `#rgb` / `#rrggbb`；认不出的写法（rgba、变量）返回 null，
 * 调用方退回原值，不猜。
 */

export type Rgb = [number, number, number];

const WHITE = '#FFFFFF';
/** 深字不用纯黑：压在饱和色上比纯黑柔和，对比度几乎不变 */
const INK = '#16161D';

export function parseHexColor(hex: string): Rgb | null {
  const m = /^\s*#([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(hex);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3)
    h = h
      .split('')
      .map((c) => c + c)
      .join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function toHexColor([r, g, b]: Rgb): string {
  const part = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

export function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** 两个 #rgb / #rrggbb 颜色的对比度；任一个认不出返回 null */
export function contrastRatio(a: string, b: string): number | null {
  const ca = parseHexColor(a);
  const cb = parseHexColor(b);
  if (!ca || !cb) return null;
  const la = relativeLuminance(ca);
  const lb = relativeLuminance(cb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const mix = (rgb: Rgb, target: Rgb, amount: number): Rgb => [
  rgb[0] + (target[0] - rgb[0]) * amount,
  rgb[1] + (target[1] - rgb[1]) * amount,
  rgb[2] + (target[2] - rgb[2]) * amount,
];

const BLACK: Rgb = [0, 0, 0];
const WHITE_RGB: Rgb = [255, 255, 255];
const MAX_STEPS = 24;
const STEP = 0.05;

/**
 * 给 `bg` 选一个读得出来的字色（白或深），必要时把底色往深 / 往浅推到对比度 ≥ target。
 * 两个方向各试，取改动最小的那个；底色认不出时原样返回、用白字。
 */
export function readableOn(bg: string, target = 4.5): { bg: string; fg: string; ratio: number } {
  const rgb = parseHexColor(bg);
  if (!rgb) return { bg, fg: WHITE, ratio: 0 };
  let best: { bg: string; fg: string; ratio: number; steps: number } | null = null;
  for (const [fg, toward] of [
    [WHITE, BLACK],
    [INK, WHITE_RGB],
  ] as const) {
    for (let steps = 0; steps <= MAX_STEPS; steps++) {
      const mixed = mix(rgb, toward, steps * STEP);
      const hex = toHexColor(mixed);
      const ratio = contrastRatio(hex, fg);
      if (ratio !== null && ratio >= target) {
        if (!best || steps < best.steps || (steps === best.steps && ratio > best.ratio)) {
          best = { bg: hex, fg, ratio, steps };
        }
        break;
      }
    }
  }
  return (
    best ?? { bg: toHexColor(rgb), fg: WHITE, ratio: contrastRatio(toHexColor(rgb), WHITE) ?? 0 }
  );
}

/**
 * 让 `color` 在 `surface` 上作为图标 / 线条可见（非文本对比度，默认 3:1）：往深或往浅推到
 * 达标，取改动最小的方向。任一个颜色认不出时原样返回 `color`。
 */
export function ensureIconContrast(
  color: string,
  surface: string,
  target = 3
): { color: string; ratio: number } {
  const rgb = parseHexColor(color);
  const base = parseHexColor(surface);
  if (!rgb || !base) return { color, ratio: 0 };
  let best: { color: string; ratio: number; steps: number } | null = null;
  for (const toward of [BLACK, WHITE_RGB]) {
    for (let steps = 0; steps <= MAX_STEPS; steps++) {
      const hex = toHexColor(mix(rgb, toward, steps * STEP));
      const ratio = contrastRatio(hex, surface);
      if (ratio !== null && ratio >= target) {
        if (!best || steps < best.steps || (steps === best.steps && ratio > best.ratio)) {
          best = { color: hex, ratio, steps };
        }
        break;
      }
    }
  }
  return best ?? { color: toHexColor(rgb), ratio: contrastRatio(toHexColor(rgb), surface) ?? 0 };
}

const badgeCache = new Map<string, { bg: string; fg: string; ratio: number }>();
const iconCache = new Map<string, { color: string; ratio: number }>();

/** 同一个分组色每次渲染都要算，结果只取决于入参：缓存一下 */
export function badgeColorsFor(bg: string): { bg: string; fg: string; ratio: number } {
  let hit = badgeCache.get(bg);
  if (!hit) {
    hit = readableOn(bg, 4.5);
    badgeCache.set(bg, hit);
  }
  return hit;
}

export function iconColorFor(color: string, surface: string): { color: string; ratio: number } {
  const key = `${color}|${surface}`;
  let hit = iconCache.get(key);
  if (!hit) {
    hit = ensureIconContrast(color, surface, 3);
    iconCache.set(key, hit);
  }
  return hit;
}
