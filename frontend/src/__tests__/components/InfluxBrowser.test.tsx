import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { InfluxBrowser } from '../../components/InfluxBrowser';
import {
  mockInfluxListBuckets,
  mockInfluxListMeasurements,
  mockInfluxQuery,
  mockInfluxWrite,
} from '../setupTests';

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
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

describe('InfluxBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInfluxListBuckets.mockResolvedValue([
      { id: 'b1', name: 'metrics', type: 'user', retention_seconds: 0 },
    ]);
    mockInfluxListMeasurements.mockResolvedValue(['cpu', 'mem']);
    mockInfluxQuery.mockResolvedValue({
      columns: ['_time', '_measurement', '_field', '_value'],
      rows: [['2026-01-01T00:00:00Z', 'cpu', 'usage', '64.5']],
      raw_csv: '_time,_value\n2026-01-01T00:00:00Z,64.5',
      execution_time_ms: 4,
    });
    mockInfluxWrite.mockResolvedValue(undefined);
  });

  it('lists buckets/measurements and runs Flux query on measurement click', async () => {
    render(
      <AntdApp>
        <InfluxBrowser connectionId="influx-1" initialBucket="metrics" />
      </AntdApp>
    );

    const measItem = await screen.findByText('cpu');
    fireEvent.click(measItem);

    await waitFor(() => {
      expect(mockInfluxQuery).toHaveBeenCalledWith(
        'influx-1',
        expect.stringContaining('r._measurement == "cpu"')
      );
    });
    expect(await screen.findByText('64.5')).toBeInTheDocument();
  });

  it('writes Line Protocol points', async () => {
    render(
      <AntdApp>
        <InfluxBrowser connectionId="influx-1" initialBucket="metrics" />
      </AntdApp>
    );

    await screen.findByText('cpu');
    fireEvent.click(screen.getByText(/Write|写入/i));
    fireEvent.click(await screen.findByTestId('influx-write-btn'));

    await waitFor(() => {
      expect(mockInfluxWrite).toHaveBeenCalledWith(
        'influx-1',
        'metrics',
        expect.stringContaining('cpu,host=server01'),
        'ns'
      );
    });
  });
});
