/**
 * MongoDB 集合导入导出的纯函数辅助：参数校验、选项拼装、格式推断、结果统计。
 * 与弹窗组件拆开，既便于单测，也避免触发 react-refresh/only-export-components。
 */
import type { OutcomeStat, OutcomeTone } from '../TransferDialog';
import type {
  ImportResult,
  MongoExportOptions,
  MongoImportOptions,
  TransferResult,
} from '../../types/api';
import { formatBytes, formatCount, formatDurationMs } from '../../utils/formatUnits';
import { extensionOf } from '../../utils/transferFiles';

export type MongoExportFormat = 'jsonl' | 'json' | 'csv';
export type MongoImportFormat = MongoExportFormat | '';
export type MongoImportMode = 'insert' | 'upsert';

export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export const EXPORT_FORMATS: ReadonlyArray<{ value: MongoExportFormat; ext: MongoExportFormat }> = [
  { value: 'jsonl', ext: 'jsonl' },
  { value: 'json', ext: 'json' },
  { value: 'csv', ext: 'csv' },
];

export const DEFAULT_IMPORT_BATCH_SIZE = 500;
export const MIN_IMPORT_BATCH_SIZE = 1;
export const MAX_IMPORT_BATCH_SIZE = 5000;

export type JsonObjectParseResult = { ok: true; value: string } | { ok: false; message: string };

/**
 * 校验 filter / projection / sort：空串或纯空白表示不传（全部）；
 * 非空必须是合法的 JSON 对象（拒绝数组、数字、字符串、布尔、null）。
 */
export function parseJsonObjectField(text: string): JsonObjectParseResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: unknown) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'expected JSON object' };
  }
  return { ok: true, value: trimmed };
}

/**
 * 解析导出行数上限：空串 → 0（不限）；正整数 → 原值；其余（0、负数、小数、非数字）→ null（非法）。
 */
export function parseLimit(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

export interface MongoExportFormInput {
  filter: string;
  projection: string;
  sort: string;
  limit: string;
  format: MongoExportFormat;
}

export function buildExportOptions(input: MongoExportFormInput): MongoExportOptions {
  const limit = parseLimit(input.limit);
  return {
    filter: input.filter.trim(),
    projection: input.projection.trim(),
    sort: input.sort.trim(),
    limit: limit ?? 0,
    format: input.format,
  };
}

/** 按文件扩展名推断导入格式；无法识别时返回空串，由后端按文件内容自动识别 */
export function detectImportFormat(fileName: string): MongoImportFormat {
  const ext = extensionOf(fileName);
  if (ext === 'jsonl' || ext === 'ndjson') return 'jsonl';
  if (ext === 'json') return 'json';
  if (ext === 'csv') return 'csv';
  return '';
}

/** 解析逗号分隔的 upsert 匹配字段：去空白、去空项、保序去重；全空时回退到 ["_id"] */
export function parseUpsertKeys(text: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const part of text.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    keys.push(trimmed);
  }
  return keys.length > 0 ? keys : ['_id'];
}

/** 解析导入批量大小：空串 → 500；1..5000 的整数 → 原值；其余 → null（非法） */
export function parseBatchSize(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return DEFAULT_IMPORT_BATCH_SIZE;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_IMPORT_BATCH_SIZE ||
    value > MAX_IMPORT_BATCH_SIZE
  ) {
    return null;
  }
  return value;
}

export interface MongoImportFormInput {
  path: string;
  format: MongoImportFormat;
  mode: MongoImportMode;
  upsertKeys: string;
  stopOnError: boolean;
  dropFirst: boolean;
  batchSize: string;
}

export function buildImportOptions(input: MongoImportFormInput): MongoImportOptions {
  const batchSize = parseBatchSize(input.batchSize);
  return {
    path: input.path,
    format: input.format,
    mode: input.mode,
    upsertKeys: input.mode === 'upsert' ? parseUpsertKeys(input.upsertKeys) : null,
    stopOnError: input.stopOnError,
    dropFirst: input.dropFirst,
    batchSize: batchSize ?? DEFAULT_IMPORT_BATCH_SIZE,
  };
}

export function exportStats(result: TransferResult, t: TranslateFn): OutcomeStat[] {
  return [
    { label: t('common.mongoTransfer.exportedDocs'), value: formatCount(result.rows) },
    { label: t('common.transfer.fileSize'), value: formatBytes(result.bytes) },
    { label: t('common.transfer.duration'), value: formatDurationMs(result.duration_ms) },
  ];
}

export function exportNotes(
  result: TransferResult,
  t: TranslateFn
): Array<{ tone: OutcomeTone; text: string }> {
  if (!result.truncated) return [];
  return [{ tone: 'info', text: t('common.mongoTransfer.exportTruncatedNote') }];
}

export function importStats(result: ImportResult, t: TranslateFn): OutcomeStat[] {
  return [
    { label: t('common.transfer.readCount'), value: formatCount(result.read) },
    { label: t('common.transfer.insertedCount'), value: formatCount(result.inserted) },
    { label: t('common.transfer.modifiedCount'), value: formatCount(result.modified) },
    {
      label: t('common.transfer.failedCount'),
      value: formatCount(result.failed),
      ...(result.failed > 0 ? { tone: 'danger' as const } : {}),
    },
    { label: t('common.transfer.duration'), value: formatDurationMs(result.duration_ms) },
  ];
}

export function importNotes(
  result: ImportResult,
  t: TranslateFn
): Array<{ tone: OutcomeTone; text: string }> {
  if (result.aborted) {
    return [{ tone: 'danger', text: t('common.transfer.abortedNote') }];
  }
  if (result.failed > 0) {
    return [
      {
        tone: 'warning',
        text: t('common.mongoTransfer.importFailedNote', { count: result.failed }),
      },
    ];
  }
  return [];
}

/**
 * 生成安全的文件名前缀（如 orders-20261213-183000）。
 * 由调用方在点击回调里传入 Date，保持纯函数且不触碰渲染纯度规则。
 */
export function defaultFileStem(prefix: string, date: Date): string {
  const safePrefix =
    prefix
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^[._]+|[._]+$/g, '') || 'collection';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${safePrefix}-${stamp}`;
}
