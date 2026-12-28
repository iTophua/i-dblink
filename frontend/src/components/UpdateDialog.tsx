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
  type DownloadUpdateResult,
  type InstallUpdateResult,
  type PendingUpdateInfo,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../api';
import { MarkdownRenderer } from './AIChatPanel/MarkdownRenderer';
import { getErrorMessage } from '../utils/getErrorMessage';
import { compareSemver } from '../utils/versionCompare';
import type {
  QuickUpdateOutcome,
  QuickUpdateStatus,
  StartUpdateDownloadInput,
  UpdateFailure,
} from '../hooks/useAppUpdater';

const { Text } = Typography;

export interface UpdateDialogProps {
  open: boolean;
  onClose: () => void;
  /** 状态栏已有可用更新时直接复用，避免再等一轮网络请求 */
  initialInfo?: UpdateInfo | null;
  /** 最近一次检查结果（含被跳过版本）；缺少初始版本信息时直接展示 */
  lastCheckedInfo?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  /** 下载 / 安装流程状态（由 useAppUpdater 统一维护，关闭弹窗不会丢失进度） */
  externalStatus?: QuickUpdateStatus;
  externalProgress?: UpdateDownloadProgress | null;
  externalDownloadResult?: DownloadUpdateResult | null;
  externalInstallResult?: InstallUpdateResult | null;
  externalFailure?: UpdateFailure | null;
  onStartDownload?: (input: StartUpdateDownloadInput) => Promise<QuickUpdateOutcome>;
  onCancelDownload?: () => void;
  onRetryInstall?: () => Promise<QuickUpdateOutcome>;
  onInstallPending?: () => Promise<QuickUpdateOutcome>;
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
  lastCheckedInfo?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  externalStatus?: QuickUpdateStatus;
  externalProgress?: UpdateDownloadProgress | null;
  externalDownloadResult?: DownloadUpdateResult | null;
  externalInstallResult?: InstallUpdateResult | null;
  externalFailure?: UpdateFailure | null;
  onStartDownload?: (input: StartUpdateDownloadInput) => Promise<QuickUpdateOutcome>;
  onCancelDownload?: () => void;
  onRetryInstall?: () => Promise<QuickUpdateOutcome>;
  onInstallPending?: () => Promise<QuickUpdateOutcome>;
  onClose: () => void;
  onUpdateChecked?: (info: UpdateInfo) => void;
  onSkipVersion?: (version: string) => void;
}

function UpdateDialogBody({
  initialInfo,
  lastCheckedInfo,
  pendingUpdate,
  externalStatus = 'idle',
  externalProgress = null,
  externalDownloadResult = null,
  externalInstallResult = null,
  externalFailure = null,
  onStartDownload,
  onCancelDownload,
  onRetryInstall,
  onInstallPending,
  onClose,
  onUpdateChecked,
  onSkipVersion,
}: UpdateDialogBodyProps) {
  const { t } = useTranslation();
  const cachedInfo = initialInfo ?? lastCheckedInfo ?? null;
  const hasInitial = Boolean(cachedInfo?.has_update);
  const flowActive = externalStatus !== 'idle';

  const [checking, setChecking] = useState(() => !hasInitial && !flowActive);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(hasInitial ? cachedInfo : null);
  const [checkError, setCheckError] = useState('');
  const autoCheckedRef = useRef(false);

  const onUpdateCheckedRef = useRef(onUpdateChecked);
  const tRef = useRef(t);
  const skipCheckRef = useRef(hasInitial || flowActive);
  useEffect(() => {
    onUpdateCheckedRef.current = onUpdateChecked;
    tRef.current = t;
    skipCheckRef.current = hasInitial || flowActive;
  }, [flowActive, hasInitial, onUpdateChecked, t]);

  // 未带已有新版本时，挂载后主动发起一次检查。不挂依赖：父组件因 hook 状态变化重渲染时不会打断在途请求；
  // 请求尚未完成就被清理（如开发模式 StrictMode 的挂载→清理→重挂载）时把标记复位，下一次 effect 会重新发起
  useEffect(() => {
    if (autoCheckedRef.current || skipCheckRef.current) return;
    autoCheckedRef.current = true;
    let active = true;
    let settled = false;
    api
      .checkForUpdate()
      .then((result) => {
        settled = true;
        if (!active) return;
        setUpdateInfo(result);
        setChecking(false);
        onUpdateCheckedRef.current?.(result);
      })
      .catch((err) => {
        settled = true;
        if (!active) return;
        setCheckError(getErrorMessage(err) || tRef.current('common.updateDialog.checkFailed'));
        setChecking(false);
      });
    return () => {
      active = false;
      if (!settled) autoCheckedRef.current = false;
    };
  }, []);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setCheckError('');
    try {
      const result = await api.checkForUpdate();
      setUpdateInfo(result);
      onUpdateChecked?.(result);
    } catch (err) {
      setCheckError(getErrorMessage(err) || t('common.updateDialog.checkFailed'));
    } finally {
      setChecking(false);
    }
  }, [onUpdateChecked, t]);

  const progress = externalProgress;
  const downloadResult = externalDownloadResult;
  const installResult = externalInstallResult;

  const stage: UpdateStage = checking ? 'checking' : flowActive ? externalStatus : 'idle';
  const error = checkError
    ? checkError
    : externalFailure
      ? `${t(
          externalFailure.stage === 'install'
            ? 'common.updateDialog.installFailed'
            : 'common.updateDialog.downloadFailed'
        )}: ${externalFailure.message}`
      : '';

  const handleOpenBrowser = useCallback(() => {
    if (updateInfo?.download_url) {
      void api.openExternalURL(updateInfo.download_url);
    }
  }, [updateInfo]);

  const handleStartDownload = useCallback(() => {
    if (!updateInfo) return;
    if (!updateInfo.asset_url) {
      handleOpenBrowser();
      return;
    }
    setCheckError('');
    void onStartDownload?.({
      assetUrl: updateInfo.asset_url,
      assetName: updateInfo.asset_name || '',
      checksumUrl: updateInfo.checksum_url || '',
      assetSize: updateInfo.asset_size || 0,
    });
  }, [handleOpenBrowser, onStartDownload, updateInfo]);

  const handleCancelDownload = useCallback(() => {
    onCancelDownload?.();
  }, [onCancelDownload]);

  const handleInstall = useCallback(() => {
    void onRetryInstall?.();
  }, [onRetryInstall]);

  const handleInstallPending = useCallback(() => {
    void onInstallPending?.();
  }, [onInstallPending]);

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
          <Button type="primary" icon={<ReloadOutlined />} onClick={handleInstallPending}>
            {t('common.updateDialog.restartToUpdate')}
          </Button>
        ) : (
          updateInfo?.has_update &&
          stage === 'idle' && (
            <Button
              type="primary"
              icon={updateInfo.asset_url ? <DownloadOutlined /> : <LinkOutlined />}
              onClick={handleStartDownload}
            >
              {updateInfo.can_auto_install
                ? t('common.updateDialog.downloadAndUpdate')
                : t('common.updateDialog.download')}
            </Button>
          )
        )}
        {stage === 'ready' && downloadResult && (
          <Button type="primary" onClick={handleInstall}>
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
  lastCheckedInfo,
  pendingUpdate,
  externalStatus,
  externalProgress,
  externalDownloadResult,
  externalInstallResult,
  externalFailure,
  onStartDownload,
  onCancelDownload,
  onRetryInstall,
  onInstallPending,
  onUpdateChecked,
  onSkipVersion,
}: UpdateDialogProps) {
  if (!open) return null;
  return (
    <UpdateDialogBody
      initialInfo={initialInfo}
      lastCheckedInfo={lastCheckedInfo}
      pendingUpdate={pendingUpdate}
      externalStatus={externalStatus}
      externalProgress={externalProgress}
      externalDownloadResult={externalDownloadResult}
      externalInstallResult={externalInstallResult}
      externalFailure={externalFailure}
      onStartDownload={onStartDownload}
      onCancelDownload={onCancelDownload}
      onRetryInstall={onRetryInstall}
      onInstallPending={onInstallPending}
      onClose={onClose}
      onUpdateChecked={onUpdateChecked}
      onSkipVersion={onSkipVersion}
    />
  );
}
