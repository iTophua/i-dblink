import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Segmented, Tag, Typography } from 'antd';
import {
  ClockCircleOutlined,
  CloudServerOutlined,
  DashboardOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { ProcessListContent } from './ProcessListContent';
import { MonitorOverview } from './MonitorOverview';
import { MonitorActivityContent } from './MonitorActivityContent';
import { RedisSlowLogContent } from './RedisSlowLogContent';
import { useAppStore } from '../../stores/appStore';
import { isMongoDBType, isNoSQLType, isPostgresFamilyType, isRedisType } from '../../utils/dbTypes';
import { ACTIVITY_ID_COLUMN } from '../../utils/monitorMetrics';

const { Text } = Typography;

export type MonitorView = 'process' | 'server' | 'activity' | 'slowlog';

interface ConnectionMonitorPanelProps {
  connectionId: string;
  connectionName?: string;
  /** 从库级入口打开时带上库过滤 */
  database?: string;
  databases?: string[];
  /** 入口指定默认子页（进程 / 服务器状态） */
  initialView?: 'process' | 'server';
  /** 是否是当前显示的标签页（非当前页停掉自动采样） */
  isActive?: boolean;
}

function isClickHouseType(dbType?: string | null): boolean {
  return (dbType || '').toLowerCase() === 'clickhouse';
}

function activityIdColumnFor(dbType?: string | null): string | null {
  if (isRedisType(dbType)) return ACTIVITY_ID_COLUMN.redis;
  if (isMongoDBType(dbType)) return ACTIVITY_ID_COLUMN.mongodb;
  if (isClickHouseType(dbType)) return ACTIVITY_ID_COLUMN.clickhouse;
  return null;
}

/**
 * 连接监控：进程管理 + 实时指标 + 活动会话（Redis / MongoDB / ClickHouse）+ Redis 慢日志合并为一个 Tab。
 *
 * 顶部不再叠第二套 Tab 栏：页头一行放连接信息 + 分段切换，内容区直接开始，
 * 避免与工作区主标签栏形成两层相同样式的导航。进程页与监控采样默认按入口库过滤。
 */
export const ConnectionMonitorPanel: React.FC<ConnectionMonitorPanelProps> = ({
  connectionId,
  connectionName,
  database,
  databases = [],
  initialView = 'process',
  isActive = true,
}) => {
  const { t } = useTranslation();
  const conn = useAppStore((state) => state.connections.find((c) => c.id === connectionId));
  const dbType = conn?.db_type;
  const connected = conn?.status === 'connected';
  const isNoSQL = isNoSQLType(dbType);
  const isRedis = isRedisType(dbType);
  const activityIdColumn = activityIdColumnFor(dbType);
  // ClickHouse 的会话由 GetMonitorActivity 提供，不再显示空的 MySQL/PG 进程列表
  const hasSqlProcessList = !isNoSQL && !isClickHouseType(dbType);
  const showDatabaseSelector = isPostgresFamilyType(dbType) || isClickHouseType(dbType);

  const options = useMemo(() => {
    const items: Array<{ value: MonitorView; label: React.ReactNode }> = [];
    if (hasSqlProcessList) {
      items.push({
        value: 'process',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <DashboardOutlined />
            {t('common.processList.title')}
          </span>
        ),
      });
    }
    items.push({
      value: 'server',
      label: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <CloudServerOutlined />
          {t('common.serverStatus.title')}
        </span>
      ),
    });
    if (activityIdColumn) {
      items.push({
        value: 'activity',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <UnorderedListOutlined />
            {t('common.monitor.activityTab')}
          </span>
        ),
      });
    }
    if (isRedis) {
      items.push({
        value: 'slowlog',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <ClockCircleOutlined />
            {t('common.monitor.slowlog.tab')}
          </span>
        ),
      });
    }
    return items;
  }, [activityIdColumn, hasSqlProcessList, isRedis, t]);

  const fallbackView: MonitorView = hasSqlProcessList ? initialView : 'server';
  const [view, setView] = useState<MonitorView>(fallbackView);
  const validViews = options.map((item) => item.value);
  const effectiveView: MonitorView = validViews.includes(view) ? view : fallbackView;
  const [dbFilter, setDbFilter] = useState<string | undefined>(database);

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 16px 4px',
          flexShrink: 0,
          flexWrap: 'wrap',
        }}
      >
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            flexShrink: 0,
            background: connected ? 'var(--color-success)' : 'var(--text-disabled)',
            boxShadow: connected
              ? '0 0 0 3px var(--color-success-alpha-15, rgba(5,150,105,0.15))'
              : undefined,
          }}
        />
        <Text strong style={{ fontSize: 13 }}>
          {connectionName || connectionId}
        </Text>
        {(effectiveView === 'process' || (effectiveView === 'server' && showDatabaseSelector)) &&
          dbFilter && (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {dbFilter}
            </Tag>
          )}
        <span style={{ flex: 1 }} />
        {options.length > 1 && (
          <Segmented
            size="small"
            value={effectiveView}
            onChange={(value) => setView(value as MonitorView)}
            options={options}
            data-testid="monitor-view-switch"
          />
        )}
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        {effectiveView === 'process' && (
          <ProcessListContent
            connectionId={connectionId}
            database={dbFilter}
            databases={databases}
            onDatabaseChange={setDbFilter}
          />
        )}
        {effectiveView === 'server' && (
          <MonitorOverview
            connectionId={connectionId}
            database={dbFilter}
            databases={databases}
            showDatabaseSelector={showDatabaseSelector}
            onDatabaseChange={setDbFilter}
            active={isActive}
          />
        )}
        {effectiveView === 'activity' && activityIdColumn && (
          <MonitorActivityContent
            connectionId={connectionId}
            database={dbFilter}
            idColumn={activityIdColumn}
            active={isActive}
          />
        )}
        {effectiveView === 'slowlog' && isRedis && (
          <RedisSlowLogContent connectionId={connectionId} active={isActive} />
        )}
      </div>
    </div>
  );
};
