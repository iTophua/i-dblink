/**
 * 实时监控采样的展示规则（纯函数）：指标顺序、重点指标、单位格式、两次采样之间的速率、趋势图数据。
 *
 * 后端的指标 key 见 backend/api/monitor_metrics.go：一部分是各库通用的标准 key（connections.active、
 * memory.used_bytes…），其余是 `<组>.<名字>` 的扩展 key（redis.*、mongo.*、clickhouse.*、pg.*）。
 * 翻译按 key 生成：common.monitor.metric.<key，点换成下划线>，没有词条的显示 key 本身。
 */
import type { TFunction } from 'i18next';
import type { ChartData } from '../components/SQLEditor/QuickChart/quickChartData';
import type { MonitorMetric, MonitorSample } from '../types/api';
import { formatBytes, formatCount, formatDurationMs, formatRatio } from './formatUnits';

export type MetricUnit = '' | 'bytes' | 'ms' | 'seconds' | 'ratio';

/** 标准指标（瞬时值）的展示顺序；采样里没有的不占位 */
export const GAUGE_ORDER: readonly string[] = [
  'connections.active',
  'connections.idle',
  'connections.max',
  'memory.used_bytes',
  'memory.max_bytes',
  'memory.ratio',
  'cache.hit_ratio',
  'cache.used_bytes',
  'cache.total_bytes',
  'keys.total',
  'keys.expiring',
  'ops.active',
  'ops.queued',
  'replication.lag_seconds',
  'replication.connected_replicas',
  'uptime.seconds',
];

/** 计数器（服务启动以来的累计值）的展示顺序；表格里多一列「每秒」 */
export const COUNTER_ORDER: readonly string[] = [
  'queries',
  'scan',
  'inserts',
  'updates',
  'deletes',
  'write',
  'gets',
  'hits',
  'misses',
  'total_commands',
  'total_connections',
  'net.input_bytes',
  'net.output_bytes',
  'expired_keys',
  'evicted_keys',
  'slow_queries',
];

/** 顶部的重点指标：按这个顺序取采样里有的前几个 */
export const SPOTLIGHT_ORDER: readonly string[] = [
  'connections.active',
  'memory.used_bytes',
  'cache.hit_ratio',
  'ops.active',
  'keys.total',
  'replication.lag_seconds',
];
export const SPOTLIGHT_MAX = 4;

/** 顶部重点指标 */
export interface SpotlightItem {
  /** 指标 key */
  key: string;
  value: string;
  /** 值下面的一行补充，如「/ 1000」「排队 3」 */
  caption: string;
  /** 细进度条的填充比例（0..1）；没有可比较的上限时为空 */
  usage?: number;
  /** 用量偏高：连线数过 50% / 80%，内存过 75% / 90% */
  tone?: 'warn' | 'bad';
}

/** 趋势图里的值换算：字节按 MB、比例按百分比画，坐标轴上的数字才读得过来 */
export interface TrendScale {
  factor: number;
  /** 画出来的数字带什么单位（i18n key；空串 = 不带） */
  unitKey: string;
}

const METRIC_NS = 'common.monitor.metric.';
const INFO_NS = 'common.monitor.info.';
const COLUMN_NS = 'common.monitor.activityCol.';

/** 指标名的翻译 key：connections.active → common.monitor.metric.connections_active */
export function metricLabelKey(key: string): string {
  return `${METRIC_NS}${key.replace(/\./g, '_')}`;
}

/** 信息行（版本、角色、运行模式…）的翻译 key */
export function infoLabelKey(key: string): string {
  return `${INFO_NS}${key}`;
}

/** 会话 / 操作列表的列名翻译 key */
export function activityColumnKey(column: string): string {
  return `${COLUMN_NS}${column}`;
}

/** 指标名：有词条用词条，没有（后端新加的扩展指标）就显示 key */
export function metricLabel(key: string, t: TFunction): string {
  const full = metricLabelKey(key);
  return t(full);
}

/** 采样里的指标按 key 取（同一个 key 只会出现一次） */
export function metricMap(metrics: MonitorMetric[] | null | undefined): Map<string, MonitorMetric> {
  const map = new Map<string, MonitorMetric>();
  for (const metric of metrics ?? []) map.set(metric.key, metric);
  return map;
}

export interface OrganizedMetrics {
  /** 标准指标（瞬时值），按 GAUGE_ORDER 排 */
  standardGauges: MonitorMetric[];
  /** 扩展指标（redis.* 这类），按 key 排 */
  extendedGauges: MonitorMetric[];
  /** 计数器，标准的在前、扩展的在后 */
  counters: MonitorMetric[];
}

function orderBy<T extends { key: string }>(items: T[], order: readonly string[]): T[] {
  const rank = (key: string): number => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return [...items].sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
}

/** 把一次采样整理成展示用的三组 */
export function organizeMetrics(sample: MonitorSample | null | undefined): OrganizedMetrics {
  const gauges = sample?.gauges ?? [];
  const counters = sample?.counters ?? [];
  const isStandard = (key: string): boolean =>
    GAUGE_ORDER.includes(key) || COUNTER_ORDER.includes(key);
  return {
    standardGauges: orderBy(
      gauges.filter((metric) => isStandard(metric.key)),
      GAUGE_ORDER
    ),
    extendedGauges: gauges
      .filter((metric) => !isStandard(metric.key))
      .sort((a, b) => a.key.localeCompare(b.key)),
    counters: [
      ...orderBy(
        counters.filter((metric) => isStandard(metric.key)),
        COUNTER_ORDER
      ),
      ...counters
        .filter((metric) => !isStandard(metric.key))
        .sort((a, b) => a.key.localeCompare(b.key)),
    ],
  };
}

/** 一个数字按单位写成给人看的样：字节、比例、时长、个数 */
export function formatMetricValue(value: number, unit: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  switch (unit as MetricUnit) {
    case 'bytes':
      return formatBytes(value);
    case 'ratio':
      return formatRatio(value);
    case 'ms':
      return formatDurationMs(value);
    case 'seconds':
      return formatDurationMs(value * 1000);
    default:
      return formatCount(value, Number.isInteger(value) ? 0 : 2);
  }
}

/** 计数器的每秒增量：两次采样之间的差值除以间隔。计数器回落（服务重启）时这一项没有速率 */
export function counterRates(
  prev: MonitorSample | null | undefined,
  cur: MonitorSample | null | undefined
): Map<string, number> {
  const rates = new Map<string, number>();
  if (!prev || !cur) return rates;
  const seconds = (cur.sampledAtMs - prev.sampledAtMs) / 1000;
  if (!(seconds > 0)) return rates;
  const before = metricMap(prev.counters);
  for (const metric of cur.counters ?? []) {
    const old = before.get(metric.key)?.value;
    if (typeof old !== 'number' || !Number.isFinite(old) || metric.value < old) continue;
    rates.set(metric.key, (metric.value - old) / seconds);
  }
  return rates;
}

/** 速率的写法：个数的每秒带一位小数（0.0 这种直接写 0），字节照常 */
export function formatRate(rate: number | undefined, unit: string): string {
  if (rate === undefined || !Number.isFinite(rate)) return '-';
  if (unit === 'bytes') return `${formatBytes(rate)}/s`;
  return `${formatCount(rate, rate % 1 === 0 ? 0 : 1)}/s`;
}

function usageTone(
  usage: number | undefined,
  warnAt: number,
  badAt: number
): SpotlightItem['tone'] {
  if (usage === undefined) return undefined;
  if (usage >= badAt) return 'bad';
  if (usage >= warnAt) return 'warn';
  return undefined;
}

/**
 * 顶部的重点指标：有上限的带一条「用了多少」的细条和上限做说明。
 * 文案由 t 生成（captionKey 是 i18n key）
 */
export function buildSpotlight(
  sample: MonitorSample | null | undefined,
  t: TFunction
): SpotlightItem[] {
  const gauges = metricMap(sample?.gauges);
  const items: SpotlightItem[] = [];
  for (const key of SPOTLIGHT_ORDER) {
    if (items.length >= SPOTLIGHT_MAX) break;
    const metric = gauges.get(key);
    if (!metric) continue;
    const value = metric.value;
    const item: SpotlightItem = {
      key,
      value: formatMetricValue(value, metric.unit),
      caption: '',
    };
    switch (key) {
      case 'connections.active': {
        const max = gauges.get('connections.max')?.value;
        if (max && max > 0) {
          item.caption = t('common.monitor.ofMax', { max: formatCount(max) });
          item.usage = value / max;
          item.tone = usageTone(item.usage, 0.5, 0.8);
        }
        break;
      }
      case 'memory.used_bytes': {
        const max = gauges.get('memory.max_bytes')?.value;
        const ratio = gauges.get('memory.ratio')?.value;
        if (max && max > 0) {
          item.caption = t('common.monitor.ofMax', { max: formatBytes(max) });
          item.usage = ratio !== undefined ? ratio : value / max;
          item.tone = usageTone(item.usage, 0.75, 0.9);
        } else if (ratio !== undefined && Number.isFinite(ratio)) {
          // 没有上限（比如 Redis 没设 maxmemory）：只写占比
          item.caption = formatRatio(ratio, 0);
        }
        break;
      }
      case 'ops.active': {
        const queued = gauges.get('ops.queued')?.value;
        if (queued && queued > 0)
          item.caption = t('common.monitor.queuedCaption', { n: formatCount(queued) });
        break;
      }
      case 'keys.total': {
        const expiring = gauges.get('keys.expiring')?.value;
        if (expiring && expiring > 0) {
          item.caption = t('common.monitor.expiringCaption', { n: formatCount(expiring) });
        }
        break;
      }
      default:
        break;
    }
    items.push(item);
  }
  return items;
}

export function trendScale(unit: string): TrendScale {
  switch (unit as MetricUnit) {
    case 'bytes':
      return { factor: 1 / (1024 * 1024), unitKey: 'common.monitor.unit.mb' };
    case 'ratio':
      return { factor: 100, unitKey: 'common.monitor.unit.percent' };
    default:
      return { factor: 1, unitKey: '' };
  }
}

/** 趋势图的数据：X 轴是采样时刻（时:分:秒），一条线；seriesName 用作图例和悬停提示 */
export function trendChartData(
  points: ReadonlyArray<{ atMs: number; value: number }>,
  factor = 1,
  seriesName = ''
): ChartData {
  const labels = points.map((point) => {
    const date = new Date(point.atMs);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  });
  return {
    labels,
    series: [{ key: seriesName, values: points.map((point) => point.value * factor) }],
    groupCount: points.length,
    truncated: false,
    rowsTruncated: false,
  };
}

/** 趋势图默认看哪个指标：内存占比 > 活跃连接 > 第一个标准指标 > 第一个指标 */
export function defaultTrendKey(sample: MonitorSample | null | undefined): string {
  const gauges = sample?.gauges ?? [];
  for (const key of ['memory.ratio', 'connections.active']) {
    if (gauges.some((metric) => metric.key === key)) return key;
  }
  const { standardGauges, extendedGauges } = organizeMetrics(sample);
  return standardGauges[0]?.key ?? extendedGauges[0]?.key ?? '';
}

/** 用来画趋势的指标：全是瞬时值（计数器是累计值，画出来只会一直往上走） */
export function trendableKeys(sample: MonitorSample | null | undefined): string[] {
  const { standardGauges, extendedGauges } = organizeMetrics(sample);
  // 运行时长同理，不画
  return [...standardGauges, ...extendedGauges]
    .map((metric) => metric.key)
    .filter((key) => key !== 'uptime.seconds');
}

/** 信息行里几个取值要翻一下（replica / primary、enabled / disabled、up / down），其余原样显示 */
export function infoValueKey(key: string, value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return '';
  if (key === 'role' && (normalized === 'replica' || normalized === 'primary')) {
    return `common.monitor.role.${normalized}`;
  }
  if (key === 'cluster' && (normalized === 'enabled' || normalized === 'disabled')) {
    return `common.monitor.cluster.${normalized}`;
  }
  if (key === 'master_link_status' && (normalized === 'up' || normalized === 'down')) {
    return `common.monitor.linkStatus.${normalized}`;
  }
  return '';
}

/** 活动列表里哪一列是操作 id（取消操作时传给后端的那一列），按库的类型分 */
export const ACTIVITY_ID_COLUMN: Readonly<Record<'redis' | 'mongodb' | 'clickhouse', string>> = {
  redis: 'id',
  mongodb: 'opid',
  clickhouse: 'query_id',
};
