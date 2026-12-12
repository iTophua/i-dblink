import { useState, useEffect, useCallback, useRef } from 'react';
import { api, EventsOn, type PendingUpdateInfo, type UpdateInfo } from '../api';
import { useSettingsStore } from '../stores/settingsStore';
import { compareSemver } from '../utils/versionCompare';

const IGNORED_VERSION_KEY = 'idblink-update-ignored-version';
const LAST_CHECK_KEY = 'idblink-update-last-check';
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

export interface AppUpdaterState {
  appVersion: string;
  /** 未被跳过的可用更新（用于状态栏提示） */
  availableUpdate: UpdateInfo | null;
  /** 最近一次检查结果（含已是最新或被跳过的版本，打开关于页时直接复用） */
  lastCheckedInfo: UpdateInfo | null;
  /** 后台已下载并校验就绪、待下次启动自动应用的更新包 */
  pendingUpdate: PendingUpdateInfo | null;
  skipVersion: (version: string) => void;
  recordCheckedInfo: (info: UpdateInfo) => void;
}

export function useAppUpdater(): AppUpdaterState {
  const [appVersion, setAppVersion] = useState<string>('');
  const [lastCheckedInfo, setLastCheckedInfo] = useState<UpdateInfo | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdateInfo | null>(null);
  const [ignoredVersion, setIgnoredVersion] = useState<string>(() =>
    readStorage(IGNORED_VERSION_KEY)
  );
  const pendingRef = useRef<PendingUpdateInfo | null>(null);
  const ignoredRef = useRef<string>(ignoredVersion);

  useEffect(() => {
    pendingRef.current = pendingUpdate;
  }, [pendingUpdate]);

  useEffect(() => {
    ignoredRef.current = ignoredVersion;
  }, [ignoredVersion]);

  // 读取后端编译注入的真实版本号与已暂存更新
  useEffect(() => {
    let active = true;
    api
      .getAppVersion()
      .then((ver) => {
        if (active && ver) {
          setAppVersion(ver);
        }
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

    const off = EventsOn('update-staged', (payload) => {
      const data = payload as PendingUpdateInfo | undefined;
      if (active && data && data.version) {
        setPendingUpdate(data);
      }
    });

    return () => {
      active = false;
      off();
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
              currentPending &&
              compareSemver(currentPending.version, info.latest_version) >= 0;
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
    if (info.current_version) {
      setAppVersion(info.current_version);
    }
    setLastCheckedInfo(info);
  }, []);

  const availableUpdate =
    lastCheckedInfo?.has_update && lastCheckedInfo.latest_version !== ignoredVersion
      ? lastCheckedInfo
      : null;

  return {
    appVersion,
    availableUpdate,
    lastCheckedInfo,
    pendingUpdate,
    skipVersion,
    recordCheckedInfo,
  };
}
