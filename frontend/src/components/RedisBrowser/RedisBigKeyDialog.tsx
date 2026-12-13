/**
 * RedisBigKeyDialog — 只读扫描分析 Redis 逻辑库中占用空间最大的键（BigKey）。
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { CopyOutlined, EyeOutlined } from '@ant-design/icons';
import { api } from '../../api';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { RedisBigKey, RedisBigKeyResult } from '../../types/api';
import { formatBytes, formatCount, formatDurationMs } from '../../utils/formatUnits';
import { TransferDialog } from '../TransferDialog';
import {
  bigKeySize,
  bigKeyTypeSize,
  buildBigKeyOptions,
  formatTTL,
  parseOptionalInt,
  parseTopN,
  REDIS_TOPN_DEFAULT,
  REDIS_TOPN_MAX,
  REDIS_TOPN_MIN,
  REDIS_TYPE_TAG_COLORS,
  type RedisDbOption,
} from './redisTransfer';
import './redis-transfer.css';

export interface RedisBigKeyDialogProps {
  connectionId: string;
  db: number;
  defaultPattern: string;
  dbs: RedisDbOption[];
  onClose: () => void;
  /** 在键列表里查看这个键；db 是分析时选的库（可能不是页面当前库） */
  onViewKey?: (key: string, db: number) => void;
}

export const RedisBigKeyDialog: React.FC<RedisBigKeyDialogProps> = ({
  connectionId,
  db,
  defaultPattern,
  dbs,
  onClose,
  onViewKey,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [targetDb, setTargetDb] = useState<number>(db);
  const [pattern, setPattern] = useState<string>(defaultPattern || '*');
  const [topNText, setTopNText] = useState<string>(String(REDIS_TOPN_DEFAULT));
  const [useMemory, setUseMemory] = useState<boolean>(true);
  const [maxKeysText, setMaxKeysText] = useState<string>('');

  const task = useTransferTask<RedisBigKeyResult>();

  const topNValue = parseTopN(topNText);
  const maxKeysValue = parseOptionalInt(maxKeysText, 0);
  const runDisabled = topNValue === null || maxKeysValue === null;

  const dbSelectOptions =
    dbs.length > 0
      ? dbs.map((d) => ({ value: d.index, label: d.label }))
      : [{ value: targetDb, label: `db${targetDb}` }];

  const handleRun = () => {
    if (topNValue === null || maxKeysValue === null) return;
    const opts = buildBigKeyOptions({
      db: targetDb,
      pattern,
      topN: topNValue,
      useMemory,
      maxKeys: maxKeysValue,
    });
    task.run(() => api.redisAnalyzeBigKeys(connectionId, opts));
  };

  const columns = useMemo<ColumnsType<RedisBigKey>>(
    () => [
      {
        title: t('common.redisTools.colKey'),
        dataIndex: 'key',
        ellipsis: true,
        render: (key: string) => (
          <button
            type="button"
            className="redis-bigkey-key-btn"
            title={key}
            disabled={!onViewKey}
            onClick={() => onViewKey?.(key, targetDb)}
          >
            {key}
          </button>
        ),
      },
      {
        title: t('common.redisTools.colType'),
        dataIndex: 'type',
        width: 78,
        render: (type: string) => (
          <Tag color={REDIS_TYPE_TAG_COLORS[type] || 'default'} style={{ margin: 0 }}>
            {type.toUpperCase()}
          </Tag>
        ),
      },
      {
        title: t('common.redisTools.colEncoding'),
        dataIndex: 'encoding',
        width: 96,
        render: (encoding: string) => <span className="redis-xf-code">{encoding || '-'}</span>,
      },
      {
        title: t('common.redisTools.colElements'),
        dataIndex: 'elements',
        width: 84,
        align: 'right',
        render: (val: number) => <span className="redis-bigkey-num">{formatCount(val)}</span>,
      },
      {
        title: t('common.redisTools.colSize'),
        key: 'size',
        width: 100,
        align: 'right',
        render: (_: unknown, row: RedisBigKey) => {
          const size = bigKeySize(row, useMemory);
          const formatted = formatBytes(size);
          const isEstimate = !(useMemory && row.memory > 0);
          if (isEstimate) {
            return (
              <Tooltip title={t('common.redisTools.sizeEstimateHint')}>
                <span className="redis-bigkey-num redis-bigkey-est">{formatted}</span>
              </Tooltip>
            );
          }
          return <span className="redis-bigkey-num">{formatted}</span>;
        },
      },
      {
        title: 'TTL',
        dataIndex: 'ttl',
        width: 84,
        align: 'right',
        render: (ttl: number) => (
          <span className="redis-bigkey-num">{formatTTL(ttl, t('common.redis.persistent'))}</span>
        ),
      },
      {
        title: t('common.redisTools.colActions'),
        key: 'actions',
        width: 68,
        align: 'center',
        render: (_: unknown, row: RedisBigKey) => (
          <Space size={2}>
            <Tooltip title={t('common.copy')}>
              <Button
                size="small"
                type="text"
                icon={<CopyOutlined />}
                aria-label={t('common.copy')}
                data-testid={`redis-bigkey-copy-${row.key}`}
                onClick={() => {
                  void navigator.clipboard?.writeText(row.key);
                  message.success(t('common.copiedToClipboard'));
                }}
              />
            </Tooltip>
            <Tooltip title={t('common.redisTools.viewKey')}>
              <Button
                size="small"
                type="text"
                icon={<EyeOutlined />}
                aria-label={t('common.redisTools.viewKey')}
                data-testid={`redis-bigkey-view-${row.key}`}
                onClick={() => onViewKey?.(row.key, targetDb)}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [message, onViewKey, t, targetDb, useMemory]
  );

  const resultKeys = task.result?.keys ?? [];
  const resultByType = task.result?.byType ?? [];

  return (
    <TransferDialog
      title={t('common.redisTools.bigKeyTitle')}
      width={760}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={runDisabled}
      runLabel={t('common.redisTools.analyze')}
      onRun={handleRun}
      onCancelRun={task.cancel}
      onClose={onClose}
      testId="redis-bigkey"
    >
      <div data-testid="redis-bigkey-dialog">
        {!task.finished && (
          <div className="xf-form">
            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.db')}</span>
              <div className="xf-row-control">
                <Select
                  size="small"
                  value={targetDb}
                  onChange={setTargetDb}
                  options={dbSelectOptions}
                  popupMatchSelectWidth={false}
                  disabled={task.running}
                  style={{ width: 180 }}
                  data-testid="redis-bigkey-db"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.pattern')}</span>
              <div className="xf-row-control">
                <Input
                  size="small"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="*"
                  disabled={task.running}
                  className="redis-xf-code"
                  data-testid="redis-bigkey-pattern"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.topN')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={REDIS_TOPN_MIN}
                  max={REDIS_TOPN_MAX}
                  defaultValue={REDIS_TOPN_DEFAULT}
                  changeOnBlur={false}
                  disabled={task.running}
                  status={topNValue === null ? 'error' : undefined}
                  onChange={(v) => setTopNText(v === null || v === undefined ? '' : String(v))}
                  onInput={(text) => setTopNText(text)}
                  style={{ width: 140 }}
                  data-testid="redis-bigkey-topn"
                />
                <span className={topNValue === null ? 'xf-hint redis-xf-hint-danger' : 'xf-hint'}>
                  {topNValue === null
                    ? t('common.redisTools.invalidRangeInt', {
                        min: REDIS_TOPN_MIN,
                        max: REDIS_TOPN_MAX,
                      })
                    : t('common.redisTools.topNHint')}
                </span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.useMemory')}</span>
              <div className="xf-row-control">
                <div className="redis-xf-inline-switch">
                  <Switch
                    size="small"
                    checked={useMemory}
                    onChange={setUseMemory}
                    disabled={task.running}
                    data-testid="redis-bigkey-memory"
                  />
                </div>
                <span className="xf-hint">{t('common.redisTools.useMemoryHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.maxKeys')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={0}
                  changeOnBlur={false}
                  disabled={task.running}
                  placeholder={t('common.redisTools.unlimitedPlaceholder')}
                  status={maxKeysValue === null ? 'error' : undefined}
                  onChange={(v) => setMaxKeysText(v === null || v === undefined ? '' : String(v))}
                  onInput={(text) => setMaxKeysText(text)}
                  style={{ width: 180 }}
                  data-testid="redis-bigkey-max-keys"
                />
                <span
                  className={maxKeysValue === null ? 'xf-hint redis-xf-hint-danger' : 'xf-hint'}
                >
                  {maxKeysValue === null
                    ? t('common.redisTools.invalidNonNegInt')
                    : t('common.redisTools.maxKeysHint')}
                </span>
              </div>
            </div>
          </div>
        )}

        {task.running && (
          <div className="redis-xf-running" data-testid="redis-bigkey-running">
            <Spin size="small" />
            <span>{t('common.transfer.running')}</span>
          </div>
        )}

        {task.phase === 'done' && task.result && (
          <div className="redis-bigkey-result">
            <div className="redis-bigkey-summary" data-testid="redis-bigkey-summary">
              <span>
                {t('common.redisTools.bigKeySummary', {
                  scanned: formatCount(task.result.scanned),
                  duration: formatDurationMs(task.result.duration_ms),
                  skipped: formatCount(task.result.skipped),
                })}
              </span>
            </div>

            {task.result.truncated && (
              <Alert
                type="warning"
                showIcon
                title={t('common.redisTools.bigKeyTruncatedNote')}
                className="xf-note"
                data-testid="redis-bigkey-truncated"
              />
            )}

            {task.result.note && task.result.note.trim() !== '' && (
              <Alert
                type="info"
                showIcon
                title={task.result.note}
                className="xf-note"
                data-testid="redis-bigkey-note"
              />
            )}

            {resultByType.length > 0 && (
              <div className="redis-bigkey-types" data-testid="redis-bigkey-by-type">
                {resultByType.map((item) => (
                  <span key={item.type} className="redis-bigkey-type-chip">
                    <Tag
                      color={REDIS_TYPE_TAG_COLORS[item.type] || 'default'}
                      style={{ margin: 0, fontSize: 11, lineHeight: '16px', padding: '0 4px' }}
                    >
                      {item.type.toUpperCase()}
                    </Tag>
                    <span>{formatCount(item.count)}</span>
                    <span>·</span>
                    <span>{formatBytes(bigKeyTypeSize(item, useMemory))}</span>
                  </span>
                ))}
              </div>
            )}

            {resultKeys.length === 0 ? (
              <div className="redis-bigkey-empty" data-testid="redis-bigkey-empty">
                {t('common.redisTools.noBigKeys')}
              </div>
            ) : (
              <div className="redis-bigkey-table-wrap" data-testid="redis-bigkey-table">
                <Table<RedisBigKey>
                  size="small"
                  rowKey="key"
                  pagination={{ pageSize: 50, hideOnSinglePage: true }}
                  dataSource={resultKeys}
                  columns={columns}
                />
              </div>
            )}
          </div>
        )}

        {task.phase === 'cancelled' && (
          <Alert
            type="info"
            showIcon
            title={t('common.transfer.cancelled')}
            data-testid="redis-bigkey-cancelled"
          />
        )}

        {task.phase === 'failed' && (
          <Alert type="error" showIcon title={task.error} data-testid="redis-bigkey-error" />
        )}
      </div>
    </TransferDialog>
  );
};
