import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { CouchDBBrowser } from '../../components/CouchDBBrowser';
import {
  mockCouchDBListDatabases,
  mockCouchDBListDocs,
  mockCouchDBFind,
  mockCouchDBPutDoc,
  mockCouchDBDeleteDoc,
  mockCouchDBRequest,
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

const aliceDoc = {
  id: 'user:alice',
  rev: '1-abc',
  doc: { _id: 'user:alice', _rev: '1-abc', type: 'user', name: 'Alice' },
  doc_json: '{\n  "_id": "user:alice",\n  "type": "user"\n}',
};

describe('CouchDBBrowser', () => {
  it('lists documents, opens one for editing and saves it back with its revision', async () => {
    mockCouchDBListDatabases.mockResolvedValue([
      { name: 'idblink_smoke', doc_count: 2, doc_del_count: 0, disk_size: 4096, is_system: false },
      { name: '_users', doc_count: 0, doc_del_count: 0, disk_size: 0, is_system: true },
    ]);
    mockCouchDBListDocs.mockResolvedValue({
      documents: [aliceDoc],
      columns: ['_id', '_rev', 'type', 'name'],
      total: 2,
      execution_time_ms: 1,
    });
    mockCouchDBPutDoc.mockResolvedValue({ id: 'user:alice', rev: '2-def' });

    render(
      <App>
        <CouchDBBrowser connectionId="couch-1" initialDatabase="idblink_smoke" />
      </App>
    );

    const row = await screen.findByTestId('couchdb-doc-user:alice');
    expect(mockCouchDBListDocs).toHaveBeenCalledWith({
      connection_id: 'couch-1',
      database: 'idblink_smoke',
      prefix: '',
      skip: 0,
      limit: 20,
    });
    fireEvent.click(row);

    const editor = await screen.findByTestId('couchdb-doc-editor');
    fireEvent.change(editor, {
      target: { value: '{"_id":"user:alice","_rev":"1-abc","name":"Alicia"}' },
    });
    fireEvent.click(screen.getByTestId('couchdb-save-btn'));

    await waitFor(() => {
      expect(mockCouchDBPutDoc).toHaveBeenCalledWith(
        'couch-1',
        'idblink_smoke',
        'user:alice',
        '{"_id":"user:alice","_rev":"1-abc","name":"Alicia"}'
      );
    });
  });

  it('runs a Mango query and renders the resulting rows', async () => {
    mockCouchDBListDatabases.mockResolvedValue([
      { name: 'shop', doc_count: 1, doc_del_count: 0, disk_size: 0, is_system: false },
    ]);
    mockCouchDBFind.mockResolvedValue({
      documents: [aliceDoc],
      columns: ['_id', '_rev', 'type', 'name'],
      total: 1,
      execution_time_ms: 3,
    });

    render(
      <App>
        <CouchDBBrowser connectionId="couch-1" initialDatabase="shop" />
      </App>
    );

    fireEvent.click(screen.getByText(/Mango|查找/i));
    fireEvent.change(screen.getByTestId('couchdb-mango-input'), {
      target: { value: '{"selector":{"type":"user"}}' },
    });
    fireEvent.click(screen.getByTestId('couchdb-mango-run'));

    await waitFor(() => {
      expect(mockCouchDBFind).toHaveBeenCalledWith(
        'couch-1',
        'shop',
        '{"selector":{"type":"user"}}'
      );
    });
  });

  it('deletes a document with its current revision and sends REST console requests', async () => {
    mockCouchDBListDatabases.mockResolvedValue([
      { name: 'shop', doc_count: 1, doc_del_count: 0, disk_size: 0, is_system: false },
    ]);
    mockCouchDBListDocs.mockResolvedValue({
      documents: [aliceDoc],
      columns: ['_id', '_rev'],
      total: 1,
      execution_time_ms: 1,
    });
    mockCouchDBDeleteDoc.mockResolvedValue(undefined);
    mockCouchDBRequest.mockResolvedValue({
      status_code: 200,
      body: '{ "couchdb": "Welcome" }',
      execution_time_ms: 1,
    });

    render(
      <App>
        <CouchDBBrowser connectionId="couch-1" initialDatabase="shop" />
      </App>
    );

    await screen.findByTestId('couchdb-doc-user:alice');
    fireEvent.click(screen.getByTestId('couchdb-doc-user:alice'));
    fireEvent.click(await screen.findByTestId('couchdb-delete-btn'));
    await waitFor(() => {
      expect(mockCouchDBDeleteDoc).toHaveBeenCalledWith('couch-1', 'shop', 'user:alice', '1-abc');
    });

    fireEvent.click(screen.getByText(/REST|控制台/i));
    const pathInput = await screen.findByTestId('couchdb-console-path');
    fireEvent.change(pathInput, { target: { value: '_all_dbs' } });
    fireEvent.click(screen.getByTestId('couchdb-console-send'));
    await waitFor(() => {
      expect(mockCouchDBRequest).toHaveBeenCalledWith('couch-1', 'GET', '_all_dbs', '');
    });
  });
});
