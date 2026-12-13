import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { App, Button, Input, Segmented, Select, Space, Spin, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CodeOutlined,
  CopyOutlined,
  DatabaseOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { InfluxBucketInfo, InfluxQueryResponse } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { joinCommand } from '../../utils/nosqlConsole';
import { useNosqlConsoleBridge } from '../../hooks/useNosqlConsoleBridge';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { useResizableWidth } from '../../hooks/useResizableWidth';
import { EnhancedEmptyState } from '../LoadingStates';

export interface InfluxBrowserProps {
  connectionId: string;
  initialBucket?: string;
  /** 查询页的 tab key：接上 AI 助手（引用当前查询、把生成的 Flux 写回来） */
  tabKey?: string;
  /** 打开查询页时预填的 Flux 查询（AI 助手新建查询页时带过来） */
  initialCommand?: string;
}

const TIME_RANGES = ['-15m', '-1h', '-6h', '-24h', '-7d'] as const;

export const InfluxBrowser: React.FC<InfluxBrowserProps> = ({
  connectionId,
  initialBucket,
  tabKey,
  initialCommand,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { width: leftWidth, resizerProps } = useResizableWidth({
    storageKey: 'influx-browser-left-width',
    defaultWidth: 300,
    minWidth: 240,
    maxWidth: 520,
  });

  const [buckets, setBuckets] = useState<InfluxBucketInfo[]>([]);
  const [bucketOverride, setBucketOverride] = useState<string | null>(null);
  const [measurements, setMeasurements] = useState<string[]>([]);
  const [measSearch, setMeasSearch] = useState('');
  const [loadingBuckets, setLoadingBuckets] = useState(false);
  const [loadingMeas, setLoadingMeas] = useState(false);

  const [mode, setMode] = useState<'query' | 'write'>('query');
  const [resultView, setResultView] = useState<'table' | 'csv'>('table');
  const [rangeStart, setRangeStart] = useState<string>('-1h');
  const [fluxText, setFluxText] = useState<string>(initialCommand ?? '');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<InfluxQueryResponse | null>(null);

  const [lineProtocol, setLineProtocol] = useState('cpu,host=server01 usage=64.2');
  const [precision, setPrecision] = useState<'ns' | 'us' | 'ms' | 's'>('ns');
  const [writing, setWriting] = useState(false);

  const activeBucket =
    bucketOverride ??
    initialBucket ??
    buckets.find((b) => b.type !== 'system')?.name ??
    buckets[0]?.name ??
    '';

  useEffect(() => {
    let alive = true;
    api
      .influxListBuckets(connectionId)
      .then((list) => {
        if (alive) setBuckets(list);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [connectionId, message]);

  useEffect(() => {
    if (!activeBucket) return;
    let alive = true;
    api
      .influxListMeasurements(connectionId, activeBucket)
      .then((list) => {
        if (alive) setMeasurements(list);
      })
      .catch(() => {
        if (alive) setMeasurements([]);
      });
    return () => {
      alive = false;
    };
  }, [activeBucket, connectionId]);

  const effectiveFlux =
    fluxText ||
    (activeBucket
      ? `from(bucket: "${activeBucket}")\n  |> range(start: ${rangeStart})\n  |> limit(n: 100)`
      : '');

  useNosqlConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'influxdb',
    database: activeBucket,
    // 没自己写过查询时输入框里显示的是按当前 bucket 生成的默认查询，「引用当前命令」引用的是看得见的那条
    getText: () => effectiveFlux,
    applyCommand: (cmd, mode) =>
      setFluxText((prev) => joinCommand(prev || effectiveFlux, cmd, mode)),
  });

  const runFlux = useCallback(
    async (overrideFlux?: string) => {
      const q = (overrideFlux ?? effectiveFlux).trim();
      if (!q || running) return;
      if (overrideFlux !== undefined) {
        setFluxText(overrideFlux);
      }
      setMode('query');
      setRunning(true);
      try {
        const res = await api.influxQuery(connectionId, q);
        setResult(res);
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      } finally {
        setRunning(false);
      }
    },
    [connectionId, effectiveFlux, message, running]
  );

  const handleSelectMeasurement = (meas: string) => {
    const escapedBucket = activeBucket.replace(/"/g, '\\"');
    const escapedMeas = meas.replace(/"/g, '\\"');
    const q = `from(bucket: "${escapedBucket}")\n  |> range(start: ${rangeStart})\n  |> filter(fn: (r) => r._measurement == "${escapedMeas}")\n  |> limit(n: 100)`;
    void runFlux(q);
  };

  const handleRefresh = async () => {
    setLoadingBuckets(true);
    setLoadingMeas(true);
    try {
      const list = await api.influxListBuckets(connectionId);
      setBuckets(list);
      if (activeBucket) {
        setMeasurements(await api.influxListMeasurements(connectionId, activeBucket));
      }
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingBuckets(false);
      setLoadingMeas(false);
    }
  };

  // 连接树上刷新 Bucket 列表后跟着重拉
  useNosqlRefresh(connectionId, initialBucket, () => {
    void handleRefresh();
  });

  const handleWrite = async () => {
    if (!activeBucket || !lineProtocol.trim()) return;
    setWriting(true);
    try {
      await api.influxWrite(connectionId, activeBucket, lineProtocol, precision);
      message.success(t('common.influxdb.writeSuccess'));
      setMeasurements(await api.influxListMeasurements(connectionId, activeBucket));
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setWriting(false);
    }
  };

  const visibleMeasurements = useMemo(() => {
    const q = measSearch.trim().toLowerCase();
    if (!q) return measurements;
    return measurements.filter((m) => m.toLowerCase().includes(q));
  }, [measSearch, measurements]);

  const tableColumns = useMemo<ColumnsType<Record<string, string>>>(() => {
    return (result?.columns ?? []).map((col) => ({
      title: col,
      dataIndex: col,
      key: col,
      ellipsis: true,
      width: col === '_time' ? 210 : 150,
      render: (val: string) => (
        <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>{val}</span>
      ),
    }));
  }, [result?.columns]);

  const tableRows = useMemo(() => {
    if (!result) return [];
    return result.rows.map((cells, idx) => {
      const obj: Record<string, string> = { __key: String(idx) };
      result.columns.forEach((col, ci) => {
        obj[col] = cells[ci] ?? '';
      });
      return obj;
    });
  }, [result]);

  return (
    <div
      data-testid="influx-browser"
      style={{
        display: 'flex',
        height: '100%',
        width: '100%',
        overflow: 'hidden',
        background: 'var(--background-card)',
      }}
    >
      {/* 左侧：Bucket 选择 + Measurement 列表 */}
      <div
        style={{
          width: leftWidth,
          minWidth: 240,
          maxWidth: 520,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--background-toolbar)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 6 }}>
            <Select
              size="small"
              value={activeBucket || undefined}
              placeholder={t('common.influxdb.selectBucket')}
              onChange={(val) => {
                setBucketOverride(val);
                setFluxText('');
              }}
              popupMatchSelectWidth={false}
              style={{ flex: 1, minWidth: 0 }}
              options={buckets.map((b) => ({
                value: b.name,
                label: b.type === 'system' ? `${b.name} (system)` : b.name,
              }))}
              data-testid="influx-bucket-select"
            />
            <Tooltip title={t('common.refresh')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                aria-label={t('common.refresh')}
                loading={loadingBuckets || loadingMeas}
                onClick={() => void handleRefresh()}
              />
            </Tooltip>
          </div>
          <Input
            size="small"
            prefix={<SearchOutlined />}
            placeholder={t('common.influxdb.filterMeasurements')}
            value={measSearch}
            onChange={(e) => setMeasSearch(e.target.value)}
            allowClear
          />
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            {t('common.influxdb.measurementCount', { count: visibleMeasurements.length })}
          </div>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: 6 }}>
          {loadingMeas ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : visibleMeasurements.length === 0 ? (
            <EnhancedEmptyState
              icon={<DatabaseOutlined style={{ fontSize: 24, color: 'var(--text-tertiary)' }} />}
              title={t('common.influxdb.noMeasurements')}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {visibleMeasurements.map((m) => (
                <div
                  key={m}
                  onClick={() => handleSelectMeasurement(m)}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 12,
                    color: 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <DatabaseOutlined style={{ color: '#22ADF6', fontSize: 12 }} />
                  <span
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {m}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 左右分栏拖拽调节柄 */}
      <div {...resizerProps} />

      {/* 右侧：Flux 查询 / Line Protocol 写入 */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--background-toolbar)',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={8} wrap>
            <Segmented
              size="small"
              value={mode}
              onChange={(v) => setMode(v as 'query' | 'write')}
              options={[
                {
                  value: 'query',
                  label: (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <CodeOutlined />
                      {t('common.influxdb.fluxQueryTab')}
                    </span>
                  ),
                },
                {
                  value: 'write',
                  label: (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <PlusOutlined />
                      {t('common.influxdb.writeTab')}
                    </span>
                  ),
                },
              ]}
            />
            {activeBucket && (
              <Tag color="blue" style={{ margin: 0, fontFamily: 'var(--font-family-code)' }}>
                {activeBucket}
              </Tag>
            )}
          </Space>

          {mode === 'query' && (
            <Space size={6}>
              <Select
                size="small"
                value={rangeStart}
                onChange={(val) => {
                  setRangeStart(val);
                  if (activeBucket && !fluxText) {
                    setFluxText(
                      `from(bucket: "${activeBucket}")\n  |> range(start: ${val})\n  |> limit(n: 100)`
                    );
                  }
                }}
                popupMatchSelectWidth={false}
                style={{ width: 96 }}
                options={TIME_RANGES.map((r) => ({ value: r, label: r }))}
              />
              <Button
                size="small"
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={running}
                onClick={() => void runFlux()}
                data-testid="influx-run-btn"
              >
                {t('common.influxdb.runFlux')}
              </Button>
            </Space>
          )}
        </div>

        {mode === 'write' ? (
          <div style={{ flex: 1, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.influxdb.lineProtocolHint')}
              </span>
              <Space size={8}>
                <Select
                  size="small"
                  value={precision}
                  onChange={(v) => setPrecision(v)}
                  popupMatchSelectWidth={false}
                  style={{ width: 96 }}
                  options={[
                    { value: 'ns', label: 'ns' },
                    { value: 'us', label: 'us' },
                    { value: 'ms', label: 'ms' },
                    { value: 's', label: 's' },
                  ]}
                />
                <Button
                  size="small"
                  type="primary"
                  loading={writing}
                  disabled={!activeBucket || !lineProtocol.trim()}
                  onClick={() => void handleWrite()}
                  data-testid="influx-write-btn"
                >
                  {t('common.influxdb.writePoints')}
                </Button>
              </Space>
            </div>
            <Input.TextArea
              rows={10}
              value={lineProtocol}
              onChange={(e) => setLineProtocol(e.target.value)}
              placeholder={
                'cpu,host=server01 usage=64.2,temp=48.1\nmem,host=server01 used_pct=52.0'
              }
              style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
              data-testid="influx-lp-textarea"
            />
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
              <Input.TextArea
                rows={4}
                value={effectiveFlux}
                onChange={(e) => setFluxText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void runFlux();
                  }
                }}
                placeholder='from(bucket: "metrics") |> range(start: -1h) |> limit(n: 100)'
                style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                data-testid="influx-flux-textarea"
              />
            </div>

            {result && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 12px',
                  borderBottom: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                }}
              >
                <Space size={8}>
                  <Segmented
                    size="small"
                    value={resultView}
                    onChange={(v) => setResultView(v as 'table' | 'csv')}
                    options={[
                      {
                        value: 'table',
                        label: (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <TableOutlined />
                            {t('common.mongodb.tableView')}
                          </span>
                        ),
                      },
                      { value: 'csv', label: 'CSV' },
                    ]}
                  />
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {result.rows.length} rows · {result.execution_time_ms}ms
                  </span>
                </Space>
                <Tooltip title={t('common.copy')}>
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    aria-label={t('common.copy')}
                    onClick={() => {
                      void navigator.clipboard?.writeText(result.raw_csv ?? '');
                      message.success(t('common.copied'));
                    }}
                  />
                </Tooltip>
              </div>
            )}

            <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
              {!result ? (
                <EnhancedEmptyState
                  icon={<CodeOutlined style={{ fontSize: 28, color: 'var(--text-tertiary)' }} />}
                  title={t('common.influxdb.runFluxHint')}
                />
              ) : resultView === 'csv' ? (
                <pre
                  style={{
                    margin: 0,
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--background-toolbar)',
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 12,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {result.raw_csv}
                </pre>
              ) : (
                <Table
                  size="small"
                  rowKey="__key"
                  dataSource={tableRows}
                  columns={tableColumns}
                  pagination={{ pageSize: 50, hideOnSinglePage: true }}
                  scroll={{ x: 'max-content' }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
