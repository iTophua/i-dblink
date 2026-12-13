import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Modal,
  Checkbox,
  Segmented,
  Space,
  App,
  Button,
  Input,
  InputNumber,
  Select,
  Progress,
  Alert,
  Tag,
  Spin,
} from 'antd';
import {
  DatabaseOutlined,
  DownloadOutlined,
  TableOutlined,
  CheckCircleOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api, EventsOn, type DumpSQLProgress, type DumpSQLResult } from '../api';
import type { DatabaseType } from '../types/api';
import { useAppStore } from '../stores/appStore';
import { isNoSQLType } from '../utils/dbTypes';
import { qualifiedTableName } from '../utils/qualifiedName';
import { getErrorMessage } from '../utils/getErrorMessage';

export type DumpSqlMode = 'structure_only' | 'structure_and_data';

export interface DumpDialogProps {
  open: boolean;
  /** 传了 tableName 时为单表转储；留空则为整库转储（可选全部或部分表） */
  tableName?: string;
  database?: string;
  connectionId?: string;
  dbType?: DatabaseType;
  initialMode?: DumpSqlMode;
  onCancel: () => void;
  onSuccess: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function DumpDialog({
  open,
  tableName = '',
  database,
  connectionId = '',
  dbType,
  initialMode = 'structure_and_data',
  onCancel,
  onSuccess,
}: DumpDialogProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const connections = useAppStore((s) => s.connections);
  const isSingleTable = Boolean(tableName);

  const [selectedConnId, setSelectedConnId] = useState(connectionId);
  const [selectedDb, setSelectedDb] = useState(database || '');
  const [dbCache, setDbCache] = useState<{ key: string; items: string[] }>({ key: '', items: [] });

  const [mode, setMode] = useState<DumpSqlMode>(initialMode);
  const [includeDrop, setIncludeDrop] = useState(true);
  const [includeCreate, setIncludeCreate] = useState(true);
  const [includeViews, setIncludeViews] = useState(!isSingleTable);
  const [batchSize, setBatchSize] = useState(100);

  const [tableCache, setTableCache] = useState<{
    key: string;
    tables: string[];
    viewCount: number;
  }>({ key: '', tables: [], viewCount: 0 });
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableFilter, setTableFilter] = useState('');

  const [dumping, setDumping] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<DumpSQLProgress | null>(null);
  const [result, setResult] = useState<DumpSQLResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeConn = useMemo(
    () => connections.find((c) => c.id === selectedConnId),
    [connections, selectedConnId]
  );
  const effectiveDbType = (dbType || activeConn?.db_type) as DatabaseType | undefined;

  const dbList = selectedConnId && dbCache.key === selectedConnId ? dbCache.items : [];
  const loadingDbs = Boolean(open && !isSingleTable && selectedConnId && dbCache.key !== selectedConnId);

  const canLoadTables = Boolean(
    open && !isSingleTable && selectedConnId && (selectedDb || effectiveDbType === 'sqlite')
  );
  const tableKey = `${selectedConnId}\u0000${selectedDb}`;
  const allTables = useMemo(
    () => (canLoadTables && tableCache.key === tableKey ? tableCache.tables : []),
    [canLoadTables, tableCache, tableKey]
  );
  const viewCount = canLoadTables && tableCache.key === tableKey ? tableCache.viewCount : 0;
  const loadingTables = canLoadTables && tableCache.key !== tableKey;

  // 打开时按传入上下文初始化状态
  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setSelectedConnId(connectionId || '');
      setSelectedDb(database || '');
      setMode(initialMode);
      setIncludeDrop(true);
      setIncludeCreate(true);
      setIncludeViews(!tableName);
      setBatchSize(100);
      setTableFilter('');
      setProgress(null);
      setResult(null);
      setErrorMsg(null);
      setDumping(false);
      setCancelling(false);
    });
  }, [open, connectionId, database, initialMode, tableName]);

  // 整库模式且未锁定连接时加载数据库下拉列表
  useEffect(() => {
    if (!open || isSingleTable || !selectedConnId) return;
    let cancelled = false;
    api
      .getDatabases(selectedConnId)
      .then((list) => {
        if (cancelled) return;
        const dbs = list ?? [];
        setDbCache({ key: selectedConnId, items: dbs });
        if (!selectedDb && dbs.length > 0) {
          setSelectedDb(dbs[0]);
        }
      })
      .catch(() => {
        if (!cancelled) setDbCache({ key: selectedConnId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [open, isSingleTable, selectedConnId, selectedDb]);

  // 整库模式下按所选连接/库加载表与视图列表
  useEffect(() => {
    if (!canLoadTables) return;
    let cancelled = false;
    api
      .getTablesCategorized(selectedConnId, selectedDb || undefined)
      .then((res) => {
        if (cancelled) return;
        const tableNames = (res?.tables ?? []).map((tb) =>
          qualifiedTableName(tb.table_name, tb.schema, effectiveDbType)
        );
        setTableCache({
          key: tableKey,
          tables: tableNames,
          viewCount: (res?.views ?? []).length,
        });
        setSelectedTables(tableNames);
      })
      .catch(() => {
        if (!cancelled) {
          setTableCache({ key: tableKey, tables: [], viewCount: 0 });
          setSelectedTables([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canLoadTables, selectedConnId, selectedDb, effectiveDbType, tableKey]);

  // 订阅后端实时转储进度事件
  useEffect(() => {
    if (!open || !dumping) return;
    const off = EventsOn('dump-sql-progress', (p: DumpSQLProgress) => {
      if (p) setProgress(p);
    });
    return off;
  }, [open, dumping]);

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return allTables;
    return allTables.filter((name) => name.toLowerCase().includes(q));
  }, [allTables, tableFilter]);

  const includeData = mode === 'structure_and_data';
  const hasSelection = isSingleTable
    ? Boolean(selectedConnId && tableName)
    : Boolean(selectedConnId && (selectedDb || effectiveDbType === 'sqlite')) &&
      (selectedTables.length > 0 || (includeViews && viewCount > 0));
  const hasContentOption = includeDrop || includeCreate || includeData || (!isSingleTable && includeViews);
  const canStart = hasSelection && hasContentOption && !dumping && !loadingTables;

  const handleStartDump = useCallback(async () => {
    if (!canStart) return;
    const baseName = isSingleTable
      ? tableName.replace(/[^\w.-]+/g, '_')
      : (selectedDb || activeConn?.name || 'database').replace(/[^\w.-]+/g, '_');
    const suffix = includeData ? 'full' : 'structure';
    const defaultFilename = `${baseName}_${suffix}.sql`;

    let savePath: string;
    try {
      savePath = await api.saveSqlFileDialog(defaultFilename);
    } catch (err) {
      message.error(`${t('common.importExport.exportFailed')}: ${getErrorMessage(err)}`);
      return;
    }
    if (!savePath) return;

    setDumping(true);
    setCancelling(false);
    setResult(null);
    setErrorMsg(null);
    setProgress({
      phase: 'preparing',
      table_index: 0,
      total_tables: isSingleTable ? 1 : selectedTables.length + (includeViews ? viewCount : 0),
      current_table: '',
      rows_written: 0,
      bytes_written: 0,
    });

    try {
      const targetTables = isSingleTable
        ? [tableName]
        : selectedTables.length === allTables.length
          ? []
          : selectedTables;
      const res = await api.dumpDatabaseToFile({
        connection_id: selectedConnId,
        database: selectedDb,
        tables: targetTables,
        include_drop: includeDrop,
        include_create: includeCreate,
        include_data: includeData,
        include_views: !isSingleTable && includeViews,
        batch_insert_size: batchSize,
        max_rows_per_table: 0,
        path: savePath,
      });
      setResult(res);
      message.success(t('common.sqlFileExportedSuccessfully'));
      onSuccess();
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.toLowerCase().includes('cancel')) {
        setErrorMsg(t('common.dumpSqlDialog.cancelled'));
      } else {
        setErrorMsg(msg);
        message.error(`${t('common.importExport.exportFailed')}: ${msg}`);
      }
    } finally {
      setDumping(false);
      setCancelling(false);
    }
  }, [
    canStart,
    isSingleTable,
    tableName,
    selectedDb,
    activeConn?.name,
    includeData,
    selectedTables,
    includeViews,
    viewCount,
    allTables.length,
    selectedConnId,
    includeDrop,
    includeCreate,
    batchSize,
    message,
    t,
    onSuccess,
  ]);

  const handleCancelDump = async () => {
    setCancelling(true);
    try {
      await api.cancelDumpSQL();
    } catch {
      // 忽略取消调用异常
    }
  };

  const handleModalClose = () => {
    if (dumping) return;
    onCancel();
  };

  const progressPercent =
    progress && progress.total_tables > 0
      ? Math.min(100, Math.round((progress.table_index / progress.total_tables) * 100))
      : 0;

  const connOptions = useMemo(
    () =>
      connections
        .filter((c) => !isNoSQLType(c.db_type))
        .map((c) => ({
          value: c.id,
          label:
            c.status === 'connected'
              ? `${c.name} (${c.db_type})`
              : `${c.name} (${c.db_type}) · ${t('common.dataCompare.notConnected')}`,
          disabled: c.status !== 'connected',
        })),
    [connections, t]
  );

  const toggleTable = (name: string) => {
    setSelectedTables((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]
    );
  };

  return (
    <Modal
      title={
        <Space size={8}>
          <DownloadOutlined />
          <span>{isSingleTable ? t('common.dumpSqlFile') : t('common.dumpSqlDialog.databaseTitle')}</span>
        </Space>
      }
      open={open}
      onCancel={handleModalClose}
      mask={{ closable: !dumping }}
      width={isSingleTable ? 520 : 660}
      destroyOnHidden
      transitionName=""
      maskTransitionName=""
      footer={
        dumping ? (
          <Button danger loading={cancelling} onClick={handleCancelDump}>
            {t('common.dumpSqlDialog.cancelDump')}
          </Button>
        ) : (
          <Space>
            <Button onClick={handleModalClose}>
              {result ? t('common.close') : t('common.cancel')}
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              disabled={!canStart}
              onClick={handleStartDump}
              data-testid="dump-sql-start"
            >
              {result ? t('common.dumpSqlDialog.dumpAgain') : t('common.dumpSqlDialog.startDump')}
            </Button>
          </Space>
        )
      }
    >
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        {/* 目标对象信息 / 选择区 */}
        {isSingleTable || (connectionId && database) ? (
          <div className="tool-summary-strip">
            <span className="tool-summary-chip">
              <DatabaseOutlined aria-hidden="true" />
              <strong>{activeConn?.name || selectedConnId}</strong>
              {selectedDb && <span className="tool-summary-sep">/</span>}
              {selectedDb && <span>{selectedDb}</span>}
              {isSingleTable && <span className="tool-summary-sep">/</span>}
              {isSingleTable && (
                <Tag style={{ marginInlineEnd: 0 }}>
                  <TableOutlined style={{ marginRight: 4 }} />
                  {tableName}
                </Tag>
              )}
            </span>
            {effectiveDbType && <Tag style={{ marginInlineEnd: 0 }}>{effectiveDbType.toUpperCase()}</Tag>}
          </div>
        ) : (
          <div className="tool-card-row">
            <div className="tool-field">
              <div className="tool-field-label">{t('common.dataCompare.connection')}</div>
              <Select
                style={{ width: '100%' }}
                showSearch
                optionFilterProp="label"
                placeholder={t('common.migration.selectConnection')}
                value={selectedConnId || undefined}
                onChange={(id) => {
                  setSelectedConnId(id);
                  setSelectedDb('');
                  setResult(null);
                  setErrorMsg(null);
                }}
                options={connOptions}
                disabled={dumping}
                data-testid="dump-sql-conn"
              />
            </div>
            <div className="tool-field">
              <div className="tool-field-label">{t('common.dataCompare.database')}</div>
              <Select
                style={{ width: '100%' }}
                showSearch
                optionFilterProp="label"
                placeholder={t('common.migration.selectDatabase')}
                value={selectedDb || undefined}
                onChange={(dbName) => {
                  setSelectedDb(dbName);
                  setResult(null);
                  setErrorMsg(null);
                }}
                loading={loadingDbs}
                disabled={dumping || !selectedConnId}
                options={dbList.map((d) => ({ value: d, label: d }))}
                data-testid="dump-sql-db"
              />
            </div>
          </div>
        )}

        {/* 转储模式切换：仅结构 / 结构和数据 */}
        <div>
          <div className="tool-field-label">{t('common.dumpContent')}</div>
          <Segmented
            block
            value={mode}
            disabled={dumping}
            onChange={(val) => setMode(val as DumpSqlMode)}
            options={[
              { value: 'structure_only', label: t('common.structureOnly') },
              { value: 'structure_and_data', label: t('common.structureAndData') },
            ]}
            data-testid="dump-sql-mode"
          />
        </div>

        {/* SQL 选项区 */}
        <div className="tool-options-card">
          <div className="tool-options-grid">
            <Checkbox
              checked={includeDrop}
              disabled={dumping}
              onChange={(e) => setIncludeDrop(e.target.checked)}
            >
              DROP TABLE IF EXISTS
            </Checkbox>
            <Checkbox
              checked={includeCreate}
              disabled={dumping}
              onChange={(e) => setIncludeCreate(e.target.checked)}
            >
              CREATE TABLE
            </Checkbox>
            {!isSingleTable && (
              <Checkbox
                checked={includeViews}
                disabled={dumping}
                onChange={(e) => setIncludeViews(e.target.checked)}
              >
                {t('common.dumpSqlDialog.includeViews', { count: viewCount })}
              </Checkbox>
            )}
            {includeData && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {t('common.dumpSqlDialog.batchInsertSize')}
                </span>
                <InputNumber
                  size="small"
                  min={1}
                  max={1000}
                  value={batchSize}
                  disabled={dumping}
                  onChange={(v) => setBatchSize(v ?? 100)}
                  style={{ width: 84 }}
                />
              </div>
            )}
          </div>
        </div>

        {/* 整库模式：可搜索的表多选清单 */}
        {!isSingleTable && selectedConnId && (selectedDb || effectiveDbType === 'sqlite') && (
          <div className="tool-table-picker">
            <div className="tool-table-picker-head">
              <Input
                size="small"
                prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
                placeholder={t('common.dumpSqlDialog.searchTables')}
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                allowClear
                disabled={dumping}
                style={{ width: 220 }}
              />
              <Space size={6}>
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {t('common.dumpSqlDialog.selectedCount', {
                    selected: selectedTables.length,
                    total: allTables.length,
                  })}
                </Tag>
                <Button
                  size="small"
                  type="text"
                  disabled={dumping || allTables.length === 0}
                  onClick={() => setSelectedTables(allTables)}
                >
                  {t('common.selectAll')}
                </Button>
                <Button
                  size="small"
                  type="text"
                  disabled={dumping || selectedTables.length === 0}
                  onClick={() => setSelectedTables([])}
                >
                  {t('common.deselectAll')}
                </Button>
              </Space>
            </div>

            <div className="tool-table-picker-body">
              {loadingTables ? (
                <div className="tool-table-picker-empty">
                  <Spin size="small" />
                </div>
              ) : filteredTables.length === 0 ? (
                <div className="tool-table-picker-empty">
                  {allTables.length === 0
                    ? t('common.dumpSqlDialog.noTables')
                    : t('common.dumpSqlDialog.noMatchedTables')}
                </div>
              ) : (
                <div className="tool-table-check-grid">
                  {filteredTables.map((name) => (
                    <Checkbox
                      key={name}
                      checked={selectedTables.includes(name)}
                      disabled={dumping}
                      onChange={() => toggleTable(name)}
                      className="tool-table-check-item"
                    >
                      <span title={name}>{name}</span>
                    </Checkbox>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 实时进度条 */}
        {dumping && progress && (
          <div className="tool-progress-card" data-testid="dump-sql-progress">
            <div className="tool-progress-head">
              <span>
                {progress.phase === 'preparing'
                  ? t('common.dumpSqlDialog.preparing')
                  : t('common.dumpSqlDialog.dumpingTable', {
                      table: progress.current_table || '-',
                      current: progress.table_index,
                      total: progress.total_tables,
                    })}
              </span>
              <span className="tool-progress-meta">
                {progress.rows_written.toLocaleString()} {t('common.dumpSqlDialog.rowsUnit')} ·{' '}
                {formatBytes(progress.bytes_written)}
              </span>
            </div>
            <Progress percent={progressPercent} size="small" status="active" />
          </div>
        )}

        {/* 报错提示 */}
        {errorMsg && <Alert type="error" showIcon title={errorMsg} />}

        {/* 完成摘要 */}
        {result && (
          <div className="tool-result-card" data-testid="dump-sql-result">
            <div className="tool-result-title">
              <CheckCircleOutlined style={{ color: 'var(--color-success)' }} />
              <span>{t('common.dumpSqlDialog.completed')}</span>
            </div>
            <div className="tool-result-stats">
              <Tag color="green">
                {t('common.dumpSqlDialog.tablesStat', { count: result.tables_dumped })}
              </Tag>
              {result.views_dumped > 0 && (
                <Tag color="blue">
                  {t('common.dumpSqlDialog.viewsStat', { count: result.views_dumped })}
                </Tag>
              )}
              {result.rows_written > 0 && (
                <Tag>{`${result.rows_written.toLocaleString()} ${t('common.dumpSqlDialog.rowsUnit')}`}</Tag>
              )}
              <Tag>{formatBytes(result.bytes_written)}</Tag>
              <Tag>{`${(result.elapsed_ms / 1000).toFixed(2)}s`}</Tag>
            </div>
            <div className="tool-result-path" title={result.path}>
              {result.path}
            </div>
            {result.warnings && result.warnings.length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginTop: 8 }}
                title={t('common.dumpSqlDialog.warningsTitle', { count: result.warnings.length })}
                description={
                  <ul style={{ margin: 0, paddingInlineStart: 18, maxHeight: 96, overflow: 'auto' }}>
                    {result.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                }
              />
            )}
          </div>
        )}
      </Space>
    </Modal>
  );
}

export default DumpDialog;
