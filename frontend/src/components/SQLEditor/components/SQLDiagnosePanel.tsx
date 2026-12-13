/**
 * SQL 报错诊断修复抽屉：一条 SQL 在库里执行失败后，把报错、失败的语句和涉及表的结构交给 AI，
 * 给出原因和修正后的完整语句。
 *
 * 流程：打开即收集上下文（后端 PrepareSQLDiagnose：涉及表 DDL、找不到的表的相近名字；只读，
 * 不执行用户的语句）→ 发起 sql-diagnose 流式任务 → 说明文字流式渲染。
 * 修正语句单独展示：和原语句做行内差异对比，由用户选「替换原语句」或「追加到编辑器」——
 * 不静默改写编辑器内容。写回走 ai-sql-inject 事件并带上所属 tabKey，只影响发起诊断的那个编辑器。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Drawer, Segmented, Tag, Tooltip } from 'antd';
import {
  CloseOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api';
import type { SQLDiagnoseContext } from '../../../api';
import { streamAITask } from '../../../services/aiService';
import { useAIStore } from '../../../stores/aiStore';
import { MarkdownRenderer } from '../../AIChatPanel/MarkdownRenderer';
import { injectSqlToEditor } from '../../../utils/activeSqlRegistry';
import { useThemeColors } from '../../../hooks/useThemeColors';
import { buildContextNotes } from '../../../utils/sqlDiagnose';
import {
  countDiffChanges,
  diffSql,
  diffSqlLines,
  extractLastSqlBlock,
  leadingKeyword,
  stripLastSqlBlock,
} from '../../../utils/sqlDiff';
import './sql-diagnose.css';

interface SQLDiagnosePanelProps {
  open: boolean;
  onClose: () => void;
  connectionId?: string | null;
  database?: string | null;
  /** 执行失败的那条语句（编辑器选中的 / 当前那一句） */
  sql: string;
  /** 数据库返回的报错 */
  errorMessage: string;
  /** 所属 SQL tab key：修正结果只写回这个编辑器 */
  tabKey?: string;
}

type FixView = 'diff' | 'fixed' | 'original';

const WS_RE = /^\s+$/;

export function SQLDiagnosePanel({
  open,
  onClose,
  connectionId,
  database,
  sql,
  errorMessage,
  tabKey,
}: SQLDiagnosePanelProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const tc = useThemeColors();
  const checkStatus = useAIStore((s) => s.checkStatus);

  const [collecting, setCollecting] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [content, setContent] = useState('');
  const [ctx, setCtx] = useState<SQLDiagnoseContext | null>(null);
  const [error, setError] = useState('');
  // 用户点了停止：已经输出的修正语句可能只有半截，不能写回
  const [interrupted, setInterrupted] = useState(false);
  const [view, setView] = useState<FixView>('diff');
  const [showFullSql, setShowFullSql] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const abortedRef = useRef(false);

  const stop = useCallback(() => {
    abortedRef.current = true;
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async () => {
    if (!connectionId || !sql.trim()) return;
    setError('');
    setContent('');
    setCtx(null);
    setInterrupted(false);
    abortedRef.current = false;
    setCollecting(true);
    try {
      const diagCtx = await api.prepareSqlDiagnose(connectionId, sql, database || '');
      setCtx(diagCtx);
      setCollecting(false);
      setStreaming(true);
      const controller = new AbortController();
      abortRef.current = controller;
      await streamAITask(
        {
          taskId: 'sql-diagnose',
          sql,
          databaseType: diagCtx.dbType,
          tableInfo: diagCtx.tableDdl,
          context: { error_message: errorMessage, context_notes: buildContextNotes(diagCtx) },
        },
        (chunk) => setContent((prev) => prev + chunk),
        (err) => setError(err),
        controller.signal
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCollecting(false);
      setStreaming(false);
      abortRef.current = null;
      setInterrupted(abortedRef.current);
    }
  }, [connectionId, database, sql, errorMessage]);

  // 打开时：确认 AI 就绪（未配置直接提示），随后自动开始。
  // start 经 ref 取最新值：它的依赖每次渲染都可能变，不能让它触发重新诊断
  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  }, [start]);

  useEffect(() => {
    if (!open) {
      stop();
      return;
    }
    let cancelled = false;
    checkStatus().finally(() => {
      if (cancelled) return;
      if (!useAIStore.getState().ready) {
        setError(t('common.aiSettings.notConfigured'));
        return;
      }
      startRef.current();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [open, checkStatus, stop, t]);

  // ── 修正语句：取输出里最后一个 SQL 代码块，且必须和原语句是同一类语句 ──
  // AI 有时会给出「另一条语句」（比如先建表的 DDL）：那不是对原语句的修正，不能拿来替换
  const candidate = useMemo(() => extractLastSqlBlock(content), [content]);
  const fixedSql =
    candidate && leadingKeyword(candidate) === leadingKeyword(sql) ? candidate : null;
  const unchanged = !!fixedSql && fixedSql.trim() === sql.trim();
  const diffOps = useMemo(
    () => (fixedSql && !unchanged ? diffSql(sql, fixedSql) : null),
    [fixedSql, unchanged, sql]
  );
  const diffLines = useMemo(() => (diffOps ? diffSqlLines(diffOps) : null), [diffOps]);
  const changeCount = diffOps ? countDiffChanges(diffOps) : 0;
  // 说明文字里不再重复修正语句（它单独展示）；不是修正的代码块留在说明里
  const diagnosis = useMemo(
    () => (fixedSql ? stripLastSqlBlock(content) : content),
    [content, fixedSql]
  );

  const done = !collecting && !streaming;
  const canApply = !!fixedSql && !unchanged && done && !interrupted && !error;

  const copy = useCallback(
    (text: string) => {
      navigator.clipboard?.writeText(text).then(
        () => message.success(t('common.copied')),
        () => message.error(t('common.copyFailed'))
      );
    },
    [message, t]
  );

  const apply = useCallback(
    (mode: 'replace-sql' | 'append') => {
      if (!fixedSql || !canApply) return;
      injectSqlToEditor({ mode, sql: fixedSql, targetSql: sql, tabKey });
      message.success(
        t(
          mode === 'replace-sql'
            ? 'common.aiDiagnose.appliedReplace'
            : 'common.aiDiagnose.appliedAppend'
        )
      );
      onClose();
    },
    [fixedSql, canApply, sql, tabKey, message, t, onClose]
  );

  const missingTables = ctx?.missingTables ?? [];
  const hasDDL = !!ctx?.tableDdl;

  return (
    <Drawer
      open={open}
      onClose={streaming ? stop : onClose}
      size={620}
      className="sql-diagnose-drawer"
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ThunderboltOutlined style={{ color: tc.primary }} />
          <span>{t('common.aiDiagnose.title')}</span>
          {(collecting || streaming) && (
            <span style={{ fontSize: 12, color: tc.textTertiary }}>
              {collecting ? t('common.aiDiagnose.collecting') : t('common.aiDiagnose.analyzing')}
            </span>
          )}
        </div>
      }
      closeIcon={
        streaming ? (
          <Tooltip title={t('common.aiDiagnose.stop')}>
            <StopOutlined />
          </Tooltip>
        ) : (
          <CloseOutlined />
        )
      }
      styles={{ body: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 } }}
    >
      {/* 数据库返回的报错 */}
      <div className="sd-error" data-testid="sql-diagnose-error">
        <ExclamationCircleOutlined className="sd-error-icon" />
        <pre className="sd-error-text">{errorMessage}</pre>
        <Tooltip title={t('common.copy')}>
          <Button
            type="text"
            size="small"
            icon={<CopyOutlined />}
            aria-label={t('common.copy')}
            data-testid="sql-diagnose-copy-error"
            onClick={() => copy(errorMessage)}
          />
        </Tooltip>
      </div>

      {/* 执行失败的语句 */}
      <div className="sd-block">
        <div className="sd-block-head">
          <span>{t('common.aiDiagnose.failedSql')}</span>
          <span style={{ flex: 1 }} />
          <Button
            type="text"
            size="small"
            data-testid="sql-diagnose-toggle-sql"
            onClick={() => setShowFullSql((v) => !v)}
          >
            {showFullSql ? t('common.aiDiagnose.showLess') : t('common.aiDiagnose.showMore')}
          </Button>
        </div>
        <pre
          className={`sd-pre${showFullSql ? '' : ' is-clamped'}`}
          data-testid="sql-diagnose-original"
        >
          {sql}
        </pre>
      </div>

      {/* 上下文：让用户知道 AI 拿到了什么材料 */}
      <div className="sd-context" data-testid="sql-diagnose-context">
        <Tag className="sd-tag" data-testid="sql-diagnose-ddl">
          {t('common.aiDiagnose.ddlContext')}: {hasDDL ? '✓' : '—'}
        </Tag>
        {ctx?.dbType && <Tag className="sd-tag">{ctx.dbType}</Tag>}
        {missingTables.map((m) => (
          <Tag key={m.table} className="sd-tag is-warn" data-testid="sql-diagnose-missing-table">
            {t('common.aiDiagnose.similarTo', {
              table: m.table,
              candidates: m.candidates.join(', '),
            })}
          </Tag>
        ))}
      </div>

      {error && (
        <div className="sd-error" data-testid="sql-diagnose-error-ai">
          <span className="sd-error-text">{error}</span>
          {error !== t('common.aiSettings.notConfigured') && (
            <Button size="small" type="link" icon={<ReloadOutlined />} onClick={start}>
              {t('common.aiChat.retry')}
            </Button>
          )}
        </div>
      )}

      {/* AI 的说明 */}
      <div className="sd-diagnosis">
        {(collecting || streaming) && !content && (
          <div className="sd-hint">
            {collecting ? t('common.aiDiagnose.collecting') : t('common.aiDiagnose.analyzing')}
          </div>
        )}
        {diagnosis && <MarkdownRenderer content={diagnosis} streaming={streaming} />}
      </div>

      {/* 修正后的语句：差异预览 + 由用户决定怎么写回 */}
      {fixedSql && (
        <div className="sd-fix" data-testid="sql-diagnose-fix">
          <div className="sd-block-head">
            <span className="sd-fix-title">{t('common.aiDiagnose.fixTitle')}</span>
            {diffOps && (
              <span className="sd-fix-meta" data-testid="sql-diagnose-change-count">
                {t('common.aiDiagnose.changes', { count: changeCount })}
              </span>
            )}
            <span style={{ flex: 1 }} />
            <Segmented
              size="small"
              value={view}
              onChange={(v) => setView(v as FixView)}
              data-testid="sql-diagnose-view"
              options={[
                { label: t('common.aiDiagnose.viewDiff'), value: 'diff' },
                { label: t('common.aiDiagnose.viewFixed'), value: 'fixed' },
                { label: t('common.aiDiagnose.viewOriginal'), value: 'original' },
              ]}
            />
            <Tooltip title={t('common.copy')}>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                aria-label={t('common.copy')}
                data-testid="sql-diagnose-copy-fix"
                onClick={() => copy(fixedSql)}
              />
            </Tooltip>
          </div>

          <div className="sd-fix-body">
            {view === 'original' ? (
              <pre className="sd-pre" data-testid="sql-diagnose-view-original">
                {sql}
              </pre>
            ) : view === 'fixed' || !diffOps ? (
              <>
                {!diffOps && view === 'diff' && (
                  <div className="sd-hint">{t('common.aiDiagnose.tooLarge')}</div>
                )}
                <pre className="sd-pre" data-testid="sql-diagnose-view-fixed">
                  {fixedSql}
                </pre>
              </>
            ) : (
              <div className="sd-diff" data-testid="sql-diagnose-diff">
                {diffLines?.map((line, i) => (
                  <div key={i} className="sd-line">
                    <span className="sd-ln">{line.lineNo ?? ''}</span>
                    <span className="sd-code">
                      {line.segs.map((seg, j) =>
                        seg.type === 'del' && !WS_RE.test(seg.text) ? (
                          <span key={j} className="sd-del">
                            {seg.text}
                          </span>
                        ) : seg.type === 'add' && !WS_RE.test(seg.text) ? (
                          <span key={j} className="sd-add">
                            {seg.text}
                          </span>
                        ) : (
                          <span key={j}>{seg.text}</span>
                        )
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {unchanged && <div className="sd-hint">{t('common.aiDiagnose.unchanged')}</div>}
          {interrupted && <div className="sd-hint">{t('common.aiDiagnose.interrupted')}</div>}

          <div className="sd-actions">
            {interrupted && (
              <Button size="small" icon={<ReloadOutlined />} onClick={start}>
                {t('common.aiChat.retry')}
              </Button>
            )}
            <span style={{ flex: 1 }} />
            <Tooltip title={t('common.aiDiagnose.appendHint')}>
              <Button
                size="small"
                disabled={!canApply}
                data-testid="sql-diagnose-append"
                onClick={() => apply('append')}
              >
                {t('common.aiDiagnose.append')}
              </Button>
            </Tooltip>
            <Tooltip title={t('common.aiDiagnose.replaceHint')}>
              <Button
                size="small"
                type="primary"
                disabled={!canApply}
                data-testid="sql-diagnose-replace"
                onClick={() => apply('replace-sql')}
              >
                {t('common.aiDiagnose.replace')}
              </Button>
            </Tooltip>
          </div>
        </div>
      )}

      {/* 输出完了却没有可用的修正语句 */}
      {done && !error && content && !fixedSql && (
        <div className="sd-hint" data-testid="sql-diagnose-nofix">
          {candidate ? t('common.aiDiagnose.notAFix') : t('common.aiDiagnose.noFix')}
        </div>
      )}
    </Drawer>
  );
}
