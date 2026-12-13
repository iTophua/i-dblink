import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, renderHook } from '@testing-library/react';
import { Browser, Events } from '@wailsio/runtime';
import {
  mockCheckForUpdate,
  mockDownloadUpdate,
  mockInstallUpdate,
  mockStageUpdate,
  mockGetPendingUpdate,
  mockInstallPendingUpdate,
  mockGetAppVersion,
  mockCancelUpdateDownload,
} from '../setupTests';
import '../../i18n';
import { UpdateDialog } from '../../components/UpdateDialog';
import { StatusBar } from '../../components/StatusBar';
import { useAppUpdater } from '../../hooks/useAppUpdater';
import type { PendingUpdateInfo, UpdateInfo } from '../../api';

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
  release_notes: '## 本次更新\n- 支持应用内下载与自动重启\n- 修复若干已知问题',
  download_url: 'https://github.com/iTophua/i-dblink/releases/tag/v0.2.0',
  asset_name: 'iDBLink-macos.zip',
  asset_url: 'https://github.com/iTophua/i-dblink/releases/download/v0.2.0/iDBLink-macos.zip',
  asset_size: 18 * 1024 * 1024,
  checksum_url: 'https://github.com/iTophua/i-dblink/releases/download/v0.2.0/checksums.txt',
  can_auto_install: true,
  install_mode: 'replace_restart',
  published_at: '2026-12-12T08:00:00Z',
};

describe('UpdateDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('发现新版本后支持完整下载、校验并触发安装重启', async () => {
    let progressHandler: ((ev: { data: unknown }) => void) | undefined;
    vi.mocked(Events.On).mockImplementation((eventName, cb) => {
      if (eventName === 'update-download-progress') {
        progressHandler = cb as (ev: { data: unknown }) => void;
      }
      return vi.fn();
    });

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
    render(<UpdateDialog open onClose={vi.fn()} onUpdateChecked={onChecked} />);

    // 展示版本号、资产信息与 Markdown 更新日志
    await waitFor(() => {
      expect(screen.getByText('v0.1.0')).toBeInTheDocument();
      expect(screen.getByText('v0.2.0')).toBeInTheDocument();
    });
    expect(screen.getByText(/iDBLink-macos\.zip/)).toBeInTheDocument();
    expect(screen.getByText('支持应用内下载与自动重启')).toBeInTheDocument();
    expect(onChecked).toHaveBeenCalledWith(SAMPLE_UPDATE);

    // 点击「下载并更新」
    fireEvent.click(screen.getByRole('button', { name: /下载并更新|Download & Update/ }));
    expect(mockDownloadUpdate).toHaveBeenCalledWith(
      SAMPLE_UPDATE.asset_url,
      SAMPLE_UPDATE.asset_name,
      SAMPLE_UPDATE.checksum_url
    );

    // 推送进度事件
    act(() => {
      progressHandler?.({
        data: {
          phase: 'downloading',
          downloaded: 9 * 1024 * 1024,
          total: 18 * 1024 * 1024,
          percent: 50,
          speed_bytes: 3 * 1024 * 1024,
        },
      });
    });
    expect(screen.getByText(/50%/)).toBeInTheDocument();

    // 完成下载与 SHA256 校验后自动直接触发安装重启（无需再次点击）
    await act(async () => {
      resolveDownload({
        file_path: '/tmp/idblink-update/iDBLink-macos.zip',
        asset_name: 'iDBLink-macos.zip',
        verified: true,
        can_auto_install: true,
        install_mode: 'replace_restart',
      });
    });

    await waitFor(() => {
      expect(mockInstallUpdate).toHaveBeenCalledWith('/tmp/idblink-update/iDBLink-macos.zip');
      expect(screen.getByText(/SHA256 已校验|SHA256 Verified/)).toBeInTheDocument();
      expect(screen.getByText('正在替换应用并重启到新版本...')).toBeInTheDocument();
    });
  });

  it('已后台暂存更新时直接展示立即重启更新按钮', async () => {
    const pending: PendingUpdateInfo = {
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos-arm64.zip',
      file_path: '/tmp/pending-update/iDBLink-macos-arm64.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-12T12:00:00Z',
    };
    mockInstallPendingUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: '正在替换应用并重启到新版本...',
    });

    render(
      <UpdateDialog open onClose={vi.fn()} initialInfo={SAMPLE_UPDATE} pendingUpdate={pending} />
    );

    fireEvent.click(screen.getByRole('button', { name: /立即重启更新|Restart to Update/ }));
    await waitFor(() => {
      expect(mockInstallPendingUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it('支持跳过当前版本与浏览器查看兜底', async () => {
    const onClose = vi.fn();
    const onSkip = vi.fn();

    render(
      <UpdateDialog
        open
        onClose={onClose}
        initialInfo={SAMPLE_UPDATE}
        onSkipVersion={onSkip}
      />
    );

    // 复用 initialInfo，不应重复发检查请求
    expect(mockCheckForUpdate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /在浏览器查看|Open on GitHub/ }));
    expect(Browser.OpenURL).toHaveBeenCalledWith(SAMPLE_UPDATE.download_url);

    fireEvent.click(screen.getByRole('button', { name: /跳过此版本|Skip This Version/ }));
    expect(onSkip).toHaveBeenCalledWith('v0.2.0');
    expect(onClose).toHaveBeenCalled();
  });

  it('已是最新版本时不显示下载按钮', async () => {
    mockCheckForUpdate.mockResolvedValueOnce({
      ...SAMPLE_UPDATE,
      latest_version: 'v0.1.0',
      has_update: false,
    });

    render(<UpdateDialog open onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText(/当前已是最新版本|already on the latest/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /立即下载更新|Download Update/ })).not.toBeInTheDocument();
  });

  it('下载中点击取消会调用 CancelUpdateDownload', async () => {
    mockDownloadUpdate.mockImplementationOnce(() => new Promise(() => {}));

    render(<UpdateDialog open onClose={vi.fn()} initialInfo={SAMPLE_UPDATE} />);
    fireEvent.click(screen.getByRole('button', { name: /下载并更新|Download & Update/ }));
    fireEvent.click(screen.getByRole('button', { name: /取消下载|Cancel Download/ }));

    expect(mockCancelUpdateDownload).toHaveBeenCalledTimes(1);
  });
});

describe('StatusBar version & update badge', () => {
  afterEach(() => {
    cleanup();
  });

  it('显示后端真实版本号并在有更新时显示可点击更新徽章', () => {
    const onOpen = vi.fn();
    const { rerender } = render(
      <StatusBar
        selectedConnectionId={null}
        connections={[]}
        selectedTable={null}
        appVersion="0.2.3"
        availableUpdate={null}
        onOpenUpdateDialog={onOpen}
      />
    );

    const verBtn = screen.getByTestId('status-app-version');
    expect(verBtn).toHaveTextContent('v0.2.3');
    fireEvent.click(verBtn);
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(
      <StatusBar
        selectedConnectionId={null}
        connections={[]}
        selectedTable={null}
        appVersion="0.2.3"
        availableUpdate={SAMPLE_UPDATE}
        onOpenUpdateDialog={onOpen}
      />
    );

    const badge = screen.getByTestId('status-update-badge');
    expect(badge).toHaveTextContent('v0.2.0');
    // 当前版本号依然保留在右侧，方便查看版本与更新日志
    expect(screen.getByTestId('status-app-version')).toHaveTextContent('v0.2.3');
    fireEvent.click(badge);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('状态栏更新按钮在有 onQuickUpdate 时直接触发更新，后台就绪与下载进度状态均清晰展示', () => {
    const onOpen = vi.fn();
    const onQuick = vi.fn();
    const pending: PendingUpdateInfo = {
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos.zip',
      file_path: '/tmp/iDBLink-macos.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-13T10:00:00Z',
    };

    const { rerender } = render(
      <StatusBar
        selectedConnectionId={null}
        connections={[]}
        selectedTable={null}
        appVersion="0.1.1"
        availableUpdate={SAMPLE_UPDATE}
        pendingUpdate={pending}
        onQuickUpdate={onQuick}
        onOpenUpdateDialog={onOpen}
      />
    );

    const badge = screen.getByTestId('status-update-badge');
    expect(badge).toHaveTextContent(/重启更新|Restart/i);
    expect(screen.getByTestId('status-app-version')).toHaveTextContent('v0.1.1');
    fireEvent.click(badge);
    expect(onQuick).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    // 下载中展示百分比进度，点击可打开详情弹窗
    rerender(
      <StatusBar
        selectedConnectionId={null}
        connections={[]}
        selectedTable={null}
        appVersion="0.1.1"
        availableUpdate={SAMPLE_UPDATE}
        quickUpdateStatus="downloading"
        downloadProgress={{
          phase: 'downloading',
          downloaded: 45,
          total: 100,
          percent: 45,
          speed_bytes: 1024,
        }}
        onQuickUpdate={onQuick}
        onOpenUpdateDialog={onOpen}
      />
    );
    const progressBadge = screen.getByTestId('status-update-badge');
    expect(progressBadge).toHaveTextContent('45%');
    fireEvent.click(progressBadge);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('useAppUpdater', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('启动后读取版本并延迟静默检查更新，自动后台下载暂存，跳过该版本后隐藏提示', async () => {
    mockGetAppVersion.mockResolvedValueOnce('0.1.0');
    mockGetPendingUpdate.mockResolvedValueOnce(null);
    mockCheckForUpdate.mockResolvedValueOnce(SAMPLE_UPDATE);
    mockStageUpdate.mockResolvedValueOnce({
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos.zip',
      file_path: '/tmp/pending-update/iDBLink-macos.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-12T12:00:00Z',
    });

    const { result } = renderHook(() => useAppUpdater());

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.appVersion).toBe('0.1.0');
    expect(mockCheckForUpdate).not.toHaveBeenCalled();

    // 推进 4 秒触发静默检查与自动后台下载暂存
    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCheckForUpdate).toHaveBeenCalledTimes(1);
    expect(mockStageUpdate).toHaveBeenCalledWith(
      'v0.2.0',
      SAMPLE_UPDATE.asset_url,
      SAMPLE_UPDATE.asset_name,
      SAMPLE_UPDATE.checksum_url
    );
    expect(result.current.availableUpdate?.latest_version).toBe('v0.2.0');
    expect(result.current.pendingUpdate?.version).toBe('v0.2.0');

    // 跳过 v0.2.0 后状态栏提醒隐藏
    act(() => {
      result.current.skipVersion('v0.2.0');
    });
    expect(result.current.availableUpdate).toBeNull();
  });

  it('triggerQuickUpdate：后台已就绪时直接重启安装，未下载时直接下载并安装', async () => {
    // 场景 1：后台已自动下载暂存 → 直接调 installPendingUpdate，不重复下载
    mockGetAppVersion.mockResolvedValueOnce('0.1.0');
    mockGetPendingUpdate.mockResolvedValueOnce({
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos.zip',
      file_path: '/tmp/pending/iDBLink-macos.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-13T10:00:00Z',
    });
    mockInstallPendingUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: 'restarting',
    });

    const { result, unmount } = renderHook(() => useAppUpdater());
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      const outcome = await result.current.triggerQuickUpdate();
      expect(outcome.ok).toBe(true);
    });
    expect(mockInstallPendingUpdate).toHaveBeenCalledTimes(1);
    expect(mockDownloadUpdate).not.toHaveBeenCalled();
    unmount();

    // 场景 2：未暂存但有可用更新 → 一键触发下载 + 自动安装
    vi.clearAllMocks();
    localStorage.clear();
    mockGetAppVersion.mockResolvedValueOnce('0.1.0');
    mockGetPendingUpdate.mockResolvedValueOnce(null);
    mockDownloadUpdate.mockResolvedValueOnce({
      file_path: '/tmp/dl/iDBLink-macos.zip',
      asset_name: 'iDBLink-macos.zip',
      size: 1024,
      sha256: 'abc',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
    });
    mockInstallUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: 'restarting',
    });

    const { result: r2 } = renderHook(() => useAppUpdater());
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      r2.current.recordCheckedInfo(SAMPLE_UPDATE);
    });

    await act(async () => {
      const outcome = await r2.current.triggerQuickUpdate();
      expect(outcome.ok).toBe(true);
    });
    expect(mockDownloadUpdate).toHaveBeenCalledWith(
      SAMPLE_UPDATE.asset_url,
      SAMPLE_UPDATE.asset_name,
      SAMPLE_UPDATE.checksum_url
    );
    expect(mockInstallUpdate).toHaveBeenCalledWith('/tmp/dl/iDBLink-macos.zip');
  });
});
