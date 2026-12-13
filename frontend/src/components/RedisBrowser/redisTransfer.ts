/**
 * Redis / Valkey 导出、导入与 BigKey 分析弹窗共用的纯函数与类型。
 *
 * 与 UI 组件分开，方便单元测试直接覆盖输入校验、选项拼装和结果统计，
 * 同时避免 .tsx 文件导出非组件触发 react-refresh 告警。
 */
import type { TFunction } from 'i18next';
import type {
  ImportResult,
  RedisBigKey,
  RedisBigKeyOptions,
  RedisBigKeyTypeStat,
  RedisExportOptions,
  RedisImportOptions,
  TransferResult,
} from '../../types/api';
import type { OutcomeStat, OutcomeTone } from '../TransferDialog';
import { formatBytes, formatCount, formatDurationMs } from '../../utils/formatUnits';

export interface RedisDbOption {
  index: number;
  label: string;
}

export type RedisExportFormat = 'json' | 'commands';
export type RedisImportMode = 'overwrite' | 'skip';
export type RedisImportTtlMode = 'file' | 'keep' | 'none';

export interface OutcomeNote {
  tone: OutcomeTone;
  text: string;
}

/** 与 RedisBrowser 左侧键列表一致的类型标签色 */
export const REDIS_TYPE_TAG_COLORS: Record<string, string> = {
  string: 'blue',
  hash: 'purple',
  list: 'cyan',
  set: 'green',
  zset: 'orange',
  stream: 'magenta',
};

export const REDIS_BATCH_MIN = 1;
export const REDIS_BATCH_MAX = 5000;
export const REDIS_BATCH_DEFAULT = 200;

export const REDIS_TOPN_MIN = 1;
export const REDIS_TOPN_MAX = 1000;
export const REDIS_TOPN_DEFAULT = 100;

/**
 * 解析可选整数输入：留空视为 0（不限）；合法整数且 >= min 返回数值；其余返回 null。
 */
export function parseOptionalInt(text: string, min: number): number | null {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (!/^-?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min) return null;
  return value;
}

/**
 * 解析有界整数输入：留空回落到 defaultValue；合法整数且落在 [min, max] 返回数值；其余返回 null。
 */
export function parseBoundedInt(
  text: string,
  min: number,
  max: number,
  defaultValue: number
): number | null {
  const trimmed = text.trim();
  if (!trimmed) return defaultValue;
  if (!/^-?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

/** 解析导入批量大小：留空默认 200，合法范围 1..5000，非法返回 null */
export function parseBatchSize(text: string): number | null {
  return parseBoundedInt(text, REDIS_BATCH_MIN, REDIS_BATCH_MAX, REDIS_BATCH_DEFAULT);
}

/** 解析 BigKey Top N：留空默认 100，合法范围 1..1000，非法返回 null */
export function parseTopN(text: string): number | null {
  return parseBoundedInt(text, REDIS_TOPN_MIN, REDIS_TOPN_MAX, REDIS_TOPN_DEFAULT);
}

export interface BuildExportOptionsInput {
  db: number;
  pattern: string;
  format: RedisExportFormat;
  includeTtl: boolean;
  limit: number;
  maxElementsPerKey: number;
}

export function buildExportOptions(input: BuildExportOptionsInput): RedisExportOptions {
  return {
    db: input.db,
    pattern: input.pattern.trim() || '*',
    keys: null,
    format: input.format,
    includeTtl: input.includeTtl,
    limit: input.limit,
    maxElementsPerKey: input.maxElementsPerKey,
  };
}

/** 导出格式对应的扩展名和保存对话框过滤格式名 */
export function exportExtension(format: RedisExportFormat | string): 'json' | 'redis' {
  return format === 'commands' ? 'redis' : 'json';
}

export interface BuildImportOptionsInput {
  path: string;
  db: number;
  mode: RedisImportMode;
  ttlMode: RedisImportTtlMode;
  flushDb: boolean;
  batchSize: number;
}

export function buildImportOptions(input: BuildImportOptionsInput): RedisImportOptions {
  return {
    path: input.path.trim(),
    db: input.db,
    mode: input.mode,
    flushDb: input.flushDb,
    ttlMode: input.ttlMode,
    batchSize: input.batchSize,
  };
}

export interface BuildBigKeyOptionsInput {
  db: number;
  pattern: string;
  topN: number;
  useMemory: boolean;
  maxKeys: number;
}

export function buildBigKeyOptions(input: BuildBigKeyOptionsInput): RedisBigKeyOptions {
  return {
    db: input.db,
    pattern: input.pattern.trim() || '*',
    sampleCount: 0,
    topN: input.topN,
    useMemory: input.useMemory,
    maxKeys: input.maxKeys,
  };
}

/**
 * BigKey 列表用于展示与排序的字节数：
 * 启用 MEMORY USAGE 且服务端返回了有效值（> 0）时取 memory，否则回落到估算 bytes。
 */
export function bigKeySize(
  item: Pick<RedisBigKey, 'memory' | 'bytes'>,
  useMemory: boolean
): number {
  return useMemory && item.memory > 0 ? item.memory : item.bytes;
}

/** 按类型汇总的字节数口径，与单键保持一致 */
export function bigKeyTypeSize(
  stat: Pick<RedisBigKeyTypeStat, 'memory' | 'bytes'>,
  useMemory: boolean
): number {
  return useMemory && stat.memory > 0 ? stat.memory : stat.bytes;
}

export function exportStats(result: TransferResult, t: TFunction): OutcomeStat[] {
  return [
    { label: t('common.redisTools.keysExported'), value: formatCount(result.rows) },
    { label: t('common.transfer.fileSize'), value: formatBytes(result.bytes) },
    { label: t('common.transfer.duration'), value: formatDurationMs(result.duration_ms) },
  ];
}

export function importStats(result: ImportResult, t: TFunction): OutcomeStat[] {
  return [
    { label: t('common.transfer.readCount'), value: formatCount(result.read) },
    { label: t('common.transfer.insertedCount'), value: formatCount(result.inserted) },
    { label: t('common.transfer.modifiedCount'), value: formatCount(result.modified) },
    {
      label: t('common.transfer.failedCount'),
      value: formatCount(result.failed),
      tone: result.failed > 0 ? 'danger' : undefined,
    },
    { label: t('common.transfer.duration'), value: formatDurationMs(result.duration_ms) },
  ];
}

export function exportNotes(result: TransferResult, t: TFunction): OutcomeNote[] {
  if (!result.truncated) return [];
  return [{ tone: 'info', text: t('common.transfer.truncatedNote') }];
}

export function importNotes(result: ImportResult, t: TFunction): OutcomeNote[] {
  const notes: OutcomeNote[] = [];
  if (result.aborted) {
    notes.push({ tone: 'warning', text: t('common.transfer.abortedNote') });
  }
  if (result.failed > 0) {
    notes.push({
      tone: 'warning',
      text: t('common.redisTools.importPartialFailed', { n: result.failed }),
    });
  }
  return notes;
}

/** 格式化 Redis TTL（秒）：负数表示永不过期 */
export function formatTTL(ttl: number, persistentLabel: string): string {
  if (ttl < 0) return persistentLabel;
  if (ttl < 60) return `${ttl}s`;
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m ${ttl % 60}s`;
  const hours = Math.floor(ttl / 3600);
  const mins = Math.floor((ttl % 3600) / 60);
  return `${hours}h ${mins}m`;
}

/** 生成默认导出文件名主干（纯函数，由调用方在点击时传入 new Date()） */
export function defaultFileStem(prefix: string, date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const mo = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const s = pad(date.getSeconds());
  return `${prefix}-${y}${mo}${d}-${h}${mi}${s}`;
}
