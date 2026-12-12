import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { MongoBrowser } from '../../components/MongoBrowser';
import { MongoConsole } from '../../components/MongoBrowser/MongoConsole';
import {
  mockMongoFindDocuments,
  mockMongoInsertDocument,
  mockMongoAggregate,
  mockMongoRunCommand,
  mockGetDatabases,
} from '../setupTests';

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

describe('MongoBrowser & MongoConsole', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDatabases.mockResolvedValue(['appdb', 'admin']);
    mockMongoFindDocuments.mockResolvedValue({
      documents: [
        {
          id_json: '{"$oid":"65f000000000000000000001"}',
          json: '{\n  "_id": { "$oid": "65f000000000000000000001" },\n  "name": "Alice",\n  "age": 30\n}',
          doc: { _id: { $oid: '65f000000000000000000001' }, name: 'Alice', age: 30 },
        },
      ],
      columns: ['_id', 'age', 'name'],
      total: 1,
      execution_time_ms: 4,
    });
    mockMongoInsertDocument.mockResolvedValue({ inserted_count: 1, inserted_ids: ['id1'] });
    mockMongoAggregate.mockResolvedValue({
      documents: [{ id_json: '"admin"', json: '{"_id":"admin","cnt":2}', doc: { _id: 'admin', cnt: 2 } }],
      columns: ['_id', 'cnt'],
      total: 1,
      execution_time_ms: 3,
    });
    mockMongoRunCommand.mockResolvedValue({
      output: '{\n  "ok": 1\n}',
      execution_time_ms: 2,
    });
  });

  it('loads documents, filters, and runs aggregation pipeline', async () => {
    render(
      <AntdApp>
        <MongoBrowser connectionId="mongo-1" database="appdb" collection="users" />
      </AntdApp>
    );

    await waitFor(() => {
      expect(mockMongoFindDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          connection_id: 'mongo-1',
          database: 'appdb',
          collection: 'users',
        })
      );
    });
    expect(await screen.findByText(/"Alice"/)).toBeInTheDocument();

    fireEvent.click(screen.getByText(/Aggregation|聚合管道/i));
    const runBtn = await screen.findByTestId('mongo-run-agg-btn');
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(mockMongoAggregate).toHaveBeenCalledWith(
        'mongo-1',
        'appdb',
        'users',
        expect.stringContaining('$match')
      );
    });
  });

  it('executes commands in MongoConsole', async () => {
    render(
      <AntdApp>
        <MongoConsole connectionId="mongo-1" database="appdb" availableDatabases={['appdb', 'admin']} />
      </AntdApp>
    );

    const input = screen.getByTestId('mongo-console-input');
    fireEvent.change(input, { target: { value: '{"ping": 1}' } });
    fireEvent.click(screen.getByTestId('mongo-console-run'));

    await waitFor(() => {
      expect(mockMongoRunCommand).toHaveBeenCalledWith('mongo-1', 'appdb', '{"ping": 1}');
    });
    expect(await screen.findByText(/"ok": 1/)).toBeInTheDocument();
  });
});
