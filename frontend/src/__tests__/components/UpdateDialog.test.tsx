import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
  cleanup,
  renderHook,
} from '@testing-library/react';
import { StrictMode, useState } from 'react';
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

// 与 MainLayout 相同的接线：更新流程状态统一放在 useAppUpdater，弹窗和状态栏只做展示
function UpdaterHarness({
  onUpdateChecked,
  onSkipVersion,
}: {
  onUpdateChecked?: (info: UpdateInfo) => void;
  onSkipVersion?: (version: string) => void;
} = {}) {
  const updater = useAppUpdater();
  const [open, setOpen] = useState(false);
  return (
    <>
      <StatusBar
        selectedConnectionId={null}
        connections={[]}
        selectedTable={null}
        appVersion={updater.appVersion}
        availableUpdate={updater.availableUpdate}
        pendingUpdate={updater.pendingUpdate}
        quickUpdateStatus={updater.quickUpdateStatus}
        downloadProgress={updater.downloadProgress}
        onQuickUpdate={() => {
          void updater.triggerQuickUpdate().then((outcome) => {
            if (outcome.openDialog) setOpen(true);
          });
        }}
        onOpenUpdateDialog={() => setOpen(true)}
      />
      <UpdateDialog
        open={open}
        onClose={() => {
          setOpen(false);
          updater.resetFinishedUpdate();
        }}
        initialInfo={updater.availableUpdate}
        lastCheckedInfo={updater.lastCheckedInfo}
        pendingUpdate={updater.pendingUpdate}
        externalStatus={updater.quickUpdateStatus}
        externalProgress={updater.downloadProgress}
        externalDownloadResult={updater.downloadResult}
        externalInstallResult={updater.installResult}
        externalFailure={updater.updateFailure}
        onStartDownload={updater.startUpdateDownload}
        onCancelDownload={updater.cancelUpdateDownload}
        onRetryInstall={updater.retryInstallUpdate}
        onInstallPending={updater.installPendingUpdate}
        onUpdateChecked={(info) => {
          updater.recordCheckedInfo(info);
          onUpdateChecked?.(info);
        }}
        onSkipVersion={(version) => {
          updater.skipVersion(version);
          onSkipVersion?.(version);
        }}
      />
    </>
  );
}

function mockProgressEvent(): (data: unknown) => void {
  let progressHandler: ((ev: { data: unknown }) => void) | undefined;
  vi.mocked(Events.On).mockImplementation((eventName, cb) => {
    if (eventName === 'update-download-progress') {
      progressHandler = cb as (ev: { data: unknown }) => void;
    }
    return vi.fn();
  });
  return (data: unknown) => progressHandler?.({ data });
}

describe('UpdateDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('发现新版本后支持完整下载、校验并触发安装重启', async () => {
    const emitProgress = mockProgressEvent();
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
    render(<UpdaterHarness onUpdateChecked={onChecked} />);

    // 点击状态栏版本号打开更新弹窗，未缓存检查结果时会自动检查一次
    fireEvent.click(screen.getByTestId('status-app-version'));

    // 展示版本号、资产信息与 Markdown 更新日志
    await waitFor(() => {
      expect(screen.getAllByText('v0.1.0').length).toBeGreaterThan(0);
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

    // 推送进度事件：弹窗与状态栏徽章同步展示进度
    act(() => {
      emitProgress({
        phase: 'downloading',
        downloaded: 9 * 1024 * 1024,
        total: 18 * 1024 * 1024,
        percent: 50,
        speed_bytes: 3 * 1024 * 1024,
      });
    });
    expect(screen.getAllByText(/50%/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('50%');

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
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    const pending: PendingUpdateInfo = {
      version: 'v0.2.0',
      asset_name: 'iDBLink-macos-arm64.zip',
      file_path: '/tmp/pending-update/iDBLink-macos-arm64.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
      ready_at: '2026-12-12T12:00:00Z',
    };
    mockGetPendingUpdate.mockResolvedValueOnce(pending);
    mockInstallPendingUpdate.mockResolvedValueOnce({
      action: 'restarting',
      message: '正在替换应用并重启到新版本...',
    });

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));

    const restartBtn = await screen.findByRole('button', {
      name: /立即重启更新|Restart to Update/,
    });
    fireEvent.click(restartBtn);
    await waitFor(() => {
      expect(mockInstallPendingUpdate).toHaveBeenCalledTimes(1);
      expect(screen.getByText('正在替换应用并重启到新版本...')).toBeInTheDocument();
    });
  });

  it('支持跳过当前版本与浏览器查看兜底', async () => {
    const onClose = vi.fn();
    const onSkip = vi.fn();

    render(
      <UpdateDialog open onClose={onClose} initialInfo={SAMPLE_UPDATE} onSkipVersion={onSkip} />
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
    expect(
      screen.queryByRole('button', { name: /立即下载更新|Download Update/ })
    ).not.toBeInTheDocument();
  });

  it('下载中点击取消会调用 CancelUpdateDownload，取消后状态栏不会停在下载中 0%', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    const emitProgress = mockProgressEvent();

    let rejectDownload!: (err: unknown) => void;
    mockDownloadUpdate.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDownload = reject;
        })
    );

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    act(() => {
      emitProgress({
        phase: 'downloading',
        downloaded: 5 * 1024 * 1024,
        total: 18 * 1024 * 1024,
        percent: 27,
        speed_bytes: 1024,
      });
    });
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('27%');

    fireEvent.click(screen.getByRole('button', { name: /取消下载|Cancel Download/ }));
    expect(mockCancelUpdateDownload).toHaveBeenCalledTimes(1);

    // 后端取消：先推 cancelled 事件，再让下载 Promise 拒绝
    await act(async () => {
      emitProgress({ phase: 'cancelled' });
      rejectDownload(new Error('context canceled'));
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /下载并更新|Download & Update/ })
      ).toBeInTheDocument();
      expect(screen.getByTestId('status-update-badge')).not.toHaveTextContent('下载中');
    });
  });

  it('关闭更新弹窗不取消下载，重新打开后仍显示实时进度', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    const emitProgress = mockProgressEvent();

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

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    act(() => {
      emitProgress({
        phase: 'downloading',
        downloaded: 10 * 1024 * 1024,
        total: 25 * 1024 * 1024,
        percent: 40,
        speed_bytes: 1024 * 1024,
      });
    });
    // 弹窗内的下载由状态栏左侧的版本徽章同步展示真实百分比
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('40%');

    // 关闭弹窗（右上角关闭按钮）：不取消下载，进度继续保留在状态栏
    const closeBtn = document.querySelector('.ant-modal-close') as HTMLElement;
    expect(closeBtn).toBeTruthy();
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByText(/正在下载更新包/)).not.toBeInTheDocument());
    expect(mockCancelUpdateDownload).not.toHaveBeenCalled();
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('40%');

    // 重新打开：直接恢复实时进度，而不是从 0 重新开始
    fireEvent.click(screen.getByTestId('status-app-version'));
    await waitFor(() => {
      expect(screen.getByText(/正在下载更新包/)).toBeInTheDocument();
      expect(screen.getByText(/10\.0 MB \/ 25\.0 MB/)).toBeInTheDocument();
    });
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('40%');

    act(() => {
      emitProgress({
        phase: 'downloading',
        downloaded: 20 * 1024 * 1024,
        total: 25 * 1024 * 1024,
        percent: 80,
        speed_bytes: 1024 * 1024,
      });
    });
    await waitFor(() => expect(screen.getByTestId('status-update-badge')).toHaveTextContent('80%'));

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
      expect(screen.getByText('正在替换应用并重启到新版本...')).toBeInTheDocument();
    });
  });

  it('安装完成且不重启应用时，关闭弹窗后重新打开可以再次下载', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    mockDownloadUpdate.mockResolvedValueOnce({
      file_path: '/tmp/idblink-update/iDBLink-macos.zip',
      asset_name: 'iDBLink-macos.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
    });
    mockInstallUpdate.mockResolvedValueOnce({
      action: 'revealed',
      message: '当前运行位置不支持自动覆盖，已在 Finder 中定位安装包',
    });

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    await waitFor(() => {
      expect(
        screen.getByText('当前运行位置不支持自动覆盖，已在 Finder 中定位安装包')
      ).toBeInTheDocument();
    });

    // 关闭弹窗时收尾回到空闲态，重新打开后可以再次下载更新
    const closeBtn = document.querySelector('.ant-modal-close') as HTMLElement;
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByText(/正在下载更新包/)).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('status-app-version'));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /下载并更新|Download & Update/ })
      ).toBeInTheDocument();
    });
  });

  it('开发模式 StrictMode 下自动检查不会被重复挂载打断', async () => {
    // StrictMode 会挂载 → 清理 → 再挂载，两次 effect 各发一次检查
    mockCheckForUpdate.mockResolvedValueOnce(SAMPLE_UPDATE).mockResolvedValueOnce(SAMPLE_UPDATE);
    render(
      <StrictMode>
        <UpdateDialog open onClose={vi.fn()} />
      </StrictMode>
    );
    await waitFor(() => {
      expect(screen.getByText('v0.2.0')).toBeInTheDocument();
    });
  });

  it('安装失败后关闭弹窗会收尾，重新打开可以重新下载', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    mockDownloadUpdate.mockResolvedValueOnce({
      file_path: '/tmp/idblink-update/iDBLink-macos.zip',
      asset_name: 'iDBLink-macos.zip',
      verified: true,
      can_auto_install: true,
      install_mode: 'replace_restart',
    });
    mockInstallUpdate.mockRejectedValueOnce(new Error('应用目录不可写'));

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    await waitFor(() => {
      expect(screen.getByText(/应用目录不可写/)).toBeInTheDocument();
    });

    const closeBtn = document.querySelector('.ant-modal-close') as HTMLElement;
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByText(/应用目录不可写/)).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('status-app-version'));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /下载并更新|Download & Update/ })
      ).toBeInTheDocument();
    });
  });

  it('下载失败后重新检查会清掉旧的失败提示', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    mockDownloadUpdate.mockRejectedValueOnce(new Error('网络中断'));

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));
    await waitFor(() => {
      expect(screen.getByText(/网络中断/)).toBeInTheDocument();
    });

    let resolveCheck!: (val: unknown) => void;
    mockCheckForUpdate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        })
    );
    fireEvent.click(screen.getByRole('button', { name: /重新检查|Recheck/ }));
    await waitFor(() => expect(mockCheckForUpdate).toHaveBeenCalled());
    await act(async () => {
      resolveCheck(SAMPLE_UPDATE);
    });
    await waitFor(() => {
      expect(screen.queryByText(/网络中断/)).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /下载并更新|Download & Update/ })
      ).toBeInTheDocument();
    });
  });

  it('服务端未给总大小时按更新信息里的安装包大小计算百分比', async () => {
    localStorage.setItem('idblink-update-last-info', JSON.stringify(SAMPLE_UPDATE));
    mockGetAppVersion.mockResolvedValue('0.1.0');
    const emitProgress = mockProgressEvent();
    mockDownloadUpdate.mockImplementationOnce(() => new Promise(() => {}));

    render(<UpdaterHarness />);
    fireEvent.click(screen.getByTestId('status-app-version'));
    fireEvent.click(await screen.findByRole('button', { name: /下载并更新|Download & Update/ }));

    act(() => {
      emitProgress({
        phase: 'downloading',
        downloaded: 9 * 1024 * 1024,
        total: 0,
        percent: 0,
        speed_bytes: 1024 * 1024,
      });
    });
    expect(screen.getByTestId('status-update-badge')).toHaveTextContent('50%');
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
