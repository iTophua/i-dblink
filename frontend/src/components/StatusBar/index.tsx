import React, { useState, useEffect } from 'react';
import { Layout, Space, Typography, Divider, Tag, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  DownloadOutlined,
  LoadingOutlined,
  LockOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Connection } from '../../stores/appStore';
import { environmentMeta } from '../../utils/connectionEnv';
import {
  api,
  type PendingUpdateInfo,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../../api';
import type { QuickUpdateStatus } from '../../hooks/useAppUpdater';
import {
  isElasticsearchType,
  isInfluxDBType,
  isMeilisearchType,
  isMongoDBType,
  isRedisType,
} from '../../utils/dbTypes';

type StatusBarProps = {
  selectedConnectionId: string | null;
  connections: Connection[];
  selectedTable: string | null;
  selectedDatabase?: string;
  transactionActive?: boolean;
  transactionStartTime?: number | null;
  resultRows?: number;
  executionTime?: number;
  isQuerying?: boolean;
  appVersion?: string;
  availableUpdate?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  quickUpdateStatus?: QuickUpdateStatus;
  downloadProgress?: UpdateDownloadProgress | null;
  onQuickUpdate?: () => void;
  onOpenUpdateDialog?: () => void;
};

export function StatusBar({
  selectedConnectionId,
  connections,
  selectedTable,
  selectedDatabase,
  transactionActive,
  transactionStartTime,
  resultRows,
  executionTime,
  isQuerying,
  appVersion,
  availableUpdate,
  pendingUpdate,
  quickUpdateStatus = 'idle',
  downloadProgress,
  onQuickUpdate,
  onOpenUpdateDialog,
}: StatusBarProps) {
  const { t } = useTranslation();
  const { Footer } = Layout;
  const { Text } = Typography;

  const [txDuration, setTxDuration] = useState<number>(0);

  useEffect(() => {
    if (!transactionActive || !transactionStartTime) {
      setTxDuration(0);
      return;
    }
    const timer = setInterval(() => {
      setTxDuration(Math.floor((Date.now() - transactionStartTime) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [transactionActive, transactionStartTime]);

  const selectedConnection = selectedConnectionId
    ? connections.find((c) => c.id === selectedConnectionId)
    : null;
  const isConnected = selectedConnection?.status === 'connected';

  const [serverInfo, setServerInfo] = useState<{
    version?: string;
    server_type?: string;
    character_set?: string;
  } | null>(null);

  useEffect(() => {
    if (!isConnected || !selectedConnectionId) {
      setServerInfo(null);
      return;
    }

    api
      .getServerInfo(selectedConnectionId, selectedDatabase)
      .then((info) => {
        setServerInfo(info);
      })
      .catch(() => {
        // 忽略错误，不显示服务器信息
      });
  }, [isConnected, selectedConnectionId, selectedDatabase]);

  const dbTypeLabel = selectedConnection?.db_type?.toUpperCase() || '';
  const envMeta = environmentMeta(selectedConnection?.environment);

  return (
    <Footer
      style={{
        height: 24,
        lineHeight: '24px',
        padding: '0 8px',
        background: 'var(--background-toolbar)',
        borderTop: '1px solid var(--border-color)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        fontSize: 11,
        color: 'var(--text-secondary)',
      }}
      className="status-bar-enhanced"
      data-testid="status-bar"
    >
      <Space>
        <Text data-testid="status-connection">
          {isConnected ? (
            <span>
              <CheckCircleOutlined style={{ color: 'var(--color-success)', marginRight: 4 }} />
              {t('common.mainLayout.connected')}: {selectedConnection?.name || t('common.unknown')}
            </span>
          ) : selectedConnection ? (
            <span style={{ color: 'var(--text-tertiary)' }}>
              {t('common.notConnected')}: {selectedConnection.name}
            </span>
          ) : (
            t('common.notConnected')
          )}
        </Text>
        {selectedDatabase && (
          <Text>
            {isElasticsearchType(selectedConnection?.db_type) ||
            isMeilisearchType(selectedConnection?.db_type)
              ? t('common.statusBar.index')
              : isInfluxDBType(selectedConnection?.db_type)
                ? t('common.statusBar.bucket')
                : isRedisType(selectedConnection?.db_type)
                  ? t('common.statusBar.db')
                  : t('common.database')}
            :{' '}
            {<span style={{ fontFamily: 'var(--font-family-code)' }}>{selectedDatabase}</span>}
          </Text>
        )}
        {selectedTable && (
          <Text>
            {isMongoDBType(selectedConnection?.db_type)
              ? t('common.statusBar.collection')
              : t('common.table')}
            :{' '}
            {<span style={{ fontFamily: 'var(--font-family-code)' }}>{selectedTable}</span>}
          </Text>
        )}
        {isQuerying && (
          <Tag
            color="processing"
            style={{ margin: 0, fontSize: 11, height: 18, lineHeight: '16px' }}
          >
            {t('common.querying')}
          </Tag>
        )}
        {isConnected && dbTypeLabel && (
          <Tag
            style={{
              margin: 0,
              fontSize: 11,
              height: 18,
              lineHeight: '16px',
              padding: '0 6px',
              display: 'inline-flex',
              alignItems: 'center',
              background: 'var(--color-primary-alpha-15)',
              color: 'var(--color-primary)',
              border: '1px solid var(--color-primary-alpha-30)',
            }}
          >
            {dbTypeLabel}
          </Tag>
        )}
        {envMeta && (
          <Tag
            style={{
              margin: 0,
              fontSize: 11,
              height: 18,
              lineHeight: '16px',
              padding: '0 6px',
              display: 'inline-flex',
              alignItems: 'center',
              background: envMeta.bg,
              color: envMeta.color,
              border: `1px solid ${envMeta.bg}`,
            }}
            data-testid="status-environment"
          >
            {t(envMeta.labelKey)}
          </Tag>
        )}
        {selectedConnection?.read_only && (
          <Tag
            icon={<LockOutlined />}
            style={{
              margin: 0,
              fontSize: 11,
              height: 18,
              lineHeight: '16px',
              padding: '0 6px',
            }}
            data-testid="status-read-only"
          >
            {t('common.connectionEnv.readOnly')}
          </Tag>
        )}
        {isConnected && serverInfo?.version && (
          <Text style={{ fontSize: 11 }} title={serverInfo.version}>
            {serverInfo.version.split('\n')[0].substring(0, 30)}
            {serverInfo.version.length > 30 ? '...' : ''}
          </Text>
        )}
        {transactionActive && (
          <Tag
            color="orange"
            style={{
              margin: 0,
              fontSize: 11,
              height: 18,
              lineHeight: '16px',
              fontVariantNumeric: 'tabular-nums',
            }}
            data-testid="status-transaction"
          >
            {t('common.inTransaction')} {txDuration > 0 ? `${txDuration}s` : ''}
          </Tag>
        )}
        {resultRows !== undefined && resultRows > 0 && (
          <Text style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
            {t('common.rows')}: {resultRows.toLocaleString()}
          </Text>
        )}
        {executionTime !== undefined && executionTime > 0 && (
          <Text style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
            {t('common.executionTime')}:
            {executionTime < 1000 ? `${executionTime}ms` : `${(executionTime / 1000).toFixed(2)}s`}
          </Text>
        )}
      </Space>
      <Space separator={<Divider orientation="vertical" style={{ margin: '0 8px' }} />}>
        {isConnected && serverInfo?.character_set && (
          <Text style={{ fontSize: 11, fontFamily: 'var(--font-family-code)' }}>
            {serverInfo.character_set}
          </Text>
        )}
        {!isConnected && <Text style={{ fontSize: 11 }}>UTF-8</Text>}
        {(() => {
          const isBusy =
            quickUpdateStatus === 'downloading' ||
            quickUpdateStatus === 'verifying' ||
            quickUpdateStatus === 'installing';
          const handleUpdateClick = onQuickUpdate ?? onOpenUpdateDialog;
          const targetVersion =
            pendingUpdate?.version || availableUpdate?.latest_version || '';
          const formattedTarget = targetVersion
            ? targetVersion.startsWith('v') || targetVersion.startsWith('V')
              ? targetVersion
              : `v${targetVersion}`
            : '';

          const updateButton = isBusy ? (
            <Tooltip title={t('common.updateDialog.statusBarUpdatingTip')}>
              <button
                type="button"
                onClick={onOpenUpdateDialog}
                disabled={quickUpdateStatus === 'installing'}
                data-testid="status-update-badge"
                aria-label={t('common.updateDialog.statusBarUpdatingTip')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 18,
                  padding: '0 6px',
                  borderRadius: 4,
                  border: '1px solid var(--color-primary-alpha-30)',
                  background: 'var(--color-primary-alpha-15)',
                  color: 'var(--color-primary)',
                  fontSize: 11,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  cursor: quickUpdateStatus === 'installing' ? 'wait' : 'pointer',
                }}
              >
                <LoadingOutlined spin style={{ fontSize: 11 }} />
                <span>
                  {quickUpdateStatus === 'installing'
                    ? t('common.updateDialog.statusBarInstalling')
                    : quickUpdateStatus === 'verifying'
                      ? t('common.updateDialog.statusBarVerifying')
                      : t('common.updateDialog.statusBarDownloading', {
                          percent: Math.round(downloadProgress?.percent ?? 0),
                        })}
                </span>
              </button>
            </Tooltip>
          ) : pendingUpdate?.version ? (
            <Tooltip title={t('common.updateDialog.statusBarPendingTip')}>
              <button
                type="button"
                onClick={handleUpdateClick}
                data-testid="status-update-badge"
                aria-label={t('common.updateDialog.statusBarPendingBadge', {
                  version: formattedTarget,
                })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 18,
                  padding: '0 6px',
                  borderRadius: 4,
                  border: '1px solid var(--color-success-alpha-30, rgba(5,150,105,0.35))',
                  background: 'var(--color-success-alpha-15, rgba(5,150,105,0.15))',
                  color: 'var(--color-success)',
                  fontSize: 11,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  cursor: 'pointer',
                }}
              >
                <ReloadOutlined style={{ fontSize: 11 }} />
                <span>
                  {t('common.updateDialog.statusBarPendingBadge', {
                    version: formattedTarget,
                  })}
                </span>
              </button>
            </Tooltip>
          ) : availableUpdate?.has_update ? (
            <Tooltip title={t('common.updateDialog.statusBarClickToUpdateTip', { version: formattedTarget })}>
              <button
                type="button"
                onClick={handleUpdateClick}
                data-testid="status-update-badge"
                aria-label={t('common.updateDialog.statusBarBadge', {
                  version: formattedTarget,
                })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 18,
                  padding: '0 6px',
                  borderRadius: 4,
                  border: '1px solid var(--color-primary-alpha-30)',
                  background: 'var(--color-primary-alpha-15)',
                  color: 'var(--color-primary)',
                  fontSize: 11,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  cursor: 'pointer',
                }}
              >
                <DownloadOutlined style={{ fontSize: 11 }} />
                <span>
                  {t('common.updateDialog.statusBarBadge', {
                    version: formattedTarget,
                  })}
                </span>
              </button>
            </Tooltip>
          ) : null;

          return (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {updateButton}
              <Tooltip title={t('common.updateDialog.statusBarVersionTip')}>
                <button
                  type="button"
                  onClick={onOpenUpdateDialog}
                  data-testid="status-app-version"
                  aria-label={t('common.updateDialog.statusBarVersionTip')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '0 2px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                    cursor: onOpenUpdateDialog ? 'pointer' : 'default',
                  }}
                >
                  {appVersion
                    ? appVersion.startsWith('v')
                      ? appVersion
                      : `v${appVersion}`
                    : 'v0.1.0'}
                </button>
              </Tooltip>
            </span>
          );
        })()}
      </Space>
    </Footer>
  );
}

export default StatusBar;
