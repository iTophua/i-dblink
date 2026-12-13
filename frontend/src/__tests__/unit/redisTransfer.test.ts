import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import {
  bigKeySize,
  bigKeyTypeSize,
  buildBigKeyOptions,
  buildExportOptions,
  buildImportOptions,
  defaultFileStem,
  exportExtension,
  exportNotes,
  exportStats,
  formatTTL,
  importNotes,
  importStats,
  parseBatchSize,
  parseOptionalInt,
  parseTopN,
} from '../../components/RedisBrowser/redisTransfer';

const fakeT = ((key: string, opts?: Record<string, unknown>) =>
  opts?.n !== undefined ? `${key}:${opts.n}` : key) as unknown as TFunction;

describe('redisTransfer helpers', () => {
  describe('parseOptionalInt', () => {
    it('treats empty or whitespace as 0 (not set)', () => {
      expect(parseOptionalInt('', 0)).toBe(0);
      expect(parseOptionalInt('   ', 1)).toBe(0);
    });

    it('accepts valid integers >= min', () => {
      expect(parseOptionalInt('0', 0)).toBe(0);
      expect(parseOptionalInt('42', 0)).toBe(42);
      expect(parseOptionalInt(' 100 ', 1)).toBe(100);
      expect(parseOptionalInt('-2', -5)).toBe(-2);
    });

    it('rejects values below min, floats, and non-numeric strings', () => {
      expect(parseOptionalInt('0', 1)).toBeNull();
      expect(parseOptionalInt('-1', 0)).toBeNull();
      expect(parseOptionalInt('1.5', 0)).toBeNull();
      expect(parseOptionalInt('abc', 0)).toBeNull();
      expect(parseOptionalInt('12abc', 0)).toBeNull();
      expect(parseOptionalInt('1e3', 0)).toBeNull();
      expect(parseOptionalInt('99999999999999999999', 0)).toBeNull();
    });
  });

  describe('parseBatchSize', () => {
    it('defaults to 200 when empty', () => {
      expect(parseBatchSize('')).toBe(200);
      expect(parseBatchSize('  ')).toBe(200);
    });

    it('accepts integers in 1..5000 and rejects out-of-range or invalid input', () => {
      expect(parseBatchSize('1')).toBe(1);
      expect(parseBatchSize('5000')).toBe(5000);
      expect(parseBatchSize('250')).toBe(250);
      expect(parseBatchSize('0')).toBeNull();
      expect(parseBatchSize('-1')).toBeNull();
      expect(parseBatchSize('5001')).toBeNull();
      expect(parseBatchSize('12.5')).toBeNull();
      expect(parseBatchSize('abc')).toBeNull();
    });
  });

  describe('parseTopN', () => {
    it('defaults to 100 when empty and enforces 1..1000', () => {
      expect(parseTopN('')).toBe(100);
      expect(parseTopN('1')).toBe(1);
      expect(parseTopN('1000')).toBe(1000);
      expect(parseTopN('0')).toBeNull();
      expect(parseTopN('1001')).toBeNull();
      expect(parseTopN('10.5')).toBeNull();
      expect(parseTopN('xyz')).toBeNull();
    });
  });

  describe('option builders & exportExtension', () => {
    it('builds export options with trimmed pattern fallback to *', () => {
      expect(
        buildExportOptions({
          db: 2,
          pattern: '  user:*  ',
          format: 'json',
          includeTtl: true,
          limit: 500,
          maxElementsPerKey: 100,
        })
      ).toEqual({
        db: 2,
        pattern: 'user:*',
        keys: null,
        format: 'json',
        includeTtl: true,
        limit: 500,
        maxElementsPerKey: 100,
      });

      expect(
        buildExportOptions({
          db: 0,
          pattern: '   ',
          format: 'commands',
          includeTtl: false,
          limit: 0,
          maxElementsPerKey: 0,
        }).pattern
      ).toBe('*');
    });

    it('maps export format to file extension', () => {
      expect(exportExtension('json')).toBe('json');
      expect(exportExtension('commands')).toBe('redis');
    });

    it('builds import options cleanly', () => {
      expect(
        buildImportOptions({
          path: '  /tmp/redis.json  ',
          db: 3,
          mode: 'skip',
          ttlMode: 'keep',
          flushDb: true,
          batchSize: 500,
        })
      ).toEqual({
        path: '/tmp/redis.json',
        db: 3,
        mode: 'skip',
        flushDb: true,
        ttlMode: 'keep',
        batchSize: 500,
      });
    });

    it('builds bigkey options with sampleCount 0 and fallback pattern *', () => {
      expect(
        buildBigKeyOptions({
          db: 1,
          pattern: '',
          topN: 50,
          useMemory: false,
          maxKeys: 10000,
        })
      ).toEqual({
        db: 1,
        pattern: '*',
        sampleCount: 0,
        topN: 50,
        useMemory: false,
        maxKeys: 10000,
      });
    });
  });

  describe('bigKeySize & bigKeyTypeSize', () => {
    it('uses memory when useMemory is true and memory > 0, else falls back to bytes', () => {
      expect(bigKeySize({ memory: 4096, bytes: 1024 }, true)).toBe(4096);
      expect(bigKeySize({ memory: 0, bytes: 1024 }, true)).toBe(1024);
      expect(bigKeySize({ memory: 4096, bytes: 1024 }, false)).toBe(1024);

      expect(bigKeyTypeSize({ memory: 8192, bytes: 2048 }, true)).toBe(8192);
      expect(bigKeyTypeSize({ memory: 0, bytes: 2048 }, true)).toBe(2048);
      expect(bigKeyTypeSize({ memory: 8192, bytes: 2048 }, false)).toBe(2048);
    });
  });

  describe('stats & notes formatters', () => {
    it('formats export stats and truncated note', () => {
      const stats = exportStats(
        { path: '/tmp/a.json', rows: 1234, bytes: 1536, duration_ms: 45, truncated: false },
        fakeT
      );
      expect(stats).toEqual([
        { label: 'common.redisTools.keysExported', value: '1,234' },
        { label: 'common.transfer.fileSize', value: '1.5 KB' },
        { label: 'common.transfer.duration', value: '45 ms' },
      ]);
      expect(
        exportNotes(
          { path: '/tmp/a.json', rows: 10, bytes: 100, duration_ms: 1, truncated: false },
          fakeT
        )
      ).toEqual([]);
      expect(
        exportNotes(
          { path: '/tmp/a.json', rows: 10, bytes: 100, duration_ms: 1, truncated: true },
          fakeT
        )
      ).toEqual([{ tone: 'info', text: 'common.transfer.truncatedNote' }]);
    });

    it('formats import stats with danger tone only when failed > 0', () => {
      const ok = importStats(
        {
          path: '/tmp/a.json',
          read: 10,
          inserted: 8,
          modified: 2,
          failed: 0,
          duration_ms: 1200,
          errors: [],
          aborted: false,
        },
        fakeT
      );
      expect(ok.find((s) => s.label === 'common.transfer.failedCount')?.tone).toBeUndefined();
      expect(
        importNotes(
          {
            path: '/tmp/a.json',
            read: 10,
            inserted: 10,
            modified: 0,
            failed: 0,
            duration_ms: 10,
            errors: [],
            aborted: false,
          },
          fakeT
        )
      ).toEqual([]);

      const partial = {
        path: '/tmp/a.json',
        read: 10,
        inserted: 7,
        modified: 0,
        failed: 3,
        duration_ms: 50,
        errors: ['err1'],
        aborted: true,
      };
      const partialStats = importStats(partial, fakeT);
      expect(partialStats.find((s) => s.label === 'common.transfer.failedCount')).toEqual({
        label: 'common.transfer.failedCount',
        value: '3',
        tone: 'danger',
      });
      expect(importNotes(partial, fakeT)).toEqual([
        { tone: 'warning', text: 'common.transfer.abortedNote' },
        { tone: 'warning', text: 'common.redisTools.importPartialFailed:3' },
      ]);
    });
  });

  describe('formatTTL', () => {
    it('formats persistent, seconds, minutes, and hours branches', () => {
      expect(formatTTL(-1, '永久')).toBe('永久');
      expect(formatTTL(-2, 'Never')).toBe('Never');
      expect(formatTTL(0, '永久')).toBe('0s');
      expect(formatTTL(59, '永久')).toBe('59s');
      expect(formatTTL(60, '永久')).toBe('1m 0s');
      expect(formatTTL(125, '永久')).toBe('2m 5s');
      expect(formatTTL(3599, '永久')).toBe('59m 59s');
      expect(formatTTL(3600, '永久')).toBe('1h 0m');
      expect(formatTTL(7384, '永久')).toBe('2h 3m');
    });
  });

  describe('defaultFileStem', () => {
    it('formats prefix and zero-padded local timestamp', () => {
      const date = new Date(2026, 0, 5, 9, 4, 7); // 2026-01-05 09:04:07
      expect(defaultFileStem('redis-db0', date)).toBe('redis-db0-20260105-090407');

      const date2 = new Date(2026, 11, 13, 18, 30, 59); // 2026-12-13 18:30:59
      expect(defaultFileStem('redis-db12', date2)).toBe('redis-db12-20261213-183059');
    });
  });
});
