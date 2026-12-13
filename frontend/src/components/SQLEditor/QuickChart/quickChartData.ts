/**
 * 查询结果快速图表的数据层：列类型探测、分组聚合、默认配置、调色板。
 *
 * 全是纯函数，不碰 DOM——绘制在 QuickChartCanvas.tsx，配置界面在 QuickChart.tsx。
 */

export type QuickChartType = 'bar' | 'line' | 'pie';
export type QuickChartAgg = 'sum' | 'count' | 'avg' | 'min' | 'max';
export type ColumnKind = 'number' | 'date' | 'string' | 'boolean' | 'other';

export interface QuickChartConfig {
  type: QuickChartType;
  /** 分类 / X 轴列；不选 = 每行一组，标签用行号 */
  dimension?: string;
  /** 参与聚合的列；饼图只用第一个 */
  metrics: string[];
  aggregation: QuickChartAgg;
  /** 柱状图 / 折线图堆叠 */
  stacked: boolean;
}

export interface ChartSeries {
  /** 列名 */
  key: string;
  /** 与 labels 等长；这一组没有可计的值时是 NaN */
  values: number[];
}

export interface ChartData {
  labels: string[];
  series: ChartSeries[];
  /** 截断前一共多少组 */
  groupCount: number;
  /** 组数超过上限：柱状图 / 折线图只留前 MAX_GROUPS 组，饼图其余的并进「其他」 */
  truncated: boolean;
  /** 行数超过 rowLimit，只聚合了前 rowLimit 行 */
  rowsTruncated: boolean;
}

/** rowLimit 的默认值：参与聚合的最大行数 */
export const DEFAULT_ROW_LIMIT = 5000;
/** 柱状图 / 折线图的组数上限 */
export const MAX_GROUPS = 500;
/** 饼图的组数上限（含「其他」） */
export const MAX_PIE_GROUPS = 12;
/** 维度标签的最大长度（字符数） */
export const MAX_LABEL_LENGTH = 60;
/**
 * 饼图里兜底那一组的标签。它是数据的一部分——和结果集里本来就有的「其他」分不出来——所以不走 i18n
 */
export const OTHER_LABEL = '其他';

// ---------------------------------------------------------------------------
// 列类型探测
// ---------------------------------------------------------------------------

/** 探测列类型时最多看多少个非空值 */
const KIND_SAMPLE_LIMIT = 500;
/** 像日期的值占到这个比例就当 date 列 */
const DATE_LIKE_RATIO = 0.8;

/** 整个字符串是一个十进制数（12.5 / -3 / .5 / 1e3）；12abc 不算 */
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
/** 日期时间：YYYY-MM-DD 或 YYYY/MM/DD，可带时间、小数秒、时区（T 或空格分隔） */
const DATE_TIME_RE =
  /^\d{4}[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d{1,9})?)?(?:\s?(?:Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)?)?)?$/i;
/** 时间戳数字按这两个年份认：10 位秒级、13 位毫秒级 */
const MIN_UNIX_SECONDS = Date.UTC(1990, 0, 1) / 1000;
const MAX_UNIX_SECONDS = Date.UTC(2101, 0, 1) / 1000 - 1;
const MIN_UNIX_MS = MIN_UNIX_SECONDS * 1000;
const MAX_UNIX_MS = (MAX_UNIX_SECONDS + 1) * 1000 - 1;

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

function isBooleanValue(value: unknown): boolean {
  return typeof value === 'boolean' || value === 'true' || value === 'false';
}

/** 能转成有限数字就返回它；null / 空串 / 转不出（含 12abc 这种只前面像数字的）返回 null */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !NUMERIC_RE.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function isDateLike(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) return false;
    const digits = String(value).length;
    if (digits === 10) return value >= MIN_UNIX_SECONDS && value <= MAX_UNIX_SECONDS;
    if (digits === 13) return value >= MIN_UNIX_MS && value <= MAX_UNIX_MS;
    return false;
  }
  return typeof value === 'string' && DATE_TIME_RE.test(value.trim());
}

/**
 * 探测一列的值像什么类型。
 *
 * 判断顺序有讲究：先看是不是多数像日期，再看是不是全是数字——否则秒级 / 毫秒级的时间戳数字
 * （本来就是数字）永远只会被认成 number。代价是恰好落在 1990–2100 之间的 10 位 / 13 位整数
 * 也会被当成日期。
 */
export function detectColumnKind(values: unknown[]): ColumnKind {
  const sample: unknown[] = [];
  for (const value of values) {
    if (isEmptyValue(value)) continue;
    sample.push(value);
    if (sample.length >= KIND_SAMPLE_LIMIT) break;
  }
  if (sample.length === 0) return 'other';
  if (sample.every(isBooleanValue)) return 'boolean';
  const dateLike = sample.filter(isDateLike).length;
  if (dateLike / sample.length >= DATE_LIKE_RATIO) return 'date';
  if (sample.every((value) => toNumber(value) !== null)) return 'number';
  return 'string';
}

/** 每一列各是什么类型 */
export function detectColumnKinds(columns: string[], rows: unknown[][]): ColumnKind[] {
  const source = rows ?? [];
  return columns.map((_, index) => detectColumnKind(source.map((row) => row?.[index])));
}

// ---------------------------------------------------------------------------
// 默认配置
// ---------------------------------------------------------------------------

/**
 * 按结果集猜一份配置：维度取第一个 date 列、没有就取第一个 string 列；指标取前 4 个 number 列。
 * 一个数值列都没有时指标留空、聚合设成 count——界面上照样能出图（数任何一列的非空值）。
 */
export function defaultChartConfig(columns: string[], rows: unknown[][]): QuickChartConfig {
  const kinds = detectColumnKinds(columns, rows);
  const dateIndex = kinds.indexOf('date');
  const dimensionIndex = dateIndex >= 0 ? dateIndex : kinds.indexOf('string');
  const metrics = columns.filter((_, index) => kinds[index] === 'number').slice(0, 4);
  return {
    type: dateIndex >= 0 ? 'line' : 'bar',
    dimension: dimensionIndex >= 0 ? columns[dimensionIndex] : undefined,
    metrics,
    aggregation: metrics.length > 0 ? 'sum' : 'count',
    stacked: false,
  };
}

// ---------------------------------------------------------------------------
// 分组聚合
// ---------------------------------------------------------------------------

function normalizeRowLimit(rowLimit: number): number {
  return Number.isFinite(rowLimit) && rowLimit > 0 ? Math.floor(rowLimit) : DEFAULT_ROW_LIMIT;
}

/** 列名 → 列下标。不存在的不算，重名的只算一次，保持传入顺序 */
function resolveColumnIndexes(names: string[], columns: string[], max?: number): number[] {
  const result: number[] = [];
  for (const name of names) {
    const index = columns.indexOf(name);
    if (index >= 0 && !result.includes(index)) result.push(index);
    if (max !== undefined && result.length >= max) break;
  }
  return result;
}

/** 维度值 → 标签 */
function toLabel(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  let text: string;
  if (typeof value === 'string') text = value;
  else if (value instanceof Date)
    text = Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  else if (typeof value === 'object') {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  } else text = String(value);
  if (text.length <= MAX_LABEL_LENGTH) return text;
  const cut = text.slice(0, MAX_LABEL_LENGTH);
  // 别把代理对（emoji 等）从中间切断
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

function aggregate(values: unknown[], aggregation: QuickChartAgg): number {
  if (aggregation === 'count') {
    let count = 0;
    for (const value of values) if (value !== null && value !== undefined) count++;
    return count;
  }
  let sum = 0;
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const raw of values) {
    const value = toNumber(raw);
    if (value === null) continue;
    sum += value;
    count++;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  // 这一组一个能计的值都没有：留一个 NaN，绘制时断开 / 不画柱
  if (count === 0) return NaN;
  switch (aggregation) {
    case 'avg':
      return sum / count;
    case 'min':
      return min;
    case 'max':
      return max;
    default:
      return sum;
  }
}

interface Group {
  label: string;
  /** 各指标在这一组里收到的原始值；「其他」那组是几组拼起来的，所以留到最后再聚合 */
  cells: unknown[][];
}

/**
 * 把结果集按维度列分组、对指标列聚合，整理成画图要的形状。
 *
 * - 先按 rowLimit 截行，再分组；维度值按首次出现的顺序排列。
 * - `count` 数非空值，任何列都能用；其余聚合只算能转成数字的值。
 * - 组数有上限：柱状图 / 折线图 500 组，饼图 12 组（超出的并进「其他」，只用第一个指标）。
 * - 空输入、指标列不存在都不抛异常，返回一份空的 ChartData。
 */
export function buildChartData(
  columns: string[],
  rows: unknown[][],
  cfg: QuickChartConfig,
  rowLimit: number = DEFAULT_ROW_LIMIT
): ChartData {
  const empty: ChartData = {
    labels: [],
    series: [],
    groupCount: 0,
    truncated: false,
    rowsTruncated: false,
  };
  if (!rows || rows.length === 0) return empty;

  const limit = normalizeRowLimit(rowLimit);
  const rowsTruncated = rows.length > limit;
  const limitedRows = rowsTruncated ? rows.slice(0, limit) : rows;

  const isPie = cfg.type === 'pie';
  const metricIndexes = resolveColumnIndexes(cfg.metrics ?? [], columns, isPie ? 1 : undefined);
  if (metricIndexes.length === 0) return empty;

  // 引用了不存在的维度列就当没选：每行一组
  const dimensionIndex = cfg.dimension === undefined ? -1 : columns.indexOf(cfg.dimension);
  const groups = new Map<string, Group>();
  limitedRows.forEach((row, rowIndex) => {
    const label = dimensionIndex >= 0 ? toLabel(row?.[dimensionIndex]) : `#${rowIndex + 1}`;
    let group = groups.get(label);
    if (!group) {
      group = { label, cells: metricIndexes.map(() => []) };
      groups.set(label, group);
    }
    for (let i = 0; i < metricIndexes.length; i++) group.cells[i].push(row?.[metricIndexes[i]]);
  });

  const cap = isPie ? MAX_PIE_GROUPS : MAX_GROUPS;
  const truncated = groups.size > cap;
  let list = [...groups.values()];
  if (truncated) {
    if (isPie) {
      // 结果集里本来就有「其他」这一组时并进同一组，免得图例里出现两个
      const existing = list.find((group) => group.label === OTHER_LABEL);
      const remaining = list.filter((group) => group !== existing);
      const merged = [existing, ...remaining.slice(MAX_PIE_GROUPS - 1)].filter(
        (group): group is Group => group !== undefined
      );
      list = [
        ...remaining.slice(0, MAX_PIE_GROUPS - 1),
        {
          label: OTHER_LABEL,
          cells: metricIndexes.map((_, i) => merged.flatMap((group) => group.cells[i])),
        },
      ];
    } else {
      list = list.slice(0, cap);
    }
  }

  return {
    labels: list.map((group) => group.label),
    series: metricIndexes.map((columnIndex, i) => ({
      key: columns[columnIndex],
      values: list.map((group) => aggregate(group.cells[i], cfg.aggregation)),
    })),
    groupCount: groups.size,
    truncated,
    rowsTruncated,
  };
}

// ---------------------------------------------------------------------------
// 调色板
// ---------------------------------------------------------------------------

/**
 * 分类色板（12 个）。第 0 位是占位，绘制时换成主题主色（见 getSeriesColors），这里放的是默认主题的主色。
 *
 * 其余 11 个两两可分，并且在所有预设的浅色底（最深的 #F2F3F8）和深色底（最亮的 #24272C）上
 * 对比度都不低于 3:1——取的是中间亮度，所以浅色深色共用一组值。靠后的青、蓝绿和 Modern 主题的
 * 主色（青碧）相近，排在末尾，系列少的时候碰不上。
 */
export const CATEGORICAL_PALETTE: readonly string[] = Object.freeze([
  '#5457E8', // 占位：主题主色
  '#EA580C', // 橙
  '#DB2777', // 品红
  '#0284C7', // 天蓝
  '#AF8300', // 金
  '#01A029', // 绿
  '#DC2626', // 红
  '#AD39FF', // 紫
  '#6E9300', // 橄榄
  '#64748B', // 石板灰
  '#0891B2', // 青
  '#0D9488', // 蓝绿
]);

/** count 条系列的颜色：第一条是主题主色，其余依次取色板（超过 11 条就循环） */
export function getSeriesColors(count: number, primary: string): string[] {
  const rest = CATEGORICAL_PALETTE.length - 1;
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    result.push(
      i === 0 ? primary || CATEGORICAL_PALETTE[0] : CATEGORICAL_PALETTE[1 + ((i - 1) % rest)]
    );
  }
  return result;
}
