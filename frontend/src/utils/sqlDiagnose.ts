/**
 * SQL 报错诊断的辅助函数（纯函数）：把后端收集到的上下文整理成给 AI 的补充信息。
 */
import type { SQLDiagnoseContext } from '../api';

/** 给 AI 的补充信息的长度上限 */
const NOTES_LIMIT = 2000;

/**
 * 拼给 AI 的补充信息：找不到的表和相近的表名、收集过程中的告警。
 * 用英文写——这是给模型看的结构化线索，不随界面语言变。
 * 「DDL for xxx」这类告警和找不到的表是同一件事，有候选表名时就不再重复。
 */
export function buildContextNotes(ctx: SQLDiagnoseContext | null | undefined): string {
  if (!ctx) return '';
  const lines: string[] = [];
  for (const m of ctx.missingTables ?? []) {
    const candidates = (m.candidates ?? []).filter(Boolean).join(', ');
    lines.push(
      candidates
        ? `Table "${m.table}" was not found. Tables with similar names in the same database: ${candidates}.`
        : `Table "${m.table}" was not found, and no table with a similar name exists in the same database.`
    );
  }
  const warnings = (ctx.warnings ?? []).filter(
    (w) => w && !(ctx.missingTables?.length && w.includes('DDL for '))
  );
  if (warnings.length > 0) {
    lines.push(`Notes from context collection:\n${warnings.map((w) => `- ${w}`).join('\n')}`);
  }
  const text = lines.join('\n');
  return text.length > NOTES_LIMIT ? `${text.slice(0, NOTES_LIMIT)}...` : text;
}
