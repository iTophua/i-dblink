import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { MeilisearchBrowser } from '../../components/MeilisearchBrowser';
import {
  mockMeiliListIndices,
  mockMeiliSearch,
  mockMeiliGetSettings,
  mockMeiliUpdateSettings,
  mockMeiliRequest,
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

describe('MeilisearchBrowser', () => {
  it('runs full-text search, edits index settings, and sends REST console requests', async () => {
    mockMeiliListIndices.mockResolvedValue([
      { uid: 'movies', primary_key: 'id', number_of_documents: 2, is_indexing: false },
    ]);
    mockMeiliSearch.mockResolvedValue({
      hits: [
        {
          id: '1',
          doc: { id: '1', title: 'Interstellar', year: 2014 },
          doc_json: '{\n  "id": "1",\n  "title": "Interstellar"\n}',
        },
      ],
      columns: ['id', 'title', 'year'],
      estimated_total_hits: 1,
      processing_time_ms: 2,
      execution_time_ms: 4,
    });
    mockMeiliGetSettings.mockResolvedValue('{\n  "searchableAttributes": ["*"]\n}');
    mockMeiliUpdateSettings.mockResolvedValue(undefined);
    mockMeiliRequest.mockResolvedValue({
      status_code: 200,
      body: '{ "status": "available" }',
      execution_time_ms: 1,
    });

    render(
      <App>
        <MeilisearchBrowser connectionId="meili-1" initialIndex="movies" />
      </App>
    );

    expect(await screen.findByText('Interstellar')).toBeTruthy();

    fireEvent.change(screen.getByTestId('meili-search-input'), {
      target: { value: 'Interstellar' },
    });
    fireEvent.click(screen.getByTestId('meili-search-btn'));
    await waitFor(() => {
      expect(mockMeiliSearch).toHaveBeenCalledWith(
        expect.objectContaining({
          connection_id: 'meili-1',
          index: 'movies',
          query: 'Interstellar',
        })
      );
    });

    // 切到索引设置并保存
    fireEvent.click(screen.getByText(/索引设置|Settings/i));
    const settingsEditor = await screen.findByTestId('meili-settings-editor');
    fireEvent.change(settingsEditor, {
      target: { value: '{"filterableAttributes":["year"]}' },
    });
    fireEvent.click(screen.getByTestId('meili-save-settings-btn'));
    await waitFor(() => {
      expect(mockMeiliUpdateSettings).toHaveBeenCalledWith(
        'meili-1',
        'movies',
        '{"filterableAttributes":["year"]}'
      );
    });

    // 切到 REST 控制台发请求
    fireEvent.click(screen.getByText(/Meili REST/i));
    fireEvent.click(await screen.findByTestId('meili-console-send'));
    await waitFor(() => {
      expect(mockMeiliRequest).toHaveBeenCalled();
    });
  });
});
