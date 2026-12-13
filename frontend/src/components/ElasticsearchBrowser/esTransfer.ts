/**
 * Elasticsearch 索引导出与 Reindex 弹窗共用的纯函数：
 * 表单校验、选项组装、进度计算和默认导出文件名。
 */
import type { ESExportOptions, ESReindexOptions, ESReindexTaskStatus } from '../../types/api';
import type { OutcomeStat } from '../TransferDialog';
import { formatCount, formatDurationMs } from '../../utils/formatUnits';

export const POLL_INTERVAL_MS = 1500;
export const DEFAULT_BATCH_SIZE = 1000;
export const MIN_BATCH_SIZE = 1;
export const MAX_BATCH_SIZE = 10000;

export type ESReindexOpType = 'index' | 'create';
export type ESReindexConflicts = 'proceed' | 'abort';
export type ESReindexState = 'running' | 'done' | 'failed';

export type JsonObjectParseResult = { ok: true; value: string } | { ok: false; message: string };

export interface ESExportFormInput {
  query: string;
  sourceOnly: boolean;
  maxDocs: string | number | null | undefined;
  batchSize: string | number | null | undefined;
}

export interface ESReindexFormInput {
  query: string;
  opType: ESReindexOpType;
  conflicts: ESReindexConflicts;
  pipeline: string;
  requireAlias: boolean;
  batchSize: string | number | null | undefined;
}

const INVALID_INDEX_CHAR_RE = /[\\/*?"<>|\s,#:]/;
const INVALID_INDEX_PREFIX_RE = /^[_+-]/;
const INT_RE = /^-?\d+$/;

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * 校验并提取可选的 JSON 对象字段（如 Query DSL 的 query 子句）。
 * 空串表示省略（导出时走 match_all），非空时必须是 JSON 对象（不接受数组、原始值或 null）。
 */
export function parseJsonObjectField(text: string): JsonObjectParseResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, message: 'must be a JSON object' };
    }
    return { ok: true, value: trimmed };
  } catch (err: unknown) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 解析可选整数：空值按 0 处理，否则必须是 >= min 的安全整数，不合法返回 null。
 */
export function parseOptionalInt(
  text: string | number | null | undefined,
  min: number
): number | null {
  if (text === null || text === undefined) return 0;
  if (typeof text === 'number') {
    if (!Number.isSafeInteger(text) || text < min) return null;
    return text;
  }
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!INT_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < min) return null;
  return n;
}

/**
 * 解析批量大小：空值返回 fallback，否则须为 1..10000 的整数，不合法返回 null。
 */
export function parseBatchSize(
  text: string | number | null | undefined,
  fallback = DEFAULT_BATCH_SIZE
): number | null {
  if (text === null || text === undefined) return fallback;
  if (typeof text === 'string' && text.trim() === '') return fallback;
  const parsed = parseOptionalInt(text, MIN_BATCH_SIZE);
  if (parsed === null || parsed < MIN_BATCH_SIZE || parsed > MAX_BATCH_SIZE) {
    return null;
  }
  return parsed;
}

/**
 * 按 Elasticsearch 规则校验索引名：
 * 必须全小写、非空、不能以 _ / - / + 开头、不能为 . 或 ..、不能含非法字符或空白、UTF-8 长度 <= 255。
 */
export function isValidIndexName(name: string): boolean {
  if (!name) return false;
  if (name === '.' || name === '..') return false;
  if (name !== name.toLowerCase()) return false;
  if (INVALID_INDEX_PREFIX_RE.test(name)) return false;
  if (INVALID_INDEX_CHAR_RE.test(name)) return false;
  if (utf8ByteLength(name) > 255) return false;
  return true;
}

/** 组装后端 ESExportOptions */
export function buildExportOptions(input: ESExportFormInput): ESExportOptions {
  const queryRes = parseJsonObjectField(input.query);
  const maxDocs = parseOptionalInt(input.maxDocs, 0);
  const batchSize = parseBatchSize(input.batchSize, DEFAULT_BATCH_SIZE);
  return {
    query: queryRes.ok ? queryRes.value : input.query.trim(),
    sourceOnly: Boolean(input.sourceOnly),
    maxDocs: maxDocs ?? 0,
    batchSize: batchSize ?? DEFAULT_BATCH_SIZE,
  };
}

/**
 * 组装后端 ESReindexOptions。
 * 后端对 destOpType 只认空串（默认 index）或 "create"，不能把 "index" 原样传过去。
 */
export function buildReindexOptions(input: ESReindexFormInput): ESReindexOptions {
  const queryRes = parseJsonObjectField(input.query);
  const batchSize = parseBatchSize(input.batchSize, DEFAULT_BATCH_SIZE);
  return {
    query: queryRes.ok ? queryRes.value : input.query.trim(),
    destOpType: input.opType === 'create' ? 'create' : '',
    pipeline: input.pipeline.trim(),
    conflicts: input.conflicts === 'abort' ? 'abort' : 'proceed',
    batchSize: batchSize ?? DEFAULT_BATCH_SIZE,
    requireAlias: Boolean(input.requireAlias),
  };
}

/** 已处理的文档总数（新建 + 更新 + 跳过） */
export function reindexProcessed(status: ESReindexTaskStatus): number {
  return (status.created || 0) + (status.updated || 0) + (status.noops || 0);
}

/** Reindex 进度百分比（0..100，total 为 0 时返回 0） */
export function reindexPercent(status: ESReindexTaskStatus): number {
  if (!status.total || status.total <= 0) return 0;
  const pct = Math.round((reindexProcessed(status) / status.total) * 100);
  return Math.min(100, Math.max(0, pct));
}

/** 推导 Reindex 任务三态：进行中 / 成功 / 失败 */
export function reindexState(status: ESReindexTaskStatus): ESReindexState {
  if (!status.completed) return 'running';
  // error 没带 omitempty，但老后端 / 测试替身可能不给：按空串处理
  if ((status.error ?? '').trim() !== '') return 'failed';
  return 'done';
}

/** 把 Reindex 任务状态翻成 TransferOutcome 使用的统计卡片 */
export function reindexStats(
  status: ESReindexTaskStatus,
  t: (key: string) => string
): OutcomeStat[] {
  return [
    {
      label: t('common.esTransfer.createdCount'),
      value: formatCount(status.created),
    },
    {
      label: t('common.esTransfer.updatedCount'),
      value: formatCount(status.updated),
    },
    {
      label: t('common.esTransfer.noopsCount'),
      value: formatCount(status.noops),
    },
    {
      label: t('common.esTransfer.conflictsCount'),
      value: formatCount(status.versionConflicts),
      ...(status.versionConflicts > 0 ? { tone: 'warning' as const } : {}),
    },
    {
      label: t('common.esTransfer.failuresCount'),
      value: formatCount(status.failures),
      ...(status.failures > 0 ? { tone: 'danger' as const } : {}),
    },
    {
      label: t('common.transfer.duration'),
      value: formatDurationMs(status.tookMs || status.runningTimeMs),
    },
  ];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 拼出默认导出文件名主干，如 orders-20261213-183000（纯函数，Date 由调用方在事件里生成） */
export function defaultFileStem(prefix: string, date: Date): string {
  const safePrefix = prefix.trim().replace(/[^a-zA-Z0-9._-]+/g, '_') || 'index';
  const stamp =
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `${safePrefix}-${stamp}`;
}
