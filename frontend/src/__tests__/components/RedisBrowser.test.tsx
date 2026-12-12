import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { RedisBrowser } from '../../components/RedisBrowser';
import {
  mockRedisListDatabases,
  mockRedisScanKeys,
  mockRedisGetKey,
  mockRedisSetKey,
  mockRedisExecuteCommand,
} from '../setupTests';

// jsdom 缺少 ResizeObserver、matchMedia 与 scrollIntoView
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView = vi.fn();
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

describe('RedisBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisListDatabases.mockResolvedValue([
      { index: 0, name: 'db0', keys: 2, expires: 1 },
      { index: 1, name: 'db1', keys: 0, expires: 0 },
    ]);
    mockRedisScanKeys.mockResolvedValue({
      keys: [
        { key: 'app:config', type: 'string', ttl: 120 },
        { key: 'app:user:1', type: 'hash', ttl: -1 },
      ],
      cursor: 0,
      has_more: false,
      db_size: 2,
    });
    mockRedisGetKey.mockResolvedValue({
      key: 'app:config',
      type: 'string',
      ttl: 120,
      length: 14,
      string_value: '{"env":"prod"}',
    });
    mockRedisSetKey.mockResolvedValue(undefined);
    mockRedisExecuteCommand.mockResolvedValue({
      output: 'PONG',
      execution_time_ms: 2,
    });
  });

  it('loads keys, inspects a string key, and saves edits', async () => {
    render(
      <AntdApp>
        <RedisBrowser connectionId="redis-1" database="db0" />
      </AntdApp>
    );

    await waitFor(() => {
      expect(mockRedisScanKeys).toHaveBeenCalledWith(
        expect.objectContaining({ connection_id: 'redis-1', db: 0, pattern: '*' })
      );
    });

    // 切到平铺列表以便直接点击完整 Key
    fireEvent.click(screen.getByLabelText(/Flat List|平铺列表/i));
    const keyRow = await screen.findByText('app:config');
    fireEvent.click(keyRow);

    await waitFor(() => {
      expect(mockRedisGetKey).toHaveBeenCalledWith('redis-1', 0, 'app:config');
    });

    const textarea = await screen.findByTestId('redis-string-textarea');
    fireEvent.change(textarea, { target: { value: '{"env":"staging"}' } });
    fireEvent.click(screen.getByTestId('redis-save-string'));

    await waitFor(() => {
      expect(mockRedisSetKey).toHaveBeenCalledWith(
        expect.objectContaining({
          connection_id: 'redis-1',
          db: 0,
          key: 'app:config',
          type: 'string',
          string_value: '{"env":"staging"}',
        })
      );
    });
  });

  it('switches to CLI Console and executes Redis commands', async () => {
    render(
      <AntdApp>
        <RedisBrowser connectionId="redis-1" database="db0" />
      </AntdApp>
    );

    await waitFor(() => expect(mockRedisScanKeys).toHaveBeenCalled());

    fireEvent.click(screen.getByText(/CLI Console|命令控制台/i));
    const input = await screen.findByTestId('redis-console-input');
    fireEvent.change(input, { target: { value: 'PING' } });
    fireEvent.click(screen.getByTestId('redis-console-run'));

    await waitFor(() => {
      expect(mockRedisExecuteCommand).toHaveBeenCalledWith('redis-1', 0, 'PING');
    });
    expect(await screen.findByText('PONG')).toBeInTheDocument();
  });
});
