/**
 * 实时监控采样的展示规则：指标排序、重点指标、单位格式、计数器速率、趋势图数据。
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import type { MonitorSample } from '../../types/api';
import {
  activityColumnKey,
  buildSpotlight,
  counterRates,
  defaultTrendKey,
  formatMetricValue,
  formatRate,
  infoLabelKey,
  infoValueKey,
  metricLabelKey,
  organizeMetrics,
  trendChartData,
  trendScale,
  trendableKeys,
} from '../../utils/monitorMetrics';

/** 只回显参数的 t：断言里能直接看到插值结果 */
const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}:${JSON.stringify(opts)}` : key) as unknown as TFunction;

function sample(partial: Partial<MonitorSample> = {}): MonitorSample {
  return {
    dbType: 'redis',
    sampledAtMs: 1000,
    supported: true,
    gauges: [],
    counters: [],
    info: [],
    warnings: [],
    ...partial,
  };
}

describe('key → i18n key', () => {
  it('指标 key 里的点换成下划线；信息行和列名原样拼在各自的命名空间下', () => {
    expect(metricLabelKey('connections.active')).toBe('common.monitor.metric.connections_active');
    expect(metricLabelKey('pg.connections_idle_in_tx')).toBe(
      'common.monitor.metric.pg_connections_idle_in_tx'
    );
    expect(infoLabelKey('maxmemory_policy')).toBe('common.monitor.info.maxmemory_policy');
    expect(activityColumnKey('query_id')).toBe('common.monitor.activityCol.query_id');
  });
});

describe('organizeMetrics', () => {
  it('标准指标按固定顺序排，扩展指标按名字排在后面', () => {
    const { standardGauges, extendedGauges, counters } = organizeMetrics(
      sample({
        gauges: [
          { key: 'redis.blocked_clients', value: 2, unit: '' },
          { key: 'memory.used_bytes', value: 10, unit: 'bytes' },
          { key: 'connections.active', value: 3, unit: '' },
        ],
        counters: [
          { key: 'net.input_bytes', value: 5, unit: 'bytes' },
          { key: 'redis.rejected_connections', value: 1, unit: '' },
          { key: 'queries', value: 9, unit: '' },
        ],
      })
    );
    expect(standardGauges.map((m) => m.key)).toEqual(['connections.active', 'memory.used_bytes']);
    expect(extendedGauges.map((m) => m.key)).toEqual(['redis.blocked_clients']);
    expect(counters.map((m) => m.key)).toEqual([
      'queries',
      'net.input_bytes',
      'redis.rejected_connections',
    ]);
  });

  it('没有采样时三组都是空数组', () => {
    expect(organizeMetrics(null)).toEqual({
      standardGauges: [],
      extendedGauges: [],
      counters: [],
    });
  });
});

describe('formatMetricValue / formatRate', () => {
  it('按单位格式化：字节、比例、时长、个数', () => {
    expect(formatMetricValue(1536, 'bytes')).toBe('1.5 KB');
    expect(formatMetricValue(0.1234, 'ratio')).toBe('12.3%');
    expect(formatMetricValue(150, 'seconds')).toBe('2m 30s');
    expect(formatMetricValue(86400 * 2 + 3600, 'seconds')).toBe('49h');
    expect(formatMetricValue(12.4, 'ms')).toBe('12 ms');
    expect(formatMetricValue(1234567, '')).toBe('1,234,567');
    expect(formatMetricValue(1.5, '')).toBe('1.5');
    expect(formatMetricValue(Number.NaN, '')).toBe('-');
  });

  it('速率：字节带 /s，个数每秒带一位小数，没有速率显示 -', () => {
    expect(formatRate(2048, 'bytes')).toBe('2 KB/s');
    expect(formatRate(12.34, '')).toBe('12.3/s');
    expect(formatRate(7, '')).toBe('7/s');
    expect(formatRate(undefined, '')).toBe('-');
  });
});

describe('counterRates', () => {
  it('两次采样之间的差值除以间隔', () => {
    const prev = sample({
      sampledAtMs: 0,
      counters: [
        { key: 'queries', value: 100, unit: '' },
        { key: 'net.input_bytes', value: 1000, unit: 'bytes' },
      ],
    });
    const cur = sample({
      sampledAtMs: 2000,
      counters: [
        { key: 'queries', value: 130, unit: '' },
        { key: 'net.input_bytes', value: 3072, unit: 'bytes' },
      ],
    });
    const rates = counterRates(prev, cur);
    expect(rates.get('queries')).toBe(15);
    expect(rates.get('net.input_bytes')).toBe(1036);
  });

  it('计数器回落（服务重启）、上一轮没有这项、间隔为 0 时都不给速率', () => {
    const prev = sample({
      sampledAtMs: 0,
      counters: [
        { key: 'queries', value: 500, unit: '' },
        { key: 'hits', value: 1, unit: '' },
      ],
    });
    const cur = sample({
      sampledAtMs: 1000,
      counters: [
        { key: 'queries', value: 12, unit: '' },
        { key: 'misses', value: 3, unit: '' },
      ],
    });
    const rates = counterRates(prev, cur);
    expect(rates.has('queries')).toBe(false);
    expect(rates.has('misses')).toBe(false);
    expect(counterRates(prev, { ...cur, sampledAtMs: 0 }).size).toBe(0);
    expect(counterRates(null, cur).size).toBe(0);
  });
});

describe('buildSpotlight', () => {
  it('按固定顺序取采样里有的前 4 个；有上限的带说明和用量', () => {
    const items = buildSpotlight(
      sample({
        gauges: [
          { key: 'keys.total', value: 1200, unit: '' },
          { key: 'memory.used_bytes', value: 50, unit: 'bytes' },
          { key: 'memory.max_bytes', value: 100, unit: 'bytes' },
          { key: 'memory.ratio', value: 0.5, unit: 'ratio' },
          { key: 'connections.active', value: 3, unit: '' },
          { key: 'connections.max', value: 10, unit: '' },
          { key: 'cache.hit_ratio', value: 0.98, unit: 'ratio' },
          { key: 'ops.active', value: 4, unit: '' },
        ],
      }),
      t
    );
    expect(items.map((item) => item.key)).toEqual([
      'connections.active',
      'memory.used_bytes',
      'cache.hit_ratio',
      'ops.active',
    ]);
    expect(items[0]).toMatchObject({
      value: '3',
      caption: 'common.monitor.ofMax:{"max":"10"}',
      usage: 0.3,
      tone: undefined,
    });
    expect(items[1]).toMatchObject({ value: '50 B', usage: 0.5, tone: undefined });
    expect(items[2]).toEqual({ key: 'cache.hit_ratio', value: '98.0%', caption: '' });
  });

  it('连线数过 50% / 80%、内存过 75% / 90% 时变色；内存没有上限时只写占比', () => {
    const warn = buildSpotlight(
      sample({
        gauges: [
          { key: 'connections.active', value: 6, unit: '' },
          { key: 'connections.max', value: 10, unit: '' },
          { key: 'memory.used_bytes', value: 90, unit: 'bytes' },
          { key: 'memory.max_bytes', value: 100, unit: 'bytes' },
        ],
      }),
      t
    );
    expect(warn[0].tone).toBe('warn');
    expect(warn[1].tone).toBe('bad');

    const noMax = buildSpotlight(
      sample({
        gauges: [
          { key: 'memory.used_bytes', value: 90, unit: 'bytes' },
          { key: 'memory.ratio', value: 0.4, unit: 'ratio' },
        ],
      }),
      t
    );
    expect(noMax[0].caption).toBe('40%');
    expect(noMax[0].usage).toBeUndefined();
    expect(noMax[0].tone).toBeUndefined();
  });

  it('排队 / 带过期的补充说明只在大于 0 时出现', () => {
    const items = buildSpotlight(
      sample({
        gauges: [
          { key: 'ops.active', value: 2, unit: '' },
          { key: 'ops.queued', value: 5, unit: '' },
          { key: 'keys.total', value: 20, unit: '' },
          { key: 'keys.expiring', value: 0, unit: '' },
        ],
      }),
      t
    );
    expect(items[0].caption).toBe('common.monitor.queuedCaption:{"n":"5"}');
    expect(items[1].caption).toBe('');
  });

  it('没有任何指标时返回空数组', () => {
    expect(buildSpotlight(sample(), t)).toEqual([]);
    expect(buildSpotlight(null, t)).toEqual([]);
  });
});

describe('趋势图', () => {
  it('trendScale：字节按 MB、比例按百分比画，其余原样', () => {
    expect(trendScale('bytes')).toEqual({ factor: 1 / 1048576, unitKey: 'common.monitor.unit.mb' });
    expect(trendScale('ratio')).toEqual({ factor: 100, unitKey: 'common.monitor.unit.percent' });
    expect(trendScale('')).toEqual({ factor: 1, unitKey: '' });
  });

  it('trendChartData：X 轴是本地时刻，值按系数换算', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
    const data = trendChartData(
      [
        { atMs: at, value: 0.5 },
        { atMs: at + 2000, value: 0.75 },
      ],
      100
    );
    expect(data.labels).toEqual(['03:04:05', '03:04:07']);
    expect(data.series).toEqual([{ key: '', values: [50, 75] }]);
    expect(data.groupCount).toBe(2);
  });

  it('默认趋势指标：内存占比 > 活跃连接 > 第一个指标；运行时长和计数器不画', () => {
    expect(defaultTrendKey(null)).toBe('');
    expect(
      defaultTrendKey(sample({ gauges: [{ key: 'connections.active', value: 1, unit: '' }] }))
    ).toBe('connections.active');
    const s = sample({
      gauges: [
        { key: 'uptime.seconds', value: 9, unit: 'seconds' },
        { key: 'memory.ratio', value: 0.1, unit: 'ratio' },
        { key: 'keys.total', value: 1, unit: '' },
      ],
      counters: [{ key: 'queries', value: 1, unit: '' }],
    });
    expect(defaultTrendKey(s)).toBe('memory.ratio');
    expect(trendableKeys(s)).toEqual(['memory.ratio', 'keys.total']);
  });
});

describe('信息行取值', () => {
  it('角色 / 集群 / 主从连接的几个固定取值翻一下，其余原样显示（返回空 key）', () => {
    expect(infoValueKey('role', 'replica')).toBe('common.monitor.role.replica');
    expect(infoValueKey('role', 'Primary')).toBe('common.monitor.role.primary');
    expect(infoValueKey('role', 'master')).toBe('');
    expect(infoValueKey('cluster', 'enabled')).toBe('common.monitor.cluster.enabled');
    expect(infoValueKey('cluster', 'my-set')).toBe('');
    expect(infoValueKey('master_link_status', 'down')).toBe('common.monitor.linkStatus.down');
    expect(infoValueKey('master_link_status', 'up')).toBe('common.monitor.linkStatus.up');
    expect(infoValueKey('version', '7.2.4')).toBe('');
    expect(infoValueKey('os', '')).toBe('');
  });
});
