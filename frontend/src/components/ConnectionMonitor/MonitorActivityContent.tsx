/**
 * 活动会话 / 正在运行的操作（Redis CLIENT LIST、MongoDB currentOp、ClickHouse system.processes）。
 *
 * 与 ProcessListContent（MySQL / PG 的进程管理）分开：这三类库每家的列都不一样，
 * 后端已经统一成 columns + rows 的表格，并给出了操作 id 所在列；「取消」操作是写操作，
 * 走 CancelMonitorOperation（只读连接上由后端拦截）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, Modal, Space, Switch, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CopyOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { api } from '../../api';
import { useTableScrollHeight } from '../../hooks/useTableScrollHeight';
import type { MonitorActivity } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { activityColumnKey } from '../../utils/monitorMetrics';
import './monitor.css';

const { Text } = Typography;

export interface MonitorActivityContentProps {
  connectionId: string;
  database?: string;
  /** 哪一列是取消操作时传给后端的操作 id（id / opid / query_id） */
  idColumn: string;
  /** 当前是不是前台标签页：切到别的标签页后自动刷新停住 */
  active: boolean;
}

interface ActivityRowRecord {
  __rowKey: string;
  __opId: string;
  __detail: string;
  cells: string[];
}

const AUTO_REFRESH_MS = 5000;
/** 点单元格弹出完整内容的列（长命令 / 查询语句） */
const DETAIL_COLUMNS = new Set(['cmd', 'command', 'query']);

export const MonitorActivityContent: React.FC<MonitorActivityContentProps> = ({
  connectionId,
  database,
  idColumn,
  active,
}) => {
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const [data, setData] = useState<MonitorActivity | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [search, setSearch] = useState('');
  const [detailModal, setDetailModal] = useState<{ id: string; text: string } | null>(null);
  const seqRef = useRef(0);
  const { tableScrollHeight, containerRef, toolbarRef } = useTableScrollHeight([
    data?.rows.length ?? 0,
  ]);

  const fetchActivity = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const res = await api.getMonitorActivity(connectionId, database);
      if (seq !== seqRef.current) return;
      setData(res);
      setError('');
    } catch (err: unknown) {
      if (seq !== seqRef.current) return;
      setError(getErrorMessage(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [connectionId, database]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), delay);
    };
    const run = async () => {
      timer = null;
      if (stopped) return;
      await fetchActivity();
      if (stopped || !autoRefresh || document.hidden) return;
      schedule(AUTO_REFRESH_MS);
    };
    // 下一拍加载：effect 里不直接 setState
    schedule(0);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [active, autoRefresh, fetchActivity]);

  const columnsMeta = useMemo(() => data?.columns ?? [], [data?.columns]);
  const idIndex = columnsMeta.indexOf(idColumn);
  const detailIndex = columnsMeta.findIndex((col) => DETAIL_COLUMNS.has(col));

  const records = useMemo<ActivityRowRecord[]>(() => {
    const rows = data?.rows ?? [];
    const query = search.trim().toLowerCase();
    const list: ActivityRowRecord[] = [];
    rows.forEach((cells, rowIndex) => {
      const safeCells = cells ?? [];
      if (query && !safeCells.some((cell) => cell.toLowerCase().includes(query))) return;
      const opId = idIndex >= 0 ? (safeCells[idIndex] ?? '') : '';
      const detail = detailIndex >= 0 ? (safeCells[detailIndex] ?? '') : '';
      list.push({
        __rowKey: opId ? `${opId}#${rowIndex}` : `r#${rowIndex}`,
        __opId: opId,
        __detail: detail,
        cells: safeCells,
      });
    });
    return list;
  }, [data?.rows, detailIndex, idIndex, search]);

  const copyText = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text).then(
        () => message.success(t('common.copiedToClipboard')),
        () => message.error(t('common.copyFailed'))
      );
    },
    [message, t]
  );

  const handleCancel = useCallback(
    (record: ActivityRowRecord) => {
      if (!record.__opId) return;
      modal.confirm({
        title: t('common.monitor.confirmCancelTitle'),
        content: t('common.monitor.confirmCancelContent', {
          id: record.__opId,
          detail: record.__detail ? record.__detail.slice(0, 100) : '',
        }),
        okText: t('common.monitor.cancelOp'),
        okType: 'danger',
        cancelText: t('common.cancel'),
        transitionName: '',
        maskTransitionName: '',
        onOk: async () => {
          try {
            await api.cancelMonitorOperation(connectionId, database ?? '', record.__opId);
            message.success(t('common.monitor.cancelSuccess', { id: record.__opId }));
            void fetchActivity();
          } catch (err: unknown) {
            message.error(`${t('common.monitor.cancelFailed')}: ${getErrorMessage(err)}`);
          }
        },
      });
    },
    [connectionId, database, fetchActivity, message, modal, t]
  );

  const colTitle = useCallback(
    (col: string): string => {
      const key = activityColumnKey(col);
      const label = t(key);
      return label === key ? col : label;
    },
    [t]
  );

  const tableColumns: ColumnsType<ActivityRowRecord> = useMemo(() => {
    const cols: ColumnsType<ActivityRowRecord> = columnsMeta.map((col, idx) => {
      const isDetail = DETAIL_COLUMNS.has(col);
      return {
        title: colTitle(col),
        key: col,
        width: isDetail ? undefined : 120,
        ellipsis: true,
        render: (_: unknown, row: ActivityRowRecord) => {
          const val = row.cells[idx] ?? '';
          if (!val) return '-';
          if (isDetail) {
            return (
              <Tooltip title={val} placement="topLeft" styles={{ root: { maxWidth: 500 } }}>
                <Text
                  onClick={() => setDetailModal({ id: row.__opId || '-', text: val })}
                  className="mon-code-link"
                  ellipsis
                >
                  {val}
                </Text>
              </Tooltip>
            );
          }
          return (
            <span className="mon-cell-text" title={val}>
              {val}
            </span>
          );
        },
      };
    });

    if (columnsMeta.length > 0) {
      cols.push({
        title: t('common.actions'),
        key: '__actions',
        width: 112,
        fixed: 'right',
        render: (_: unknown, row: ActivityRowRecord) => (
          <Space size={2}>
            {detailIndex >= 0 && (
              <Tooltip title={t('common.copy')}>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  disabled={!row.__detail}
                  onClick={() => row.__detail && copyText(row.__detail)}
                  aria-label={t('common.copy')}
                />
              </Tooltip>
            )}
            <Button
              type="link"
              danger
              size="small"
              icon={<StopOutlined />}
              disabled={!row.__opId}
              onClick={() => handleCancel(row)}
              data-testid={`monitor-cancel-op-${row.__opId}`}
            >
              {t('common.monitor.cancelOp')}
            </Button>
          </Space>
        ),
      });
    }
    return cols;
  }, [colTitle, columnsMeta, copyText, detailIndex, handleCancel, t]);

  return (
    <div ref={containerRef} className="mon-table-pane" data-testid="monitor-activity">
      <div ref={toolbarRef} className="mon-toolbar-plain">
        <Input
          allowClear
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
          placeholder={t('common.monitor.activitySearchPlaceholder')}
          style={{ width: 240 }}
          data-testid="monitor-activity-search"
        />
        {data?.truncated && (
          <Text type="secondary" className="mon-meta">
            {t('common.monitor.activityTruncated')}
          </Text>
        )}
        <span style={{ flex: 1 }} />
        <Space size={8}>
          <Switch
            checked={autoRefresh}
            onChange={setAutoRefresh}
            checkedChildren={<SyncOutlined spin />}
            unCheckedChildren={<SyncOutlined />}
            size="small"
            data-testid="monitor-activity-auto"
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('common.processList.autoRefresh')}
          </Text>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => void fetchActivity()}
            loading={loading}
            data-testid="monitor-activity-refresh"
          >
            {t('common.refresh')}
          </Button>
        </Space>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          title={t('common.monitor.activityFailed')}
          description={error}
          className="mon-alert"
        />
      )}

      {data?.warnings && data.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('common.monitor.partialWarnings')}
          description={data.warnings.join(' · ')}
          className="mon-alert"
        />
      )}

      <Table<ActivityRowRecord>
        columns={tableColumns}
        dataSource={records}
        rowKey="__rowKey"
        loading={loading}
        size="small"
        scroll={{
          x: Math.max(760, columnsMeta.length * 130),
          y: Math.max(200, tableScrollHeight - 40),
        }}
        pagination={false}
        locale={{
          emptyText: search.trim()
            ? t('common.processList.noMatch')
            : t('common.monitor.noActivity'),
        }}
      />

      <Modal
        open={!!detailModal}
        title={`${t('common.monitor.commandDetail')}${detailModal ? ` · #${detailModal.id}` : ''}`}
        onCancel={() => setDetailModal(null)}
        width={720}
        transitionName=""
        maskTransitionName=""
        footer={
          <Space>
            <Button
              icon={<CopyOutlined />}
              onClick={() => detailModal && copyText(detailModal.text)}
            >
              {t('common.copy')}
            </Button>
            <Button type="primary" onClick={() => setDetailModal(null)}>
              {t('common.close')}
            </Button>
          </Space>
        }
      >
        <pre className="mon-detail-pre">{detailModal?.text}</pre>
      </Modal>
    </div>
  );
};
