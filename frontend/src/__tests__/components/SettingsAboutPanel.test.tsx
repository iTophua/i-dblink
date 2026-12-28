import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Browser, Events } from '@wailsio/runtime';
import {
  mockCheckForUpdate,
  mockDownloadUpdate,
  mockInstallUpdate,
  mockInstallPendingUpdate,
  mockGetReleaseHistory,
  mockSetShortcutRecording,
  mockCancelUpdateDownload,
} from '../setupTests';
import '../../i18n';
import { SettingsDialog } from '../../components/SettingsDialog';
import { useSettingsStore, normalizeSettingsTab, getGridRowHeight } from '../../stores/settingsStore';
import { useAppUpdater } from '../../hooks/useAppUpdater';
import { useMenuShortcuts } from '../../hooks/useMenuShortcuts';
import { isShortcutRecording } from '../../utils/shortcutRecorder';
import type { PendingUpdateInfo, ReleaseNoteItem, UpdateInfo } from '../../api';

// 与 MainLayout 相同的接线：下载 / 安装状态统一由 useAppUpdater 维护
function SettingsDialogWithUpdater(props: ComponentProps<typeof SettingsDialog>) {
  const updater = useAppUpdater();
  return (
    <SettingsDialog
      {...props}
      quickUpdateStatus={updater.quickUpdateStatus}
      downloadProgress={updater.downloadProgress}
      downloadResult={updater.downloadResult}
      installResult={updater.installResult}
      updateFailure={updater.updateFailure}
      onStartDownload={updater.startUpdateDownload}
      onCancelDownload={updater.cancelUpdateDownload}
      onRetryInstall={updater.retryInstallUpdate}
      onInstallPending={updater.installPendingUpdate}
      onDismissFinished={updater.resetFinishedUpdate}
      onUpdateChecked={(info) => {
        updater.recordCheckedInfo(info);
        props.onUpdateChecked?.(info);
      }}
    />
  );
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

const SAMPLE_UPDATE: UpdateInfo = {
  current_version: '0.1.0',
  latest_version: 'v0.2.0',
  has_update: true,
  release_notes: '## v0.2.0\n- 在线更新',
  download_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.2.0',
  asset_name: 'iDBLink-macos.zip',
  asset_url: 'https://github.com/iTophua/i-dblink/releases/download/v0.2.0/iDBLink-macos.zip',
  asset_size: 19 * 1024 * 1024,
  checksum_url: 'https://github.com/iTophua/i-dblink/releases/download/v0.2.0/checksums.txt',
  can_auto_install: true,
  install_mode: 'replace_restart',
  published_at: '2026-12-12T08:00:00Z',
};

const SAMPLE_RELEASES: ReleaseNoteItem[] = [
  {
    tag_name: 'v0.2.0',
    name: 'v0.2.0 在线更新版',
    body: '- 新增应用内在线更新\n- 设置页重构与新增关于页',
    published_at: '2026-12-12T08:00:00Z',
    html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.2.0',
    prerelease: false,
  },
  {
    tag_name: 'v0.1.0',
    name: 'v0.1.0 首个公开版本',
    body: '- 支持 12 种数据库与内置 AI / MCP',
    published_at: '2026-12-01T08:00:00Z',
    html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.1.0',
    prerelease: false,
  },
];

describe('SettingsDialog 分类重构与关于页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useSettingsStore.getState().resetSettings();
  });

  afterEach(() => {
    cleanup();
  });

  it('旧版持久化 tab appearance/language 自动回落到 general', () => {
    expect(normalizeSettingsTab('appearance')).toBe('general');
    expect(normalizeSettingsTab('language')).toBe('general');
    expect(normalizeSettingsTab('query')).toBe('query');
    expect(normalizeSettingsTab('about')).toBe('about');
  });

  it('通用页整合外观/语言/诊断，分页与行数上限独立在数据与查询', () => {
    render(<SettingsDialog open onCancel={vi.fn()} appVersion="0.1.0" />);

    const nav = screen.getByTestId('settings-menu');
    expect(nav).toHaveTextContent('通用');
    expect(nav).toHaveTextContent('数据与查询');
    expect(nav).toHaveTextContent('编辑器');
    expect(nav).toHaveTextContent('关于');
    // 外观、语言不再作为独立导航项
    expect(nav).not.toHaveTextContent('外观');
    expect(nav).not.toHaveTextContent('语言');

    // 默认在通用页，包含外观与语言控件
    expect(screen.getByText('主题模式')).toBeInTheDocument();
    expect(screen.getByText('界面语言')).toBeInTheDocument();

    // 切到「数据与查询」页，看到分页、结果上限与新增的密度/事务/方言检测设置
    fireEvent.click(screen.getByRole('button', { name: '数据与查询' }));
    expect(screen.getByText('默认分页大小')).toBeInTheDocument();
    expect(screen.getByText('查询结果上限')).toBeInTheDocument();
    expect(screen.getByText('表格行高密度')).toBeInTheDocument();
    expect(screen.getByText('新建查询默认事务模式')).toBeInTheDocument();
    expect(screen.getByText('SQL 方言差异检测')).toBeInTheDocument();

    // 切换方言检测开关实时落入 store
    const dialectSwitch = screen.getByRole('switch', { name: /SQL 方言差异检测/ });
    fireEvent.click(dialectSwitch);
    expect(useSettingsStore.getState().settings.dialectDetectionEnabled).toBe(false);
    expect(getGridRowHeight('compact', 'table')).toBe(25);
    expect(getGridRowHeight('comfortable', 'result')).toBe(34);

    // 切到「编辑器」页，验证新增的字号、缩进、行号与缩略图设置
    fireEvent.click(screen.getByRole('button', { name: '编辑器' }));
    expect(screen.getByText('编辑器字号')).toBeInTheDocument();
    expect(screen.getByText('缩进空格数')).toBeInTheDocument();
    expect(screen.getByText('显示行号')).toBeInTheDocument();
    expect(screen.getByText('显示代码缩略图')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: /显示代码缩略图/ }));
    expect(useSettingsStore.getState().settings.editorMinimap).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: /显示行号/ }));
    expect(useSettingsStore.getState().settings.editorLineNumbers).toBe(false);
  });

  it('快捷键录制时不触发全局快捷键，无需确认取消按钮即时保存，并支持多快捷键增删与冲突检测', () => {
    const onNewConnection = vi.fn();
    const onRefresh = vi.fn();
    const onExecuteQuery = vi.fn();

    // 挂载真实 useMenuShortcuts + SettingsDialog 模拟完整运行环境
    function Harness() {
      useMenuShortcuts({
        onNewConnection,
        onRefresh,
        onExecuteQuery,
      });
      return <SettingsDialog open onCancel={vi.fn()} appVersion="0.1.0" />;
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '快捷键' }));

    // 点击「刷新」的键帽直接进入录制态（没有确认/取消按钮）
    fireEvent.click(screen.getByTestId('shortcut-pill-refresh-0'));
    expect(isShortcutRecording()).toBe(true);
    expect(screen.getByTestId('shortcut-recorder-refresh')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确定' })).not.toBeInTheDocument();

    // 按下已绑定给「新建连接」的 Ctrl+N：既不触发 onNewConnection，又报错提示冲突
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    expect(onNewConnection).not.toHaveBeenCalled();
    expect(screen.getByTestId('shortcut-error-refresh')).toHaveTextContent('新建连接');
    // 冲突后仍在录制态，可直接按新键覆盖
    expect(isShortcutRecording()).toBe(true);

    // 按下无冲突的 F6：立即自动保存并退出录制态，不触发 onRefresh
    fireEvent.keyDown(window, { key: 'F6' });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(isShortcutRecording()).toBe(false);
    expect(useSettingsStore.getState().settings.shortcuts.refresh).toBe('f6');

    // 点击「添加备用快捷键」为「刷新」追加第二个快捷键 F7
    fireEvent.click(screen.getByTestId('shortcut-add-refresh'));
    expect(isShortcutRecording()).toBe(true);
    fireEvent.keyDown(window, { key: 'F7' });
    expect(isShortcutRecording()).toBe(false);
    expect(useSettingsStore.getState().settings.shortcuts.refresh).toBe('f6, f7');
    expect(screen.getByTestId('shortcut-pill-refresh-0')).toHaveTextContent('F6');
    expect(screen.getByTestId('shortcut-pill-refresh-1')).toHaveTextContent('F7');

    // 点击第二颗键帽并按 Backspace：只移除 F7，保留 F6
    fireEvent.click(screen.getByTestId('shortcut-pill-refresh-1'));
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(useSettingsStore.getState().settings.shortcuts.refresh).toBe('f6');

    // 再次进入录制态并按 Esc：取消不改动
    fireEvent.click(screen.getByTestId('shortcut-pill-refresh-0'));
    expect(isShortcutRecording()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(isShortcutRecording()).toBe(false);
    expect(useSettingsStore.getState().settings.shortcuts.refresh).toBe('f6');
  });

  it('快捷键支持文字按键别名搜索及「按按键搜索」实时捕获筛选（不误触发原功能）', () => {
    const onNewConnection = vi.fn();

    function Harness() {
      useMenuShortcuts({ onNewConnection });
      return <SettingsDialog open onCancel={vi.fn()} appVersion="0.1.0" />;
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '快捷键' }));

    const searchInput = screen.getByTestId('shortcut-search-input');

    // 1. 文字别名搜索：cmd+enter 命中执行查询
    fireEvent.change(searchInput, { target: { value: 'cmd+enter' } });
    expect(screen.getByTestId('shortcut-row-execute-query')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-row-new-connection')).not.toBeInTheDocument();

    // 2. 无序组合搜索：shift cmd f 命中全局搜索
    fireEvent.change(searchInput, { target: { value: 'shift cmd f' } });
    expect(screen.getByTestId('shortcut-row-search')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-row-execute-query')).not.toBeInTheDocument();

    // 3. 符号搜索：⌘, 命中设置
    fireEvent.change(searchInput, { target: { value: '⌘,' } });
    expect(screen.getByTestId('shortcut-row-options')).toBeInTheDocument();

    // 清空文字，点击「按按键搜索」捕获 Ctrl+N
    fireEvent.change(searchInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('shortcut-record-search-btn'));
    expect(isShortcutRecording()).toBe(true);

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    expect(onNewConnection).not.toHaveBeenCalled();
    expect(isShortcutRecording()).toBe(false);
    expect(screen.getByTestId('shortcut-key-filter-tag')).toBeInTheDocument();
    expect(screen.getByTestId('shortcut-row-new-connection')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-row-refresh')).not.toBeInTheDocument();

    // 再次「按按键搜索」捕获 Ctrl+Enter（多快捷键项之一），命中执行查询
    fireEvent.click(screen.getByTestId('shortcut-record-search-btn'));
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(screen.getByTestId('shortcut-row-execute-query')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-row-new-connection')).not.toBeInTheDocument();
  });

  it('macOS 原生菜单 / KeyBindings 转发的 native-shortcut-key（如 Cmd+R）可被按键搜索与录制捕获', () => {
    const origPlatform = navigator.platform;
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    try {
      let nativeKeyHandler: ((ev: { data: unknown }) => void) | undefined;
      vi.mocked(Events.On).mockImplementation((eventName, cb) => {
        if (eventName === 'native-shortcut-key') {
          nativeKeyHandler = cb as (ev: { data: unknown }) => void;
        }
        return vi.fn();
      });

      render(<SettingsDialog open onCancel={vi.fn()} appVersion="0.1.0" />);
      fireEvent.click(screen.getByRole('button', { name: '快捷键' }));

      // 1. 点击「按键搜索」：通知 Go 端开启录制锁，收到原生转发的 mod+r 后筛出「执行查询」
      fireEvent.click(screen.getByTestId('shortcut-record-search-btn'));
      expect(mockSetShortcutRecording).toHaveBeenCalledWith(true);

      act(() => {
        nativeKeyHandler?.({ data: 'mod+r' });
      });
      expect(screen.getByTestId('shortcut-key-filter-tag')).toHaveTextContent('⌘R');
      expect(screen.getByTestId('shortcut-row-execute-query')).toBeInTheDocument();
      expect(screen.queryByTestId('shortcut-row-new-connection')).not.toBeInTheDocument();
      expect(mockSetShortcutRecording).toHaveBeenLastCalledWith(false);
    } finally {
      Object.defineProperty(navigator, 'platform', { value: origPlatform, configurable: true });
    }
  });

  it('关于页展示 App 图标、版本状态标识，点击下载后直接安装重启并支持更新记录与 GitHub 跳转', async () => {
    let progressHandler: ((ev: { data: unknown }) => void) | undefined;
    vi.mocked(Events.On).mockImplementation((eventName, cb) => {
      if (eventName === 'update-download-progress') {
        progressHandler = cb as (ev: { data: unknown }) => void;
      }
      return vi.fn();
    });

    const latestChecked: UpdateInfo = {
      ...SAMPLE_UPDATE,
      latest_version: 'v0.1.0',
      has_update: false,
    };
    mockGetReleaseHistory.mockResolvedValueOnce(SAMPLE_RELEASES);
    mockCheckForUpdate.mockResolvedValueOnce(SAMPLE_UPDATE);

    let resolveDownload!: (val: unknown) => void;
    mockDownloadUpdate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        })
    );
    mockInstallUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: '正在替换应用并重启到新版本...',
    });

    const onChecked = vi.fn();
    render(
      <SettingsDialogWithUpdater
        open
        onCancel={vi.fn()}
        appVersion="0.1.0"
        availableUpdate={null}
        lastCheckedInfo={latestChecked}
        onUpdateChecked={onChecked}
      />
    );

    // 切换到「关于」页
    fireEvent.click(screen.getByRole('button', { name: '关于' }));

    // 使用真实 App 图标并展示「已是最新版本」状态标识
    const appIcon = screen.getByTestId('about-app-icon');
    expect(appIcon.tagName).toBe('IMG');
    expect(screen.getByTestId('about-current-version')).toHaveTextContent('v0.1.0');
    expect(screen.getByTestId('about-update-status-badge')).toHaveTextContent(
      /已是最新版本|Up to date/
    );

    // 历史版本记录加载：0.1.0 -> 0.2.0 展示并默认展开新版 v0.2.0
    await waitFor(() => {
      expect(screen.getByText('v0.2.0 在线更新版')).toBeInTheDocument();
      expect(screen.getByText('新增应用内在线更新')).toBeInTheDocument();
    });

    // 展开当前版本 v0.1.0 更新记录
    fireEvent.click(screen.getByRole('button', { name: /v0\.1\.0 首个公开版本/ }));
    expect(screen.getByText('支持 12 种数据库与内置 AI / MCP')).toBeInTheDocument();

    // GitHub 跳转外链
    fireEvent.click(screen.getByRole('button', { name: /GitHub 仓库|GitHub/ }));
    expect(Browser.OpenURL).toHaveBeenCalledWith('https://github.com/iTophua/i-dblink');

    // 自动检查与自动后台下载开关联动 store
    const autoDownloadSwitch = screen.getByRole('switch', {
      name: /自动后台下载更新|Auto-download updates/,
    });
    expect(autoDownloadSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(autoDownloadSwitch);
    expect(useSettingsStore.getState().settings.autoDownloadUpdates).toBe(false);

    const autoSwitch = screen.getByRole('switch', { name: /启动时自动检查更新|Automatically check/ });
    expect(autoSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(autoSwitch);
    expect(useSettingsStore.getState().settings.autoCheckUpdates).toBe(false);

    // 点击「检查更新」→ 发现新版 → 标识切换为「需要更新」→ 点击「下载并更新」→ 进度 → 自动直接触发安装重启
    fireEvent.click(screen.getByRole('button', { name: /检查更新|Check for Updates/ }));
    await waitFor(() => {
      expect(onChecked).toHaveBeenCalledWith(SAMPLE_UPDATE);
      expect(screen.getByTestId('about-update-status-badge')).toHaveTextContent(/需要更新|Update available/);
    });

    const downloadBtn = screen.getByRole('button', { name: /下载并更新|Download & Update/ });
    expect(downloadBtn).toBeInTheDocument();
    fireEvent.click(downloadBtn);
    act(() => {
      progressHandler?.({
        data: {
          phase: 'downloading',
          downloaded: 10 * 1024 * 1024,
          total: 19 * 1024 * 1024,
          percent: 53,
          speed_bytes: 4 * 1024 * 1024,
        },
      });
    });
    expect(screen.getByText(/53%/)).toBeInTheDocument();

    // 用户点击的下载完成后无需再次点击，直接自动调用 InstallUpdate
    await act(async () => {
      resolveDownload({
        file_path: '/tmp/iDBLink-macos.zip',
        asset_name: 'iDBLink-macos.zip',
        verified: true,
        can_auto_install: true,
        install_mode: 'replace_restart',
      });
    });

    await waitFor(() => {
      expect(mockInstallUpdate).toHaveBeenCalledWith('/tmp/iDBLink-macos.zip');
      expect(screen.getByText(/SHA256 已校验|SHA256 Verified/)).toBeInTheDocument();
      expect(screen.getByText('正在替换应用并重启到新版本...')).toBeInTheDocument();
    });
  });

  it('关于页切换页签不取消下载，切回后仍显示实时进度', async () => {
    let progressHandler: ((ev: { data: unknown }) => void) | undefined;
    vi.mocked(Events.On).mockImplementation((eventName, cb) => {
      if (eventName === 'update-download-progress') {
        progressHandler = cb as (ev: { data: unknown }) => void;
      }
      return vi.fn();
    });
    mockGetReleaseHistory.mockResolvedValue(SAMPLE_RELEASES);
    mockDownloadUpdate.mockImplementationOnce(() => new Promise(() => {}));

    render(
      <SettingsDialogWithUpdater
        open
        onCancel={vi.fn()}
        appVersion="0.1.0"
        availableUpdate={SAMPLE_UPDATE}
        lastCheckedInfo={SAMPLE_UPDATE}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '关于' }));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    act(() => {
      progressHandler?.({
        data: {
          phase: 'downloading',
          downloaded: 10 * 1024 * 1024,
          total: 19 * 1024 * 1024,
          percent: 53,
          speed_bytes: 4 * 1024 * 1024,
        },
      });
    });
    expect(screen.getByText(/53%/)).toBeInTheDocument();

    // 切到其它页签再切回来：下载不应被取消，进度仍在
    fireEvent.click(screen.getByRole('button', { name: '通用' }));
    expect(mockCancelUpdateDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关于' }));

    await waitFor(() => {
      expect(screen.getByText(/53%/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /取消下载|Cancel Download/ })).toBeInTheDocument();
    });
  });

  it('后台已自动下载暂存更新时显示下次启动更新标识，支持一键立即重启更新', async () => {
    const pending: PendingUpdateInfo = {
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos-arm64.zip',
      file_path: '/tmp/pending-update/iDBLink-macos-arm64.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-12T12:00:00Z',
    };
    mockGetReleaseHistory.mockResolvedValueOnce(SAMPLE_RELEASES);
    mockInstallPendingUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: '正在替换为新版本并自动重启...',
    });

    render(
      <SettingsDialogWithUpdater
        open
        onCancel={vi.fn()}
        appVersion="0.1.0"
        availableUpdate={SAMPLE_UPDATE}
        lastCheckedInfo={SAMPLE_UPDATE}
        pendingUpdate={pending}
      />
    );

    expect(screen.getByTestId('settings-about-update-dot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关于' }));

    expect(screen.getByTestId('about-update-status-badge')).toHaveTextContent(
      /下次启动更新 · v0\.2\.0|Ready on restart · v0\.2\.0/
    );
    expect(screen.getByText(/下次启动将自动更新|install automatically on next launch/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /立即重启更新|Restart to Update/ }));
    await waitFor(() => {
      expect(mockInstallPendingUpdate).toHaveBeenCalledTimes(1);
      expect(screen.getByText('正在替换为新版本并自动重启...')).toBeInTheDocument();
    });
  });

  it('版本更新记录默认按当前版本到最新版筛选展示，点击查看更多后展开更早版本', async () => {
    const multiReleases: ReleaseNoteItem[] = [
      {
        tag_name: 'v0.3.0',
        name: 'v0.3.0',
        body: '- 新增功能 A',
        published_at: '2026-12-20T08:00:00Z',
        html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.3.0',
        prerelease: false,
      },
      {
        tag_name: 'v0.2.0',
        name: 'v0.2.0',
        body: '- 新增功能 B',
        published_at: '2026-12-15T08:00:00Z',
        html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.2.0',
        prerelease: false,
      },
      {
        tag_name: 'v0.1.0',
        name: 'v0.1.0',
        body: '**Full Changelog**: https://github.com/iTophua/i-dblink/commits/v0.1.0',
        published_at: '2026-12-12T08:00:00Z',
        html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.1.0',
        prerelease: false,
      },
      {
        tag_name: 'v0.0.9',
        name: 'v0.0.9',
        body: '- 早期测试版本',
        published_at: '2026-12-01T08:00:00Z',
        html_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.0.9',
        prerelease: false,
      },
    ];

    mockGetReleaseHistory.mockResolvedValueOnce(multiReleases);

    render(
      <SettingsDialog
        open
        onCancel={vi.fn()}
        appVersion="0.2.0"
        availableUpdate={null}
        lastCheckedInfo={{ ...SAMPLE_UPDATE, current_version: '0.2.0', latest_version: 'v0.3.0' }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '关于' }));

    // 0.2.0 -> 0.3.0：默认展示 v0.3.0 与 v0.2.0（v0.3.0 自动展开），隐藏更早的 v0.1.0 与 v0.0.9
    await waitFor(() => {
      expect(screen.getByTestId('release-note-item-v0.3.0')).toBeInTheDocument();
      expect(screen.getByTestId('release-note-item-v0.2.0')).toBeInTheDocument();
    });
    expect(screen.getByText('新增功能 A')).toBeInTheDocument();
    expect(screen.queryByTestId('release-note-item-v0.1.0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('release-note-item-v0.0.9')).not.toBeInTheDocument();

    // 点击「查看更多历史版本」后展示更早版本
    const showMoreBtn = screen.getByTestId('changelog-show-more-btn');
    expect(showMoreBtn).toHaveTextContent(/2/);
    fireEvent.click(showMoreBtn);

    expect(screen.getByTestId('release-note-item-v0.1.0')).toBeInTheDocument();
    expect(screen.getByTestId('release-note-item-v0.0.9')).toBeInTheDocument();

    // 仅含裸 Full Changelog 链接的条目展开时给出友好提示与跳转入口
    fireEvent.click(screen.getByRole('button', { name: /v0\.1\.0/ }));
    expect(screen.getByText(/未填写详细更新说明|No detailed release notes/)).toBeInTheDocument();
  });

  it('无公开发布记录时关于页展示空态提示，有可用更新时导航项显示圆点', async () => {
    mockGetReleaseHistory.mockResolvedValueOnce([]);
    render(
      <SettingsDialog
        open
        onCancel={vi.fn()}
        appVersion="0.1.0"
        availableUpdate={SAMPLE_UPDATE}
        lastCheckedInfo={SAMPLE_UPDATE}
      />
    );

    expect(screen.getByTestId('settings-about-update-dot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关于' }));
    await waitFor(() => {
      expect(screen.getByText(/暂无公开发布记录|No public releases yet/)).toBeInTheDocument();
    });
  });
});
