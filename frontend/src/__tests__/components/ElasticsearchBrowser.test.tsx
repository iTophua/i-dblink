import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { ElasticsearchBrowser } from '../../components/ElasticsearchBrowser';
import { ElasticsearchConsole } from '../../components/ElasticsearchBrowser/ElasticsearchConsole';
import {
  mockESListIndices,
  mockESSearch,
  mockESGetMapping,
  mockESRequest,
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

describe('ElasticsearchBrowser & ElasticsearchConsole', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockESListIndices.mockResolvedValue([
      {
        index: 'articles',
        health: 'green',
        status: 'open',
        docs_count: 12,
        store_size: '24kb',
        pri_shards: 1,
        rep_shards: 0,
        is_system: false,
      },
    ]);
    mockESSearch.mockResolvedValue({
      hits: [
        {
          id: 'doc-1',
          index: 'articles',
          score: 1.0,
          source_json: '{\n  "title": "Hello Elastic"\n}',
          source: { title: 'Hello Elastic' },
        },
      ],
      columns: ['_id', 'title'],
      total: 1,
      took_ms: 3,
      execution_time_ms: 5,
    });
    mockESGetMapping.mockResolvedValue({
      index: 'articles',
      mapping_json: '{"articles":{"mappings":{}}}',
      settings_json: '{}',
      fields: [{ name: 'title', type: 'text' }],
    });
    mockESRequest.mockResolvedValue({
      status_code: 200,
      body: '{\n  "status": "green"\n}',
      execution_time_ms: 2,
    });
  });

  it('lists indices, searches documents, and inspects mappings', async () => {
    render(
      <AntdApp>
        <ElasticsearchBrowser connectionId="es-1" initialIndex="articles" />
      </AntdApp>
    );

    await waitFor(() => {
      expect(mockESListIndices).toHaveBeenCalledWith('es-1');
      expect(mockESSearch).toHaveBeenCalledWith(
        expect.objectContaining({ connection_id: 'es-1', index: 'articles' })
      );
    });
    expect(await screen.findByText(/"Hello Elastic"/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Mapping'));
    await waitFor(() => {
      expect(mockESGetMapping).toHaveBeenCalledWith('es-1', 'articles');
    });
    expect(await screen.findByText('title')).toBeInTheDocument();
  });

  it('executes REST requests in ElasticsearchConsole', async () => {
    render(
      <AntdApp>
        <ElasticsearchConsole connectionId="es-1" />
      </AntdApp>
    );

    fireEvent.click(screen.getByTestId('es-console-run'));
    await waitFor(() => {
      expect(mockESRequest).toHaveBeenCalledWith('es-1', 'GET', '_cluster/health', '');
    });
    expect(await screen.findByText(/HTTP 200/)).toBeInTheDocument();
  });
});
