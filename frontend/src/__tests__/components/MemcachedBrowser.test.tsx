import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { MemcachedBrowser } from '../../components/MemcachedBrowser';
import {
  mockMemcachedListKeys,
  mockMemcachedGetKey,
  mockMemcachedSetKey,
  mockMemcachedStats,
  mockMemcachedExecuteCommand,
} from '../setupTests';

beforeEach(() => {
  vi.clearAllMocks();
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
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
});

describe('MemcachedBrowser', () => {
  it('loads keys, displays selected item value, saves updates, and runs CLI commands', async () => {
    mockMemcachedListKeys.mockResolvedValue({
      keys: [{ key: 'user:1', size: 18, exp: 0, slab_id: 1, cas: 9 }],
      total_items: 1,
    });
    mockMemcachedGetKey.mockResolvedValue({
      key: 'user:1',
      value: '{"name":"Alice"}',
      flags: 0,
      bytes: 16,
      cas: 9,
      found: true,
    });
    mockMemcachedStats.mockResolvedValue({ version: '1.6.29', curr_items: '1' });
    mockMemcachedExecuteCommand.mockResolvedValue({
      output: 'VERSION 1.6.29',
      execution_time_ms: 1,
    });

    render(
      <App>
        <MemcachedBrowser connectionId="mc-1" />
      </App>
    );

    const keyNode = await screen.findByTestId('memcached-key-user:1');
    fireEvent.click(keyNode);

    await waitFor(() => {
      expect(mockMemcachedGetKey).toHaveBeenCalledWith('mc-1', 'user:1');
    });

    fireEvent.click(screen.getByTestId('memcached-save-btn'));
    await waitFor(() => {
      expect(mockMemcachedSetKey).toHaveBeenCalledWith(
        expect.objectContaining({ connection_id: 'mc-1', key: 'user:1' })
      );
    });

    // 切到 CLI 控制台执行命令
    fireEvent.click(screen.getByText(/Memcached CLI/i));
    const input = await screen.findByTestId('memcached-console-input');
    fireEvent.change(input, { target: { value: 'version' } });
    fireEvent.click(screen.getByTestId('memcached-console-run'));

    await waitFor(() => {
      expect(mockMemcachedExecuteCommand).toHaveBeenCalledWith('mc-1', 'version');
      expect(screen.getByText('VERSION 1.6.29')).toBeTruthy();
    });
  });
});
