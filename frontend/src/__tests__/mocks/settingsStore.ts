import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ThemePreset } from '../../styles/theme';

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

export interface ShortcutConfig {
  id: string;
  keys: string;
  description: string;
  category: 'file' | 'edit' | 'view' | 'connection' | 'tools' | 'window' | 'help';
}

export type SettingsTab =
  | 'general'
  | 'query'
  | 'editor'
  | 'shortcuts'
  | 'ai'
  | 'mcp'
  | 'about';

export function normalizeSettingsTab(tab?: string): SettingsTab {
  if (
    tab === 'general' ||
    tab === 'query' ||
    tab === 'editor' ||
    tab === 'shortcuts' ||
    tab === 'ai' ||
    tab === 'mcp' ||
    tab === 'about'
  ) {
    return tab;
  }
  return 'general';
}

export interface AppSettings {
  pageSize: number;
  maxResultRows: number;
  themePreset: ThemePreset;
  themeMode: ThemeMode;
  language: 'zh-CN' | 'en-US';
  settingsActiveTab?: SettingsTab;
  shortcuts: Record<string, string>;
  liveTemplatesEnabled: boolean;
  editorWordWrap: boolean;
  editorFontSize?: number;
  editorTabSize?: number;
  editorLineNumbers?: boolean;
  editorMinimap?: boolean;
  gridDensity?: GridDensity;
  defaultTxMode?: DefaultTxMode;
  dialectDetectionEnabled?: boolean;
  autoCheckUpdates?: boolean;
}

interface SettingsState {
  settings: AppSettings;
  updateSettings: (updates: Partial<AppSettings>) => void;
  resetSettings: () => void;
}

const defaultSettings: AppSettings = {
  pageSize: 1000,
  maxResultRows: 10000,
  themePreset: 'default',
  themeMode: 'system',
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
};

const VERSION = 1;

function migrate(state: any, version: number | undefined): Partial<SettingsState> {
  if (version === undefined) {
    return { settings: defaultSettings };
  }

  // 迁移：从 themeSyncSystem 字段迁移到 themeMode: 'system'
  if (state.settings && 'themeSyncSystem' in state.settings) {
    const syncSystem = state.settings.themeSyncSystem as boolean;
    const currentMode = (state.settings.themeMode as ThemeMode) || 'dark';
    const newMode: ThemeMode = syncSystem ? 'system' : currentMode;
    const { themeSyncSystem, ...restSettings } = state.settings;
    return {
      settings: {
        ...defaultSettings,
        ...restSettings,
        themeMode: newMode,
      },
    };
  }

  return {
    settings: { ...defaultSettings, ...state.settings },
  };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      settings: defaultSettings,
      updateSettings: (updates) =>
        set((state) => ({
          settings: { ...state.settings, ...updates },
        })),
      resetSettings: () => set({ settings: defaultSettings }),
    }),
    {
      name: 'idblink-settings-test',
      version: VERSION,
      migrate: migrate,
      storage: {
        getItem: (name) => {
          const str = localStorage.getItem(name);
          return str ? JSON.parse(str) : null;
        },
        setItem: (name, value) => {
          localStorage.setItem(name, JSON.stringify(value));
        },
        removeItem: (name) => {
          localStorage.removeItem(name);
        },
      },
    }
  )
);
