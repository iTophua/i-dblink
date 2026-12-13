/**
 * i18n 词条的双语对齐与监控指标的词条覆盖。
 *
 * 之前「双语言 key 对齐」靠提交前手工比对，这里变成测试：
 * 1. zh-CN / en-US 的 key 集合完全一致（哪个方向缺 key 都报出来）
 * 2. 实时监控的指标名是按 key 动态拼的（common.monitor.metric.<key>），漏了词条界面上会直接显示 key；
 *    标准指标、信息行、三类库的活动列表列名都要在两种语言里有词条
 */
import { describe, it, expect } from 'vitest';
import zh from '../../i18n/locales/zh-CN/common.json';
import en from '../../i18n/locales/en-US/common.json';
import {
  COUNTER_ORDER,
  GAUGE_ORDER,
  SPOTLIGHT_ORDER,
  activityColumnKey,
  infoLabelKey,
  metricLabelKey,
} from '../../utils/monitorMetrics';

type Dict = { [key: string]: string | Dict };

function flatten(obj: Dict, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') {
      for (const [k, v] of flatten(value, full)) out.set(k, v);
    } else {
      out.set(full, String(value));
    }
  }
  return out;
}

const zhFlat = flatten(zh as unknown as Dict);
const enFlat = flatten(en as unknown as Dict);

function has(flat: Map<string, string>, key: string): boolean {
  const value = flat.get(key);
  return typeof value === 'string' && value.trim().length > 0;
}

describe('i18n 双语言对齐', () => {
  it('zh-CN 与 en-US 的 key 集合完全一致，且都不是空串', () => {
    const onlyZh = [...zhFlat.keys()].filter((key) => !enFlat.has(key));
    const onlyEn = [...enFlat.keys()].filter((key) => !zhFlat.has(key));
    expect(onlyZh).toEqual([]);
    expect(onlyEn).toEqual([]);
    const empty = [...zhFlat].filter(([, value]) => value.trim() === '');
    expect(empty).toEqual([]);
  });

  it('同一条文案里的插值占位符两边一致', () => {
    const placeholders = (text: string): string[] =>
      [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1]).sort();
    const mismatch: string[] = [];
    for (const [key, value] of zhFlat) {
      const other = enFlat.get(key);
      if (other !== undefined && placeholders(value).join() !== placeholders(other).join()) {
        mismatch.push(key);
      }
    }
    expect(mismatch).toEqual([]);
  });
});

describe('实时监控词条', () => {
  it('标准指标与顶部重点指标在两种语言里都有词条', () => {
    for (const key of [...GAUGE_ORDER, ...COUNTER_ORDER, ...SPOTLIGHT_ORDER]) {
      expect(has(zhFlat, metricLabelKey(key)), `zh 缺 ${metricLabelKey(key)}`).toBe(true);
      expect(has(enFlat, metricLabelKey(key)), `en 缺 ${metricLabelKey(key)}`).toBe(true);
    }
  });

  it('信息行（版本、角色、运行模式…）都有词条，角色的几个固定取值也有', () => {
    // 与 backend/api/monitor_metrics.go 里 appendInfo 的 key 对应
    const infoKeys = [
      'version',
      'uptime',
      'role',
      'mode',
      'cluster',
      'maxmemory_policy',
      'os',
      'master_link_status',
      'storage_engine',
      'host',
    ];
    for (const key of infoKeys) {
      expect(has(zhFlat, infoLabelKey(key)), `zh 缺 ${infoLabelKey(key)}`).toBe(true);
      expect(has(enFlat, infoLabelKey(key)), `en 缺 ${infoLabelKey(key)}`).toBe(true);
    }
    for (const valueKey of [
      'common.monitor.role.primary',
      'common.monitor.role.replica',
      'common.monitor.cluster.enabled',
      'common.monitor.cluster.disabled',
      'common.monitor.linkStatus.up',
      'common.monitor.linkStatus.down',
    ]) {
      expect(has(zhFlat, valueKey), `zh 缺 ${valueKey}`).toBe(true);
      expect(has(enFlat, valueKey), `en 缺 ${valueKey}`).toBe(true);
    }
  });

  it('三类库活动列表的列名都有词条（列名由后端给，和 backend 的 *ActivityColumns 对应）', () => {
    const columnsByEngine = {
      redis: ['id', 'addr', 'name', 'cmd', 'age', 'idle', 'db'],
      mongodb: ['opid', 'active', 'op', 'ns', 'secs_running', 'client', 'desc', 'command'],
      clickhouse: ['query_id', 'user', 'elapsed', 'read_rows', 'memory_usage', 'query'],
    };
    for (const columns of Object.values(columnsByEngine)) {
      for (const column of columns) {
        expect(has(zhFlat, activityColumnKey(column)), `zh 缺列名 ${column}`).toBe(true);
        expect(has(enFlat, activityColumnKey(column)), `en 缺列名 ${column}`).toBe(true);
      }
    }
  });
});
