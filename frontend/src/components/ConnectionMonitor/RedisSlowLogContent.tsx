/**
 * Redis / Valkey 慢日志（SLOWLOG GET）。慢日志是实例级的，和选中的逻辑库无关。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, Modal, Select, Space, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ClockCircleOutlined,
  CopyOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { api } from '../../api';
import type { RedisSlowLogEntry } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { formatCount, formatDurationMs } from '../../utils/formatUnits';
import { useTableScrollHeight } from '../../hooks/useTableScrollHeight';
import './monitor.css';

const { Text } = Typography;

/** 后端最多给 200 条 */
const LIMIT_OPTIONS = [50, 128, 200] as const;
/** 超过这个耗时的行标黄（只是提示，不是服务端的 slowlog-log-slower-than） */
const SLOW_HINT_MS = 100;

export interface RedisSlowLogContentProps {
  connectionId: string;
  /** 当前是不是前台标签页：不是就不自动加载 */
  active: boolean;
}

interface SlowLogRow extends RedisSlowLogEntry {
  __rowKey: string;
  __timeText: string;
}

function formatClock(timestampSeconds: number): string {
  const date = new Date(timestampSeconds * 1000);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export const RedisSlowLogContent: React.FC<RedisSlowLogContentProps> = ({
  connectionId,
  active,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [entries, setEntries] = useState<RedisSlowLogEntry[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [limitMax, setLimitMax] = useState(0);
  const [limit, setLimit] = useState<number>(128);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<RedisSlowLogEntry | null>(null);
  const { tableScrollHeight, containerRef, toolbarRef } = useTableScrollHeight([entries.length]);

  const fetchSlowLog = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRedisSlowLog(connectionId, limit);
      setEntries(res?.entries ?? []);
      setDisabled(!!res?.disabled);
      setLimitMax(res?.limit ?? 0);
      setError('');
    } catch (err: unknown) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [connectionId, limit]);

  useEffect(() => {
    if (!active) return;
    // 下一拍加载：effect 里不直接 setState
    const timer = setTimeout(() => void fetchSlowLog(), 0);
    return () => clearTimeout(timer);
  }, [active, fetchSlowLog]);

  const copyText = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text).then(
        () => message.success(t('common.copiedToClipboard')),
        () => message.error(t('common.copyFailed'))
      );
    },
    [message, t]
  );

  const rows = useMemo<SlowLogRow[]>(() => {
    const query = search.trim().toLowerCase();
    return entries
      .filter(
        (entry) =>
          !query ||
          `${entry.command} ${entry.client ?? ''} ${entry.name ?? ''}`.toLowerCase().includes(query)
      )
      .map((entry) => ({
        ...entry,
        __rowKey: String(entry.id),
        __timeText: formatClock(entry.timestamp),
      }));
  }, [entries, search]);

  const columns: ColumnsType<SlowLogRow> = useMemo(
    () => [
      {
        title: 'ID',
        dataIndex: 'id',
        key: 'id',
        width: 80,
        render: (id: number) => <span className="mon-num">{formatCount(id)}</span>,
      },
      {
        title: t('common.monitor.slowlog.time'),
        dataIndex: '__timeText',
        key: 'time',
        width: 170,
      },
      {
        title: t('common.monitor.slowlog.duration'),
        dataIndex: 'durationMs',
        key: 'durationMs',
        width: 120,
        align: 'right',
        sorter: (a, b) => a.durationMs - b.durationMs,
        defaultSortOrder: 'descend',
        render: (ms: number) => (
          <span className={`mon-num${ms >= SLOW_HINT_MS ? ' is-slow' : ''}`}>
            {formatDurationMs(ms)}
          </span>
        ),
      },
      {
        title: t('common.monitor.slowlog.command'),
        dataIndex: 'command',
        key: 'command',
        ellipsis: true,
        render: (command: string, row: SlowLogRow) => (
          <Tooltip title={command} placement="topLeft" styles={{ root: { maxWidth: 520 } }}>
            <Text className="mon-code-link" ellipsis onClick={() => setDetail(row)}>
              {command}
            </Text>
          </Tooltip>
        ),
      },
      {
        title: t('common.monitor.slowlog.client'),
        dataIndex: 'client',
        key: 'client',
        width: 190,
        ellipsis: true,
        render: (client?: string) => client || '-',
      },
      {
        title: t('common.monitor.slowlog.name'),
        dataIndex: 'name',
        key: 'name',
        width: 130,
        ellipsis: true,
        render: (name?: string) => name || '-',
      },
      {
        title: t('common.actions'),
        key: 'actions',
        width: 60,
        fixed: 'right',
        render: (_: unknown, row: SlowLogRow) => (
          <Tooltip title={t('common.copy')}>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              aria-label={t('common.copy')}
              onClick={() => copyText(row.command)}
            />
          </Tooltip>
        ),
      },
    ],
    [copyText, t]
  );

  return (
    <div ref={containerRef} className="mon-table-pane" data-testid="monitor-slowlog">
      <div ref={toolbarRef} className="mon-toolbar-plain">
        <Input
          allowClear
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
          placeholder={t('common.monitor.slowlog.searchPlaceholder')}
          style={{ width: 240 }}
        />
        <span style={{ flex: 1 }} />
        <Space size={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('common.monitor.slowlog.count')}
          </Text>
          <Select
            size="small"
            value={limit}
            onChange={setLimit}
            options={LIMIT_OPTIONS.map((n) => ({ value: n, label: String(n) }))}
            popupMatchSelectWidth={false}
            style={{ width: 84 }}
            data-testid="monitor-slowlog-limit"
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => void fetchSlowLog()}
            loading={loading}
            data-testid="monitor-slowlog-refresh"
          >
            {t('common.refresh')}
          </Button>
        </Space>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          title={t('common.monitor.slowlog.fetchFailed')}
          description={error}
          className="mon-alert"
          data-testid="monitor-slowlog-error"
        />
      )}

      {disabled && !error && (
        <Alert
          type="info"
          showIcon
          icon={<ClockCircleOutlined />}
          title={t('common.monitor.slowlog.disabledTitle')}
          description={
            limitMax === 0
              ? t('common.monitor.slowlog.disabledMaxLen')
              : t('common.monitor.slowlog.disabledThreshold')
          }
          className="mon-alert"
          data-testid="monitor-slowlog-disabled"
        />
      )}

      <Table<SlowLogRow>
        columns={columns}
        dataSource={rows}
        rowKey="__rowKey"
        loading={loading}
        size="small"
        scroll={{ x: 900, y: Math.max(200, tableScrollHeight - 40) }}
        pagination={false}
        locale={{
          emptyText: search.trim()
            ? t('common.processList.noMatch')
            : t('common.monitor.slowlog.empty'),
        }}
      />

      <Modal
        open={!!detail}
        title={detail ? `${t('common.monitor.slowlog.commandDetail')} · #${detail.id}` : ''}
        onCancel={() => setDetail(null)}
        width={720}
        transitionName=""
        maskTransitionName=""
        footer={
          <Space>
            <Button icon={<CopyOutlined />} onClick={() => detail && copyText(detail.command)}>
              {t('common.copy')}
            </Button>
            <Button type="primary" onClick={() => setDetail(null)}>
              {t('common.close')}
            </Button>
          </Space>
        }
      >
        <pre className="mon-detail-pre">{detail?.command}</pre>
      </Modal>
    </div>
  );
};
