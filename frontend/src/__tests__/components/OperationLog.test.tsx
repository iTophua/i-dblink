import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import {
  mockGetConnectionHistory,
  mockListLogFiles,
  mockReadLogFile,
  mockGetLogLevel,
  mockSetLogLevel,
} from '../setupTests';
import '../../i18n';
import { OperationLog } from '../../components/OperationLog';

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

describe('OperationLog (Log Center)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays enriched audit records with connection name, database, duration, and SQL detail and supports filtering', async () => {
    mockGetConnectionHistory.mockResolvedValueOnce([
      {
        id: 'h1',
        connection_id: 'c1',
        connection_name: 'Prod MySQL',
        db_type: 'mysql',
        database_name: 'orders',
        action: 'query',
        detail: 'SELECT * FROM orders WHERE status = 1',
        duration_ms: 35,
        affected_rows: 12,
        success: true,
        error_message: '',
        created_at: '2026-12-13T10:00:00Z',
      },
      {
        id: 'h2',
        connection_id: 'c2',
        connection_name: 'Cache Redis',
        db_type: 'redis',
        database_name: 'db0',
        action: 'nosql',
        detail: 'SET user:1 ok',
        duration_ms: 4,
        affected_rows: 0,
        success: false,
        error_message: 'READONLY You cannot write against a read only replica',
        created_at: '2026-12-13T09:59:00Z',
      },
    ]);

    render(
      <AntdApp>
        <OperationLog open onClose={vi.fn()} />
      </AntdApp>
    );

    await waitFor(() => {
      expect(screen.getByText('Prod MySQL')).toBeInTheDocument();
      expect(screen.getByText('SELECT * FROM orders WHERE status = 1')).toBeInTheDocument();
      expect(screen.getByText('35ms')).toBeInTheDocument();
      expect(screen.getByText('Cache Redis')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/搜索连接|Search connection/);
    fireEvent.change(searchInput, { target: { value: 'READONLY' } });

    expect(screen.queryByText('Prod MySQL')).not.toBeInTheDocument();
    expect(screen.getByText('Cache Redis')).toBeInTheDocument();
  });

  it('switches to Diagnostic Logs tab, renders parsed lines, and toggles Debug mode', async () => {
    mockGetConnectionHistory.mockResolvedValueOnce([]);
    mockGetLogLevel.mockResolvedValueOnce('info');
    mockListLogFiles.mockResolvedValueOnce([
      { name: 'idblink-2026-12-13.log', size: 2048, mod_time: '2026-12-13T10:00:00Z', active: true },
    ]);
    mockReadLogFile.mockResolvedValue({
      filename: 'idblink-2026-12-13.log',
      file_size: 2048,
      total_lines: 2,
      matched_lines: 2,
      truncated: false,
      entries: [
        {
          line_no: 1,
          timestamp: '2026-12-13T10:00:00Z',
          level: 'INFO',
          message: 'iDBLink starting',
          raw: 'time=2026-12-13T10:00:00Z level=INFO msg="iDBLink starting"',
        },
        {
          line_no: 2,
          timestamp: '2026-12-13T10:00:01Z',
          level: 'ERROR',
          message: 'frontend: uncaught boom',
          raw: 'time=2026-12-13T10:00:01Z level=ERROR msg="frontend: uncaught boom"',
        },
      ],
    });

    render(
      <AntdApp>
        <OperationLog open onClose={vi.fn()} />
      </AntdApp>
    );

    const diagRadio = screen.getByRole('radio', { name: /系统诊断日志|Diagnostic Logs/ });
    fireEvent.click(diagRadio);

    await waitFor(() => {
      expect(mockListLogFiles).toHaveBeenCalled();
    });
    expect(mockGetLogLevel).toHaveBeenCalled();
    await waitFor(
      () => {
        expect(mockReadLogFile).toHaveBeenCalled();
      },
      { timeout: 3000 }
    );

    await waitFor(() => {
      expect(screen.getByText('iDBLink starting')).toBeInTheDocument();
      expect(screen.getByText('frontend: uncaught boom')).toBeInTheDocument();
    });

    const debugSwitch = screen.getByRole('switch', { name: /Debug 日志|Debug log/ });
    fireEvent.click(debugSwitch);

    await waitFor(() => {
      expect(mockSetLogLevel).toHaveBeenCalledWith('debug');
    });
  });
});
