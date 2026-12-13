import { useState, useCallback, useEffect, useRef } from 'react';
import { Modal, Button, Tag, Spin, Typography, Space, Divider, Progress } from 'antd';
import {
  CheckCircleOutlined,
  DownloadOutlined,
  LinkOutlined,
  LoadingOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  api,
  EventsOn,
  type DownloadUpdateResult,
  type InstallUpdateResult,
  type PendingUpdateInfo,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../api';
import { MarkdownRenderer } from './AIChatPanel/MarkdownRenderer';
import { getErrorMessage } from '../utils/getErrorMessage';
import { compareSemver } from '../utils/versionCompare';
import type { QuickUpdateStatus } from '../hooks/useAppUpdater';

const { Text } = Typography;

export interface UpdateDialogProps {
  open: boolean;
  onClose: () => void;
  /** 状态栏已有可用更新时直接复用，避免再等一轮网络请求 */
  initialInfo?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  /** 从状态栏一键触发的进行中下载/安装状态（打开弹窗查看进度时直接同步） */
  externalStatus?: QuickUpdateStatus;
  externalProgress?: UpdateDownloadProgress | null;
  onUpdateChecked?: (info: UpdateInfo) => void;
  onSkipVersion?: (version: string) => void;
}

type UpdateStage =
  | 'checking'
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'installed';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatVersion(v: string): string {
  const s = (v || '').trim();
  if (!s) return '-';
  return s.startsWith('v') || s.startsWith('V') ? s : `v${s}`;
}

interface UpdateDialogBodyProps {
  initialInfo?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  externalStatus?: QuickUpdateStatus;
  externalProgress?: UpdateDownloadProgress | null;
  onClose: () => void;
  onUpdateChecked?: (info: UpdateInfo) => void;
  onSkipVersion?: (version: string) => void;
}

function UpdateDialogBody({
  initialInfo,
  pendingUpdate,
  externalStatus = 'idle',
  externalProgress = null,
  onClose,
  onUpdateChecked,
  onSkipVersion,
}: UpdateDialogBodyProps) {
  const { t } = useTranslation();
  const hasInitial = Boolean(initialInfo?.has_update);

  const [stage, setStage] = useState<UpdateStage>(() => {
    if (externalStatus !== 'idle') return externalStatus;
    return hasInitial ? 'idle' : 'checking';
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(hasInitial ? initialInfo! : null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(externalProgress);
  const [downloadResult, setDownloadResult] = useState<DownloadUpdateResult | null>(null);
  const [installResult, setInstallResult] = useState<InstallUpdateResult | null>(null);

  const stageRef = useRef<UpdateStage>(stage);
  // 区分由弹窗内主动发起的下载与状态栏一键更新发起的下载：关闭弹窗时只取消弹窗自己发起的下载
  const startedByDialogRef = useRef(false);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  const runCheck = useCallback(async () => {
    setStage('checking');
    setError('');
    setProgress(null);
    setDownloadResult(null);
    setInstallResult(null);
    try {
      const result = await api.checkForUpdate();
      setUpdateInfo(result);
      setStage('idle');
      onUpdateChecked?.(result);
    } catch (err) {
      setError(getErrorMessage(err) || t('common.updateDialog.checkFailed'));
      setStage('idle');
    }
  }, [onUpdateChecked, t]);

  // 未带已有新版本时，挂载后主动发起一次检查
  useEffect(() => {
    if (hasInitial) return;
    let active = true;
    api
      .checkForUpdate()
      .then((result) => {
        if (!active) return;
        setUpdateInfo(result);
        setStage('idle');
        onUpdateChecked?.(result);
      })
      .catch((err) => {
        if (!active) return;
        setError(getErrorMessage(err) || t('common.updateDialog.checkFailed'));
        setStage('idle');
      });
    return () => {
      active = false;
    };
  }, [hasInitial, onUpdateChecked, t]);

  // 订阅后端下载进度事件
  useEffect(() => {
    const off = EventsOn('update-download-progress', (payload) => {
      const data = payload as UpdateDownloadProgress | undefined;
      if (!data || !data.phase) return;
      setProgress(data);
      if (data.phase === 'downloading') {
        setStage('downloading');
      } else if (data.phase === 'verifying') {
        setStage('verifying');
      }
    });
    return () => {
      off();
    };
  }, []);

  // 卸载（关闭弹窗）时仅取消弹窗内自己发起的下载，避免误杀从状态栏一键更新发起的下载
  useEffect(() => {
    return () => {
      if (
        startedByDialogRef.current &&
        (stageRef.current === 'downloading' || stageRef.current === 'verifying')
      ) {
        void api.cancelUpdateDownload();
      }
    };
  }, []);

  const handleOpenBrowser = useCallback(() => {
    if (updateInfo?.download_url) {
      void api.openExternalURL(updateInfo.download_url);
    }
  }, [updateInfo]);

  const handleStartDownload = useCallback(async () => {
    if (!updateInfo) return;
    if (!updateInfo.asset_url) {
      handleOpenBrowser();
      return;
    }
    setError('');
    setInstallResult(null);
    startedByDialogRef.current = true;
    setProgress({
      phase: 'downloading',
      downloaded: 0,
      total: updateInfo.asset_size || 0,
      percent: 0,
      speed_bytes: 0,
    });
    setStage('downloading');
    try {
      const result = await api.downloadUpdate(
        updateInfo.asset_url,
        updateInfo.asset_name || '',
        updateInfo.checksum_url || ''
      );
      setDownloadResult(result);
      // 用户主动点击下载：校验通过后直接触发安装更新，无需再次点击
      setStage('installing');
      try {
        const installed = await api.installUpdate(result.file_path);
        setInstallResult(installed);
        setStage('installed');
      } catch (installErr) {
        setError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(installErr)}`);
        setStage('ready');
      }
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.toLowerCase().includes('canceled') || msg.toLowerCase().includes('cancelled')) {
        setError('');
        setProgress(null);
        setStage('idle');
        return;
      }
      setError(`${t('common.updateDialog.downloadFailed')}: ${msg}`);
      setStage('idle');
    }
  }, [handleOpenBrowser, t, updateInfo]);

  const handleCancelDownload = useCallback(() => {
    void api.cancelUpdateDownload();
  }, []);

  const handleInstall = useCallback(async () => {
    if (!downloadResult?.file_path) return;
    setError('');
    setStage('installing');
    try {
      const result = await api.installUpdate(downloadResult.file_path);
      setInstallResult(result);
      setStage('installed');
    } catch (err) {
      setError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(err)}`);
      setStage('ready');
    }
  }, [downloadResult, t]);

  const handleInstallPending = useCallback(async () => {
    setError('');
    setStage('installing');
    try {
      const result = await api.installPendingUpdate();
      setInstallResult(result);
      setStage('installed');
    } catch (err) {
      setError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(err)}`);
      setStage('idle');
    }
  }, [t]);

  const hasMatchingPending = Boolean(
    pendingUpdate?.version &&
    updateInfo?.has_update &&
    compareSemver(pendingUpdate.version, updateInfo.latest_version) >= 0
  );

  const handleSkip = useCallback(() => {
    if (updateInfo?.latest_version) {
      onSkipVersion?.(updateInfo.latest_version);
    }
    onClose();
  }, [onClose, onSkipVersion, updateInfo]);

  const installButtonLabel = (() => {
    const mode = downloadResult?.install_mode || updateInfo?.install_mode;
    if (mode === 'replace_restart') return t('common.updateDialog.installAndRestart');
    if (mode === 'run_installer') return t('common.updateDialog.openInstaller');
    return t('common.updateDialog.revealPackage');
  })();

  const isBusy = stage === 'downloading' || stage === 'verifying' || stage === 'installing';

  const footer = (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        width: '100%',
      }}
    >
      <Space size={8}>
        {updateInfo?.download_url && (
          <Button
            size="small"
            type="link"
            icon={<LinkOutlined />}
            onClick={handleOpenBrowser}
            style={{ padding: 0 }}
          >
            {t('common.updateDialog.openInBrowser')}
          </Button>
        )}
        {updateInfo?.has_update && stage === 'idle' && (
          <Button size="small" type="text" onClick={handleSkip}>
            {t('common.updateDialog.skipVersion')}
          </Button>
        )}
      </Space>

      <Space size={8}>
        {stage === 'idle' && !isBusy && (
          <Button icon={<ReloadOutlined />} onClick={() => void runCheck()}>
            {t('common.updateDialog.recheck')}
          </Button>
        )}
        {stage === 'downloading' || stage === 'verifying' ? (
          <Button onClick={handleCancelDownload}>{t('common.updateDialog.cancelDownload')}</Button>
        ) : (
          <Button onClick={onClose} disabled={stage === 'installing'}>
            {t('common.close')}
          </Button>
        )}
        {updateInfo?.has_update && stage === 'idle' && hasMatchingPending ? (
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            onClick={() => void handleInstallPending()}
          >
            {t('common.updateDialog.restartToUpdate')}
          </Button>
        ) : (
          updateInfo?.has_update &&
          stage === 'idle' && (
            <Button
              type="primary"
              icon={updateInfo.asset_url ? <DownloadOutlined /> : <LinkOutlined />}
              onClick={() => void handleStartDownload()}
            >
              {updateInfo.can_auto_install
                ? t('common.updateDialog.downloadAndUpdate')
                : t('common.updateDialog.download')}
            </Button>
          )
        )}
        {stage === 'ready' && downloadResult && (
          <Button type="primary" onClick={() => void handleInstall()}>
            {installButtonLabel}
          </Button>
        )}
      </Space>
    </div>
  );

  return (
    <Modal
      title={t('common.updateDialog.title')}
      open
      onCancel={stage === 'installing' ? undefined : onClose}
      closable={stage !== 'installing'}
      mask={{ closable: stage !== 'installing' }}
      width={560}
      destroyOnHidden
      transitionName=""
      maskTransitionName=""
      footer={footer}
    >
      {stage === 'checking' ? (
        <div style={{ textAlign: 'center', padding: '40px 0' }}>
          <Spin indicator={<LoadingOutlined style={{ fontSize: 24 }} spin />} />
          <p style={{ marginTop: 12, color: 'var(--text-secondary)', fontSize: 13 }}>
            {t('common.updateDialog.checking')}
          </p>
        </div>
      ) : !updateInfo && error ? (
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <Text type="danger">{error}</Text>
          <div style={{ marginTop: 16 }}>
            <Button onClick={() => void runCheck()}>{t('common.updateDialog.retry')}</Button>
          </div>
        </div>
      ) : updateInfo ? (
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              marginBottom: 14,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <Text strong style={{ fontSize: 13 }}>
                {t('common.updateDialog.currentVersion')}:
              </Text>{' '}
              <Tag>{formatVersion(updateInfo.current_version)}</Tag>
            </div>
            <span style={{ fontSize: 14, color: 'var(--text-tertiary)' }}>→</span>
            <div>
              <Text strong style={{ fontSize: 13 }}>
                {t('common.updateDialog.latestVersion')}:
              </Text>{' '}
              <Tag color={updateInfo.has_update ? 'green' : 'default'}>
                {formatVersion(updateInfo.latest_version)}
              </Tag>
            </div>
            {updateInfo.published_at && (
              <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>
                {t('common.updateDialog.publishedAt')}:{' '}
                {new Date(updateInfo.published_at).toLocaleDateString()}
              </Text>
            )}
          </div>

          {error && (
            <div
              style={{
                padding: '8px 12px',
                background: 'var(--color-error-alpha-15, rgba(239, 68, 68, 0.12))',
                border: '1px solid var(--color-error)',
                borderRadius: 8,
                marginBottom: 12,
              }}
            >
              <Text type="danger" style={{ fontSize: 12 }}>
                {error}
              </Text>
            </div>
          )}

          {updateInfo.has_update ? (
            <div>
              {stage === 'downloading' || stage === 'verifying' ? (
                <div
                  style={{
                    padding: '12px 14px',
                    background: 'var(--background-toolbar)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 8,
                    marginBottom: 14,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginBottom: 6,
                      fontSize: 12,
                    }}
                  >
                    <Text strong style={{ fontSize: 12 }}>
                      {stage === 'verifying'
                        ? t('common.updateDialog.verifying')
                        : t('common.updateDialog.downloading')}
                    </Text>
                    {stage === 'downloading' && progress && (
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
                      >
                        {formatBytes(progress.downloaded)}
                        {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}
                        {progress.speed_bytes > 0
                          ? ` · ${formatBytes(progress.speed_bytes)}/s`
                          : ''}
                      </Text>
                    )}
                  </div>
                  <Progress
                    percent={stage === 'verifying' ? 100 : Math.round(progress?.percent ?? 0)}
                    status="active"
                    size="small"
                  />
                </div>
              ) : stage === 'ready' && downloadResult ? (
                <div
                  style={{
                    padding: '10px 14px',
                    background: 'var(--color-success-alpha-15)',
                    borderRadius: 8,
                    marginBottom: 14,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <Space size={8}>
                    <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                    <Text strong style={{ fontSize: 13 }}>
                      {t('common.updateDialog.readyToInstall')}
                    </Text>
                  </Space>
                  {downloadResult.verified && (
                    <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                      {t('common.updateDialog.verifiedBadge')}
                    </Tag>
                  )}
                </div>
              ) : stage === 'installing' || stage === 'installed' ? (
                <div
                  style={{
                    padding: '12px 14px',
                    background: 'var(--color-primary-alpha-15)',
                    borderRadius: 8,
                    marginBottom: 14,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={10}>
                    {stage === 'installing' || installResult?.action === 'restarting' ? (
                      <LoadingOutlined style={{ color: 'var(--color-primary)' }} spin />
                    ) : (
                      <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                    )}
                    <Text style={{ fontSize: 13 }}>
                      {installResult?.message || t('common.updateDialog.restartingNotice')}
                    </Text>
                  </Space>
                  {downloadResult?.verified && (
                    <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                      {t('common.updateDialog.verifiedBadge')}
                    </Tag>
                  )}
                </div>
              ) : hasMatchingPending && pendingUpdate ? (
                <div
                  style={{
                    padding: '10px 14px',
                    background: 'var(--color-primary-alpha-15)',
                    borderRadius: 8,
                    marginBottom: 14,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={8}>
                    <CheckCircleOutlined style={{ color: 'var(--color-primary)' }} />
                    <Text style={{ fontSize: 13 }}>
                      {t('common.updateDialog.pendingNextLaunchNotice', {
                        version: formatVersion(pendingUpdate.version),
                      })}
                    </Text>
                  </Space>
                  {pendingUpdate.verified && (
                    <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                      {t('common.updateDialog.verifiedBadge')}
                    </Tag>
                  )}
                </div>
              ) : (
                <div
                  style={{
                    padding: '8px 12px',
                    background: 'var(--color-success-alpha-15)',
                    borderRadius: 8,
                    marginBottom: 14,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={8}>
                    <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                    <Text style={{ fontSize: 13 }}>
                      {t('common.updateDialog.newVersionAvailable')}
                    </Text>
                  </Space>
                  {updateInfo.asset_name && (
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, fontFamily: 'var(--font-family-code)' }}
                    >
                      {updateInfo.asset_name}
                      {updateInfo.asset_size ? ` · ${formatBytes(updateInfo.asset_size)}` : ''}
                    </Text>
                  )}
                </div>
              )}

              {updateInfo.release_notes && (
                <>
                  <Divider style={{ margin: '10px 0' }} />
                  <Text strong style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>
                    {t('common.updateDialog.releaseNotes')}
                  </Text>
                  <div
                    style={{
                      maxHeight: 240,
                      overflow: 'auto',
                      padding: '10px 12px',
                      background: 'var(--background-toolbar)',
                      border: '1px solid var(--border-color)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  >
                    <MarkdownRenderer content={updateInfo.release_notes} />
                  </div>
                </>
              )}
            </div>
          ) : (
            <div
              style={{
                textAlign: 'center',
                padding: '20px',
                background: 'var(--background-toolbar)',
                borderRadius: 8,
              }}
            >
              <CheckCircleOutlined
                style={{ fontSize: 28, color: 'var(--color-success)', marginBottom: 8 }}
              />
              <div>
                <Text style={{ fontSize: 13 }}>{t('common.updateDialog.alreadyLatest')}</Text>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

export function UpdateDialog({
  open,
  onClose,
  initialInfo,
  pendingUpdate,
  externalStatus,
  externalProgress,
  onUpdateChecked,
  onSkipVersion,
}: UpdateDialogProps) {
  if (!open) return null;
  return (
    <UpdateDialogBody
      initialInfo={initialInfo}
      pendingUpdate={pendingUpdate}
      externalStatus={externalStatus}
      externalProgress={externalProgress}
      onClose={onClose}
      onUpdateChecked={onUpdateChecked}
      onSkipVersion={onSkipVersion}
    />
  );
}
