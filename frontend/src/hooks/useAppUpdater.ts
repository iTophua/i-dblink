import { useState, useEffect, useCallback, useRef } from 'react';
import {
  api,
  EventsOn,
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

export type QuickUpdateStatus = 'idle' | 'downloading' | 'verifying' | 'installing';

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
  /** 状态栏点击「更新 / 重启更新」一键触发：已暂存直接重启更新，否则直接下载并在校验通过后安装 */
  triggerQuickUpdate: () => Promise<QuickUpdateOutcome>;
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

  const pendingRef = useRef<PendingUpdateInfo | null>(null);
  const ignoredRef = useRef<string>(ignoredVersion);
  const statusRef = useRef<QuickUpdateStatus>('idle');

  useEffect(() => {
    pendingRef.current = pendingUpdate;
  }, [pendingUpdate]);

  useEffect(() => {
    ignoredRef.current = ignoredVersion;
  }, [ignoredVersion]);

  useEffect(() => {
    statusRef.current = quickUpdateStatus;
  }, [quickUpdateStatus]);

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
      setDownloadProgress(data);
      if (data.phase === 'downloading') {
        setQuickUpdateStatus('downloading');
      } else if (data.phase === 'verifying') {
        setQuickUpdateStatus('verifying');
      }
    });

    return () => {
      active = false;
      offStaged();
      offProgress();
    };
  }, []);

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
  }, []);

  const recordCheckedInfo = useCallback((info: UpdateInfo) => {
    writeStorage(LAST_CHECK_KEY, String(Date.now()));
    writeCachedUpdateInfo(info);
    if (info.current_version) {
      setAppVersion(info.current_version);
    }
    setLastCheckedInfo(info);
  }, []);

  const availableUpdate =
    lastCheckedInfo?.has_update &&
    lastCheckedInfo.latest_version !== ignoredVersion &&
    (!appVersion || compareSemver(lastCheckedInfo.latest_version, appVersion) > 0)
      ? lastCheckedInfo
      : null;

  const triggerQuickUpdate = useCallback(async (): Promise<QuickUpdateOutcome> => {
    // 正在下载/校验中点击：交由外层打开更新弹窗查看进度详情或取消
    if (statusRef.current === 'downloading' || statusRef.current === 'verifying') {
      return { ok: true, openDialog: true };
    }
    if (statusRef.current === 'installing') {
      return { ok: true };
    }

    // 1. 后台自动下载已就绪：无需重新下载，立即安装并重启
    const staged = pendingRef.current;
    const hasFreshStaged =
      staged?.version &&
      (!availableUpdate || compareSemver(staged.version, availableUpdate.latest_version) >= 0);

    if (hasFreshStaged) {
      setQuickUpdateStatus('installing');
      try {
        await api.installPendingUpdate();
        return { ok: true };
      } catch (err: unknown) {
        setQuickUpdateStatus('idle');
        return { ok: false, openDialog: true, error: getErrorMessage(err) };
      }
    }

    // 2. 尚未就绪但已有可用更新：支持自动安装则直接开始下载，完成后自动安装重启
    if (availableUpdate?.has_update) {
      if (!availableUpdate.can_auto_install || !availableUpdate.asset_url) {
        return { ok: false, openDialog: true };
      }
      setDownloadProgress({
        phase: 'downloading',
        downloaded: 0,
        total: availableUpdate.asset_size || 0,
        percent: 0,
        speed_bytes: 0,
      });
      setQuickUpdateStatus('downloading');
      try {
        const downloaded = await api.downloadUpdate(
          availableUpdate.asset_url,
          availableUpdate.asset_name || '',
          availableUpdate.checksum_url || ''
        );
        setQuickUpdateStatus('installing');
        await api.installUpdate(downloaded.file_path);
        return { ok: true };
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        setQuickUpdateStatus('idle');
        setDownloadProgress(null);
        if (msg.toLowerCase().includes('canceled') || msg.toLowerCase().includes('cancelled')) {
          return { ok: false, canceled: true };
        }
        return { ok: false, openDialog: true, error: msg };
      }
    }

    return { ok: false, openDialog: true };
  }, [availableUpdate]);

  return {
    appVersion,
    availableUpdate,
    lastCheckedInfo,
    pendingUpdate,
    quickUpdateStatus,
    downloadProgress,
    triggerQuickUpdate,
    skipVersion,
    recordCheckedInfo,
  };
}
