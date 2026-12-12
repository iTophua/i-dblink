import { useState, useEffect, useCallback } from 'react';
import { api, type UpdateInfo } from '../api';
import { useSettingsStore } from '../stores/settingsStore';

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
  /** 最近一次检查结果（含被跳过的版本，打开弹窗时可复用） */
  lastCheckedInfo: UpdateInfo | null;
  skipVersion: (version: string) => void;
  recordCheckedInfo: (info: UpdateInfo) => void;
}

export function useAppUpdater(): AppUpdaterState {
  const [appVersion, setAppVersion] = useState<string>('');
  const [lastCheckedInfo, setLastCheckedInfo] = useState<UpdateInfo | null>(null);
  const [ignoredVersion, setIgnoredVersion] = useState<string>(() =>
    readStorage(IGNORED_VERSION_KEY)
  );

  // 读取后端编译注入的真实版本号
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
    return () => {
      active = false;
    };
  }, []);

  // 启动后延迟静默检查一次更新（按时间间隔节流，不打扰首屏启动）
  const autoCheckUpdates = useSettingsStore((s) => s.settings.autoCheckUpdates ?? true);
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
        })
        .catch(() => {
          // 静默检查失败不弹错、不打扰用户
        });
    }, AUTO_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [autoCheckUpdates]);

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
    skipVersion,
    recordCheckedInfo,
  };
}
