/**
 * 连接监控面板的实时监控增强：
 * 1. 分段切换按库类型给不同的子页（Redis：服务器状态 / 活动会话 / 慢日志；ClickHouse 没有进程列表；PG 有进程列表）
 * 2. 服务器状态 = 实时采样：重点指标、指标表、信息行；采样失败给出错误；不支持的库退回老的状态页
 * 3. 活动会话：表格 + 确认后取消操作
 * 4. 慢日志：列表、已关闭时的提示
 * 5. 不在前台（isActive=false）不采样
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { ComponentProps } from 'react';
import { ConnectionMonitorPanel } from '../../components/ConnectionMonitor/ConnectionMonitorPanel';
import { useAppStore } from '../../stores/appStore';
import type { Connection } from '../../stores/appStore';
import {
  mockCancelMonitorOperation,
  mockGetMonitorActivity,
  mockGetMonitorSample,
  mockGetProcessList,
  mockGetRedisSlowLog,
  mockGetServerStatus,
} from '../setupTests';
import '../../i18n';

// 画布在 jsdom 里没有 2d 上下文：趋势图换成只报点数的占位
vi.mock('../../components/SQLEditor/QuickChart/QuickChartCanvas', () => ({
  QuickChartCanvas: (props: { data: { labels: unknown[] } }) => (
    <div data-testid="monitor-chart" data-points={props.data.labels.length} />
  ),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const connect = (id: string, dbType: string) =>
  ({
    id,
    name: `conn-${id}`,
    db_type: dbType,
    host: 'h',
    port: 1,
    username: 'u',
    status: 'connected',
    ssh_enabled: false,
    ssl_enabled: false,
    ssl_skip_verify: false,
  }) as unknown as Connection;

function redisSample() {
  return {
    dbType: 'redis',
    sampledAtMs: Date.now(),
    supported: true,
    gauges: [
      { key: 'connections.active', value: 3, unit: '' },
      { key: 'connections.max', value: 10000, unit: '' },
      { key: 'redis.blocked_clients', value: 2, unit: '' },
    ],
    counters: [{ key: 'total_commands', value: 1234, unit: '' }],
    info: [{ key: 'version', value: '7.2.4' }],
    warnings: [],
  };
}

function renderPanel(props: Partial<ComponentProps<typeof ConnectionMonitorPanel>> = {}) {
  return render(
    <AntdApp>
      <ConnectionMonitorPanel
        connectionId={props.connectionId ?? 'r1'}
        connectionName="redis-1"
        initialView="server"
        {...props}
      />
    </AntdApp>
  );
}

const optionNames = (): string[] =>
  screen
    .getAllByRole('radio')
    .map((input) => (input as HTMLInputElement).closest('label')?.textContent ?? '');

/** 点顶部的分段切换（选项里带图标，按名字模糊匹配） */
function switchView(name: string): void {
  fireEvent.click(screen.getByRole('radio', { name: new RegExp(name) }));
}

/** 在下拉里选一项（antd 6：展开要点 input[role="combobox"]） */
async function pickSelectOption(root: HTMLElement, optionText: string): Promise<void> {
  const combobox = root.querySelector('input[role="combobox"]');
  expect(combobox).toBeTruthy();
  await act(async () => {
    fireEvent.mouseDown(combobox as HTMLElement);
  });
  const option = await screen.findByText(
    (content) => typeof content === 'string' && content === optionText,
    {
      selector:
        '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
    }
  );
  await act(async () => {
    fireEvent.click(option);
  });
}

describe('ConnectionMonitorPanel 实时监控', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockGetMonitorSample.mockResolvedValue(redisSample());
    mockGetMonitorActivity.mockResolvedValue({
      supported: true,
      columns: ['id', 'addr', 'cmd'],
      rows: [],
      truncated: false,
      warnings: [],
    });
    mockGetRedisSlowLog.mockResolvedValue({ entries: [], disabled: false, limit: 128 });
  });

  it('Redis：服务器状态 / 活动会话 / 慢日志三个子页；服务器状态就是实时采样', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    renderPanel();
    expect(optionNames()).toEqual(['服务器状态', '活动会话', '慢日志']);

    const spot = await screen.findByTestId('monitor-spot-connections.active');
    expect(spot.textContent).toContain('当前连接数');
    expect(spot.textContent).toContain('3');
    expect(spot.textContent).toContain('上限 10,000');

    // 标准 / 扩展指标、计数器、信息行
    expect(screen.getByTestId('monitor-gauges').textContent).toContain('最大连接数');
    expect(screen.getByTestId('monitor-extended').textContent).toContain('阻塞客户端');
    expect(screen.getByTestId('monitor-counters').textContent).toContain('累计命令');
    expect(screen.getByTestId('monitor-counters').textContent).toContain('1,234');
    expect(screen.getByTestId('monitor-info').textContent).toContain('7.2.4');
    // 只有一个采样点：还画不出曲线
    expect(screen.getByTestId('monitor-trend-waiting')).toBeInTheDocument();
    expect(mockGetMonitorSample).toHaveBeenCalledWith('r1', null);
  });

  it('采样失败：显示错误，不留半截界面', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    mockGetMonitorSample.mockRejectedValue(new Error('NOAUTH'));
    renderPanel();
    const alert = await screen.findByTestId('monitor-error');
    expect(alert.textContent).toContain('NOAUTH');
    expect(screen.queryByTestId('monitor-spotlight')).toBeNull();
  });

  it('后端给的不完整（warnings）：提示部分指标未取到', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    mockGetMonitorSample.mockResolvedValue({
      ...redisSample(),
      warnings: ['serverStats unavailable: not authorized'],
    });
    renderPanel();
    const alert = await screen.findByTestId('monitor-warnings');
    expect(alert.textContent).toContain('serverStats unavailable: not authorized');
  });

  it('不支持实时采样的库：退回原来的服务器状态页', async () => {
    useAppStore.setState({ connections: [connect('r1', 'elasticsearch')] });
    mockGetMonitorSample.mockResolvedValue({
      ...redisSample(),
      dbType: 'elasticsearch',
      supported: false,
      gauges: [],
      counters: [],
      info: [],
    });
    mockGetServerStatus.mockResolvedValue({
      version: '8.13.4',
      uptime: '10 days',
      connections: { current: 1, max: 100, active: 1, idle: 0 },
    } as never);
    renderPanel();
    expect(await screen.findByTestId('monitor-fallback')).toBeInTheDocument();
    expect(await screen.findByText('8.13.4')).toBeInTheDocument();
    expect(screen.queryByTestId('monitor-spotlight')).toBeNull();
  });

  it('活动会话：列出会话，确认后才取消，操作 id 取自 id 列', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    mockGetMonitorActivity.mockResolvedValue({
      supported: true,
      columns: ['id', 'addr', 'cmd'],
      rows: [
        ['42', '127.0.0.1:51000', 'KEYS *'],
        ['', '127.0.0.1:51001', 'IDLE'],
      ],
      truncated: false,
      warnings: [],
    });
    renderPanel();
    await screen.findByTestId('monitor-spot-connections.active');
    switchView('活动会话');

    expect(await screen.findByText('KEYS *')).toBeInTheDocument();
    // antd 表头在测量行里会再渲染一份
    expect(screen.getAllByText('客户端 ID').length).toBeGreaterThan(0);
    // 没有操作 id 的行不能取消
    expect(screen.getByTestId('monitor-cancel-op-')).toBeDisabled();

    fireEvent.click(screen.getByTestId('monitor-cancel-op-42'));
    expect(screen.getAllByText('终止运行中的操作').length).toBeGreaterThan(0);
    expect(mockCancelMonitorOperation).not.toHaveBeenCalled();
    const okButton = document.querySelector('.ant-modal-confirm-btns .ant-btn-dangerous');
    fireEvent.click(okButton as HTMLElement);
    await waitFor(() => expect(mockCancelMonitorOperation).toHaveBeenCalledWith('r1', '', '42'));
  });

  it('活动会话加载失败 / 被截断：给出提示', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    mockGetMonitorActivity.mockResolvedValue({
      supported: true,
      columns: ['id', 'addr', 'cmd'],
      rows: [],
      truncated: true,
      warnings: ['CLIENT LIST failed: NOPERM'],
    });
    renderPanel();
    await screen.findByTestId('monitor-spot-connections.active');
    switchView('活动会话');
    expect(await screen.findByText('仅显示前 200 条')).toBeInTheDocument();
    expect(screen.getByText('部分指标未取到')).toBeInTheDocument();
    expect(screen.getByText('当前没有活动会话')).toBeInTheDocument();
  });

  it('慢日志：列出记录；服务端关掉慢日志时给出提示', async () => {
    useAppStore.setState({ connections: [connect('r1', 'valkey')] });
    mockGetRedisSlowLog.mockResolvedValue({
      entries: [
        {
          id: 7,
          timestamp: 1700000000,
          durationMs: 42000.5,
          command: 'SMEMBERS big:set',
          client: '127.0.0.1:51000',
          name: 'worker',
        },
      ],
      disabled: false,
      limit: 128,
    });
    renderPanel();
    await screen.findByTestId('monitor-spot-connections.active');
    switchView('慢日志');
    expect(await screen.findByText('SMEMBERS big:set')).toBeInTheDocument();
    expect(screen.getByTestId('monitor-slowlog').textContent).toContain('42 s');
    expect(screen.getByTestId('monitor-slowlog').textContent).toContain('127.0.0.1:51000');
    expect(mockGetRedisSlowLog).toHaveBeenCalledWith('r1', 128);

    cleanup();
    mockGetRedisSlowLog.mockResolvedValue({ entries: [], disabled: true, limit: 0 });
    renderPanel();
    await screen.findByTestId('monitor-spot-connections.active');
    switchView('慢日志');
    expect(await screen.findByTestId('monitor-slowlog-disabled')).toBeInTheDocument();
    expect(screen.getByTestId('monitor-slowlog-disabled').textContent).toContain('slowlog-max-len');
  });

  it('PostgreSQL：有进程管理和服务器状态，没有活动会话 / 慢日志；入口默认进进程管理', async () => {
    useAppStore.setState({ connections: [connect('p1', 'postgresql')] });
    mockGetProcessList.mockResolvedValue([]);
    renderPanel({ connectionId: 'p1', initialView: 'process' });
    expect(optionNames()).toEqual(['进程管理', '服务器状态']);
    await waitFor(() => expect(mockGetProcessList).toHaveBeenCalledWith('p1', null));
    expect(mockGetMonitorSample).not.toHaveBeenCalled();

    switchView('服务器状态');
    await screen.findByTestId('monitor-spot-connections.active');
    expect(screen.getByTestId('monitor-db-select')).toBeInTheDocument();
  });

  it('ClickHouse：没有进程管理，活动会话按 query_id 取消', async () => {
    useAppStore.setState({ connections: [connect('k1', 'clickhouse')] });
    mockGetMonitorActivity.mockResolvedValue({
      supported: true,
      columns: ['query_id', 'user', 'query'],
      rows: [['abc-1', 'default', 'SELECT sleep(3)']],
      truncated: false,
      warnings: [],
    });
    renderPanel({ connectionId: 'k1', initialView: 'process' });
    expect(optionNames()).toEqual(['服务器状态', '活动会话']);
    await screen.findByTestId('monitor-spot-connections.active');
    switchView('活动会话');
    expect(await screen.findByText('SELECT sleep(3)')).toBeInTheDocument();
    expect(screen.getByTestId('monitor-cancel-op-abc-1')).not.toBeDisabled();
  });

  it('不是当前标签页（isActive=false）时不采样', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    renderPanel({ isActive: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockGetMonitorSample).not.toHaveBeenCalled();
  });

  it('刷新间隔切到「手动」后不再自动采样', async () => {
    useAppStore.setState({ connections: [connect('r1', 'redis')] });
    renderPanel();
    await screen.findByTestId('monitor-spot-connections.active');
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(1);

    await pickSelectOption(screen.getByTestId('monitor-interval-select'), '手动');
    // 切换刷新间隔会立刻重采一次
    await waitFor(() => expect(mockGetMonitorSample).toHaveBeenCalledTimes(2));
    // 之后不再自动采（默认间隔是 2 秒，过了一个周期次数不变）
    await new Promise((resolve) => setTimeout(resolve, 2400));
    expect(mockGetMonitorSample).toHaveBeenCalledTimes(2);

    // 手动刷新仍然可以
    fireEvent.click(screen.getByTestId('monitor-refresh-btn'));
    await waitFor(() => expect(mockGetMonitorSample).toHaveBeenCalledTimes(3));
  });
});
