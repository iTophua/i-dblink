/**
 * QuickChart 的绘制逻辑（纯函数，不依赖 React）：
 * 画一张图的逻辑是 drawQuickChart(ctx, 宽高, 主题)。屏幕上的交互画布（QuickChartCanvas.tsx）和
 * 导出 PNG（renderChartPng）调的是同一个，屏幕上看到的和导出来的一个样（导出不含 hover 状态、字号大一档）。
 * - 文字 / 网格线取主题色；系列色第一条是主题主色，其余依次取 CATEGORICAL_PALETTE。
 * - 字号守阶梯：刻度 11，图例 12；导出 13 / 14（见 AGENTS.md 主题令牌那条）。
 */
import { getThemeConfig } from '../../../styles/theme';
import type { ThemePreset } from '../../../styles/theme';
import { getSeriesColors } from './quickChartData';
import type { ChartData, ChartSeries, QuickChartType } from './quickChartData';

const FONT_FAMILY = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
/** 字号守阶梯：刻度 11，图例 12（见 AGENTS.md 主题令牌那条） */
const SCREEN_FONT = { tick: 11, legend: 12 };
/** 导出的图逻辑宽 1200px，字大一档才看得清——13 / 14 也在阶梯上 */
const EXPORT_FONT = { tick: 13, legend: 14 };
const EXPORT_WIDTH = 1200;
const EXPORT_HEIGHT = 620;
const EXPORT_SCALE = 2;
/** 画布的基准高度 */
export const DEFAULT_HEIGHT = 320;
/** 柱子圆角（守阶梯的 4） */
const BAR_RADIUS = 4;
/** 不超过这么多个点时折线上画圆点 */
const MAX_DOTS = 60;
/** devicePixelRatio 上限：页面放大时它会跟着涨，不设上限画布可能超出浏览器的尺寸限制 */
export const MAX_DPR = 4;
/** hover 时其他类目 / 扇区的不透明度 */
const DIMMED_ALPHA = 0.4;
/** 提示框离鼠标的距离 */
export const TOOLTIP_OFFSET = 14;
/** 饼图：容器够宽时图例放右侧，否则放上方 */
const PIE_SIDE_LEGEND_WIDTH = 560;

const SWATCH_SIZE = 10;
const SWATCH_GAP = 6;
const LEGEND_ITEM_GAP = 16;
/** 类目轴标签最宽画到多少 */
const MAX_CATEGORY_LABEL_WIDTH = 140;
/** 决定类目轴标签隔几个画一个时，标签宽度最多按这个算（再长的反正要截断） */
const MAX_THINNING_WIDTH = 88;
const FULL_TURN = Math.PI * 2;

/** 绘制要用的主题色 */
export interface QuickChartColors {
  isDark: boolean;
  /** 刻度文字 */
  text: string;
  /** 图例文字 */
  textStrong: string;
  /** 网格线 */
  grid: string;
  /** 0 轴线 */
  axis: string;
  /** 不透明的底色：饼图扇区之间的间隙、导出 PNG 的背景 */
  surface: string;
  /** 第一条系列的颜色（主题主色） */
  primary: string;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Arc {
  from: number;
  to: number;
}

/** 最近一次绘制的几何信息：hover 时拿它反查鼠标下是哪个类目 / 扇区 */
export interface QuickChartLayout {
  count: number;
  /** 柱状图 / 折线图的绘图区 */
  plot: Box | null;
  /** 每个类目的宽度 */
  band: number;
  /** 饼图的圆心和各扇区的角度范围（弧度；0 = 12 点方向，顺时针） */
  pie: { cx: number; cy: number; r: number; arcs: Arc[] } | null;
}

interface FontSizes {
  tick: number;
  legend: number;
}

interface DrawOptions {
  data: ChartData;
  type: QuickChartType;
  /** CSS 像素 */
  width: number;
  height: number;
  colors: QuickChartColors;
  stacked?: boolean;
  /** 高亮的类目 / 扇区；null = 没有 hover */
  hoverIndex?: number | null;
  /** 饼图扇区间隙、折线圆点描边的颜色，默认 colors.surface */
  surface?: string;
  /** 图里「无数据」的文案 */
  emptyText?: string;
  font?: FontSizes;
}

// ---------------------------------------------------------------------------
// 主题色
// ---------------------------------------------------------------------------

export function resolveChartColors(isDark: boolean, preset?: ThemePreset): QuickChartColors {
  const { colors, neutralColors } = getThemeConfig(isDark ? 'dark' : 'light', preset);
  return {
    isDark,
    text: neutralColors.textSecondary,
    textStrong: neutralColors.textPrimary,
    grid: neutralColors.border,
    axis: neutralColors.borderDark,
    surface: neutralColors.backgroundCard,
    primary: colors.primary,
  };
}

/** 给 #RGB / #RRGGBB 加透明度；别的写法原样返回 */
function withAlpha(color: string, alpha: number): string {
  const hex = color.trim();
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  if (!/^#[0-9a-fA-F]{6}$/.test(full)) return color;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 画布实际落在什么底色上：沿着祖先找第一个不透明的背景色，找不到用 fallback */
export function findSurfaceColor(element: Element | null, fallback: string): string {
  for (let node = element; node; node = node.parentElement) {
    const background = getComputedStyle(node).backgroundColor;
    const transparent = !background || background === 'transparent' || /,\s*0\)$/.test(background);
    if (!transparent) return background;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// 刻度与数字格式
// ---------------------------------------------------------------------------

function decimalsOf(step: number): number {
  for (let decimals = 0; decimals <= 12; decimals++) {
    if (Number(step.toFixed(decimals)) === step) return decimals;
  }
  return 12;
}

interface NiceScale {
  min: number;
  max: number;
  /** 刻度值 */
  ticks: number[];
  /** 刻度标签保留几位小数 */
  decimals: number;
}

/**
 * 「好看的刻度」：步长取 1 / 2 / 2.5 / 5 × 10^n，条数在 target（默认约 5 条网格线）上下 2 条以内
 * 就算合格，合格的里面取两头留白最少的（免得为了凑 5 条把轴拉得很长），留白一样再取条数近的。
 * 整数数据（计数之类）范围又不大时只用整数步长，免得刻度落在 0.25 这种位置上
 */
function niceTicks(min: number, max: number, target = 5): NiceScale {
  let lo = Number.isFinite(min) ? min : 0;
  let hi = Number.isFinite(max) ? max : 1;
  if (lo > hi) [lo, hi] = [hi, lo];
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.5 || 1;
    lo -= pad;
    hi += pad;
  }
  const integerOnly = Number.isInteger(lo) && Number.isInteger(hi) && hi - lo <= 20;
  const magnitude = Math.max(
    integerOnly ? 1 : 0,
    Math.pow(10, Math.floor(Math.log10((hi - lo) / Math.max(1, target - 1))))
  );
  let best = { step: magnitude, lo, hi };
  let bestScore = Infinity;
  for (const multiple of integerOnly ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]) {
    const step = multiple * magnitude;
    const tickLo = Math.floor(lo / step + 1e-9) * step;
    const tickHi = Math.ceil(hi / step - 1e-9) * step;
    const count = Math.round((tickHi - tickLo) / step) + 1;
    // 留白：刻度范围比数据范围两头多出来的部分，占数据范围的比例
    const waste = (lo - tickLo + tickHi - hi) / (hi - lo);
    const offset = Math.abs(count - target);
    const score = Math.max(0, offset - 2) * 1e6 + waste + offset * 0.01;
    if (score < bestScore) {
      bestScore = score;
      best = { step, lo: tickLo, hi: tickHi };
    }
  }
  const decimals = decimalsOf(best.step);
  const count = Math.round((best.hi - best.lo) / best.step);
  const ticks = Array.from({ length: count + 1 }, (_, i) =>
    Number((best.lo + i * best.step).toFixed(decimals))
  );
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks, decimals };
}

/** 1234567.89 → 1,234,567.89 */
function groupThousands(text: string): string {
  const [integer, fraction] = text.split('.');
  const negative = integer.startsWith('-');
  const digits = negative ? integer.slice(1) : integer;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fraction !== undefined ? `.${fraction}` : ''}`;
}

/** 33.0 → 33，4.50 → 4.5 */
function trimZeros(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

function formatTick(value: number, decimals: number): string {
  return groupThousands(value.toFixed(decimals));
}

/** 提示框 / 图例里的值：带千分位，小数不超过 6 位有效数字（< 1）或 4 位小数（≥ 1） */
function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '–';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  const text =
    abs >= 1e21
      ? value.toExponential(2)
      : String(abs < 1 ? Number(value.toPrecision(6)) : Number(value.toFixed(4)));
  return /[eE]/.test(text) ? text : groupThousands(text);
}

/** 百分比：< 0.1% 显示 <0.1%；不到 1% 留两位小数，不到 10% 留一位 */
function formatPercent(percent: number): string {
  if (!(percent > 0)) return '0%';
  if (percent < 0.1) return '<0.1%';
  return `${trimZeros(percent.toFixed(percent < 1 ? 2 : percent < 10 ? 1 : 0))}%`;
}

// ---------------------------------------------------------------------------
// 文字与图例
// ---------------------------------------------------------------------------

function setFont(ctx: CanvasRenderingContext2D, size: number): void {
  ctx.font = `${size}px ${FONT_FAMILY}`;
}

/** 超宽的文字截断加「…」（按宽度量，不按字数） */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${chars.slice(0, mid).join('')}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('')}…`;
}

interface LegendItem {
  color: string;
  text: string;
}

/** 图例怎么换行：一行放不下就折到下一行；单项比整行还宽的截断。调用前先设好字体 */
function layoutLegend(
  ctx: CanvasRenderingContext2D,
  items: LegendItem[],
  maxWidth: number
): LegendItem[][] {
  const rows: LegendItem[][] = [];
  let row: LegendItem[] = [];
  let rowWidth = 0;
  for (const item of items) {
    let text = item.text;
    let width = SWATCH_SIZE + SWATCH_GAP + ctx.measureText(text).width;
    const limit = Math.max(SWATCH_SIZE + SWATCH_GAP, maxWidth);
    if (width > limit) {
      text = fitText(ctx, text, limit - SWATCH_SIZE - SWATCH_GAP);
      width = limit;
    }
    if (row.length > 0 && rowWidth + LEGEND_ITEM_GAP + width > maxWidth) {
      rows.push(row);
      row = [];
      rowWidth = 0;
    }
    rowWidth += (row.length > 0 ? LEGEND_ITEM_GAP : 0) + width;
    row.push({ color: item.color, text });
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  font: FontSizes,
  rows: LegendItem[][],
  x: number,
  y: number,
  textColor: string
): void {
  const rowHeight = font.legend + 8;
  setFont(ctx, font.legend);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  rows.forEach((row, rowIndex) => {
    let cursor = x;
    const centerY = y + rowIndex * rowHeight + rowHeight / 2;
    for (const item of row) {
      ctx.fillStyle = item.color;
      ctx.beginPath();
      roundedRect(ctx, cursor, centerY - SWATCH_SIZE / 2, SWATCH_SIZE, SWATCH_SIZE, 2);
      ctx.fill();
      ctx.fillStyle = textColor;
      ctx.fillText(item.text, cursor + SWATCH_SIZE + SWATCH_GAP, centerY);
      cursor += SWATCH_SIZE + SWATCH_GAP + ctx.measureText(item.text).width + LEGEND_ITEM_GAP;
    }
  });
}

/** 「无数据」写在给定区域的左上角 */
function drawNoData(
  ctx: CanvasRenderingContext2D,
  font: FontSizes,
  text: string | undefined,
  box: Box,
  textColor: string
): void {
  setFont(ctx, font.legend);
  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text ?? '', box.x, box.y + (font.legend + 8) / 2);
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** 柱子的路径：圆角 4，只圆离 0 远的那一头（堆叠时只有最上面 / 最下面一段圆） */
function barPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  roundTop: boolean,
  roundBottom: boolean
): void {
  const r = Math.min(BAR_RADIUS, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  if (roundTop) ctx.arcTo(x + w, y, x + w, y + r, r);
  else ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - r);
  if (roundBottom) ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  else ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + r, y + h);
  if (roundBottom) ctx.arcTo(x, y + h, x, y + h - r, r);
  else ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + r);
  if (roundTop) ctx.arcTo(x, y, x + r, y, r);
  else ctx.lineTo(x, y);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// 柱状图 / 折线图
// ---------------------------------------------------------------------------

interface SeriesExtent {
  min: number | null;
  max: number | null;
  /** 堆叠时每个类目的累计值：正、负各一摞 */
  totals: { pos: number; neg: number }[];
}

/** 数据的范围；堆叠时按累加之后的值算 */
function seriesExtent(series: ChartSeries[], stacked: boolean): SeriesExtent {
  const count = series[0]?.values.length ?? 0;
  const totals = Array.from({ length: count }, () => ({ pos: 0, neg: 0 }));
  let min: number | null = null;
  let max: number | null = null;
  const see = (value: number) => {
    if (min === null || value < min) min = value;
    if (max === null || value > max) max = value;
  };
  for (let i = 0; i < count; i++) {
    let pos = 0;
    let neg = 0;
    let any = false;
    for (const item of series) {
      const value = item.values[i];
      if (!Number.isFinite(value)) continue;
      if (stacked) {
        if (value >= 0) pos += value;
        else neg += value;
      } else see(value);
      any = true;
    }
    // 这一列一个有值的点都没有时不把 0 算进范围，否则全是 NaN 的数据会被当成「有个 0」
    if (stacked && any) {
      totals[i] = { pos, neg };
      see(pos);
      see(neg);
    }
  }
  return { min, max, totals };
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  plot: Box,
  band: number,
  series: ChartSeries[],
  stacked: boolean,
  totals: { pos: number; neg: number }[],
  seriesColors: string[],
  yOf: (value: number) => number,
  hoverIndex: number | null
): void {
  const count = series[0]?.values.length ?? 0;
  const size = series.length;
  const groupWidth = stacked ? Math.min(band * 0.6, 48) : Math.min(band * 0.72, 24 + 36 * size);
  const gap = stacked || size < 2 ? 0 : Math.min(3, (groupWidth / size) * 0.15);
  const barWidth = stacked ? groupWidth : (groupWidth - gap * (size - 1)) / size;
  for (let i = 0; i < count; i++) {
    const groupX = plot.x + band * i + (band - groupWidth) / 2;
    const dimmed = hoverIndex !== null && i !== hoverIndex;
    let positiveBase = 0;
    let negativeBase = 0;
    for (let j = 0; j < size; j++) {
      const value = series[j].values[i];
      // 没有可计的值（NaN）或正好是 0：不画柱
      if (!Number.isFinite(value) || value === 0) continue;
      let from = 0;
      let to = value;
      if (stacked) {
        if (value > 0) {
          from = positiveBase;
          to = positiveBase + value;
          positiveBase = to;
        } else {
          from = negativeBase;
          to = negativeBase + value;
          negativeBase = to;
        }
      }
      let top = yOf(Math.max(from, to));
      let bottom = yOf(Math.min(from, to));
      // 很小的值也留 1px，看得见
      if (bottom - top < 1) {
        if (value > 0) top = bottom - 1;
        else bottom = top + 1;
      }
      ctx.globalAlpha = dimmed ? DIMMED_ALPHA : 1;
      ctx.fillStyle = seriesColors[j];
      barPath(
        ctx,
        stacked ? groupX : groupX + j * (barWidth + gap),
        top,
        barWidth,
        bottom - top,
        value > 0 && (!stacked || to === totals[i].pos),
        value < 0 && (!stacked || to === totals[i].neg)
      );
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** 一条线的高度：null 表示这个点没有值（断线处） */
type LineLevel = (number | null)[];

/** 沿着一串连续有值的点描一条折线 */
function strokeLevel(
  ctx: CanvasRenderingContext2D,
  level: LineLevel,
  xOf: (index: number) => number,
  yOf: (value: number) => number
): void {
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < level.length; i++) {
    const value = level[i];
    if (value === null) {
      started = false;
      continue;
    }
    if (started) ctx.lineTo(xOf(i), yOf(value));
    else ctx.moveTo(xOf(i), yOf(value));
    started = true;
  }
  ctx.stroke();
}

/** 堆叠时两条线之间的填充带（遇到断点就分段） */
function fillBetween(
  ctx: CanvasRenderingContext2D,
  lower: LineLevel,
  upper: LineLevel,
  xOf: (index: number) => number,
  yOf: (value: number) => number
): void {
  const drawRun = (run: number[]) => {
    if (run.length === 0) return;
    ctx.beginPath();
    run.forEach((i, k) => {
      const x = xOf(i);
      const y = yOf(upper[i] ?? 0);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(xOf(run[k]), yOf(lower[run[k]] ?? 0));
    ctx.closePath();
    ctx.fill();
  };
  let run: number[] = [];
  for (let i = 0; i < upper.length; i++) {
    if (upper[i] !== null && lower[i] !== null) run.push(i);
    else {
      drawRun(run);
      run = [];
    }
  }
  drawRun(run);
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  plot: Box,
  band: number,
  series: ChartSeries[],
  stacked: boolean,
  seriesColors: string[],
  yOf: (value: number) => number,
  hoverIndex: number | null,
  guideColor: string,
  ringColor: string
): void {
  const count = series[0]?.values.length ?? 0;
  const xOf = (index: number) => plot.x + band * (index + 0.5);
  const hasHover = hoverIndex !== null && hoverIndex < count;

  // hover 的竖线压在图形下面
  if (hasHover) {
    const guideX = Math.round(xOf(hoverIndex)) + 0.5;
    ctx.strokeStyle = guideColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(guideX, plot.y);
    ctx.lineTo(guideX, plot.y + plot.h);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 每条线的高度：堆叠时画在「它 + 前面几条」的累计值上，前面的点没有值时这里也断；第一条的下面是 0
  let base: LineLevel = new Array(count).fill(0);
  const levels: LineLevel[] = [];
  for (let j = 0; j < series.length; j++) {
    const level = series[j].values.map((value, i) => {
      if (!Number.isFinite(value)) return null;
      if (!stacked) return value;
      return base[i] === null ? null : base[i] + value;
    });
    levels.push(level);
    base = level;
  }

  levels.forEach((level, j) => {
    const color = seriesColors[j];
    if (stacked) {
      ctx.fillStyle = withAlpha(color, 0.14);
      fillBetween(ctx, j === 0 ? new Array(count).fill(0) : levels[j - 1], level, xOf, yOf);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    strokeLevel(ctx, level, xOf, yOf);
    if (count <= MAX_DOTS) {
      for (let i = 0; i < count; i++) {
        const value = level[i];
        if (value === null) continue;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(xOf(i), yOf(value), 3, 0, FULL_TURN);
        ctx.fill();
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  });

  // hover 的点放大一圈
  if (!hasHover) return;
  for (let j = levels.length - 1; j >= 0; j--) {
    const value = levels[j][hoverIndex];
    if (value === null) continue;
    const x = xOf(hoverIndex);
    const y = yOf(value);
    ctx.fillStyle = withAlpha(seriesColors[j], 0.25);
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, FULL_TURN);
    ctx.fill();
    ctx.fillStyle = seriesColors[j];
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, FULL_TURN);
    ctx.fill();
  }
}

function drawCartesian(ctx: CanvasRenderingContext2D, o: DrawOptions): QuickChartLayout {
  const { data, width, height, colors } = o;
  const font = o.font ?? SCREEN_FONT;
  const labels = data.labels;
  const series = data.series;
  const count = labels.length;
  const stacked = o.stacked === true;
  const hoverIndex = o.hoverIndex ?? null;
  const seriesColors = getSeriesColors(series.length, colors.primary);
  const padX = 12;
  const legendTop = 8;

  // 图例在顶部，先量出占几行
  setFont(ctx, font.legend);
  const legendRows = layoutLegend(
    ctx,
    series.map((item, i) => ({ color: seriesColors[i], text: item.key })),
    Math.max(1, width - padX * 2)
  );
  // 图例和绘图区之间留一点空：最上面那条刻度的文字是跨在网格线上的
  const legendBottom = legendTop + legendRows.length * (font.legend + 8);
  const plot: Box = {
    x: padX,
    y: legendBottom + 8,
    w: 0,
    h: Math.max(1, height - (legendBottom + 8) - (font.tick + 16)),
  };

  const extent = seriesExtent(series, stacked);
  // 一个能画的值都没有：留图例，正文说明没有数据
  if (extent.min === null || extent.max === null) {
    drawLegend(ctx, font, legendRows, padX, legendTop, colors.textStrong);
    drawNoData(
      ctx,
      font,
      o.emptyText,
      { x: padX, y: plot.y, w: Math.max(1, width - padX * 2), h: plot.h },
      colors.text
    );
    return { count, plot: null, band: 0, pie: null };
  }

  // 纵轴：柱状图从 0 起；折线图按数据的范围来，不强制从 0 开始
  const isBar = o.type === 'bar';
  const scale = niceTicks(
    isBar ? Math.min(0, extent.min) : extent.min,
    isBar ? Math.max(0, extent.max) : extent.max,
    5
  );
  // 最外两条刻度不贴着绘图区的边：两头各让出刻度跨度的 5%
  // （柱状图没有负值时 0 线就是底边，下面不让）
  const tickSpan = scale.max - scale.min;
  const domainMin = scale.min - (isBar && scale.min === 0 ? 0 : tickSpan * 0.05);
  const domainMax = scale.max + tickSpan * 0.05;

  // 刻度文字有多宽，左边就留多少
  setFont(ctx, font.tick);
  const tickLabels = scale.ticks.map((tick) => formatTick(tick, scale.decimals));
  let tickWidth = 0;
  for (const label of tickLabels) tickWidth = Math.max(tickWidth, ctx.measureText(label).width);
  plot.x = padX + tickWidth + 8;
  plot.w = Math.max(1, width - plot.x - padX);
  const band = plot.w / count;
  const yOf = (value: number) =>
    plot.y + plot.h - ((value - domainMin) / (domainMax - domainMin)) * plot.h;

  drawLegend(ctx, font, legendRows, padX, legendTop, colors.textStrong);

  // 网格线和刻度
  setFont(ctx, font.tick);
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.grid;
  ctx.fillStyle = colors.text;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  scale.ticks.forEach((tick, i) => {
    const y = Math.round(yOf(tick)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
    ctx.stroke();
    ctx.fillText(tickLabels[i], plot.x - 8, y);
  });

  // hover 的类目衬一层底色
  if (hoverIndex !== null && hoverIndex < count) {
    ctx.fillStyle = withAlpha(colors.primary, colors.isDark ? 0.16 : 0.08);
    ctx.fillRect(plot.x + band * hoverIndex, plot.y, band, plot.h);
  }

  const surface = o.surface ?? colors.surface;
  if (isBar) {
    drawBars(ctx, plot, band, series, stacked, extent.totals, seriesColors, yOf, hoverIndex);
  } else {
    drawLines(
      ctx,
      plot,
      band,
      series,
      stacked,
      seriesColors,
      yOf,
      hoverIndex,
      colors.axis,
      surface
    );
  }

  // 0 线：有负值时它是基线；范围跨 0 时也画
  if (scale.min <= 0 && scale.max >= 0) {
    const zeroY = Math.round(yOf(0)) + 0.5;
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.x, zeroY);
    ctx.lineTo(plot.x + plot.w, zeroY);
    ctx.stroke();
  }

  // 类目轴标签：先按「不截断时最宽有多长」决定隔几个画一个（太密的抽稀），放得下的才不截断。
  // 反正要被截断的超长标签不参与这个判断，免得一个长名字把旁边的短标签都挤掉
  let naturalWidth = 0;
  for (const label of labels) {
    naturalWidth = Math.max(naturalWidth, ctx.measureText(label).width);
    if (naturalWidth >= MAX_THINNING_WIDTH) break;
  }
  const step = Math.max(1, Math.ceil((Math.min(naturalWidth, MAX_THINNING_WIDTH) + 12) / band));
  const labelLimit = Math.max(24, Math.min(band * step - 8, MAX_CATEGORY_LABEL_WIDTH));
  const categoryLabels = labels.map((label) => fitText(ctx, label, labelLimit));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  // 画完柱子 fillStyle 还停在系列色上，文字要换回来
  ctx.fillStyle = colors.text;
  categoryLabels.forEach((label, i) => {
    if (i % step !== 0) return;
    const half = ctx.measureText(label).width / 2;
    const center = Math.min(
      Math.max(plot.x + band * (i + 0.5), plot.x + half),
      plot.x + plot.w - half
    );
    ctx.fillText(label, center, plot.y + plot.h + 6);
  });

  return { count, plot, band, pie: null };
}

// ---------------------------------------------------------------------------
// 饼图
// ---------------------------------------------------------------------------

function drawPie(ctx: CanvasRenderingContext2D, o: DrawOptions): QuickChartLayout {
  const { data, width, height, colors } = o;
  const font = o.font ?? SCREEN_FONT;
  const labels = data.labels;
  const values = data.series[0].values;
  const rowHeight = font.legend + 8;
  let total = 0;
  const drawable = values.map((value) => {
    const ok = Number.isFinite(value) && value > 0;
    if (ok) total += value;
    return ok;
  });
  const sliceColors = getSeriesColors(labels.length, colors.primary);
  const items = labels.map<LegendItem>((label, i) => ({
    color: sliceColors[i],
    text: `${label}  ${formatValue(values[i])} (${formatPercent(
      drawable[i] ? (values[i] / total) * 100 : 0
    )})`,
  }));

  setFont(ctx, font.legend);
  let legendRows: LegendItem[][];
  let legendBox: Box;
  let area: Box;
  if (width >= PIE_SIDE_LEGEND_WIDTH) {
    // 图例在右侧：一行一项
    const legendWidth = Math.min(320, Math.round(width * 0.42));
    legendBox = {
      x: width - legendWidth + 4,
      y: 12,
      w: legendWidth - 16,
      h: Math.max(0, height - 24),
    };
    legendRows = items.map((item) => layoutLegend(ctx, [item], legendBox.w)[0]);
    area = { x: 0, y: 0, w: width - legendWidth, h: height };
  } else {
    // 图例在上方：按宽度折行
    legendBox = { x: 12, y: 10, w: Math.max(1, width - 24), h: 0 };
    legendRows = layoutLegend(ctx, items, legendBox.w);
    legendBox.h = legendRows.length * rowHeight;
    area = { x: 0, y: 10 + legendBox.h, w: width, h: Math.max(0, height - 10 - legendBox.h) };
  }

  // 全 0 / 全 NaN：不画扇区，在图例区说明没有数据
  if (!(total > 0)) {
    drawNoData(ctx, font, o.emptyText, legendBox, colors.text);
    return { count: labels.length, plot: null, band: 0, pie: null };
  }

  // 扇区悬停时会往外挪 4px，半径先留出来
  const radius = Math.max(0, Math.min(area.w, area.h) / 2 - 12);
  const cx = area.x + area.w / 2;
  const cy = area.y + area.h / 2;
  let angle = 0;
  const arcs = labels.map<Arc>((_, i) => {
    const sweep = drawable[i] ? (values[i] / total) * FULL_TURN : 0;
    const arc = { from: angle, to: angle + sweep };
    angle += sweep;
    return arc;
  });
  // 只有一个扇区时描边会在圆心到顶点之间画出一道线，不描
  const gaps = drawable.filter(Boolean).length > 1;

  labels.forEach((_, i) => {
    if (!drawable[i]) return;
    const { from, to } = arcs[i];
    const hovered = o.hoverIndex === i;
    const middle = (from + to) / 2 - Math.PI / 2;
    const offset = hovered ? 4 : 0;
    const x = cx + Math.cos(middle) * offset;
    const y = cy + Math.sin(middle) * offset;
    ctx.globalAlpha = o.hoverIndex != null && !hovered ? DIMMED_ALPHA : 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, radius, from - Math.PI / 2, to - Math.PI / 2);
    ctx.closePath();
    ctx.fillStyle = sliceColors[i];
    ctx.fill();
    // 扇区之间留缝：用底色描边
    if (gaps) {
      ctx.strokeStyle = o.surface ?? colors.surface;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  });
  ctx.globalAlpha = 1;

  drawLegend(ctx, font, legendRows, legendBox.x, legendBox.y, colors.textStrong);
  return {
    count: labels.length,
    plot: null,
    band: 0,
    pie: { cx, cy, r: radius, arcs },
  };
}

// ---------------------------------------------------------------------------
// 统一入口、命中判断
// ---------------------------------------------------------------------------

/** 给定上下文、宽高和主题，把 data 画成一张图（不碰背景：交互画布是透明的，导出由调用方先铺底色） */
export function drawQuickChart(ctx: CanvasRenderingContext2D, o: DrawOptions): QuickChartLayout {
  const font = o.font ?? SCREEN_FONT;
  if (o.data.labels.length === 0 || o.data.series.length === 0) {
    setFont(ctx, font.legend);
    ctx.fillStyle = o.colors.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(o.emptyText ?? '', o.width / 2, o.height / 2);
    return { count: 0, plot: null, band: 0, pie: null };
  }
  return o.type === 'pie' ? drawPie(ctx, o) : drawCartesian(ctx, o);
}

/** 鼠标落在哪个类目 / 扇区上；不在图形上返回 null */
export function hitTestQuickChart(layout: QuickChartLayout, x: number, y: number): number | null {
  const { pie } = layout;
  if (pie) {
    const dx = x - pie.cx;
    const dy = y - pie.cy;
    const reach = pie.r + 4;
    if (dx * dx + dy * dy > reach * reach) return null;
    const angle = (Math.atan2(dy, dx) + Math.PI / 2 + FULL_TURN) % FULL_TURN;
    for (let i = 0; i < pie.arcs.length; i++) {
      const { from, to } = pie.arcs[i];
      if (to > from && angle >= from && angle < to) return i;
    }
    // 浮点误差让角度落在最后一个扇区的 to 之后：归到最后一个有面积的扇区
    for (let i = pie.arcs.length - 1; i >= 0; i--) {
      if (pie.arcs[i].to > pie.arcs[i].from) return i;
    }
    return null;
  }
  const { plot } = layout;
  if (!plot || layout.count === 0) return null;
  if (x < plot.x || x > plot.x + plot.w || y < plot.y || y > plot.y + plot.h) return null;
  return Math.min(layout.count - 1, Math.max(0, Math.floor((x - plot.x) / layout.band)));
}

interface TooltipRow {
  color: string;
  /** 指标名；饼图只有一行，不带名字 */
  name: string;
  value: string;
}

export function tooltipContent(
  data: ChartData,
  type: QuickChartType,
  index: number,
  primary: string
): { title: string; rows: TooltipRow[] } {
  const title = data.labels[index] ?? '';
  if (type === 'pie') {
    const value = data.series[0]?.values[index] ?? NaN;
    let total = 0;
    for (const item of data.series[0]?.values ?? [])
      if (Number.isFinite(item) && item > 0) total += item;
    const percent = total > 0 && value > 0 ? (value / total) * 100 : 0;
    return {
      title,
      rows: [
        {
          color: getSeriesColors(data.labels.length, primary)[index],
          name: '',
          value: `${formatValue(value)} (${formatPercent(percent)})`,
        },
      ],
    };
  }
  const colors = getSeriesColors(data.series.length, primary);
  return {
    title,
    rows: data.series.map((item, i) => ({
      color: colors[i],
      name: item.key,
      value: formatValue(item.values[index] ?? NaN),
    })),
  };
}

// ---------------------------------------------------------------------------
// 导出 PNG
// ---------------------------------------------------------------------------

export interface RenderChartPngOptions {
  data: ChartData;
  type: QuickChartType;
  isDark: boolean;
  stacked?: boolean;
  /** 主题预设，默认 default */
  preset?: ThemePreset;
  /** 逻辑尺寸（px），默认 1200 × 620 */
  width?: number;
  height?: number;
  /** 放大倍数，默认 2 */
  scale?: number;
}

/** 按当前主题在离屏 canvas 上画一张（带图例、轴，不带 hover 状态），返回 PNG 的 base64（不带 `data:` 前缀） */
export function renderChartPng(options: RenderChartPngOptions): string {
  const width = options.width ?? EXPORT_WIDTH;
  const height = options.height ?? EXPORT_HEIGHT;
  const scale = options.scale ?? EXPORT_SCALE;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available');
  const colors = resolveChartColors(options.isDark, options.preset);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  // 导出的图自带底色（和界面同主题）：透明 PNG 贴到别处是黑底
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, width, height);
  drawQuickChart(ctx, {
    data: options.data,
    type: options.type,
    width,
    height,
    colors,
    stacked: options.stacked,
    surface: colors.surface,
    font: EXPORT_FONT,
  });
  const dataUrl = canvas.toDataURL('image/png');
  // WriteExportFile 要的是纯 base64，前缀去掉（同 ERDiagram 的导出）
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
