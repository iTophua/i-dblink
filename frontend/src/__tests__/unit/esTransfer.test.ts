import { describe, it, expect } from 'vitest';
import type { ESReindexTaskStatus } from '../../types/api';
import {
  POLL_INTERVAL_MS,
  buildExportOptions,
  buildReindexOptions,
  defaultFileStem,
  isValidIndexName,
  parseBatchSize,
  parseJsonObjectField,
  parseOptionalInt,
  reindexPercent,
  reindexProcessed,
  reindexState,
  reindexStats,
} from '../../components/ElasticsearchBrowser/esTransfer';

function makeStatus(overrides: Partial<ESReindexTaskStatus> = {}): ESReindexTaskStatus {
  return {
    taskId: 'node-1:42',
    completed: false,
    total: 0,
    created: 0,
    updated: 0,
    noops: 0,
    versionConflicts: 0,
    failures: 0,
    tookMs: 0,
    runningTimeMs: 0,
    error: '',
    ...overrides,
  };
}

describe('esTransfer helpers', () => {
  it('exports the expected polling interval', () => {
    expect(POLL_INTERVAL_MS).toBe(1500);
  });

  describe('parseJsonObjectField', () => {
    it('treats empty or whitespace-only text as empty match_all', () => {
      expect(parseJsonObjectField('')).toEqual({ ok: true, value: '' });
      expect(parseJsonObjectField('   \n\t ')).toEqual({ ok: true, value: '' });
    });

    it('accepts valid JSON objects and trims surrounding whitespace', () => {
      expect(parseJsonObjectField('  { "term": { "status": "ok" } }  ')).toEqual({
        ok: true,
        value: '{ "term": { "status": "ok" } }',
      });
      expect(parseJsonObjectField('{}')).toEqual({ ok: true, value: '{}' });
    });

    it('rejects non-object JSON values and malformed JSON', () => {
      expect(parseJsonObjectField('[]').ok).toBe(false);
      expect(parseJsonObjectField('"hello"').ok).toBe(false);
      expect(parseJsonObjectField('123').ok).toBe(false);
      expect(parseJsonObjectField('null').ok).toBe(false);
      const bad = parseJsonObjectField('{ bad json');
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.message.length).toBeGreaterThan(0);
      }
    });
  });

  describe('parseOptionalInt & parseBatchSize', () => {
    it('parses empty values as 0 and enforces integer >= min', () => {
      expect(parseOptionalInt('', 0)).toBe(0);
      expect(parseOptionalInt('   ', 1)).toBe(0);
      expect(parseOptionalInt(null, 0)).toBe(0);
      expect(parseOptionalInt(undefined, 0)).toBe(0);
      expect(parseOptionalInt('0', 0)).toBe(0);
      expect(parseOptionalInt('0', 1)).toBeNull();
      expect(parseOptionalInt('250', 0)).toBe(250);
      expect(parseOptionalInt(250, 0)).toBe(250);
      expect(parseOptionalInt('-1', 0)).toBeNull();
      expect(parseOptionalInt(-5, 0)).toBeNull();
      expect(parseOptionalInt('12.5', 0)).toBeNull();
      expect(parseOptionalInt(12.5, 0)).toBeNull();
      expect(parseOptionalInt('1e3', 0)).toBeNull();
      expect(parseOptionalInt('abc', 0)).toBeNull();
    });

    it('parses batchSize within 1..10000 and falls back on empty', () => {
      expect(parseBatchSize('', 1000)).toBe(1000);
      expect(parseBatchSize('  ', 500)).toBe(500);
      expect(parseBatchSize(null, 1000)).toBe(1000);
      expect(parseBatchSize('1', 1000)).toBe(1);
      expect(parseBatchSize('10000', 1000)).toBe(10000);
      expect(parseBatchSize(2500, 1000)).toBe(2500);
      expect(parseBatchSize('0', 1000)).toBeNull();
      expect(parseBatchSize('-10', 1000)).toBeNull();
      expect(parseBatchSize('10001', 1000)).toBeNull();
      expect(parseBatchSize('50.5', 1000)).toBeNull();
      expect(parseBatchSize('xyz', 1000)).toBeNull();
    });
  });

  describe('isValidIndexName', () => {
    it('accepts valid lowercase ES index names', () => {
      expect(isValidIndexName('orders')).toBe(true);
      expect(isValidIndexName('orders-2026.12_v2')).toBe(true);
      expect(isValidIndexName('.hidden-index')).toBe(true);
      expect(isValidIndexName('a'.repeat(255))).toBe(true);
    });

    it('rejects empty, uppercase, bad prefixes, dots, forbidden characters, and >255 bytes', () => {
      expect(isValidIndexName('')).toBe(false);
      expect(isValidIndexName('Orders')).toBe(false);
      expect(isValidIndexName('myIndex')).toBe(false);
      expect(isValidIndexName('_internal')).toBe(false);
      expect(isValidIndexName('-leading')).toBe(false);
      expect(isValidIndexName('+plus')).toBe(false);
      expect(isValidIndexName('.')).toBe(false);
      expect(isValidIndexName('..')).toBe(false);
      for (const ch of ['\\', '/', '*', '?', '"', '<', '>', '|', ' ', ',', '#', ':']) {
        expect(isValidIndexName(`idx${ch}name`), `char ${JSON.stringify(ch)}`).toBe(false);
      }
      expect(isValidIndexName('a'.repeat(256))).toBe(false);
      // 86 个 3 字节中文字符 = 258 字节，超过 255 字节限制
      expect(isValidIndexName('测'.repeat(86))).toBe(false);
    });
  });

  describe('buildExportOptions & buildReindexOptions', () => {
    it('builds ESExportOptions with trimmed query and parsed limits', () => {
      expect(
        buildExportOptions({
          query: '  {"term":{"active":true}}  ',
          sourceOnly: true,
          maxDocs: '500',
          batchSize: '2000',
        })
      ).toEqual({
        query: '{"term":{"active":true}}',
        sourceOnly: true,
        maxDocs: 500,
        batchSize: 2000,
      });

      expect(
        buildExportOptions({
          query: '   ',
          sourceOnly: false,
          maxDocs: '',
          batchSize: '',
        })
      ).toEqual({
        query: '',
        sourceOnly: false,
        maxDocs: 0,
        batchSize: 1000,
      });
    });

    it('maps opType index -> "" and create -> "create" in ESReindexOptions', () => {
      expect(
        buildReindexOptions({
          query: '',
          opType: 'index',
          conflicts: 'proceed',
          pipeline: '  ',
          requireAlias: false,
          batchSize: '',
        })
      ).toEqual({
        query: '',
        destOpType: '',
        pipeline: '',
        conflicts: 'proceed',
        batchSize: 1000,
        requireAlias: false,
      });

      expect(
        buildReindexOptions({
          query: '{"match":{"env":"prod"}}',
          opType: 'create',
          conflicts: 'abort',
          pipeline: '  enrich-geo  ',
          requireAlias: true,
          batchSize: '500',
        })
      ).toEqual({
        query: '{"match":{"env":"prod"}}',
        destOpType: 'create',
        pipeline: 'enrich-geo',
        conflicts: 'abort',
        batchSize: 500,
        requireAlias: true,
      });
    });
  });

  describe('reindex progress & stats helpers', () => {
    it('computes processed count and clamped percentage (0 when total is 0)', () => {
      expect(reindexProcessed(makeStatus({ created: 10, updated: 5, noops: 2 }))).toBe(17);
      expect(reindexPercent(makeStatus({ total: 0, created: 5 }))).toBe(0);
      expect(reindexPercent(makeStatus({ total: 200, created: 40, updated: 10, noops: 0 }))).toBe(
        25
      );
      expect(reindexPercent(makeStatus({ total: 10, created: 15 }))).toBe(100);
    });

    it('derives running / done / failed state accurately', () => {
      expect(reindexState(makeStatus({ completed: false, error: 'ignored while running' }))).toBe(
        'running'
      );
      expect(reindexState(makeStatus({ completed: true, error: '' }))).toBe('done');
      expect(reindexState(makeStatus({ completed: true, error: '   ' }))).toBe('done');
      expect(
        reindexState(makeStatus({ completed: true, error: 'circuit_breaking_exception' }))
      ).toBe('failed');
    });

    it('builds outcome stats with warning/danger tones and prefers tookMs over runningTimeMs', () => {
      const t = (key: string) => key;
      const running = reindexStats(
        makeStatus({
          created: 1200,
          updated: 30,
          noops: 4,
          versionConflicts: 0,
          failures: 0,
          tookMs: 0,
          runningTimeMs: 3200,
        }),
        t
      );
      expect(running).toEqual([
        { label: 'common.esTransfer.createdCount', value: '1,200' },
        { label: 'common.esTransfer.updatedCount', value: '30' },
        { label: 'common.esTransfer.noopsCount', value: '4' },
        { label: 'common.esTransfer.conflictsCount', value: '0' },
        { label: 'common.esTransfer.failuresCount', value: '0' },
        { label: 'common.transfer.duration', value: '3.2 s' },
      ]);

      const withIssues = reindexStats(
        makeStatus({
          completed: true,
          created: 50,
          updated: 10,
          noops: 2,
          versionConflicts: 3,
          failures: 2,
          tookMs: 850,
          runningTimeMs: 9999,
        }),
        t
      );
      expect(withIssues[3]).toEqual({
        label: 'common.esTransfer.conflictsCount',
        value: '3',
        tone: 'warning',
      });
      expect(withIssues[4]).toEqual({
        label: 'common.esTransfer.failuresCount',
        value: '2',
        tone: 'danger',
      });
      expect(withIssues[5]).toEqual({
        label: 'common.transfer.duration',
        value: '850 ms',
      });
    });
  });

  describe('defaultFileStem', () => {
    it('formats prefix and timestamp cleanly', () => {
      const date = new Date(2026, 11, 13, 18, 30, 0);
      expect(defaultFileStem('orders', date)).toBe('orders-20261213-183000');
      expect(defaultFileStem('my/bad:idx', date)).toBe('my_bad_idx-20261213-183000');
      expect(defaultFileStem('   ', date)).toBe('index-20261213-183000');
    });
  });
});
