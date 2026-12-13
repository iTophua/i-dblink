import { useState, useRef, useCallback, useMemo, useEffect, useId } from 'react';
import { LocalMonacoEditor as Editor } from './LocalMonacoEditor';

import {
  App,
  Button,
  Tabs,
  TabsProps,
  Tag,
  Dropdown,
  Empty,
  Drawer,
  Space,
  Segmented,
  Select,
} from 'antd';
import { ExpandAltOutlined, CopyOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { SQLOptimizePanel } from './SQLEditor/components/SQLOptimizePanel';
import { SQLDiagnosePanel } from './SQLEditor/components/SQLDiagnosePanel';
import { useThemeColors } from '../hooks/useThemeColors';
import { isPostgresFamilyType } from '../utils/dbTypes';
import { api } from '../api';
import { Events } from '@wailsio/runtime';
import { useAppStore } from '../stores/appStore';
import { DatabaseIcon } from './DatabaseIcon';
import { format as formatSql } from 'sql-formatter';
import { HistoryPanel } from './SQLEditor/HistoryPanel';
import { ResultGrid } from './SQLEditor/ResultGrid';
import { ExplainPlanView } from './SQLEditor/ExplainPlanView';
import { SnippetManager } from './SnippetManager';
import { ParamDialog } from './ParamDialog';
import { replaceParams } from '../utils/sqlParams';
import { SQL_INJECT_EVENT, applySqlInject, registerSqlReader } from '../utils/activeSqlRegistry';
import type { SqlInjectDetail } from '../utils/activeSqlRegistry';
import type { DatabaseType } from '../types/api';
import { SqlDialectBanner } from './SqlDialectBanner';
// Extracted hooks
import { useQueryExecution } from './SQLEditor/hooks/useQueryExecution';
import { useMonacoEditor } from './SQLEditor/hooks/useMonacoEditor';
import { useEditorResizer } from './SQLEditor/hooks/useEditorResizer';
import { useTransaction } from './SQLEditor/hooks/useTransaction';
import { useSqlDialectDetection } from './SQLEditor/hooks/useSqlDialectDetection';
import { useTabActions } from './SQLEditor/hooks/useTabActions';

// Extracted components
import { SQLEditorToolbar } from './SQLEditor/components/SQLEditorToolbar';
import { SQLEditorContextMenu } from './SQLEditor/components/SQLEditorContextMenu';
import { getErrorMessage } from '../utils/getErrorMessage';
import { useSettingsStore } from '../stores/settingsStore';
import { EnhancedEmptyState, QueryResultSkeleton } from './LoadingStates';
import { appModal } from '../utils/appModal';

interface QueryResultWithTiming {
  executionTime?: number;
  totalTime?: number;
  executedSql?: string;
  columns: string[];
  rows: any[][];
  rows_affected?: number;
  error?: string;
  execution_time_ms?: number;
}

interface SQLEditorProps {
  connectionId?: string | null;
  database?: string;
  defaultQuery?: string;
  /** 各连接可用的数据库列表（合并选择器用） */
  availableDatabasesByConnection?: Record<string, string[]>;
  /** 合并选择器切换 连接+库（库为 undefined 表示仅切换连接） */
  onConnectionDatabaseChange?: (connectionId: string, database: string | undefined) => void;
  dbType?: DatabaseType;
  onQueryStatusChange?: (isQuerying: boolean) => void;
  /** 所属工作区 tab key：用于把未保存状态回传给 tab 标签 */
  tabKey?: string;
  /** 是否为当前显示的标签页（默认 true）。菜单 / 快捷键的执行、保存只由当前页响应 */
  isActive?: boolean;
  /** 编辑中的正文有变化：工作区据此保存草稿，重启后恢复 */
  onDraftChange?: (sql: string) => void;
}

/** 消息面板：错误高亮、自动滚到最新、一键复制全部；报错的行可以交给 AI 诊断 */
function MessagesPanel({
  messages,
  onDiagnose,
}: {
  messages: string[];
  /** 参数是消息的序号（脚本执行时和语句序号一致） */
  onDiagnose?: (messageIndex: number) => void;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  if (messages.length === 0) {
    return (
      <div className="result-messages">
        <Empty description={t('common.noMessages')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </div>
    );
  }

  return (
    <div className="result-messages">
      <div className="result-messages-head">
        <span>
          {t('common.messageLabel')} · {messages.length}
        </span>
        <div style={{ flex: 1 }} />
        <Button
          size="small"
          type="text"
          icon={<CopyOutlined />}
          onClick={() => {
            navigator.clipboard.writeText(messages.join('\n'));
            message.success(t('common.copied'));
          }}
        >
          {t('common.copyAll')}
        </Button>
      </div>
      <div className="result-messages-list">
        {messages.map((msg, i) => {
          const isError = msg.startsWith('✗');
          const withDiagnose = isError && !!onDiagnose;
          return (
            <div
              key={i}
              className={isError ? 'is-error' : msg.startsWith('⚠') ? 'is-warning' : 'is-success'}
              // 报错行：文字占满、诊断按钮靠右，长报错不会把按钮挤到看不见的地方
              style={
                withDiagnose ? { display: 'flex', alignItems: 'flex-start', gap: 8 } : undefined
              }
            >
              {withDiagnose ? (
                <>
                  <span style={{ flex: 1, minWidth: 0 }}>{msg}</span>
                  <Button
                    type="link"
                    size="small"
                    icon={<ThunderboltOutlined />}
                    style={{ flexShrink: 0, height: 20, padding: '0 4px' }}
                    data-testid={`message-diagnose-${i}`}
                    onClick={() => onDiagnose?.(i)}
                  >
                    {t('common.aiDiagnose.button')}
                  </Button>
                </>
              ) : (
                msg
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

export function SQLEditor({
  connectionId,
  database,
  defaultQuery,
  availableDatabasesByConnection,
  onConnectionDatabaseChange,
  dbType: propDbType,
  onQueryStatusChange,
  tabKey,
  isActive = true,
  onDraftChange,
}: SQLEditorProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const tc = useThemeColors();
  const connections = useAppStore((state) => state.connections);
  const dbTypeFromStore = useMemo(() => {
    const conn = connections.find((c) => c.id === connectionId);
    return conn?.db_type;
  }, [connections, connectionId]);

  const dbType = propDbType || dbTypeFromStore;
  // 连接下拉选项：图标+名称（主机放搜索字段），搜索覆盖 名称/主机/类型/默认库
  const connectionOptions = useMemo(
    () =>
      connections.map((c) => ({
        value: c.id,
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <DatabaseIcon type={c.db_type} size={13} grayscale={c.status !== 'connected'} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {c.name}
            </span>
          </span>
        ),
        searchText: `${c.name} ${c.host || ''} ${c.db_type} ${c.database || ''}`,
      })),
    [connections]
  );
  const [sql, setSql] = useState(defaultQuery || '');
  // 把编辑中的正文报给工作区（保存草稿用）。回调经 ref 转发：调用方每次渲染都传新的箭头函数，
  // 放进依赖里会让下面这个 effect 白跑一遍
  const onDraftChangeRef = useRef(onDraftChange);
  useEffect(() => {
    onDraftChangeRef.current = onDraftChange;
  }, [onDraftChange]);
  useEffect(() => {
    onDraftChangeRef.current?.(sql);
  }, [sql]);
  const [snippetManagerOpen, setSnippetManagerOpen] = useState(false);
  const [historyPanelVisible, setHistoryPanelVisible] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // 自定义右键菜单状态
  const [contextMenuVisible, setContextMenuVisible] = useState(false);
  const [contextMenuPos, setContextMenuPos] = useState({ x: 0, y: 0 });
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuMeasuredRef = useRef(false);
  const contextMenuSelectedSqlRef = useRef<string>('');

  // Ref to link handleExecuteQuery to Monaco shortcuts (avoids closure trap)
  const handleExecuteQueryRef = useRef<(explicitSql?: string) => void>(() => {});
  // 保存/另存为的最新回调（tab-action 监听用 ref 转发，避免重注册）
  const saveSQLRef = useRef<() => void>(() => {});
  const saveSQLAsRef = useRef<() => void>(() => {});
  // dirty 基线：初始内容/最近一次保存的内容（关闭保护用）
  const [sqlBaseline, setSqlBaseline] = useState(defaultQuery || '');
  // 各结果集内未提交编辑（由 ResultGrid 上报）：按结果序号聚合，重跑/关 tab 前确认
  const [resultDirtyMap, setResultDirtyMap] = useState<Record<string, boolean>>({});
  const resultDirty = Object.values(resultDirtyMap).some(Boolean);
  const handleResultDirty = useCallback((dirty: boolean, scope?: number) => {
    const key = String(scope ?? 0);
    setResultDirtyMap((prev) => (prev[key] === dirty ? prev : { ...prev, [key]: dirty }));
  }, []);
  // 多结果切换索引（Segmented 选择）
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  // Ref to link formatSQL to Monaco shortcuts
  const formatSQLRef = useRef<() => void>(() => {});
  // 格式化前的原文快照（用于"还原"）+ 标记是否已格式化
  const rawSqlBeforeFormatRef = useRef<string | null>(null);
  const isFormattingRef = useRef(false); // 标记当前 setSql 由 formatSQL 触发（避免误清 isFormatted）
  const [isFormatted, setIsFormatted] = useState(false);

  // 当 defaultQuery prop 变化时更新 SQL 内容（用于从外部打开带预设 SQL 的 Tab）
  // 使用 ref 避免初始渲染时的同步 setState
  const defaultQueryRef = useRef(defaultQuery);
  useEffect(() => {
    if (defaultQuery && defaultQuery !== defaultQueryRef.current) {
      defaultQueryRef.current = defaultQuery;
      setSql(defaultQuery);
    }
  }, [defaultQuery]);

  // --- Extracted hooks ---

  // Editor resizer
  const { editorRatio, containerRef, handleResizeStart, resetRatio } = useEditorResizer();

  // SQL 编辑器外观与行为设置
  const editorWordWrap = useSettingsStore((s) => s.settings.editorWordWrap);
  const editorFontSize = useSettingsStore((s) => s.settings.editorFontSize ?? 14);
  const editorTabSize = useSettingsStore((s) => s.settings.editorTabSize ?? 2);
  const editorLineNumbers = useSettingsStore((s) => s.settings.editorLineNumbers !== false);
  const editorMinimap = useSettingsStore((s) => s.settings.editorMinimap === true);
  const defaultTxMode = useSettingsStore((s) => s.settings.defaultTxMode ?? 'auto');

  // Monaco 补全用：当前连接的库列表（从合并数据派生）
  const availableDatabases = useMemo(
    () => (connectionId ? availableDatabasesByConnection?.[connectionId] : undefined),
    [availableDatabasesByConnection, connectionId]
  );

  // Monaco editor (must be initialized before useQueryExecution since it provides highlightError/clearErrorMarkers)
  const { editorRef, monacoRef, handleEditorMount, highlightError, clearErrorMarkers } =
    useMonacoEditor({
      connectionId,
      database,
      dbType,
      availableDatabases,
      sql,
      setSql,
      handleExecuteQueryRef,
      formatSQLRef,
      containerRef,
      setContextMenuVisible,
      setContextMenuPos,
      contextMenuSelectedSqlRef,
      contextMenuMeasuredRef,
      editorWordWrap,
      editorFontSize,
      editorTabSize,
      editorLineNumbers,
      editorMinimap,
    });

  // Transaction（须在 useQueryExecution 之前：执行前钩子要确保手动模式下事务已开启）
  const {
    txMode,
    transactionActive,
    handleTxModeChange,
    handleBeginTransaction,
    ensureTransactionForExecution,
    handleCommitTransaction,
    handleRollbackTransaction,
  } = useTransaction(connectionId, tabKey, database, defaultTxMode);

  // Query execution
  const {
    loading,
    result,
    results,
    messages,
    batchErrors,
    explainPlan,
    activeTab,
    resultViewMode,
    execElapsed,
    paramDialogOpen,
    paramDialogParams,
    pendingSql,
    handleExecuteQuery,
    stopQuery,
    showExplainPlan,
    setActiveTab,
    setResultViewMode,
    setParamDialogOpen,
    setPendingSql,
    setResult,
    setMessages,
    setExplainPlan,
  } = useQueryExecution({
    connectionId,
    database,
    sql,
    dbType,
    highlightError,
    clearErrorMarkers,
    onQueryStatusChange,
    editorRef,
    onBeforeExecute: ensureTransactionForExecution,
    // 事务会话按查询 Tab 隔离（tabKey），自动提交模式显式绕过活跃事务，
    // 手动模式进本 Tab 的事务（执行前钩子已确保事务开启）
    sessionId: tabKey,
    getUseTransaction: () => (txMode === 'manual' ? true : false),
  });

  // SQL dialect detection
  const {
    dialectMismatch,
    handleQuickConvert,
    handleAIConvert,
    aiConverting,
    handleDismissDialectBanner,
  } = useSqlDialectDetection(connectionId, dbType, sql, setSql);

  // ── AI 诊断修复：把执行失败的语句和数据库报错交给 AI ──
  // 每次打开换一个 key，抽屉内部的状态（输出、停止标记）随之重来
  const [diagnose, setDiagnose] = useState<{
    key: number;
    open: boolean;
    sql: string;
    error: string;
  } | null>(null);
  const openDiagnose = useCallback(
    (failedSql: string, error: string) => {
      if (!failedSql.trim()) {
        message.warning(t('common.aiDiagnose.noFailedSql'));
        return;
      }
      setDiagnose((prev) => ({
        key: (prev?.key ?? 0) + 1,
        open: true,
        sql: failedSql.trim(),
        error,
      }));
    },
    [message, t]
  );
  // 从消息面板发起：脚本执行时第 N 条消息对应第 N 条语句；单语句执行的报错在 result 上
  const openDiagnoseFromMessage = useCallback(
    (index: number) => {
      const failed = batchErrors[index];
      if (failed) {
        openDiagnose(failed.sql, failed.error);
        return;
      }
      if (result?.error) openDiagnose(result.executedSql || sql, result.error);
    },
    [batchErrors, result, sql, openDiagnose]
  );

  // 执行前守卫：结果集里有未提交编辑时先确认——重新执行会重建结果集并丢弃编辑
  // ── AI SQL 优化：选中文本优先，否则整段（后端截取第一句）──
  const [optimizeOpen, setOptimizeOpen] = useState(false);
  const [optimizeSql, setOptimizeSql] = useState('');
  const openOptimizePanel = useCallback(() => {
    const editor = editorRef.current;
    let target = '';
    const selection = editor?.getSelection();
    if (selection && !selection.isEmpty()) {
      target = editor.getModel()?.getValueInRange(selection) || '';
    }
    if (!target.trim()) {
      target = sql;
    }
    if (!target.trim()) {
      message.warning(t('common.pleaseEnterSqlStatement'));
      return;
    }
    setOptimizeSql(target.trim());
    setOptimizeOpen(true);
  }, [editorRef, sql, message, t]);

  const handleExecuteGuarded = useCallback(
    (explicitSql?: string) => {
      // 新一次执行后多结果默认回到第 1 个
      setActiveResultIndex(0);
      if (!resultDirty) {
        handleExecuteQuery(explicitSql);
        return;
      }
      appModal.confirm({
        title: t('common.sqlEditor.discardEditsTitle'),
        content: t('common.sqlEditor.discardEditsContent'),
        okText: t('common.sqlEditor.executeAnyway'),
        okType: 'danger',
        cancelText: t('common.cancel'),
        transitionName: '',
        maskTransitionName: '',
        onOk: () => handleExecuteQuery(explicitSql),
      });
    },
    [resultDirty, handleExecuteQuery, t]
  );

  // 同步守卫后的执行入口到 ref，供 Monaco 快捷键使用
  useEffect(() => {
    handleExecuteQueryRef.current = handleExecuteGuarded;
  }, [handleExecuteGuarded]);

  // 是否有查询结果需要展示（决定结果面板是否显示）
  const hasResult =
    result !== null || results.length > 0 || loading || (explainPlan?.rows.length ?? 0) > 0;

  // 点击其他地方关闭右键菜单
  const handleClickOutside = useCallback((e: MouseEvent) => {
    if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
      setContextMenuVisible(false);
    }
  }, []);
  useEffect(() => {
    if (contextMenuVisible) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [contextMenuVisible, handleClickOutside]);

  // 右键菜单渲染后，检测是否超出视口并调整位置
  useEffect(() => {
    if (contextMenuVisible && contextMenuRef.current && !contextMenuMeasuredRef.current) {
      contextMenuMeasuredRef.current = true;
      const menuEl = contextMenuRef.current;
      const menuRect = menuEl.getBoundingClientRect();
      const vpW = window.innerWidth;
      const vpH = window.innerHeight;
      let { x, y } = contextMenuPos;
      if (x + menuRect.width > vpW) {
        x = Math.max(0, vpW - menuRect.width - 4);
      }
      if (y + menuRect.height > vpH) {
        y = Math.max(0, vpH - menuRect.height - 4);
      }
      if (x !== contextMenuPos.x || y !== contextMenuPos.y) {
        setContextMenuPos({ x, y });
      }
    }
  }, [contextMenuVisible, contextMenuPos]);

  // 监听 tab-action 事件（来自菜单或工具栏的快捷键）：只有当前标签页响应
  useTabActions({
    tabKey,
    isActive,
    handlers: {
      executeQuery: () => handleExecuteQueryRef.current(),
      save: () => saveSQLRef.current(),
      saveAs: () => saveSQLAsRef.current(),
    },
  });

  // 监听 AI SQL 注入事件（AI 面板的「插入 / 替换」、SQL 优化抽屉、命令面板）。
  // 工作区里可能同时挂着多个 SQL 标签页，事件都冒泡到 window：只响应发给当前 tab 的那一条，
  // 否则一次应用会把所有已打开的 SQL 标签页一起改掉。
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SqlInjectDetail>).detail;
      if (!detail || (detail.tabKey || null) !== (tabKey || null)) return;
      // 用当前正文算结果（下面把 sql 放进依赖，事件到来时拿到的是最新值；
      // 状态更新函数里不做提示这类副作用）
      const applied = applySqlInject(sql, detail);
      if (detail.mode === 'replace-sql' && applied.outcome === 'appended') {
        // 执行之后编辑器内容又改过、找不到原语句了：退回追加，整段替换会连带删掉别的语句
        message.info(t('common.aiDiagnose.originalMissingAppended'));
      }
      setSql(applied.text);
    };
    window.addEventListener(SQL_INJECT_EVENT, handler);
    return () => window.removeEventListener(SQL_INJECT_EVENT, handler);
  }, [tabKey, setSql, message, t, sql]);

  // 向 AI 面板提供本 tab 的全文与选区（「引用当前 SQL」）
  const sqlForReaderRef = useRef(sql);
  useEffect(() => {
    sqlForReaderRef.current = sql;
  }, [sql]);
  useEffect(() => {
    if (!tabKey) return;
    return registerSqlReader(tabKey, () => {
      const editor = editorRef.current;
      // 编辑器实例还没就绪（刚打开标签页）时退回 React 状态里的 SQL
      if (!editor) return { sql: sqlForReaderRef.current, selection: '' };
      const selection = editor.getSelection();
      const selectedText =
        selection && !selection.isEmpty()
          ? editor.getModel()?.getValueInRange(selection) || ''
          : '';
      return { sql: editor.getValue(), selection: selectedText };
    });
  }, [tabKey, editorRef]);

  // Format SQL / 还原（互切）
  const formatSQL = useCallback(() => {
    if (!editorRef.current) return;
    // 已格式化 → 还原原文
    if (isFormatted && rawSqlBeforeFormatRef.current !== null) {
      isFormattingRef.current = true;
      setSql(rawSqlBeforeFormatRef.current);
      rawSqlBeforeFormatRef.current = null;
      setIsFormatted(false);
      message.success(t('common.sqlEditor.sqlRestored'));
      return;
    }
    const formatterLang =
      dbType === 'mariadb'
        ? 'mariadb'
        : dbType === 'sqlite'
          ? 'sqlite'
          : dbType === 'sqlserver'
            ? 'transactsql'
            : dbType === 'oracle' || dbType === 'dameng'
              ? 'plsql'
              : isPostgresFamilyType(dbType)
                ? 'postgresql'
                : 'mysql';
    try {
      const formatted = formatSql(sql, {
        language: formatterLang as any,
        keywordCase: 'upper',
        indentStyle: 'standard',
        linesBetweenQueries: 2,
      });
      rawSqlBeforeFormatRef.current = sql; // 快照原文供还原
      isFormattingRef.current = true;
      setSql(formatted);
      setIsFormatted(true);
      message.success(t('common.sqlEditor.sqlFormatted'));
    } catch (e: unknown) {
      message.error(`${t('common.formattingFailed')}: ${getErrorMessage(e)}`);
    }
  }, [sql, dbType, isFormatted]);

  // 同步 formatSQL 到 ref，供 Monaco 快捷键调用
  useEffect(() => {
    formatSQLRef.current = formatSQL;
  }, [formatSQL]);

  // Editor utility actions
  const clearEditor = useCallback(() => {
    setSql('');
    setResult(null);
    setMessages([]);
    setExplainPlan(null);
    setActiveTab('result');
    message.success(t('common.editorCleared'));
  }, []);

  // 原生「保存/另存为」：优先写回已保存路径；未保存过（或另存为）走
  // 原生对话框选路径。替代旧 blob 下载（落 ~/Downloads 且不记路径）。
  const savedPathRef = useRef<string>('');

  const saveSQLAs = useCallback(async () => {
    const now = new Date();
    const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}_${String(now.getSeconds()).padStart(2, '0')}`;
    const fallback = sql
      .trim()
      .split('\n')[0]
      ?.replace(/[^\w一-龥.-]/g, '')
      .slice(0, 40);
    const defaultName = savedPathRef.current
      ? savedPathRef.current.split('/').pop() || `query_${ts}.sql`
      : `${fallback || 'query'}_${ts}.sql`.replace(/^[_.]+/, '') || `query_${ts}.sql`;
    try {
      const path = await api.saveSqlFileDialog(defaultName);
      if (!path) return; // 取消
      await api.writeSqlFile(path, sql);
      savedPathRef.current = path;
      setSqlBaseline(sql); // 保存后重置 dirty 基线
      message.success(t('common.sqlSaved'));
    } catch (err) {
      message.error(`${t('common.sqlEditor.saveFailed')}: ${getErrorMessage(err)}`);
    }
  }, [sql]);

  const saveSQL = useCallback(() => {
    const path = savedPathRef.current;
    if (path) {
      api
        .writeSqlFile(path, sql)
        .then(() => {
          setSqlBaseline(sql);
          message.success(t('common.sqlSaved'));
        })
        .catch((err) =>
          message.error(`${t('common.sqlEditor.saveFailed')}: ${getErrorMessage(err)}`)
        );
    } else {
      void saveSQLAs();
    }
  }, [sql, saveSQLAs]);

  // 同步保存回调到 ref（tab-action 监听避免重注册）
  useEffect(() => {
    saveSQLRef.current = saveSQL;
    saveSQLAsRef.current = saveSQLAs;
  }, [saveSQL, saveSQLAs]);

  // 关闭保护：SQL 文本偏离基线，或结果集里有未提交编辑，都算 dirty。
  // 事件同时被 MainLayout（关窗聚合）和 TabPanel（tab 未保存标记/关闭确认）消费。
  const editorInstanceId = useId();
  const sqlDirty = sql !== sqlBaseline;
  const editorDirty = sqlDirty || resultDirty;
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('sql-dirty-change', {
        detail: { id: editorInstanceId, tabKey, dirty: editorDirty },
      })
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent('sql-dirty-change', {
          detail: { id: editorInstanceId, tabKey, dirty: false },
        })
      );
    };
  }, [editorDirty, editorInstanceId, tabKey]);

  const copySQL = useCallback(() => {
    navigator.clipboard.writeText(sql);
    message.success(t('common.sqlCopiedToClipboard'));
  }, [sql]);

  const exportResult = useCallback(() => {
    // 多语句执行时 result 可能还是上一次单语句的旧结果，优先导出最新 results
    const targetResult = results.length > 0 ? results[results.length - 1] : result;
    if (!targetResult || targetResult.rows.length === 0) {
      message.warning(t('common.noDataToExport'));
      return;
    }

    const escapeCsv = (value: unknown): string => {
      if (value === null || value === undefined) return '';
      const str = String(value);
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const csv = [
      targetResult.columns.map(escapeCsv).join(','),
      ...targetResult.rows.map((row) => row.map(escapeCsv).join(',')),
    ].join('\n');

    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'query_result.csv';
    a.click();
    URL.revokeObjectURL(url);
    message.success(t('common.resultsExportedAsCsv'));
  }, [result, results]);

  // ── 结果弹出到独立窗口（Wails v3 多窗口）──
  const popupIdsRef = useRef<Set<string>>(new Set());

  const allResultsSnapshot = useCallback(
    () => (results.length > 0 ? results : result ? [result] : []),
    [results, result]
  );

  const sendPopupData = useCallback(
    (popupId: string) => {
      const all = allResultsSnapshot();
      if (all.length === 0) return;
      const titleLine = sql.trim().split('\n')[0]?.slice(0, 60) || '查询结果';
      Events.Emit(`popup-result:data:${popupId}`, {
        title: titleLine,
        sql,
        results: all,
      }).catch(() => {});
    },
    [allResultsSnapshot, sql]
  );

  const handlePopOutResult = useCallback(async () => {
    if (allResultsSnapshot().length === 0) return;
    try {
      const popupId = await api.openResultPopup();
      if (!popupId) return;
      popupIdsRef.current.add(popupId);
      sendPopupData(popupId); // 立即推一次；弹窗加载完成后再 request 兜底
    } catch {
      // 创建失败静默（无窗口环境等）
    }
  }, [allResultsSnapshot, sendPopupData]);

  // 弹窗就绪后主动请求数据（仅响应自己创建的弹窗，避免多编辑器串扰）
  useEffect(() => {
    const off = Events.On('popup-result:request', (ev) => {
      const popupId = ev.data as string;
      if (popupIdsRef.current.has(popupId)) sendPopupData(popupId);
    });
    return off;
  }, [sendPopupData]);

  // 渲染单个结果集的表格（AG Grid）
  const renderResultTable = useCallback(
    (queryResult: QueryResultWithTiming, index: number) => {
      return (
        <ResultGrid
          queryResult={queryResult}
          isDark={tc.isDark}
          executionTime={queryResult.executionTime}
          connectionId={connectionId || undefined}
          database={database}
          originalSql={queryResult.executedSql}
          dbType={dbType}
          onDirtyChange={handleResultDirty}
          dirtyScope={index}
          onDiagnoseError={openDiagnose}
        />
      );
    },
    [tc.isDark, connectionId, database, dbType, handleResultDirty, openDiagnose]
  );

  // 多语句执行后 result 仍是上一次单语句的旧对象：有 results 时以最后一个结果为准
  const singleResult = results.length > 0 ? results[results.length - 1] : result;

  // 渲染单结果（用于 result 标签）
  const renderSingleResult = useMemo(
    () => (
      <div
        style={{
          height: '100%',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        {!singleResult ? (
          !connectionId ? (
            <EnhancedEmptyState title={t('common.pleaseSelectDatabaseConnection')} />
          ) : loading ? (
            <QueryResultSkeleton />
          ) : (
            <EnhancedEmptyState title={t('common.noQueryResults')} />
          )
        ) : (
          <ResultGrid
            queryResult={singleResult}
            isDark={tc.isDark}
            executionTime={singleResult.executionTime}
            connectionId={connectionId || undefined}
            database={database}
            originalSql={singleResult.executedSql}
            dbType={dbType}
            onDirtyChange={handleResultDirty}
            onDiagnoseError={openDiagnose}
          />
        )}
      </div>
    ),
    [
      loading,
      connectionId,
      database,
      dbType,
      singleResult,
      tc.isDark,
      handleResultDirty,
      t,
      openDiagnose,
    ]
  );

  // 结果面板 Tab items
  const resultTabItems = useMemo<NonNullable<TabsProps['items']>>(() => {
    const items: NonNullable<TabsProps['items']> = [];

    const allResults: QueryResultWithTiming[] =
      results.length > 0 ? results : result ? [result] : [];

    const showAsMulti =
      (resultViewMode === 'all' && allResults.length >= 1) ||
      (resultViewMode === 'auto' && allResults.length > 1);

    const currentResultIndex = Math.min(activeResultIndex, Math.max(0, allResults.length - 1));
    const resultOptions = allResults.map((r, i) => ({
      value: String(i),
      label: `#${i + 1} · ${r.rows.length} ${t('common.rowsCount')}${
        r.executionTime ? ` · ${r.executionTime}ms` : ''
      }`,
    }));

    const resultLabel =
      allResults.length > 1
        ? `${t('common.resultLabel')} (${allResults.length})`
        : allResults.length === 1
          ? `${t('common.resultLabel')} (${allResults[0].rows.length} ${t('common.rowsCount')})`
          : t('common.resultLabel');

    items.push({
      key: 'result',
      label: (
        <Space size={4}>
          <span>{resultLabel}</span>
          {allResults.length > 0 && (
            <Button
              type="text"
              size="small"
              icon={<ExpandAltOutlined />}
              onClick={handlePopOutResult}
              style={{ padding: '0 4px', height: 18, fontSize: 12 }}
              title={t('common.popOutResult')}
              aria-label={t('common.popOutResult')}
            />
          )}
          {allResults.length > 1 && (
            <Dropdown
              menu={{
                items: [
                  { key: 'auto', label: t('common.autoDisplay') },
                  { key: 'all', label: t('common.showAllResults') },
                  { key: 'single', label: t('common.showSingleResult') },
                ],
                selectedKeys: [resultViewMode],
                onClick: ({ key }) => setResultViewMode(key as 'auto' | 'all' | 'single'),
              }}
              trigger={['click']}
            >
              <Tag
                style={{
                  fontSize: 11,
                  lineHeight: '16px',
                  cursor: 'pointer',
                  padding: '0 4px',
                  margin: 0,
                  // 自己配 info 的淡底 + 文字：antd 的 processing 预设在 Ink 预设下是灰字压中灰底（2.4:1）
                  background: 'var(--color-info-alpha-15)',
                  color: 'var(--color-info)',
                  border: '1px solid var(--color-info-alpha-30)',
                }}
              >
                {resultViewMode === 'auto'
                  ? t('common.autoDisplay')
                  : resultViewMode === 'all'
                    ? t('common.showAllResults')
                    : t('common.showSingleResult')}
              </Tag>
            </Dropdown>
          )}
        </Space>
      ),
      children: (
        <div
          style={{ height: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
        >
          {showAsMulti ? (
            <>
              {allResults.length > 1 && (
                <div className="result-grid-switcher">
                  {allResults.length > 6 ? (
                    <Select
                      size="small"
                      value={String(currentResultIndex)}
                      onChange={(v) => setActiveResultIndex(Number(v))}
                      options={resultOptions}
                      style={{ minWidth: 160 }}
                    />
                  ) : (
                    <Segmented
                      size="small"
                      value={String(currentResultIndex)}
                      onChange={(v) => setActiveResultIndex(Number(v))}
                      options={resultOptions}
                    />
                  )}
                </div>
              )}
              {/* 所有结果集保持挂载，只隐藏非当前项：切换结果时不会丢掉各自的编辑状态 */}
              <div className="result-grid-stack">
                {allResults.map((r, i) => (
                  <div
                    key={i}
                    className="result-grid-pane"
                    style={{ display: i === currentResultIndex ? 'flex' : 'none' }}
                  >
                    {renderResultTable(r, i)}
                  </div>
                ))}
              </div>
            </>
          ) : (
            renderSingleResult
          )}
        </div>
      ),
    });

    const messageErrorCount = messages.filter((m) => m.startsWith('✗')).length;
    items.push({
      key: 'messages',
      label: (
        <span
          style={
            messageErrorCount > 0 ? { color: 'var(--color-error)', fontWeight: 500 } : undefined
          }
        >
          {t('common.messageLabel')} ({messages.length})
        </span>
      ),
      children: <MessagesPanel messages={messages} onDiagnose={openDiagnoseFromMessage} />,
    });

    if (explainPlan && explainPlan.rows.length > 0) {
      items.push({
        key: 'explain',
        label: t('common.executionPlan'),
        children: <ExplainPlanView data={explainPlan} dbType={dbType} isDark={tc.isDark} />,
      });
    }

    return items;
  }, [
    results,
    result,
    messages,
    explainPlan,
    dbType,
    tc.isDark,
    renderResultTable,
    renderSingleResult,
    resultViewMode,
    activeResultIndex,
    t,
    openDiagnoseFromMessage,
  ]);

  // 当 Tab items 变化导致当前 activeTab 失效时，自动切换到第一个可用 Tab
  useEffect(() => {
    const validKeys = resultTabItems.map((item) => item!.key);
    if (!validKeys.includes(activeTab)) {
      setActiveTab('result');
    }
  }, [resultTabItems, activeTab]);

  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        background: 'var(--background-card)',
        ...(isFullscreen
          ? {
              position: 'fixed' as const,
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 9999,
              height: '100vh',
            }
          : {}),
      }}
      data-testid="sql-editor"
    >
      {/* Toolbar */}
      <SQLEditorToolbar
        loading={loading}
        connectionId={connectionId}
        handleExecuteQuery={handleExecuteGuarded}
        stopQuery={stopQuery}
        showExplainPlan={showExplainPlan}
        onOptimizeSQL={openOptimizePanel}
        execElapsed={execElapsed}
        formatSQL={formatSQL}
        isFormatted={isFormatted}
        editorRef={editorRef}
        txMode={txMode}
        onTxModeChange={handleTxModeChange}
        transactionActive={transactionActive}
        handleBeginTransaction={handleBeginTransaction}
        handleCommitTransaction={handleCommitTransaction}
        handleRollbackTransaction={handleRollbackTransaction}
        saveSQL={saveSQL}
        copySQL={copySQL}
        clearEditor={clearEditor}
        exportResult={exportResult}
        hasResult={(result?.rows?.length ?? 0) > 0 || results.some((r) => r.rows.length > 0)}
        setHistoryPanelVisible={setHistoryPanelVisible}
        setSnippetManagerOpen={setSnippetManagerOpen}
        connectionOptions={connectionOptions}
        database={database}
        availableDatabases={availableDatabases}
        onConnDbChange={onConnectionDatabaseChange}
        isFullscreen={isFullscreen}
        setIsFullscreen={setIsFullscreen}
      />

      {/* SQL 方言转换提示 Banner */}
      {dialectMismatch && dbType && (
        <SqlDialectBanner
          sourceDialect={dialectMismatch.dialect}
          targetDialect={dbType}
          matchedFeatures={dialectMismatch.matchedFeatures}
          onQuickConvert={handleQuickConvert}
          onAIConvert={handleAIConvert}
          converting={aiConverting}
          onDismiss={handleDismissDialectBanner}
        />
      )}

      {/* 编辑器区域 — 无结果时占满，有结果时按 editorRatio 分配 */}
      <div
        style={{
          flex: hasResult ? `0 0 calc(${editorRatio * 100}% - 2px)` : 1,
          minHeight: hasResult ? 120 : 0,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <Editor
          height="100%"
          language="sql"
          theme={tc.isDark ? 'custom-dark' : 'custom-light'}
          value={sql}
          onChange={(value) => {
            // formatSQL 触发的变更不清除 isFormatted；手动编辑则清除（快照失效）
            if (isFormattingRef.current) {
              isFormattingRef.current = false;
            } else if (isFormatted) {
              setIsFormatted(false);
              rawSqlBeforeFormatRef.current = null;
            }
            setSql(value || '');
          }}
          onMount={handleEditorMount}
          options={{
            minimap: { enabled: editorMinimap },
            fontSize: editorFontSize,
            lineNumbers: editorLineNumbers ? 'on' : 'off',
            roundedSelection: false,
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: editorTabSize,
            wordWrap: editorWordWrap ? 'on' : 'off',
            folding: true,
            foldingStrategy: 'auto',
            showFoldingControls: 'mouseover',
            renderLineHighlight: 'all',
            selectOnLineNumbers: true,
            cursorStyle: 'line',
            cursorBlinking: 'blink',
            contextmenu: false,
            quickSuggestions: {
              other: true,
              comments: false,
              strings: false,
            },
            suggestOnTriggerCharacters: true,
            acceptSuggestionOnEnter: 'on',
            formatOnPaste: false,
            formatOnType: false,
            matchBrackets: 'near',
            autoIndent: 'keep',
            parameterHints: { enabled: false },
            wordBasedSuggestions: 'off',
            autoClosingBrackets: 'never',
            autoClosingQuotes: 'never',
            mouseWheelZoom: false,
            scrollbar: {
              vertical: 'auto',
              horizontal: 'auto',
              verticalScrollbarSize: 6,
              horizontalScrollbarSize: 6,
              useShadows: false,
            },
          }}
        />

        {/* 自定义右键菜单 */}
        {contextMenuVisible && (
          <SQLEditorContextMenu
            contextMenuRef={contextMenuRef}
            contextMenuPos={contextMenuPos}
            selectedSql={contextMenuSelectedSqlRef.current}
            connectionId={connectionId}
            loading={loading}
            handleExecuteQuery={handleExecuteGuarded}
            formatSQL={formatSQL}
            showExplainPlan={showExplainPlan}
            saveSQL={saveSQL}
            copySQL={copySQL}
            clearEditor={clearEditor}
            editorRef={editorRef}
            monacoRef={monacoRef}
            onClose={() => setContextMenuVisible(false)}
          />
        )}
      </div>

      {/* 拖拽调整条 — 仅在有结果时显示 */}
      {hasResult && (
        <div
          onMouseDown={handleResizeStart}
          onDoubleClick={resetRatio}
          className="resize-handle"
          style={{
            flex: '0 0 4px',
            // 用最深一档窗口底做分隔带，比 4px 纯边框更像「两条区域之间的缝」
            background: 'var(--background)',
            cursor: 'row-resize',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            userSelect: 'none',
          }}
        >
          <div
            style={{
              width: 24,
              height: 2,
              borderRadius: 1,
              background: 'var(--text-tertiary)',
              opacity: 0.5,
            }}
          />
        </div>
      )}

      {/* 结果面板区域 — 仅在有结果时显示 */}
      {hasResult && (
        <div
          style={{
            flex: 1,
            minHeight: 120,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            // 结果区是纯白浮面，靠顶部投影与编辑器区分家（两者底色不再完全同色）
            background: 'var(--background-card)',
            borderTop: '1px solid var(--border)',
            boxShadow: '0 -2px 8px rgba(28, 28, 26, 0.04)',
          }}
        >
          <Tabs
            type="card"
            size="small"
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as typeof activeTab)}
            style={{ background: 'var(--background-card)', padding: '0 8px' }}
            items={resultTabItems}
          />
        </div>
      )}

      {/* 查询历史抽屉 */}
      <Drawer
        title={t('common.queryHistoryTitle')}
        placement="right"
        size={400}
        onClose={() => setHistoryPanelVisible(false)}
        open={historyPanelVisible}
        styles={{ body: { padding: 0 } }}
      >
        <HistoryPanel
          onSelect={(selectedSql) => {
            setSql(selectedSql);
            setHistoryPanelVisible(false);
          }}
          onRerun={(rerunSql) => {
            setSql(rerunSql);
            setHistoryPanelVisible(false);
            // 等待 state 更新后触发执行
            setTimeout(() => handleExecuteQueryRef.current(rerunSql), 0);
          }}
          maxHistory={50}
          storageKey={`sql-history-${connectionId || 'global'}${database ? `-${database}` : ''}`}
        />
      </Drawer>

      {/* 代码片段抽屉 */}
      <SnippetManager
        open={snippetManagerOpen}
        onClose={() => setSnippetManagerOpen(false)}
        onInsert={(sqlText) => {
          setSql((prev) => (prev ? prev + '\n' + sqlText : sqlText));
        }}
        dbType={dbType}
      />

      {/* 参数输入对话框 */}
      <ParamDialog
        open={paramDialogOpen}
        params={paramDialogParams}
        onCancel={() => {
          setParamDialogOpen(false);
          setPendingSql('');
        }}
        onExecute={(values) => {
          setParamDialogOpen(false);
          const finalSql = replaceParams(pendingSql, values);
          setPendingSql('');
          // 设置替换后的 SQL 并执行
          setSql(finalSql);
          // 延迟执行以确保状态更新
          setTimeout(() => handleExecuteGuarded(), 0);
        }}
      />

      {/* AI SQL 优化抽屉（执行计划 + 表结构上下文） */}
      <SQLOptimizePanel
        open={optimizeOpen}
        onClose={() => setOptimizeOpen(false)}
        connectionId={connectionId}
        database={database}
        sql={optimizeSql}
        tabKey={tabKey}
      />

      {diagnose && (
        <SQLDiagnosePanel
          key={diagnose.key}
          open={diagnose.open}
          onClose={() => setDiagnose((prev) => (prev ? { ...prev, open: false } : prev))}
          connectionId={connectionId}
          database={database}
          sql={diagnose.sql}
          errorMessage={diagnose.error}
          tabKey={tabKey}
        />
      )}
    </div>
  );
}
