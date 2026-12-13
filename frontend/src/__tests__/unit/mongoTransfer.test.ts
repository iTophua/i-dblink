import { describe, it, expect } from 'vitest';
import {
  EXPORT_FORMATS,
  buildExportOptions,
  buildImportOptions,
  defaultFileStem,
  detectImportFormat,
  exportNotes,
  exportStats,
  importNotes,
  importStats,
  parseBatchSize,
  parseJsonObjectField,
  parseLimit,
  parseUpsertKeys,
  type TranslateFn,
} from '../../components/MongoBrowser/mongoTransfer';

const stubT: TranslateFn = (key, opts) =>
  opts && 'count' in opts ? `${key}:${String(opts.count)}` : key;

describe('mongoTransfer helpers', () => {
  it('exposes the supported export formats in order', () => {
    expect(EXPORT_FORMATS).toEqual([
      { value: 'jsonl', ext: 'jsonl' },
      { value: 'json', ext: 'json' },
      { value: 'csv', ext: 'csv' },
    ]);
  });

  describe('parseJsonObjectField', () => {
    it('accepts empty or whitespace-only strings as empty value', () => {
      expect(parseJsonObjectField('')).toEqual({ ok: true, value: '' });
      expect(parseJsonObjectField('   \n\t  ')).toEqual({ ok: true, value: '' });
    });

    it('accepts valid JSON objects and trims surrounding whitespace', () => {
      expect(parseJsonObjectField('  { "status": "active", "n": 1 }  ')).toEqual({
        ok: true,
        value: '{ "status": "active", "n": 1 }',
      });
    });

    it('rejects JSON arrays and primitive values', () => {
      for (const sample of ['[1, 2]', '[]', '"hello"', '42', 'true', 'null']) {
        const res = parseJsonObjectField(sample);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.message.length).toBeGreaterThan(0);
      }
    });

    it('rejects malformed JSON with a parse error message', () => {
      const res = parseJsonObjectField('{ status: "active" }');
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message.length).toBeGreaterThan(0);
    });
  });

  describe('parseLimit', () => {
    it('maps empty strings to 0 (unlimited) and positive integers to numbers', () => {
      expect(parseLimit('')).toBe(0);
      expect(parseLimit('   ')).toBe(0);
      expect(parseLimit('1')).toBe(1);
      expect(parseLimit(' 500 ')).toBe(500);
    });

    it('rejects 0, negative numbers, decimals, and non-numeric strings', () => {
      expect(parseLimit('0')).toBeNull();
      expect(parseLimit('-1')).toBeNull();
      expect(parseLimit('1.5')).toBeNull();
      expect(parseLimit('abc')).toBeNull();
      expect(parseLimit('1e3')).toBeNull();
    });
  });

  describe('buildExportOptions', () => {
    it('builds options with trimmed clauses and parsed limit', () => {
      expect(
        buildExportOptions({
          filter: '  ',
          projection: ' { "name": 1 } ',
          sort: '{ "_id": -1 }',
          limit: '100',
          format: 'csv',
        })
      ).toEqual({
        filter: '',
        projection: '{ "name": 1 }',
        sort: '{ "_id": -1 }',
        limit: 100,
        format: 'csv',
      });
    });

    it('falls back to limit 0 when limit text is empty', () => {
      expect(
        buildExportOptions({
          filter: '',
          projection: '',
          sort: '',
          limit: '',
          format: 'jsonl',
        })
      ).toEqual({
        filter: '',
        projection: '',
        sort: '',
        limit: 0,
        format: 'jsonl',
      });
    });
  });

  describe('detectImportFormat', () => {
    it('detects format case-insensitively from file extension', () => {
      expect(detectImportFormat('/tmp/orders.jsonl')).toBe('jsonl');
      expect(detectImportFormat('/tmp/orders.NDJSON')).toBe('jsonl');
      expect(detectImportFormat('C:\\data\\orders.JSON')).toBe('json');
      expect(detectImportFormat('orders.Csv')).toBe('csv');
    });

    it('returns empty string (auto) for unknown or missing extensions', () => {
      expect(detectImportFormat('/tmp/orders.txt')).toBe('');
      expect(detectImportFormat('/tmp/orders')).toBe('');
      expect(detectImportFormat('')).toBe('');
    });
  });

  describe('parseUpsertKeys', () => {
    it('trims, removes empties, deduplicates in order, and defaults to ["_id"]', () => {
      expect(parseUpsertKeys(' email , tenant_id , email , , code ')).toEqual([
        'email',
        'tenant_id',
        'code',
      ]);
      expect(parseUpsertKeys('')).toEqual(['_id']);
      expect(parseUpsertKeys(' , ,  ')).toEqual(['_id']);
    });
  });

  describe('parseBatchSize', () => {
    it('defaults empty to 500 and accepts integers in 1..5000', () => {
      expect(parseBatchSize('')).toBe(500);
      expect(parseBatchSize('  ')).toBe(500);
      expect(parseBatchSize('1')).toBe(1);
      expect(parseBatchSize('5000')).toBe(5000);
      expect(parseBatchSize(' 250 ')).toBe(250);
    });

    it('rejects out-of-range or non-integer values', () => {
      expect(parseBatchSize('0')).toBeNull();
      expect(parseBatchSize('-10')).toBeNull();
      expect(parseBatchSize('5001')).toBeNull();
      expect(parseBatchSize('12.5')).toBeNull();
      expect(parseBatchSize('abc')).toBeNull();
    });
  });

  describe('buildImportOptions', () => {
    it('sets upsertKeys to null in insert mode and parsed list in upsert mode', () => {
      expect(
        buildImportOptions({
          path: '/tmp/a.jsonl',
          format: 'jsonl',
          mode: 'insert',
          upsertKeys: 'email',
          stopOnError: false,
          dropFirst: false,
          batchSize: '500',
        })
      ).toEqual({
        path: '/tmp/a.jsonl',
        format: 'jsonl',
        mode: 'insert',
        upsertKeys: null,
        stopOnError: false,
        dropFirst: false,
        batchSize: 500,
      });

      expect(
        buildImportOptions({
          path: '/tmp/a.csv',
          format: 'csv',
          mode: 'upsert',
          upsertKeys: 'email, tenant_id, email',
          stopOnError: true,
          dropFirst: true,
          batchSize: '1000',
        })
      ).toEqual({
        path: '/tmp/a.csv',
        format: 'csv',
        mode: 'upsert',
        upsertKeys: ['email', 'tenant_id'],
        stopOnError: true,
        dropFirst: true,
        batchSize: 1000,
      });
    });
  });

  describe('exportStats & exportNotes', () => {
    it('maps TransferResult into formatted stats and truncated note', () => {
      const stats = exportStats(
        { path: '/tmp/a.jsonl', rows: 1234, bytes: 2048, duration_ms: 1500, truncated: true },
        stubT
      );
      expect(stats).toEqual([
        { label: 'common.mongoTransfer.exportedDocs', value: '1,234' },
        { label: 'common.transfer.fileSize', value: '2 KB' },
        { label: 'common.transfer.duration', value: '1.5 s' },
      ]);

      expect(
        exportNotes(
          { path: '/tmp/a.jsonl', rows: 10, bytes: 100, duration_ms: 5, truncated: true },
          stubT
        )
      ).toEqual([{ tone: 'info', text: 'common.mongoTransfer.exportTruncatedNote' }]);

      expect(
        exportNotes(
          { path: '/tmp/a.jsonl', rows: 10, bytes: 100, duration_ms: 5, truncated: false },
          stubT
        )
      ).toEqual([]);
    });
  });

  describe('importStats & importNotes', () => {
    it('highlights failed count in danger tone and picks the right note', () => {
      const okStats = importStats(
        {
          path: '/tmp/a.jsonl',
          read: 100,
          inserted: 80,
          modified: 20,
          failed: 0,
          duration_ms: 420,
          errors: [],
          aborted: false,
        },
        stubT
      );
      expect(okStats[3]).toEqual({ label: 'common.transfer.failedCount', value: '0' });
      expect(
        importNotes(
          {
            path: '/tmp/a.jsonl',
            read: 100,
            inserted: 100,
            modified: 0,
            failed: 0,
            duration_ms: 10,
            errors: [],
            aborted: false,
          },
          stubT
        )
      ).toEqual([]);

      const partialStats = importStats(
        {
          path: '/tmp/a.jsonl',
          read: 10,
          inserted: 8,
          modified: 0,
          failed: 2,
          duration_ms: 80,
          errors: ['line 3: bad'],
          aborted: false,
        },
        stubT
      );
      expect(partialStats[3]).toEqual({
        label: 'common.transfer.failedCount',
        value: '2',
        tone: 'danger',
      });
      expect(
        importNotes(
          {
            path: '/tmp/a.jsonl',
            read: 10,
            inserted: 8,
            modified: 0,
            failed: 2,
            duration_ms: 80,
            errors: ['line 3: bad'],
            aborted: false,
          },
          stubT
        )
      ).toEqual([{ tone: 'warning', text: 'common.mongoTransfer.importFailedNote:2' }]);

      expect(
        importNotes(
          {
            path: '/tmp/a.jsonl',
            read: 10,
            inserted: 0,
            modified: 0,
            failed: 1,
            duration_ms: 80,
            errors: ['aborted'],
            aborted: true,
          },
          stubT
        )
      ).toEqual([{ tone: 'danger', text: 'common.transfer.abortedNote' }]);
    });
  });

  describe('defaultFileStem', () => {
    it('formats prefix and timestamp and sanitizes unsafe characters', () => {
      const date = new Date(2026, 11, 13, 18, 30, 5);
      expect(defaultFileStem('orders', date)).toBe('orders-20261213-183005');
      expect(defaultFileStem(' user/orders:v2 ', date)).toBe('user_orders_v2-20261213-183005');
      expect(defaultFileStem('///', date)).toBe('collection-20261213-183005');
    });
  });
});
