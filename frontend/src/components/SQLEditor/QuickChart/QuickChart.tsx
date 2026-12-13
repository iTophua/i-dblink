/**
 * QuickChart — 把 SQL 结果集配成柱状图 / 折线图 / 饼图（Canvas 2D 手绘，可导出 PNG）
 *
 * 配置栏（类型 / 维度 / 指标 / 聚合 / 堆叠）+ 画布 + 状态行 + 导出按钮。
 *
 * ## 配置什么时候回到默认值
 *
 * 挂载时按结果集猜一份默认配置（defaultChartConfig）。之后只有**列结构变了**才回到默认值：渲染期间
 * 比较上一次见过的列名（下面的 cfgColumnsKey），不一样就重置——不用 effect，不触发
 * `react-hooks/set-state-in-effect`。比较的是列名内容而不是数组引用，父组件每次渲染传进来的
 * columns / rows 是不是新数组都不影响。
 *
 * 换了结果集但列结构相同（比如同一条 SQL 重新执行）时沿用当前配置，数据照常更新。要强制回到默认
 * 配置（比如切换结果标签页），父组件给 `<QuickChart key={…} />` 换 key，组件整个重建。
 */
import { type JSX, useMemo, useState } from 'react';
import { App, Button, Segmented, Select, Switch } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api';
import { useThemeColors } from '../../../hooks/useThemeColors';
import { useSettingsStore } from '../../../stores/settingsStore';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import { QuickChartCanvas } from './QuickChartCanvas';
import { renderChartPng } from './quickChartRender';
import {
  DEFAULT_ROW_LIMIT,
  buildChartData,
  defaultChartConfig,
  detectColumnKinds,
} from './quickChartData';
import type { ChartData, QuickChartAgg, QuickChartConfig, QuickChartType } from './quickChartData';

export interface QuickChartProps {
  /** 结果集列名 */
  columns: string[];
  /** 结果集行，按列序的值数组 */
  rows: unknown[][];
  isDark: boolean;
  /** 参与聚合的最大行数，默认 5000；超出截断并在界面上提示 */
  rowLimit?: number;
  /** 导出 PNG 的默认文件名（不带扩展名） */
  exportName?: string;
}

const CHART_TYPES: QuickChartType[] = ['bar', 'line', 'pie'];
const TYPE_LABELS: Record<QuickChartType, string> = {
  bar: 'common.quickChart.typeBar',
  line: 'common.quickChart.typeLine',
  pie: 'common.quickChart.typePie',
};
const AGGREGATIONS: QuickChartAgg[] = ['sum', 'count', 'avg', 'min', 'max'];
const AGGREGATION_LABELS: Record<QuickChartAgg, string> = {
  sum: 'common.quickChart.aggSum',
  count: 'common.quickChart.aggCount',
  avg: 'common.quickChart.aggAvg',
  min: 'common.quickChart.aggMin',
  max: 'common.quickChart.aggMax',
};
const DEFAULT_EXPORT_NAME = 'chart';
/** 画布区的最小高度 */
const MIN_CANVAS_HEIGHT = 220;

/** 空态显示哪句提示；能出图返回 null */
function emptyStateKey(
  rowCount: number,
  cfg: QuickChartConfig,
  hasNumericColumn: boolean,
  data: ChartData
): string | null {
  if (rowCount === 0) return 'common.quickChart.emptyNoRows';
  // count 能数任何一列；其余聚合要有数值列才有东西可画
  if (cfg.aggregation !== 'count' && !hasNumericColumn) return 'common.quickChart.emptyNoNumber';
  if (data.labels.length === 0) return 'common.quickChart.emptyNoMetric';
  return null;
}

export function QuickChart({
  columns,
  rows,
  isDark,
  rowLimit,
  exportName,
}: QuickChartProps): JSX.Element {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const tc = useThemeColors();
  const preset = useSettingsStore((state) => state.settings.themePreset);

  // 列结构变了就在渲染期间回到默认配置（为什么这样做见文件头）
  const columnsKey = columns.join('\u0000');
  const [cfg, setCfg] = useState(() => defaultChartConfig(columns, rows));
  const [cfgColumnsKey, setCfgColumnsKey] = useState(columnsKey);
  if (cfgColumnsKey !== columnsKey) {
    setCfgColumnsKey(columnsKey);
    setCfg(defaultChartConfig(columns, rows));
  }

  const limit = rowLimit ?? DEFAULT_ROW_LIMIT;
  const data = useMemo(
    () => buildChartData(columns, rows, cfg, limit),
    [columns, rows, cfg, limit]
  );
  const kinds = useMemo(() => detectColumnKinds(columns, rows), [columns, rows]);
  const columnOptions = useMemo(
    () => columns.map((name) => ({ value: name, label: name })),
    [columns]
  );

  const rowCount = rows?.length ?? 0;
  const hasNumericColumn = kinds.includes('number');
  // 一个能画的值都没有（比如非 count 聚合下指标列全是文本）时图里只有一句「无数据」，不值得导出
  const hasDrawableValue = data.series.some((item) =>
    item.values.some((value) => Number.isFinite(value))
  );
  const emptyKey = emptyStateKey(rowCount, cfg, hasNumericColumn, data);

  const [exporting, setExporting] = useState(false);

  const update = (patch: Partial<QuickChartConfig>) =>
    setCfg((previous) => ({ ...previous, ...patch }));

  /** 导出 PNG：画图 → 原生保存对话框 → 写文件。对话框返回空串表示用户取消 */
  const handleExport = async () => {
    setExporting(true);
    try {
      const base64 = renderChartPng({
        data,
        type: cfg.type,
        isDark,
        stacked: cfg.stacked,
        preset,
      });
      const path = await api.saveExportFileDialog(
        `${exportName || DEFAULT_EXPORT_NAME}.png`,
        'png'
      );
      if (!path) return;
      await api.writeExportFile(path, base64);
      message.success(t('common.quickChart.exportSuccess'));
    } catch (err) {
      message.error(`${t('common.quickChart.exportFailed')}: ${getErrorMessage(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const stackedVisible = cfg.type !== 'pie';
  // count 能数任何一列；其余聚合只列数值列
  const metricOptions =
    cfg.aggregation === 'count'
      ? columnOptions
      : columnOptions.filter((_, index) => kinds[index] === 'number');

  return (
    <div
      data-testid="quick-chart"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minWidth: 0,
        minHeight: 280,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          flexShrink: 0,
          gap: '4px 8px',
          padding: '6px 10px',
          borderBottom: `1px solid ${tc.border}`,
        }}
      >
        <Segmented<QuickChartType>
          data-testid="quick-chart-type"
          size="small"
          aria-label={t('common.quickChart.chartType')}
          value={cfg.type}
          onChange={(value) => update({ type: value })}
          options={CHART_TYPES.map((value) => ({ value, label: t(TYPE_LABELS[value]) }))}
        />
        <Select<string>
          data-testid="quick-chart-dimension"
          size="small"
          aria-label={t('common.quickChart.dimension')}
          allowClear
          showSearch
          placeholder={t('common.quickChart.dimensionPlaceholder')}
          value={cfg.dimension}
          options={columnOptions}
          onChange={(value) => update({ dimension: value || undefined })}
          popupMatchSelectWidth={false}
          // 能缩一点：配置栏窄的时候多挤下一个控件，少折一行
          style={{ flex: '0 1 168px', minWidth: 120 }}
        />
        <Select<string[]>
          data-testid="quick-chart-metrics"
          size="small"
          mode="multiple"
          aria-label={t('common.quickChart.metrics')}
          allowClear
          showSearch
          // 写死的个数而不是 responsive：配置栏宽度固定，不用每次量宽度，渲染结果也可预期
          maxTagCount={2}
          placeholder={t('common.quickChart.metricsPlaceholder')}
          value={cfg.metrics}
          options={metricOptions}
          onChange={(value) => update({ metrics: value ?? [] })}
          popupMatchSelectWidth={false}
          style={{ flex: '0 1 260px', minWidth: 180 }}
        />
        <Select<QuickChartAgg>
          data-testid="quick-chart-aggregation"
          size="small"
          aria-label={t('common.quickChart.aggregation')}
          value={cfg.aggregation}
          options={AGGREGATIONS.map((value) => ({ value, label: t(AGGREGATION_LABELS[value]) }))}
          onChange={(value) => update({ aggregation: value })}
          style={{ width: 104 }}
        />
        {stackedVisible && (
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: tc.textSecondary,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Switch
              data-testid="quick-chart-stacked"
              size="small"
              aria-label={t('common.quickChart.stacked')}
              checked={cfg.stacked}
              onChange={(checked) => update({ stacked: checked })}
            />
            {t('common.quickChart.stacked')}
          </label>
        )}
        <Button
          data-testid="quick-chart-export"
          size="small"
          icon={<DownloadOutlined />}
          loading={exporting}
          disabled={exporting || emptyKey !== null || !hasDrawableValue}
          onClick={handleExport}
          style={{ marginLeft: 'auto' }}
        >
          {t('common.quickChart.export')}
        </Button>
      </div>

      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: MIN_CANVAS_HEIGHT,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {emptyKey ? (
          <div
            data-testid="quick-chart-empty"
            role="status"
            style={{
              flex: 1,
              minHeight: MIN_CANVAS_HEIGHT,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
              color: tc.textTertiary,
            }}
          >
            {t(emptyKey)}
          </div>
        ) : (
          <QuickChartCanvas
            data={data}
            type={cfg.type}
            isDark={isDark}
            stacked={cfg.stacked}
            ariaLabel={t('common.quickChart.ariaLabel')}
            emptyText={t('common.quickChart.noData')}
          />
        )}
      </div>

      {rowCount > 0 && (
        <div
          data-testid="quick-chart-status"
          style={{
            flexShrink: 0,
            padding: '4px 10px 6px',
            fontSize: 11,
            color: tc.textTertiary,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {data.groupCount > 0
            ? t('common.quickChart.status', {
                rows: rowCount.toLocaleString(),
                groups: data.groupCount.toLocaleString(),
              })
            : t('common.quickChart.statusRows', { rows: rowCount.toLocaleString() })}
          {data.truncated &&
            ` ${t('common.quickChart.statusGroupsTruncated', { shown: data.labels.length.toLocaleString() })}`}
          {data.rowsTruncated &&
            ` ${t('common.quickChart.statusRowsTruncated', { limit: limit.toLocaleString() })}`}
        </div>
      )}
    </div>
  );
}

export default QuickChart;
