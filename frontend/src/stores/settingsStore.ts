import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import i18n from '../i18n';
import type { ThemePreset } from '../styles/theme';

export type ThemeMode = 'light' | 'dark' | 'system';

export type GridDensity = 'compact' | 'standard' | 'comfortable';

export type DefaultTxMode = 'auto' | 'manual';

export function getGridRowHeight(density?: GridDensity, variant: 'table' | 'result' = 'table'): number {
  if (variant === 'result') {
    if (density === 'compact') return 24;
    if (density === 'comfortable') return 34;
    return 28;
  }
  if (density === 'compact') return 25;
  if (density === 'comfortable') return 36;
  return 30;
}

export type SettingsTab =
  | 'general'
  | 'query'
  | 'editor'
  | 'shortcuts'
  | 'ai'
  | 'mcp'
  | 'about';

const VALID_SETTINGS_TABS = new Set<SettingsTab>([
  'general',
  'query',
  'editor',
  'shortcuts',
  'ai',
  'mcp',
  'about',
]);

/** 兼容旧版持久化 tab：已并入通用的 appearance / language 自动回落到 general */
export function normalizeSettingsTab(tab?: string): SettingsTab {
  if (tab && VALID_SETTINGS_TABS.has(tab as SettingsTab)) {
    return tab as SettingsTab;
  }
  return 'general';
}

export interface ShortcutConfig {
  id: string;
  keys: string;
  description: string;
  category: 'file' | 'edit' | 'view' | 'connection' | 'tools' | 'window' | 'help';
}

export interface AppSettings {
  pageSize: number;
  maxResultRows: number;
  themeMode: ThemeMode;
  themePreset: ThemePreset;
  language: 'zh-CN' | 'en-US';
  settingsActiveTab?: SettingsTab;
  shortcuts: Record<string, string>; // id -> keys
  liveTemplatesEnabled: boolean;
  editorWordWrap: boolean; // SQL 编辑器自动换行，默认关闭
  editorFontSize?: number; // SQL 编辑器字号（11-22），默认 14
  editorTabSize?: number; // SQL 编辑器缩进空格数（2 或 4），默认 2
  editorLineNumbers?: boolean; // SQL 编辑器显示行号，默认开启
  editorMinimap?: boolean; // SQL 编辑器显示代码缩略图，默认关闭
  gridDensity?: GridDensity; // 表格行高密度：compact / standard / comfortable
  defaultTxMode?: DefaultTxMode; // 新建查询默认事务模式：auto / manual
  dialectDetectionEnabled?: boolean; // SQL 方言差异检测横幅，默认开启
  autoCheckUpdates?: boolean; // 启动时自动静默检查更新，默认开启
  autoDownloadUpdates?: boolean; // 检测到新版本时后台自动下载，下次启动自动更新，默认开启
}

interface SettingsState {
  settings: AppSettings;
  updateSettings: (updates: Partial<AppSettings>) => void;
  resetSettings: () => void;
}

const defaultSettings: AppSettings = {
  pageSize: 1000,
  maxResultRows: 10000,
  themeMode: 'system',
  // default 预设即 Pro 设计（theme.ts THEMES.default 使用 PRO_* 令牌）
  themePreset: 'default',
  language: 'zh-CN',
  shortcuts: {},
  liveTemplatesEnabled: true,
  editorWordWrap: false,
  editorFontSize: 14,
  editorTabSize: 2,
  editorLineNumbers: true,
  editorMinimap: false,
  gridDensity: 'standard',
  defaultTxMode: 'auto',
  dialectDetectionEnabled: true,
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
};

const VERSION = 1;

function migrate(state: unknown, version: number | undefined): Partial<SettingsState> {
  if (version === undefined) {
    return { settings: defaultSettings };
  }

  const s = state as Record<string, unknown>;
  const stateSettings = s.settings as Record<string, unknown> | undefined;

  // 迁移：从 themeSyncSystem 字段迁移到 themeMode: 'system'
  if (stateSettings && 'themeSyncSystem' in stateSettings) {
    const syncSystem = stateSettings.themeSyncSystem as boolean;
    const currentMode = (stateSettings.themeMode as ThemeMode) || 'dark';
    const newMode: ThemeMode = syncSystem ? 'system' : currentMode;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { themeSyncSystem, ...restSettings } = stateSettings as Record<string, unknown>;
    return {
      settings: {
        ...defaultSettings,
        ...(restSettings as unknown as Partial<AppSettings>),
        themeMode: newMode,
      },
    };
  }

  return {
    settings: { ...defaultSettings, ...stateSettings },
  };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      settings: defaultSettings,
      updateSettings: (updates) =>
        set((state) => {
          const newSettings = { ...state.settings, ...updates };
          if ('language' in updates && updates.language !== state.settings.language) {
            i18n.changeLanguage(updates.language);
          }
          return { settings: newSettings };
        }),
      resetSettings: () =>
        set(() => {
          i18n.changeLanguage(defaultSettings.language);
          return { settings: defaultSettings };
        }),
    }),
    {
      name: 'idblink-settings',
      version: VERSION,
      migrate: migrate,
      onRehydrateStorage: () => (state) => {
        if (state && state.settings.language) {
          i18n.changeLanguage(state.settings.language);
        }
      },
    }
  )
);
