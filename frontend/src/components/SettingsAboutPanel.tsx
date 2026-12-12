import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Button, Progress, Skeleton, Space, Switch, Tag, Typography } from 'antd';
import {
  ArrowUpOutlined,
  CheckCircleOutlined,
  DownloadOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  LinkOutlined,
  LoadingOutlined,
  ReloadOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  api,
  EventsOn,
  type DownloadUpdateResult,
  type InstallUpdateResult,
  type PendingUpdateInfo,
  type ReleaseNoteItem,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../api';
import { useSettingsStore } from '../stores/settingsStore';
import { MarkdownRenderer } from './AIChatPanel/MarkdownRenderer';
import { getErrorMessage } from '../utils/getErrorMessage';
import {
  compareSemver,
  hasMeaningfulReleaseBody,
  selectVisibleReleases,
} from '../utils/versionCompare';
import appIconUrl from '../assets/appicon.png';

const { Text } = Typography;

const GITHUB_REPO_URL = 'https://github.com/iTophua/i-dblink';
const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;
const INITIAL_HISTORY_LIMIT = 10;
const MAX_HISTORY_LIMIT = 50;

type UpdateStage =
  | 'idle'
  | 'checking'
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
  if (!s) return 'v0.1.0';
  return s.startsWith('v') || s.startsWith('V') ? s : `v${s}`;
}

export interface SettingsAboutPanelProps {
  /** 面板是否处于可见状态（Modal 打开且切到关于 tab），避免 forceRender 时启动即发请求 */
  active: boolean;
  appVersion?: string;
  availableUpdate?: UpdateInfo | null;
  lastCheckedInfo?: UpdateInfo | null;
  pendingUpdate?: PendingUpdateInfo | null;
  onUpdateChecked?: (info: UpdateInfo) => void;
}

export function SettingsAboutPanel({
  active,
  appVersion,
  availableUpdate,
  lastCheckedInfo,
  pendingUpdate,
  onUpdateChecked,
}: SettingsAboutPanelProps) {
  const { t } = useTranslation();
  const autoCheckUpdates = useSettingsStore((s) => s.settings.autoCheckUpdates ?? true);
  const autoDownloadUpdates = useSettingsStore((s) => s.settings.autoDownloadUpdates ?? true);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const [resolvedVersion, setResolvedVersion] = useState(appVersion || '');
  const [stage, setStage] = useState<UpdateStage>('idle');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(
    lastCheckedInfo ?? availableUpdate ?? null
  );
  const [updateError, setUpdateError] = useState('');
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [downloadResult, setDownloadResult] = useState<DownloadUpdateResult | null>(null);
  const [installResult, setInstallResult] = useState<InstallUpdateResult | null>(null);

  const [releases, setReleases] = useState<ReleaseNoteItem[]>([]);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [releasesError, setReleasesError] = useState('');
  const [expandedTags, setExpandedTags] = useState<Record<string, boolean>>({});
  const [showAllReleases, setShowAllReleases] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(INITIAL_HISTORY_LIMIT);
  const historyLoadedRef = useRef(false);
  const autoCheckFiredRef = useRef(false);

  const stageRef = useRef<UpdateStage>(stage);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  // 无外部传入版本号时补拉一次真实版本
  useEffect(() => {
    if (!active || appVersion) return;
    let alive = true;
    api
      .getAppVersion()
      .then((ver) => {
        if (alive && ver) setResolvedVersion(ver);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, appVersion]);

  const displayedUpdate = updateInfo ?? lastCheckedInfo ?? availableUpdate ?? null;
  const effectiveVersion =
    appVersion || resolvedVersion || displayedUpdate?.current_version || '0.1.0';

  const matchingPending = useMemo(() => {
    if (!pendingUpdate?.version) return null;
    if (compareSemver(pendingUpdate.version, effectiveVersion) <= 0) return null;
    if (
      displayedUpdate?.has_update &&
      compareSemver(pendingUpdate.version, displayedUpdate.latest_version) < 0
    ) {
      return null;
    }
    return pendingUpdate;
  }, [pendingUpdate, effectiveVersion, displayedUpdate]);

  // 首次打开关于页且尚未有检查结果时，自动检查一次以立即展示「已是最新 / 需要更新」状态标识
  useEffect(() => {
    if (!active || displayedUpdate || autoCheckFiredRef.current) return;
    let alive = true;
    api
      .checkForUpdate()
      .then((info) => {
        if (!alive || !info) return;
        autoCheckFiredRef.current = true;
        setUpdateInfo(info);
        onUpdateChecked?.(info);
      })
      .catch(() => {
        if (alive) {
          autoCheckFiredRef.current = true;
        }
      });
    return () => {
      alive = false;
    };
  }, [active, displayedUpdate, onUpdateChecked]);

  // 订阅后端前台下载进度事件
  useEffect(() => {
    if (!active) return;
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
  }, [active]);

  // 离开或卸载时如正在前台下载则取消
  useEffect(() => {
    return () => {
      if (stageRef.current === 'downloading' || stageRef.current === 'verifying') {
        void api.cancelUpdateDownload();
      }
    };
  }, []);

  const loadReleaseHistory = useCallback(
    async (limit = historyLimit, resetExpand = false) => {
      setReleasesLoading(true);
      setReleasesError('');
      try {
        const list = await api.getReleaseHistory(limit);
        setReleases(list);
        setHistoryLimit(limit);
        if (list.length > 0) {
          const { defaultExpandedTags } = selectVisibleReleases(list, effectiveVersion, false);
          setExpandedTags((prev) => {
            const hasActiveMatch = list.some((item) => Boolean(prev[item.tag_name]));
            return resetExpand || !hasActiveMatch ? defaultExpandedTags : prev;
          });
        }
      } catch (err) {
        setReleasesError(getErrorMessage(err) || t('common.aboutSettings.loadChangelogFailed'));
      } finally {
        setReleasesLoading(false);
      }
    },
    [effectiveVersion, historyLimit, t]
  );

  useEffect(() => {
    if (!active || historyLoadedRef.current) return;
    historyLoadedRef.current = true;
    void loadReleaseHistory(INITIAL_HISTORY_LIMIT, true);
  }, [active, loadReleaseHistory]);

  const { visible: visibleReleases, hiddenCount } = useMemo(
    () => selectVisibleReleases(releases, effectiveVersion, showAllReleases),
    [releases, effectiveVersion, showAllReleases]
  );

  const canLoadMoreRemote =
    showAllReleases && releases.length >= historyLimit && historyLimit < MAX_HISTORY_LIMIT;

  const handleShowMoreReleases = useCallback(() => {
    if (hiddenCount > 0) {
      setShowAllReleases(true);
      return;
    }
    if (historyLimit < MAX_HISTORY_LIMIT) {
      const nextLimit = Math.min(MAX_HISTORY_LIMIT, historyLimit + 15);
      setShowAllReleases(true);
      void loadReleaseHistory(nextLimit, false);
    }
  }, [hiddenCount, historyLimit, loadReleaseHistory]);

  const handleCheckUpdate = useCallback(async () => {
    setStage('checking');
    setUpdateError('');
    setProgress(null);
    setDownloadResult(null);
    setInstallResult(null);
    try {
      const info = await api.checkForUpdate();
      setUpdateInfo(info);
      setStage('idle');
      onUpdateChecked?.(info);
    } catch (err) {
      setUpdateError(getErrorMessage(err) || t('common.updateDialog.checkFailed'));
      setStage('idle');
    }
  }, [onUpdateChecked, t]);

  const handleStartDownload = useCallback(async () => {
    const target = displayedUpdate;
    if (!target) return;
    if (!target.asset_url) {
      if (target.download_url) {
        void api.openExternalURL(target.download_url);
      }
      return;
    }
    setUpdateError('');
    setInstallResult(null);
    setProgress({
      phase: 'downloading',
      downloaded: 0,
      total: target.asset_size || 0,
      percent: 0,
      speed_bytes: 0,
    });
    setStage('downloading');
    try {
      const res = await api.downloadUpdate(
        target.asset_url,
        target.asset_name || '',
        target.checksum_url || ''
      );
      setDownloadResult(res);
      // 用户主动点击下载：下载与校验完成后直接执行更新安装，无需再次点击
      setStage('installing');
      try {
        const installed = await api.installUpdate(res.file_path);
        setInstallResult(installed);
        setStage('installed');
      } catch (installErr) {
        setUpdateError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(installErr)}`);
        setStage('ready');
      }
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.toLowerCase().includes('canceled') || msg.toLowerCase().includes('cancelled')) {
        setUpdateError('');
        setProgress(null);
        setStage('idle');
        return;
      }
      setUpdateError(`${t('common.updateDialog.downloadFailed')}: ${msg}`);
      setStage('idle');
    }
  }, [displayedUpdate, t]);

  const handleCancelDownload = useCallback(() => {
    void api.cancelUpdateDownload();
  }, []);

  const handleInstall = useCallback(async () => {
    if (!downloadResult?.file_path) return;
    setUpdateError('');
    setStage('installing');
    try {
      const res = await api.installUpdate(downloadResult.file_path);
      setInstallResult(res);
      setStage('installed');
    } catch (err) {
      setUpdateError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(err)}`);
      setStage('ready');
    }
  }, [downloadResult, t]);

  const handleInstallPending = useCallback(async () => {
    setUpdateError('');
    setStage('installing');
    try {
      const res = await api.installPendingUpdate();
      setInstallResult(res);
      setStage('installed');
    } catch (err) {
      setUpdateError(`${t('common.updateDialog.installFailed')}: ${getErrorMessage(err)}`);
      setStage('idle');
    }
  }, [t]);

  const installButtonLabel = (() => {
    const mode = downloadResult?.install_mode || displayedUpdate?.install_mode;
    if (mode === 'replace_restart') return t('common.updateDialog.installAndRestart');
    if (mode === 'run_installer') return t('common.updateDialog.openInstaller');
    return t('common.updateDialog.revealPackage');
  })();

  const toggleReleaseExpand = (tag: string) => {
    setExpandedTags((prev) => ({ ...prev, [tag]: !prev[tag] }));
  };

  const isBusy =
    stage === 'checking' ||
    stage === 'downloading' ||
    stage === 'verifying' ||
    stage === 'installing';

  const statusBadge = (() => {
    if (stage === 'checking') {
      return (
        <Tag
          data-testid="about-update-status-badge"
          color="processing"
          icon={<LoadingOutlined spin />}
          style={{ margin: 0 }}
        >
          {t('common.aboutSettings.statusChecking')}
        </Tag>
      );
    }
    if (matchingPending) {
      return (
        <Tag
          data-testid="about-update-status-badge"
          color="blue"
          icon={<CheckCircleOutlined />}
          style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}
        >
          {t('common.aboutSettings.statusPendingUpdate', {
            version: formatVersion(matchingPending.version),
          })}
        </Tag>
      );
    }
    if (displayedUpdate?.has_update) {
      return (
        <Tag
          data-testid="about-update-status-badge"
          color="orange"
          icon={<ArrowUpOutlined />}
          style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}
        >
          {t('common.aboutSettings.statusUpdateAvailable', {
            version: formatVersion(displayedUpdate.latest_version),
          })}
        </Tag>
      );
    }
    if (displayedUpdate && !displayedUpdate.has_update) {
      return (
        <Tag
          data-testid="about-update-status-badge"
          color="green"
          icon={<CheckCircleOutlined />}
          style={{ margin: 0 }}
        >
          {t('common.aboutSettings.statusLatest')}
        </Tag>
      );
    }
    return null;
  })();

  return (
    <div
      data-testid="settings-about-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 20 }}
    >
      {/* 品牌概览与 GitHub 快捷外链 */}
      <div
        style={{
          padding: 16,
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--background-toolbar)',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 14,
        }}
      >
        <img
          src={appIconUrl}
          alt="iDBLink"
          data-testid="about-app-icon"
          style={{
            width: 48,
            height: 48,
            borderRadius: 12,
            flexShrink: 0,
            display: 'block',
            objectFit: 'cover',
          }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
              iDBLink
            </span>
            <Tag
              data-testid="about-current-version"
              style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              {formatVersion(effectiveVersion)}
            </Tag>
            {statusBadge}
            <Tag style={{ margin: 0 }}>MIT License</Tag>
          </div>
          <p
            style={{
              margin: '6px 0 12px',
              fontSize: 12,
              lineHeight: 1.55,
              color: 'var(--text-secondary)',
            }}
          >
            {t('common.aboutSettings.tagline')}
          </p>
          <Space size={8} wrap>
            <Button
              size="small"
              icon={<LinkOutlined />}
              onClick={() => void api.openExternalURL(GITHUB_REPO_URL)}
            >
              {t('common.aboutSettings.githubRepo')}
            </Button>
            <Button
              size="small"
              icon={<LinkOutlined />}
              onClick={() => void api.openExternalURL(GITHUB_RELEASES_URL)}
            >
              {t('common.aboutSettings.releasesPage')}
            </Button>
            <Button
              size="small"
              icon={<LinkOutlined />}
              onClick={() => void api.openExternalURL(GITHUB_ISSUES_URL)}
            >
              {t('common.aboutSettings.reportIssue')}
            </Button>
          </Space>
        </div>
      </div>

      {/* 版本检测与在线更新 */}
      <div>
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
            {t('common.aboutSettings.updateSection')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            {t('common.aboutSettings.updateSectionDesc')}
          </div>
        </div>

        {/* 启动自动检查开关 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            padding: '12px 0',
            borderTop: '1px solid var(--border-light, var(--border))',
            borderBottom: '1px solid var(--border-light, var(--border))',
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
              {t('common.aboutSettings.autoCheckLabel')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {t('common.aboutSettings.autoCheckDesc')}
            </div>
          </div>
          <Switch
            checked={autoCheckUpdates}
            onChange={(checked) => updateSettings({ autoCheckUpdates: checked })}
            aria-label={t('common.aboutSettings.autoCheckLabel')}
          />
        </div>

        {/* 自动后台下载开关 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            padding: '12px 0',
            borderBottom: '1px solid var(--border-light, var(--border))',
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: autoCheckUpdates ? 'var(--text-primary)' : 'var(--text-tertiary)',
              }}
            >
              {t('common.aboutSettings.autoDownloadLabel')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {t('common.aboutSettings.autoDownloadDesc')}
            </div>
          </div>
          <Switch
            checked={autoCheckUpdates && autoDownloadUpdates}
            disabled={!autoCheckUpdates}
            onChange={(checked) => updateSettings({ autoDownloadUpdates: checked })}
            aria-label={t('common.aboutSettings.autoDownloadLabel')}
          />
        </div>

        {/* 检测更新 & 实时下载/安装状态面板 */}
        <div style={{ paddingTop: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: 10,
            }}
          >
            <Space size={8} wrap>
              <Button
                type={displayedUpdate?.has_update || matchingPending ? 'default' : 'primary'}
                size="small"
                icon={<ReloadOutlined />}
                loading={stage === 'checking'}
                disabled={isBusy}
                onClick={() => void handleCheckUpdate()}
              >
                {t('common.aboutSettings.checkNow')}
              </Button>
              {matchingPending && stage === 'idle' ? (
                <Button
                  type="primary"
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => void handleInstallPending()}
                >
                  {t('common.updateDialog.restartToUpdate')}
                </Button>
              ) : (
                displayedUpdate?.has_update &&
                stage === 'idle' && (
                  <Button
                    type="primary"
                    size="small"
                    icon={displayedUpdate.asset_url ? <DownloadOutlined /> : <LinkOutlined />}
                    onClick={() => void handleStartDownload()}
                  >
                    {displayedUpdate.can_auto_install
                      ? t('common.updateDialog.downloadAndUpdate')
                      : t('common.updateDialog.download')}
                  </Button>
                )
              )}
              {(stage === 'downloading' || stage === 'verifying') && (
                <Button size="small" onClick={handleCancelDownload}>
                  {t('common.updateDialog.cancelDownload')}
                </Button>
              )}
              {stage === 'ready' && downloadResult && (
                <Button type="primary" size="small" onClick={() => void handleInstall()}>
                  {installButtonLabel}
                </Button>
              )}
            </Space>
            {displayedUpdate?.download_url && (
              <Button
                size="small"
                type="link"
                icon={<LinkOutlined />}
                onClick={() => void api.openExternalURL(displayedUpdate.download_url)}
                style={{ padding: 0 }}
              >
                {t('common.updateDialog.openInBrowser')}
              </Button>
            )}
          </div>

          {updateError && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid var(--color-error)',
                background: 'var(--color-error-alpha-15, rgba(239, 68, 68, 0.12))',
                marginBottom: 10,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <ExclamationCircleOutlined style={{ color: 'var(--color-error)' }} />
              <Text type="danger" style={{ fontSize: 12 }}>
                {updateError}
              </Text>
            </div>
          )}

          {(stage === 'downloading' || stage === 'verifying') && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--background-toolbar)',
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
                    {progress.speed_bytes > 0 ? ` · ${formatBytes(progress.speed_bytes)}/s` : ''}
                  </Text>
                )}
              </div>
              <Progress
                percent={stage === 'verifying' ? 100 : Math.round(progress?.percent ?? 0)}
                status="active"
                size="small"
              />
            </div>
          )}

          {stage === 'ready' && downloadResult && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--color-success-alpha-15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={8}>
                <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                <Text strong style={{ fontSize: 12 }}>
                  {t('common.updateDialog.readyToInstall')}
                </Text>
              </Space>
              {downloadResult.verified && (
                <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                  {t('common.updateDialog.verifiedBadge')}
                </Tag>
              )}
            </div>
          )}

          {(stage === 'installing' || stage === 'installed') && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--color-primary-alpha-15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={8}>
                {stage === 'installing' || installResult?.action === 'restarting' ? (
                  <LoadingOutlined style={{ color: 'var(--color-primary)' }} spin />
                ) : (
                  <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                )}
                <Text style={{ fontSize: 12 }}>
                  {installResult?.message || t('common.updateDialog.restartingNotice')}
                </Text>
              </Space>
              {downloadResult?.verified && (
                <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                  {t('common.updateDialog.verifiedBadge')}
                </Tag>
              )}
            </div>
          )}

          {stage === 'idle' && matchingPending && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--color-primary-alpha-15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={8}>
                <CheckCircleOutlined style={{ color: 'var(--color-primary)' }} />
                <Text style={{ fontSize: 12 }}>
                  {t('common.updateDialog.pendingNextLaunchNotice', {
                    version: formatVersion(matchingPending.version),
                  })}
                </Text>
              </Space>
              {matchingPending.verified && (
                <Tag color="success" icon={<SafetyCertificateOutlined />} style={{ margin: 0 }}>
                  {t('common.updateDialog.verifiedBadge')}
                </Tag>
              )}
            </div>
          )}

          {stage === 'idle' && !matchingPending && displayedUpdate && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: displayedUpdate.has_update
                  ? 'var(--color-success-alpha-15)'
                  : 'var(--background-toolbar)',
                border: displayedUpdate.has_update ? 'none' : '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={8}>
                <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
                {displayedUpdate.has_update ? (
                  <Text style={{ fontSize: 12 }}>
                    {t('common.updateDialog.newVersionAvailable')}:{' '}
                    <strong>{formatVersion(displayedUpdate.latest_version)}</strong>
                  </Text>
                ) : (
                  <Text style={{ fontSize: 12 }}>{t('common.updateDialog.alreadyLatest')}</Text>
                )}
              </Space>
              {displayedUpdate.has_update && displayedUpdate.asset_name && (
                <Text
                  type="secondary"
                  style={{ fontSize: 11, fontFamily: 'var(--font-family-code)' }}
                >
                  {displayedUpdate.asset_name}
                  {displayedUpdate.asset_size ? ` · ${formatBytes(displayedUpdate.asset_size)}` : ''}
                </Text>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 版本更新记录 */}
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 10,
            gap: 8,
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
              {t('common.aboutSettings.changelogSection')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {t('common.aboutSettings.changelogDesc')}
            </div>
          </div>
          <Space size={6}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={releasesLoading}
              onClick={() => void loadReleaseHistory(historyLimit, false)}
            >
              {t('common.aboutSettings.refreshChangelog')}
            </Button>
            <Button
              size="small"
              type="link"
              icon={<LinkOutlined />}
              onClick={() => void api.openExternalURL(GITHUB_RELEASES_URL)}
              style={{ padding: '0 4px' }}
            >
              {t('common.aboutSettings.viewAllReleases')}
            </Button>
          </Space>
        </div>

        {releasesLoading && releases.length === 0 ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : releasesError ? (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--background-toolbar)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Text type="danger" style={{ fontSize: 12 }}>
              {releasesError}
            </Text>
            <Button size="small" onClick={() => void loadReleaseHistory(historyLimit, false)}>
              {t('common.updateDialog.retry')}
            </Button>
          </div>
        ) : visibleReleases.length === 0 ? (
          <div
            style={{
              padding: '16px 14px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--background-toolbar)',
              textAlign: 'center',
              color: 'var(--text-secondary)',
              fontSize: 12,
            }}
          >
            {t('common.aboutSettings.noReleasesYet')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {visibleReleases.map((rel, idx) => {
              const isOpen = Boolean(expandedTags[rel.tag_name]);
              const isCurrent = compareSemver(rel.tag_name, effectiveVersion) === 0;
              const meaningfulBody = hasMeaningfulReleaseBody(rel.body);
              return (
                <div
                  key={rel.tag_name}
                  data-testid={`release-note-item-${rel.tag_name}`}
                  style={{
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--background-toolbar)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 12px',
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleReleaseExpand(rel.tag_name)}
                      aria-expanded={isOpen}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flex: 1,
                        minWidth: 0,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        padding: 0,
                        textAlign: 'left',
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11,
                          color: 'var(--text-tertiary)',
                          display: 'inline-flex',
                        }}
                      >
                        {isOpen ? <DownOutlined /> : <RightOutlined />}
                      </span>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {rel.name || rel.tag_name}
                      </span>
                      {idx === 0 && (
                        <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
                          {t('common.aboutSettings.latestBadge')}
                        </Tag>
                      )}
                      {isCurrent && (
                        <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                          {t('common.aboutSettings.currentBadge')}
                        </Tag>
                      )}
                      {rel.prerelease && (
                        <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                          {t('common.aboutSettings.prereleaseBadge')}
                        </Tag>
                      )}
                    </button>
                    <Space size={8} style={{ flexShrink: 0 }}>
                      {rel.published_at && (
                        <Text
                          type="secondary"
                          style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}
                        >
                          {new Date(rel.published_at).toLocaleDateString()}
                        </Text>
                      )}
                      {rel.html_url && (
                        <Button
                          size="small"
                          type="text"
                          icon={<LinkOutlined />}
                          aria-label={t('common.updateDialog.openInBrowser')}
                          onClick={() => void api.openExternalURL(rel.html_url)}
                        />
                      )}
                    </Space>
                  </div>
                  {isOpen && (
                    <div
                      style={{
                        padding: '8px 14px 12px',
                        borderTop: '1px solid var(--border-light, var(--border))',
                        fontSize: 12,
                      }}
                    >
                      {meaningfulBody ? (
                        <MarkdownRenderer content={rel.body} />
                      ) : (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <span>{t('common.aboutSettings.noDetailedNotes')}</span>
                          {rel.html_url && (
                            <Button
                              size="small"
                              type="link"
                              icon={<LinkOutlined />}
                              style={{ padding: 0 }}
                              onClick={() => void api.openExternalURL(rel.html_url)}
                            >
                              {t('common.aboutSettings.viewCommitsOnGithub')}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {(hiddenCount > 0 || canLoadMoreRemote) && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 12,
                  paddingTop: 4,
                }}
              >
                <Button
                  size="small"
                  loading={releasesLoading}
                  onClick={handleShowMoreReleases}
                  data-testid="changelog-show-more-btn"
                >
                  {hiddenCount > 0
                    ? t('common.aboutSettings.showMoreChangelog', { count: hiddenCount })
                    : t('common.aboutSettings.loadMoreChangelog')}
                </Button>
                <Button
                  size="small"
                  type="link"
                  icon={<LinkOutlined />}
                  onClick={() => void api.openExternalURL(GITHUB_RELEASES_URL)}
                >
                  {t('common.aboutSettings.viewAllReleases')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
