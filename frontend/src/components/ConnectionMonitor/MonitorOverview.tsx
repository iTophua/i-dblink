/**
 * 实时监控视图：顶部重点指标、趋势折线图、标准/扩展指标表、计数器（带每秒速率）、服务器信息。
 *
 * - 采样走 useMonitorSampler：不自动刷新也可以随时手动采；窗口在后台或切到别的标签页时停采
 * - 趋势图复用 QuickChartCanvas（line），选的是瞬时指标（计数器是累计值，不画）
 * - 支持按库区分的连接（PG / ClickHouse）可以通过 props.database 切库
 * - 后端返回 supported=false 时（SQLite、ES、Oracle 等）退回老的 ServerStatusContent
 */
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Descriptions, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { LineChartOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMonitorSampler } from '../../hooks/useMonitorSampler';
import { useThemeColors } from '../../hooks/useThemeColors';
import type { MonitorMetric } from '../../types/api';
import {
  buildSpotlight,
  counterRates,
  defaultTrendKey,
  formatMetricValue,
  formatRate,
  infoLabelKey,
  infoValueKey,
  metricLabel,
  metricLabelKey,
  metricMap,
  organizeMetrics,
  trendChartData,
  trendScale,
  trendableKeys,
} from '../../utils/monitorMetrics';
import { QuickChartCanvas } from '../SQLEditor/QuickChart/QuickChartCanvas';
import { ServerStatusContent } from './ServerStatusContent';
import './monitor.css';

const { Text } = Typography;

export interface MonitorOverviewProps {
  connectionId: string;
  database?: string;
  databases?: string[];
  /** 支持按库采样的引擎（PG / ClickHouse）在工具栏显示库选择器 */
  showDatabaseSelector?: boolean;
  onDatabaseChange?: (database?: string) => void;
  /** 面板是否在前台（用于控制自动采样） */
  active: boolean;
}

const INTERVAL_OPTIONS: readonly { value: number; key: string }[] = [
  { value: 0, key: 'common.monitor.intervalOff' },
  { value: 2000, key: 'common.monitor.interval2s' },
  { value: 5000, key: 'common.monitor.interval5s' },
  { value: 10000, key: 'common.monitor.interval10s' },
];

interface CounterRow {
  key: string;
  unit: string;
  total: number;
  rate: number | undefined;
}

export const MonitorOverview: React.FC<MonitorOverviewProps> = ({
  connectionId,
  database,
  databases = [],
  showDatabaseSelector = false,
  onDatabaseChange,
  active,
}) => {
  const { t } = useTranslation();
  const { isDark } = useThemeColors();
  // 默认 2 秒：打开监控页立刻能看到曲线动起来；切回「关闭」变成手动刷新
  const [intervalMs, setIntervalMs] = useState(2000);
  const [pickedTrendKey, setPickedTrendKey] = useState('');

  const { samples, latest, error, inFlight, refresh } = useMonitorSampler({
    connectionId,
    database,
    active,
    intervalMs,
  });

  const organized = useMemo(() => organizeMetrics(latest), [latest]);
  const spotlight = useMemo(() => buildSpotlight(latest, t), [latest, t]);
  const rates = useMemo(
    () =>
      samples.length >= 2
        ? counterRates(samples[samples.length - 2], latest)
        : new Map<string, number>(),
    [latest, samples]
  );

  const trendKeys = useMemo(() => trendableKeys(latest), [latest]);
  // 用户选过的指标在当前采样里还存在就接着用，否则落回默认（比如换了连接类型）
  const activeTrendKey =
    pickedTrendKey && trendKeys.includes(pickedTrendKey) ? pickedTrendKey : defaultTrendKey(latest);
  const trendMetricUnit = metricMap(latest?.gauges).get(activeTrendKey)?.unit ?? '';
  const scale = useMemo(() => trendScale(trendMetricUnit), [trendMetricUnit]);

  // 翻译过的指标名：词条不存在时 i18next 原样返回 key，这里收口成原始指标 key 更易读
  const labelFor = useCallback(
    (key: string): string => {
      const full = metricLabelKey(key);
      const label = metricLabel(key, t);
      return label === full ? key : label;
    },
    [t]
  );

  const trendData = useMemo(() => {
    if (!activeTrendKey) return null;
    const points: Array<{ atMs: number; value: number }> = [];
    for (const sample of samples) {
      const hit = sample.gauges?.find((metric) => metric.key === activeTrendKey);
      if (hit) points.push({ atMs: sample.sampledAtMs, value: hit.value });
    }
    if (points.length === 0) return null;
    const unit = scale.unitKey ? ` (${t(scale.unitKey)})` : '';
    return trendChartData(points, scale.factor, `${labelFor(activeTrendKey)}${unit}`);
  }, [activeTrendKey, labelFor, samples, scale.factor, scale.unitKey, t]);

  const infoLabelFor = (key: string): string => {
    const full = infoLabelKey(key);
    const label = t(full);
    return label === full ? key : label;
  };

  const infoValueFor = (key: string, value: string): string => {
    const valKey = infoValueKey(key, value);
    if (!valKey) return value;
    const translated = t(valKey);
    return translated === valKey ? value : translated;
  };

  const counterRows: CounterRow[] = useMemo(
    () =>
      organized.counters.map((metric) => ({
        key: metric.key,
        unit: metric.unit,
        total: metric.value,
        rate: rates.get(metric.key),
      })),
    [organized.counters, rates]
  );

  const gaugeColumns: ColumnsType<MonitorMetric> = [
    {
      title: t('common.monitor.colMetric'),
      dataIndex: 'key',
      key: 'key',
      render: (key: string) => (
        <span className="mon-metric-name" title={key}>
          {labelFor(key)}
        </span>
      ),
    },
    {
      title: t('common.monitor.colValue'),
      dataIndex: 'value',
      key: 'value',
      width: 160,
      align: 'right',
      render: (value: number, row: MonitorMetric) => (
        <span className="mon-num">{formatMetricValue(value, row.unit)}</span>
      ),
    },
  ];

  const counterColumns: ColumnsType<CounterRow> = [
    {
      title: t('common.monitor.colMetric'),
      dataIndex: 'key',
      key: 'key',
      render: (key: string) => (
        <span className="mon-metric-name" title={key}>
          {labelFor(key)}
        </span>
      ),
    },
    {
      title: t('common.monitor.colTotal'),
      dataIndex: 'total',
      key: 'total',
      width: 150,
      align: 'right',
      render: (total: number, row: CounterRow) => (
        <span className="mon-num">{formatMetricValue(total, row.unit)}</span>
      ),
    },
    {
      title: t('common.monitor.colRate'),
      dataIndex: 'rate',
      key: 'rate',
      width: 130,
      align: 'right',
      render: (rate: number | undefined, row: CounterRow) => (
        <span className="mon-num mon-num-muted">{formatRate(rate, row.unit)}</span>
      ),
    },
  ];

  // 不支持实时采样的库（SQLite / Oracle / Elasticsearch…）：回退老的状态页
  if (latest && !latest.supported) {
    return (
      <div className="mon-fallback" data-testid="monitor-fallback">
        <ServerStatusContent connectionId={connectionId} />
      </div>
    );
  }

  return (
    <div className="mon-scroll" data-testid="monitor-overview">
      <div className="mon-toolbar">
        {showDatabaseSelector && (
          <Select
            allowClear
            size="small"
            value={database}
            placeholder={t('common.allDatabases')}
            options={databases.map((d) => ({ label: d, value: d }))}
            onChange={(value) => onDatabaseChange?.(value)}
            popupMatchSelectWidth={false}
            style={{ width: 170 }}
            data-testid="monitor-db-select"
          />
        )}
        {latest && (
          <Text type="secondary" className="mon-meta" data-testid="monitor-sample-time">
            {t('common.monitor.sampleCount', { count: samples.length })}
          </Text>
        )}
        <span style={{ flex: 1 }} />
        <Space size={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('common.monitor.intervalLabel')}
          </Text>
          <Select
            size="small"
            value={intervalMs}
            onChange={setIntervalMs}
            options={INTERVAL_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.key) }))}
            popupMatchSelectWidth={false}
            style={{ width: 96 }}
            data-testid="monitor-interval-select"
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => void refresh()}
            loading={inFlight}
            data-testid="monitor-refresh-btn"
          >
            {t('common.refresh')}
          </Button>
        </Space>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          title={t('common.monitor.sampleFailed')}
          description={error}
          className="mon-alert"
          data-testid="monitor-error"
        />
      )}

      {latest?.warnings && latest.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('common.monitor.partialWarnings')}
          description={latest.warnings.join(' · ')}
          className="mon-alert"
          data-testid="monitor-warnings"
        />
      )}

      <Spin spinning={inFlight && !latest}>
        {latest ? (
          <div className="mon-body">
            {/* 重点指标 */}
            {spotlight.length > 0 && (
              <div className="mon-spotlight" data-testid="monitor-spotlight">
                {spotlight.map((item) => (
                  <div
                    key={item.key}
                    className={`mon-spot-card${item.tone ? ` is-${item.tone}` : ''}`}
                    data-testid={`monitor-spot-${item.key}`}
                  >
                    <div className="mon-spot-label">{labelFor(item.key)}</div>
                    <div className="mon-spot-value">{item.value}</div>
                    {item.caption && <div className="mon-spot-caption">{item.caption}</div>}
                    {item.usage !== undefined && (
                      <div className="mon-spot-bar">
                        <div
                          className="mon-spot-bar-fill"
                          style={{ width: `${Math.min(100, Math.max(0, item.usage * 100))}%` }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* 趋势图 */}
            {trendKeys.length > 0 && (
              <section className="mon-section" data-testid="monitor-trend">
                <div className="mon-section-head">
                  <span className="mon-section-title">
                    <LineChartOutlined />
                    <span>{t('common.monitor.trendTitle')}</span>
                    {scale.unitKey && <Tag className="mon-unit-tag">{t(scale.unitKey)}</Tag>}
                  </span>
                  <Select
                    size="small"
                    value={activeTrendKey}
                    onChange={setPickedTrendKey}
                    options={trendKeys.map((key) => ({ value: key, label: labelFor(key) }))}
                    popupMatchSelectWidth={false}
                    style={{ minWidth: 160 }}
                    data-testid="monitor-trend-select"
                  />
                </div>
                {trendData && trendData.labels.length >= 2 ? (
                  <div className="mon-chart-box">
                    <QuickChartCanvas
                      data={trendData}
                      type="line"
                      isDark={isDark}
                      height={190}
                      ariaLabel={labelFor(activeTrendKey)}
                      emptyText={t('common.noData')}
                    />
                  </div>
                ) : (
                  <div className="mon-chart-waiting" data-testid="monitor-trend-waiting">
                    {t('common.monitor.trendWaiting')}
                  </div>
                )}
              </section>
            )}

            {/* 服务器信息 */}
            {latest.info.length > 0 && (
              <section className="mon-section" data-testid="monitor-info">
                <div className="mon-section-head">
                  <span className="mon-section-title">{t('common.monitor.infoTitle')}</span>
                </div>
                <Descriptions
                  size="small"
                  column={{ xs: 1, sm: 2, md: 3 }}
                  className="mon-info-desc"
                >
                  {latest.info.map((row) => (
                    <Descriptions.Item key={row.key} label={infoLabelFor(row.key)}>
                      <span className="mon-info-value">{infoValueFor(row.key, row.value)}</span>
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              </section>
            )}

            {/* 指标表 + 计数器 */}
            <div className="mon-tables">
              {organized.standardGauges.length > 0 && (
                <section className="mon-section" data-testid="monitor-gauges">
                  <div className="mon-section-head">
                    <span className="mon-section-title">{t('common.monitor.gaugesTitle')}</span>
                  </div>
                  <Table<MonitorMetric>
                    size="small"
                    rowKey="key"
                    pagination={false}
                    columns={gaugeColumns}
                    dataSource={organized.standardGauges}
                  />
                </section>
              )}

              {counterRows.length > 0 && (
                <section className="mon-section" data-testid="monitor-counters">
                  <div className="mon-section-head">
                    <span className="mon-section-title">{t('common.monitor.countersTitle')}</span>
                  </div>
                  <Table<CounterRow>
                    size="small"
                    rowKey="key"
                    pagination={false}
                    columns={counterColumns}
                    dataSource={counterRows}
                  />
                </section>
              )}
            </div>

            {organized.extendedGauges.length > 0 && (
              <section className="mon-section" data-testid="monitor-extended">
                <div className="mon-section-head">
                  <span className="mon-section-title">{t('common.monitor.extendedTitle')}</span>
                </div>
                <Table<MonitorMetric>
                  size="small"
                  rowKey="key"
                  pagination={false}
                  columns={gaugeColumns}
                  dataSource={organized.extendedGauges}
                />
              </section>
            )}
          </div>
        ) : (
          !inFlight &&
          !error && (
            <div className="mon-empty">
              <Text type="secondary">{t('common.serverStatus.noData')}</Text>
            </div>
          )
        )}
      </Spin>
    </div>
  );
};
