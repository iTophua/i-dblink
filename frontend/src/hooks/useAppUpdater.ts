import { useState, useEffect, useCallback, useRef } from 'react';
import {
  api,
  EventsOn,
  type DownloadUpdateResult,
  type InstallUpdateResult,
  type PendingUpdateInfo,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../api';
import { useSettingsStore } from '../stores/settingsStore';
import { compareSemver } from '../utils/versionCompare';
import { getErrorMessage } from '../utils/getErrorMessage';

const IGNORED_VERSION_KEY = 'idblink-update-ignored-version';
const LAST_CHECK_KEY = 'idblink-update-last-check';
const LAST_INFO_KEY = 'idblink-update-last-info';
const AUTO_CHECK_DELAY_MS = 4000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 小时内不重复静默检查

function readStorage(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // 忽略受限存储环境
  }
}

function readCachedUpdateInfo(): UpdateInfo | null {
  try {
    const raw = localStorage.getItem(LAST_INFO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UpdateInfo;
    if (parsed && typeof parsed.latest_version === 'string') {
      return parsed;
    }
  } catch {
    // 忽略损坏缓存
  }
  return null;
}

function writeCachedUpdateInfo(info: UpdateInfo | null): void {
  if (!info) {
    writeStorage(LAST_INFO_KEY, '');
    return;
  }
  try {
    localStorage.setItem(LAST_INFO_KEY, JSON.stringify(info));
  } catch {
    // 忽略受限存储环境
  }
}

export type QuickUpdateStatus =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'installed';

/** 最近一次下载或安装失败的原因（弹窗 / 关于页按阶段加前缀展示） */
export interface UpdateFailure {
  stage: 'download' | 'install';
  message: string;
}

export interface StartUpdateDownloadInput {
  assetUrl: string;
  assetName: string;
  checksumUrl?: string;
  assetSize?: number;
}

function isCanceledMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('canceled') || lower.includes('cancelled');
}

// 服务端拿不到 Content-Length（total<=0）时用更新信息里的安装包大小兜底，百分比才不会一直是 0
function normalizeProgress(
  data: UpdateDownloadProgress,
  fallbackTotal: number
): UpdateDownloadProgress {
  let total = data.total;
  if ((!Number.isFinite(total) || total <= 0) && fallbackTotal > 0) {
    total = fallbackTotal;
  }
  let percent = data.percent;
  if (total > 0 && (!Number.isFinite(percent) || (percent <= 0 && data.downloaded > 0))) {
    percent = Math.min(100, (data.downloaded * 100) / total);
  }
  if (total === data.total && percent === data.percent) return data;
  return { ...data, total, percent };
}

export interface QuickUpdateOutcome {
  ok: boolean;
  /** 无法静默自动安装或出错时，建议打开更新弹窗展示详情/手工入口 */
  openDialog?: boolean;
  error?: string;
  canceled?: boolean;
}

export interface AppUpdaterState {
  appVersion: string;
  /** 未被跳过的可用更新（用于状态栏提示） */
  availableUpdate: UpdateInfo | null;
  /** 最近一次检查结果（含已是最新或被跳过的版本，打开关于页时直接复用） */
  lastCheckedInfo: UpdateInfo | null;
  /** 后台已下载并校验就绪、待下次启动自动应用的更新包 */
  pendingUpdate: PendingUpdateInfo | null;
  /** 状态栏一键更新的当前阶段 */
  quickUpdateStatus: QuickUpdateStatus;
  /** 下载进度（百分比 0-100 与实时详情） */
  downloadProgress: UpdateDownloadProgress | null;
  /** 最近一次下载完成的结果（校验通过、待安装） */
  downloadResult: DownloadUpdateResult | null;
  /** 最近一次安装触发的反馈（重启 / 打开安装包 / 定位安装包） */
  installResult: InstallUpdateResult | null;
  /** 最近一次下载或安装失败的原因，关闭弹窗不会丢失 */
  updateFailure: UpdateFailure | null;
  /** 状态栏点击「更新 / 重启更新」一键触发：已暂存直接重启更新，否则直接下载并在校验通过后安装 */
  triggerQuickUpdate: () => Promise<QuickUpdateOutcome>;
  /** 开始下载更新并在校验通过后自动安装；下载在后台进行，关闭弹窗不影响进度 */
  startUpdateDownload: (input: StartUpdateDownloadInput) => Promise<QuickUpdateOutcome>;
  /** 取消正在进行的前台下载 */
  cancelUpdateDownload: () => void;
  /** 安装已下载并校验通过的安装包（安装失败后重试） */
  retryInstallUpdate: () => Promise<QuickUpdateOutcome>;
  /** 安装后台已暂存（下次启动应用）的更新包 */
  installPendingUpdate: () => Promise<QuickUpdateOutcome>;
  /** 更新流程停在收尾态（安装失败待重试 / 安装完成但不需要重启）后收尾回到空闲态 */
  resetFinishedUpdate: () => void;
  skipVersion: (version: string) => void;
  recordCheckedInfo: (info: UpdateInfo) => void;
}

export function useAppUpdater(): AppUpdaterState {
  const [appVersion, setAppVersion] = useState<string>('');
  const [lastCheckedInfo, setLastCheckedInfo] = useState<UpdateInfo | null>(() =>
    readCachedUpdateInfo()
  );
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdateInfo | null>(null);
  const [ignoredVersion, setIgnoredVersion] = useState<string>(() =>
    readStorage(IGNORED_VERSION_KEY)
  );
  const [quickUpdateStatus, setQuickUpdateStatus] = useState<QuickUpdateStatus>('idle');
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress | null>(null);
  const [downloadResult, setDownloadResult] = useState<DownloadUpdateResult | null>(null);
  const [installResult, setInstallResult] = useState<InstallUpdateResult | null>(null);
  const [updateFailure, setUpdateFailure] = useState<UpdateFailure | null>(null);

  const pendingRef = useRef<PendingUpdateInfo | null>(null);
  const ignoredRef = useRef<string>(ignoredVersion);
  const statusRef = useRef<QuickUpdateStatus>('idle');
  const downloadResultRef = useRef<DownloadUpdateResult | null>(null);
  const assetSizeRef = useRef(0);
  const opSeqRef = useRef(0);

  const applyStatus = useCallback((next: QuickUpdateStatus) => {
    statusRef.current = next;
    setQuickUpdateStatus(next);
  }, []);

  useEffect(() => {
    pendingRef.current = pendingUpdate;
  }, [pendingUpdate]);

  useEffect(() => {
    ignoredRef.current = ignoredVersion;
  }, [ignoredVersion]);

  // 读取后端编译注入的真实版本号与已暂存更新，并订阅暂存完成与下载进度事件
  useEffect(() => {
    let active = true;
    api
      .getAppVersion()
      .then((ver) => {
        if (!active || !ver) return;
        setAppVersion(ver);
        // 升级到新版本后清理旧版本的本地检查缓存，避免继续提示已安装的旧版更新
        setLastCheckedInfo((prev) => {
          if (prev && prev.has_update && compareSemver(ver, prev.latest_version) >= 0) {
            writeCachedUpdateInfo(null);
            return null;
          }
          return prev;
        });
      })
      .catch(() => {
        // 浏览器独立预览等非 Wails 环境忽略
      });
    api
      .getPendingUpdate()
      .then((pending) => {
        if (active && pending) {
          setPendingUpdate(pending);
        }
      })
      .catch(() => {});

    const offStaged = EventsOn('update-staged', (payload) => {
      const data = payload as PendingUpdateInfo | undefined;
      if (active && data && data.version) {
        setPendingUpdate(data);
      }
    });

    const offProgress = EventsOn('update-download-progress', (payload) => {
      const data = payload as UpdateDownloadProgress | undefined;
      if (!active || !data || !data.phase) return;
      if (data.phase === 'downloading' || data.phase === 'verifying') {
        setDownloadProgress(normalizeProgress(data, assetSizeRef.current));
        applyStatus(data.phase);
      } else if (data.phase === 'ready') {
        setDownloadProgress(data);
      } else if (data.phase === 'cancelled' || data.phase === 'error') {
        // 取消或失败后回到空闲，别让状态栏停在「下载中 0%」；
        // 只复位仍在下载 / 校验中的状态，迟到的旧事件不能把新一次下载 / 安装冲掉
        if (statusRef.current === 'downloading' || statusRef.current === 'verifying') {
          setDownloadProgress(null);
          applyStatus('idle');
        }
      }
    });

    return () => {
      active = false;
      offStaged();
      offProgress();
    };
  }, [applyStatus]);

  // 启动后延迟静默检查一次更新（按时间间隔节流，不打扰首屏启动）
  // 检测到新版本且开启自动后台下载时，静默下载并校验落盘，留待下次启动自动更新
  const autoCheckUpdates = useSettingsStore((s) => s.settings.autoCheckUpdates ?? true);
  const autoDownloadUpdates = useSettingsStore((s) => s.settings.autoDownloadUpdates ?? true);

  useEffect(() => {
    if (!autoCheckUpdates) {
      return;
    }
    const lastCheckRaw = readStorage(LAST_CHECK_KEY);
    const lastCheck = lastCheckRaw ? Number(lastCheckRaw) : 0;
    if (Number.isFinite(lastCheck) && Date.now() - lastCheck < AUTO_CHECK_INTERVAL_MS) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .checkForUpdate()
        .then((info) => {
          if (cancelled || !info) return;
          writeStorage(LAST_CHECK_KEY, String(Date.now()));
          writeCachedUpdateInfo(info);
          if (info.current_version) {
            setAppVersion(info.current_version);
          }
          setLastCheckedInfo(info);

          const shouldStage =
            autoDownloadUpdates &&
            info.has_update &&
            info.can_auto_install &&
            Boolean(info.asset_url) &&
            info.latest_version !== ignoredRef.current;

          if (shouldStage) {
            const currentPending = pendingRef.current;
            const alreadyStaged =
              currentPending && compareSemver(currentPending.version, info.latest_version) >= 0;
            if (!alreadyStaged) {
              api
                .stageUpdate(
                  info.latest_version,
                  info.asset_url || '',
                  info.asset_name || '',
                  info.checksum_url || ''
                )
                .then((staged) => {
                  if (!cancelled && staged?.version) {
                    setPendingUpdate(staged);
                  }
                })
                .catch(() => {
                  // 后台自动下载失败不打扰用户，仍可手动点击下载
                });
            }
          }
        })
        .catch(() => {
          // 静默检查失败不弹错、不打扰用户
        });
    }, AUTO_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [autoCheckUpdates, autoDownloadUpdates]);

  const skipVersion = useCallback((version: string) => {
    const clean = version.trim();
    if (!clean) return;
    writeStorage(IGNORED_VERSION_KEY, clean);
    setIgnoredVersion(clean);
    setUpdateFailure(null);
  }, []);

  const recordCheckedInfo = useCallback((info: UpdateInfo) => {
    writeStorage(LAST_CHECK_KEY, String(Date.now()));
    writeCachedUpdateInfo(info);
    if (info.current_version) {
      setAppVersion(info.current_version);
    }
    // 新一次检查结果出来了，上一次下载 / 安装的失败提示不再适用
    setUpdateFailure(null);
    setLastCheckedInfo(info);
  }, []);

  const availableUpdate =
    lastCheckedInfo?.has_update &&
    lastCheckedInfo.latest_version !== ignoredVersion &&
    (!appVersion || compareSemver(lastCheckedInfo.latest_version, appVersion) > 0)
      ? lastCheckedInfo
      : null;

  const installDownloadedFile = useCallback(
    async (filePath: string, failureStatus: QuickUpdateStatus): Promise<QuickUpdateOutcome> => {
      if (statusRef.current === 'installing') {
        return { ok: true };
      }
      setUpdateFailure(null);
      setInstallResult(null);
      applyStatus('installing');
      try {
        const installed = await api.installUpdate(filePath);
        setInstallResult(installed);
        applyStatus('installed');
        return { ok: true };
      } catch (err: unknown) {
        const message = getErrorMessage(err);
        setUpdateFailure({ stage: 'install', message });
        applyStatus(failureStatus);
        return { ok: false, error: message };
      }
    },
    [applyStatus]
  );

  const startUpdateDownload = useCallback(
    async (input: StartUpdateDownloadInput): Promise<QuickUpdateOutcome> => {
      // 已有下载在跑时不重复发起，前端按钮按状态禁用即可；这里兜底返回成功
      if (
        statusRef.current === 'downloading' ||
        statusRef.current === 'verifying' ||
        statusRef.current === 'installing'
      ) {
        return { ok: true, openDialog: true };
      }
      setUpdateFailure(null);
      setInstallResult(null);
      setDownloadResult(null);
      downloadResultRef.current = null;
      assetSizeRef.current = input.assetSize || 0;
      setDownloadProgress({
        phase: 'downloading',
        downloaded: 0,
        total: input.assetSize || 0,
        percent: 0,
        speed_bytes: 0,
      });
      const opId = ++opSeqRef.current;
      applyStatus('downloading');

      let downloaded: DownloadUpdateResult;
      try {
        downloaded = await api.downloadUpdate(
          input.assetUrl,
          input.assetName,
          input.checksumUrl || ''
        );
      } catch (err: unknown) {
        // 已经有新一次下载接手：这次迟到的失败 / 取消结果直接丢弃，不动当前状态
        if (opId !== opSeqRef.current) {
          return { ok: false, canceled: true };
        }
        const message = getErrorMessage(err);
        setDownloadProgress(null);
        applyStatus('idle');
        if (isCanceledMessage(message)) {
          return { ok: false, canceled: true };
        }
        setUpdateFailure({ stage: 'download', message });
        return { ok: false, error: message };
      }

      if (opId !== opSeqRef.current) {
        return { ok: false, canceled: true };
      }
      setDownloadResult(downloaded);
      downloadResultRef.current = downloaded;
      // 用户主动点击下载：下载与校验完成后直接安装，无需再次点击
      return installDownloadedFile(downloaded.file_path, 'ready');
    },
    [applyStatus, installDownloadedFile]
  );

  const cancelUpdateDownload = useCallback(() => {
    void api.cancelUpdateDownload();
  }, []);

  const retryInstallUpdate = useCallback(async (): Promise<QuickUpdateOutcome> => {
    const downloaded = downloadResultRef.current;
    if (!downloaded?.file_path) {
      return { ok: false };
    }
    return installDownloadedFile(downloaded.file_path, 'ready');
  }, [installDownloadedFile]);

  const installPendingUpdate = useCallback(async (): Promise<QuickUpdateOutcome> => {
    if (statusRef.current === 'installing') {
      return { ok: true };
    }
    setUpdateFailure(null);
    setInstallResult(null);
    applyStatus('installing');
    try {
      const installed = await api.installPendingUpdate();
      setInstallResult(installed);
      applyStatus('installed');
      return { ok: true };
    } catch (err: unknown) {
      const message = getErrorMessage(err);
      setUpdateFailure({ stage: 'install', message });
      applyStatus('idle');
      return { ok: false, error: message };
    }
  }, [applyStatus]);

  const resetFinishedUpdate = useCallback(() => {
    // 安装失败待重试（ready）或安装完成但不需要重启（installed）都属于收尾态；
    // 关闭弹窗 / 离开关于页时清掉，重新打开可以重新下载
    if (statusRef.current !== 'installed' && statusRef.current !== 'ready') return;
    applyStatus('idle');
    setDownloadResult(null);
    downloadResultRef.current = null;
    setInstallResult(null);
    setUpdateFailure(null);
    setDownloadProgress(null);
  }, [applyStatus]);

  const triggerQuickUpdate = useCallback(async (): Promise<QuickUpdateOutcome> => {
    // 正在下载/校验/安装，或安装包已下载待重试：打开更新弹窗查看进度与详情
    if (statusRef.current !== 'idle') {
      return { ok: true, openDialog: true };
    }

    // 1. 后台自动下载已就绪：无需重新下载，立即安装并重启
    const staged = pendingRef.current;
    const hasFreshStaged =
      staged?.version &&
      (!availableUpdate || compareSemver(staged.version, availableUpdate.latest_version) >= 0);

    if (hasFreshStaged) {
      const outcome = await installPendingUpdate();
      if (!outcome.ok) {
        return { ...outcome, openDialog: true };
      }
      return outcome;
    }

    // 2. 尚未就绪但已有可用更新：支持自动安装则直接开始下载，完成后自动安装重启
    if (availableUpdate?.has_update) {
      if (!availableUpdate.can_auto_install || !availableUpdate.asset_url) {
        return { ok: false, openDialog: true };
      }
      const outcome = await startUpdateDownload({
        assetUrl: availableUpdate.asset_url,
        assetName: availableUpdate.asset_name || '',
        checksumUrl: availableUpdate.checksum_url || '',
        assetSize: availableUpdate.asset_size || 0,
      });
      if (!outcome.ok && !outcome.canceled) {
        return { ...outcome, openDialog: true };
      }
      return outcome;
    }

    return { ok: false, openDialog: true };
  }, [availableUpdate, installPendingUpdate, startUpdateDownload]);

  return {
    appVersion,
    availableUpdate,
    lastCheckedInfo,
    pendingUpdate,
    quickUpdateStatus,
    downloadProgress,
    downloadResult,
    installResult,
    updateFailure,
    triggerQuickUpdate,
    startUpdateDownload,
    cancelUpdateDownload,
    retryInstallUpdate,
    installPendingUpdate,
    resetFinishedUpdate,
    skipVersion,
    recordCheckedInfo,
  };
}
