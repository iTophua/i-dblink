import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Modal,
  Checkbox,
  Segmented,
  Space,
  App,
  Button,
  Input,
  Select,
  Progress,
  Alert,
  Tag,
  Spin,
} from 'antd';
import {
  FolderOutlined,
  DatabaseOutlined,
  UploadOutlined,
  CheckCircleOutlined,
  SearchOutlined,
  DownloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api, EventsOn } from '../api';
import type {
  BackupProgress,
  BackupResult,
  BackupToolCheckResponse,
  RestoreProgress,
  RestoreResult,
} from '../types/api';
import { useAppStore } from '../stores/appStore';
import {
  isBackupSupportedType,
  isMongoDBType,
  isMySQLFamilyType,
  isPostgresFamilyType,
} from '../utils/dbTypes';
import { qualifiedTableName } from '../utils/qualifiedName';
import { getErrorMessage } from '../utils/getErrorMessage';

export interface BackupRestoreDialogProps {
  open: boolean;
  mode: 'backup' | 'restore';
  connectionId: string;
  dbType: string;
  database?: string;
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

function formatDuration(ms: number): string {
  if (!ms || ms < 1000) return `${ms || 0} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function defaultBackupFilename(dbName: string, dbType: string, compress: boolean): string {
  const safeDb = (dbName || 'database').replace(/[^\w.-]+/g, '_');
  const stamp = new Date().toISOString().slice(0, 10);
  if (isMongoDBType(dbType)) {
    return `${safeDb}_${stamp}${compress ? '.json.gz' : '.json'}`;
  }
  if (dbType === 'sqlite') {
    return `${safeDb}_${stamp}${compress ? '.sql.gz' : '.db'}`;
  }
  return `${safeDb}_${stamp}${compress ? '.sql.gz' : '.sql'}`;
}

interface BackupRestoreBodyProps {
  initialMode: 'backup' | 'restore';
  initialConnectionId: string;
  initialDbType: string;
  initialDatabase: string;
  onCancel: () => void;
  onSuccess: () => void;
}

function BackupRestoreBody({
  initialMode,
  initialConnectionId,
  initialDbType,
  initialDatabase,
  onCancel,
  onSuccess,
}: BackupRestoreBodyProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const connections = useAppStore((s) => s.connections);

  const supportedConns = useMemo(
    () => connections.filter((c) => isBackupSupportedType(c.db_type)),
    [connections]
  );

  const [mode, setMode] = useState<'backup' | 'restore'>(initialMode);
  const [selectedConnId, setSelectedConnId] = useState<string>(() => {
    if (initialConnectionId) return initialConnectionId;
    return supportedConns.find((c) => c.status === 'connected')?.id || '';
  });
  const [selectedDb, setSelectedDb] = useState<string>(initialDatabase);
  const [dbList, setDbList] = useState<string[]>([]);
  const [loadingDbs, setLoadingDbs] = useState(false);

  const activeConn = useMemo(
    () => connections.find((c) => c.id === selectedConnId),
    [connections, selectedConnId]
  );
  const effectiveDbType = activeConn?.db_type || initialDbType || '';
  const isSupported = isBackupSupportedType(effectiveDbType);
  const isMongo = isMongoDBType(effectiveDbType);
  const isSQLite = effectiveDbType === 'sqlite';
  const canUseCLI = isMySQLFamilyType(effectiveDbType) || isPostgresFamilyType(effectiveDbType);

  const [capability, setCapability] = useState<BackupToolCheckResponse | null>(null);
  const [engine, setEngine] = useState<'builtin' | 'cli'>('builtin');

  // 备份选项
  const [includeStructure, setIncludeStructure] = useState(true);
  const [includeData, setIncludeData] = useState(true);
  const [includeDrop, setIncludeDrop] = useState(true);
  const [includeViews, setIncludeViews] = useState(true);
  const [compress, setCompress] = useState(false);
  const [tableList, setTableList] = useState<string[]>([]);
  const [loadingTables, setLoadingTables] = useState(false);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableFilter, setTableFilter] = useState('');

  // 恢复选项
  const [stopOnError, setStopOnError] = useState(true);
  const [dropExisting, setDropExisting] = useState(false);

  // 文件路径与运行态
  const [filePath, setFilePath] = useState('');
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [backupProgress, setBackupProgress] = useState<BackupProgress | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<RestoreProgress | null>(null);
  const [backupResult, setBackupResult] = useState<BackupResult | null>(null);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 自动检测当前数据库类型的备份引擎与系统 CLI
  useEffect(() => {
    if (!effectiveDbType || !isSupported) return;
    let alive = true;
    api
      .checkBackupTool(effectiveDbType)
      .then((cap) => {
        if (!alive) return;
        setCapability(cap);
        if (
          engine === 'cli' &&
          ((mode === 'backup' && !cap.cli_available) ||
            (mode === 'restore' && !cap.restore_cli_available))
        ) {
          setEngine('builtin');
        }
      })
      .catch(() => {
        if (alive) {
          setCapability({ available: isSupported, builtin_supported: isSupported });
        }
      });
    return () => {
      alive = false;
    };
  }, [effectiveDbType, engine, isSupported, mode]);

  // 加载连接的数据库列表
  useEffect(() => {
    if (!selectedConnId || !isSupported) return;
    if (activeConn && activeConn.status !== 'connected') return;
    let alive = true;
    api
      .getDatabases(selectedConnId)
      .then((dbs) => {
        if (!alive) return;
        const list = Array.isArray(dbs) ? dbs : [];
        setDbList(list);
        setSelectedDb((prev) => {
          if (prev && list.includes(prev)) return prev;
          return prev || activeConn?.database || list[0] || '';
        });
      })
      .catch(() => {
        if (alive) setDbList([]);
      })
      .finally(() => {
        if (alive) setLoadingDbs(false);
      });
    return () => {
      alive = false;
    };
  }, [activeConn, isSupported, selectedConnId]);

  // 备份模式下加载表/集合清单，支持按表/集合部分备份
  useEffect(() => {
    if (mode !== 'backup' || !selectedConnId || !selectedDb || !isSupported) return;
    if (activeConn && activeConn.status !== 'connected') return;
    let alive = true;
    api
      .getTablesCategorized(selectedConnId, selectedDb)
      .then((res) => {
        if (!alive) return;
        const names = (res?.tables || []).map((tb) =>
          qualifiedTableName(tb.table_name, tb.schema, effectiveDbType)
        );
        setTableList(names);
        setSelectedTables(names);
      })
      .catch(() => {
        if (alive) {
          setTableList([]);
          setSelectedTables([]);
        }
      })
      .finally(() => {
        if (alive) setLoadingTables(false);
      });
    return () => {
      alive = false;
    };
  }, [activeConn, effectiveDbType, isSupported, mode, selectedConnId, selectedDb]);

  // 订阅实时进度事件
  useEffect(() => {
    const offBackup = EventsOn('backup-progress', (p: BackupProgress) => {
      setBackupProgress(p);
    });
    const offRestore = EventsOn('restore-progress', (p: RestoreProgress) => {
      setRestoreProgress(p);
    });
    return () => {
      offBackup();
      offRestore();
    };
  }, []);

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return tableList;
    return tableList.filter((name) => name.toLowerCase().includes(q));
  }, [tableFilter, tableList]);

  const handlePickFile = useCallback(async () => {
    try {
      if (mode === 'backup') {
        const defaultName = defaultBackupFilename(selectedDb, effectiveDbType, compress);
        const picked = await api.saveBackupFileDialog(defaultName, effectiveDbType, compress);
        if (picked) setFilePath(picked);
      } else {
        const picked = await api.openBackupFileDialog(effectiveDbType);
        if (picked) setFilePath(picked);
      }
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  }, [compress, effectiveDbType, message, mode, selectedDb]);

  const handleExecute = async () => {
    if (!selectedConnId) {
      message.warning(t('common.mainLayout.selectConnectionFirst'));
      return;
    }
    if (!selectedDb && !isSQLite) {
      message.warning(t('common.pleaseEnterDatabaseName'));
      return;
    }

    let targetPath = filePath.trim();
    if (!targetPath) {
      // 未预选路径时直接弹出原生保存/打开对话框，一步到位
      try {
        if (mode === 'backup') {
          targetPath = await api.saveBackupFileDialog(
            defaultBackupFilename(selectedDb, effectiveDbType, compress),
            effectiveDbType,
            compress
          );
        } else {
          targetPath = await api.openBackupFileDialog(effectiveDbType);
        }
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
        return;
      }
      if (!targetPath) return;
      setFilePath(targetPath);
    }

    if (mode === 'backup' && !includeStructure && !includeData) {
      message.warning(t('common.backupRestore.selectStructureOrData'));
      return;
    }

    setRunning(true);
    setCancelling(false);
    setErrorMsg(null);
    setBackupResult(null);
    setRestoreResult(null);
    setBackupProgress(null);
    setRestoreProgress(null);

    try {
      if (mode === 'backup') {
        const tablesToBackup =
          tableList.length > 0 &&
          selectedTables.length > 0 &&
          selectedTables.length < tableList.length
            ? selectedTables
            : undefined;
        const res = await api.backupWithOptions({
          connection_id: selectedConnId,
          database: selectedDb || 'main',
          tables: tablesToBackup,
          include_structure: includeStructure,
          include_data: includeData,
          include_drop: includeDrop,
          include_views: includeViews,
          compress,
          engine,
          file_path: targetPath,
        });
        setBackupResult(res);
        message.success(t('common.backupSuccess'));
        onSuccess();
      } else {
        const res = await api.restoreWithOptions({
          connection_id: selectedConnId,
          database: selectedDb || 'main',
          file_path: targetPath,
          engine,
          stop_on_error: stopOnError,
          drop_existing: dropExisting,
        });
        setRestoreResult(res);
        if (res.statements_failed > 0) {
          message.warning(
            t('common.backupRestore.restoreCompletedWithErrors', {
              ok: res.statements_executed,
              failed: res.statements_failed,
            })
          );
        } else {
          message.success(t('common.restoreSuccess'));
        }
        window.dispatchEvent(
          new CustomEvent('refresh-connection-tree', {
            detail: { connectionId: selectedConnId, database: selectedDb },
          })
        );
        onSuccess();
      }
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      if (msg.includes('已取消') || msg.toLowerCase().includes('cancel')) {
        message.info(t('common.backupRestore.cancelled'));
      } else {
        setErrorMsg(msg);
        message.error(
          `${t('common.failedToBackupOrRestore', {
            mode: mode === 'backup' ? t('common.backup') : t('common.restore'),
          })}: ${msg}`
        );
      }
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const handleCancelRunning = () => {
    setCancelling(true);
    void api.cancelBackupRestore();
  };

  const progressPercent = (() => {
    if (mode === 'backup') {
      if (!backupProgress) return 0;
      if (backupProgress.phase === 'done') return 100;
      if (backupProgress.total > 0) {
        return Math.min(99, Math.round((backupProgress.current / backupProgress.total) * 100));
      }
      return 15;
    }
    if (!restoreProgress) return 0;
    if (restoreProgress.phase === 'done') return 100;
    if (restoreProgress.total_bytes > 0) {
      return Math.min(
        99,
        Math.round((restoreProgress.bytes_read / restoreProgress.total_bytes) * 100)
      );
    }
    return 15;
  })();

  const cliReady =
    mode === 'backup'
      ? Boolean(capability?.cli_available)
      : Boolean(capability?.restore_cli_available);
  const cliToolName =
    mode === 'backup' ? capability?.cli_tool_name : capability?.restore_cli_tool_name;
  const cliPath = mode === 'backup' ? capability?.cli_path : capability?.restore_cli_path;

  const connOptions = useMemo(
    () =>
      supportedConns.map((c) => ({
        value: c.id,
        label:
          c.status === 'connected'
            ? `${c.name} (${c.db_type})`
            : `${c.name} (${c.db_type}) · ${t('common.dataCompare.notConnected')}`,
        disabled: c.status !== 'connected',
      })),
    [supportedConns, t]
  );

  return (
    <Modal
      title={
        <Space size={8}>
          <DatabaseOutlined style={{ color: 'var(--color-primary)' }} />
          <span>
            {mode === 'backup' ? t('common.backupDatabase') : t('common.restoreDatabase')}
          </span>
          {effectiveDbType && (
            <Tag style={{ margin: 0, fontSize: 11 }}>{effectiveDbType.toUpperCase()}</Tag>
          )}
        </Space>
      }
      open
      onCancel={running ? undefined : onCancel}
      closable={!running}
      mask={{ closable: !running }}
      width={600}
      transitionName=""
      maskTransitionName=""
      footer={
        <Space size={8}>
          {running ? (
            <Button danger loading={cancelling} onClick={handleCancelRunning}>
              {t('common.cancel')}
            </Button>
          ) : (
            <Button onClick={onCancel}>{t('common.close')}</Button>
          )}
          {isSupported && (
            <Button
              type="primary"
              icon={mode === 'backup' ? <DownloadOutlined /> : <UploadOutlined />}
              loading={running}
              onClick={() => void handleExecute()}
              data-testid="backup-restore-submit"
            >
              {mode === 'backup' ? t('common.startBackup') : t('common.startRestore')}
            </Button>
          )}
        </Space>
      }
    >
      {!isSupported ? (
        <Alert
          type="info"
          showIcon
          title={t('common.currentDbTypeNotSupported', {
            mode: mode === 'backup' ? t('common.backup') : t('common.restore'),
          })}
          description={t('common.backupRestore.supportedTypesHint')}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 模式切换与引擎信息 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <Segmented
              size="small"
              value={mode}
              disabled={running}
              onChange={(v) => {
                setMode(v as 'backup' | 'restore');
                setFilePath('');
                setErrorMsg(null);
                setBackupResult(null);
                setRestoreResult(null);
              }}
              options={[
                { value: 'backup', label: t('common.backup') },
                { value: 'restore', label: t('common.restore') },
              ]}
              data-testid="backup-restore-mode-switch"
            />
            <Tag
              icon={<SafetyCertificateOutlined />}
              color="blue"
              style={{ margin: 0, fontSize: 11 }}
              title={cliPath || undefined}
            >
              {engine === 'cli' && cliToolName
                ? `${t('common.backupRestore.engineCli')}: ${cliToolName}`
                : t('common.backupRestore.engineBuiltinReady')}
            </Tag>
          </div>

          {/* 连接与目标库 */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
                {t('common.backupRestore.connection')}
              </div>
              <Select
                size="small"
                value={selectedConnId || undefined}
                disabled={running || Boolean(initialConnectionId && initialDatabase)}
                onChange={(v) => {
                  setSelectedConnId(v);
                  setSelectedDb('');
                  setFilePath('');
                  setLoadingDbs(true);
                }}
                options={connOptions}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                placeholder={t('common.mainLayout.selectConnectionFirst')}
                data-testid="backup-conn-select"
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
                {t('common.database')}
              </div>
              <Select
                size="small"
                showSearch
                value={selectedDb || undefined}
                loading={loadingDbs}
                disabled={running || isSQLite}
                onChange={(v) => {
                  setSelectedDb(v);
                  if (mode === 'backup') setLoadingTables(true);
                }}
                options={dbList.map((d) => ({ value: d, label: d }))}
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                placeholder={isSQLite ? 'main' : t('common.databaseName')}
                data-testid="backup-db-select"
              />
            </div>
          </div>

          {/* 引擎选择（MySQL/PG 家族检测到系统 CLI 时提供切换） */}
          {canUseCLI && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.backupRestore.engineLabel')}
              </span>
              <Segmented
                size="small"
                disabled={running}
                value={engine}
                onChange={(v) => setEngine(v as 'builtin' | 'cli')}
                options={[
                  { value: 'builtin', label: t('common.backupRestore.engineBuiltin') },
                  {
                    value: 'cli',
                    label: cliReady
                      ? `${t('common.backupRestore.engineCli')} (${cliToolName})`
                      : `${t('common.backupRestore.engineCli')} (${t('common.backupRestore.cliMissing')})`,
                    disabled: !cliReady,
                  },
                ]}
              />
            </div>
          )}

          {/* 备份专属选项 */}
          {mode === 'backup' && (
            <>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>
                  {t('common.backupContent')}
                </div>
                <Space size={16} wrap>
                  <Checkbox
                    checked={includeStructure}
                    disabled={running}
                    onChange={(e) => setIncludeStructure(e.target.checked)}
                  >
                    {isMongo
                      ? t('common.backupRestore.includeIndexes')
                      : t('common.includeStructure')}
                  </Checkbox>
                  <Checkbox
                    checked={includeData}
                    disabled={running}
                    onChange={(e) => setIncludeData(e.target.checked)}
                  >
                    {t('common.dumpDialog.includeData')}
                  </Checkbox>
                  {!isMongo && includeStructure && (
                    <>
                      <Checkbox
                        checked={includeDrop}
                        disabled={running}
                        onChange={(e) => setIncludeDrop(e.target.checked)}
                      >
                        DROP IF EXISTS
                      </Checkbox>
                      <Checkbox
                        checked={includeViews}
                        disabled={running}
                        onChange={(e) => setIncludeViews(e.target.checked)}
                      >
                        {t('common.databaseProperties.views')}
                      </Checkbox>
                    </>
                  )}
                  <Checkbox
                    checked={compress}
                    disabled={running}
                    onChange={(e) => setCompress(e.target.checked)}
                    data-testid="backup-compress-checkbox"
                  >
                    {t('common.backupRestore.compressGzip')}
                  </Checkbox>
                </Space>
              </div>

              {/* 可选表/集合范围 */}
              {tableList.length > 0 && (
                <div
                  style={{
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '6px 10px',
                      background: 'var(--background-toolbar)',
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <Checkbox
                      checked={selectedTables.length === tableList.length}
                      indeterminate={
                        selectedTables.length > 0 && selectedTables.length < tableList.length
                      }
                      disabled={running}
                      onChange={(e) => setSelectedTables(e.target.checked ? tableList : [])}
                    >
                      <span style={{ fontSize: 12 }}>
                        {t('common.backupRestore.selectedObjects', {
                          selected: selectedTables.length,
                          total: tableList.length,
                        })}
                      </span>
                    </Checkbox>
                    <Input
                      size="small"
                      allowClear
                      prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
                      placeholder={t('common.search')}
                      value={tableFilter}
                      onChange={(e) => setTableFilter(e.target.value)}
                      style={{ width: 170, marginLeft: 'auto' }}
                    />
                  </div>
                  <div style={{ maxHeight: 136, overflow: 'auto', padding: '6px 10px' }}>
                    <Spin spinning={loadingTables} size="small">
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
                          gap: 4,
                        }}
                      >
                        {filteredTables.map((tb) => (
                          <Checkbox
                            key={tb}
                            checked={selectedTables.includes(tb)}
                            disabled={running}
                            onChange={(e) =>
                              setSelectedTables((prev) =>
                                e.target.checked
                                  ? [...prev, tb]
                                  : prev.filter((item) => item !== tb)
                              )
                            }
                            style={{ fontSize: 12, fontFamily: 'var(--font-family-code)' }}
                          >
                            <span
                              title={tb}
                              style={{
                                display: 'inline-block',
                                maxWidth: 130,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                verticalAlign: 'bottom',
                              }}
                            >
                              {tb}
                            </span>
                          </Checkbox>
                        ))}
                      </div>
                    </Spin>
                  </div>
                </div>
              )}
            </>
          )}

          {/* 恢复专属选项 */}
          {mode === 'restore' && (
            <>
              <Alert
                type="warning"
                showIcon
                title={t('common.backupRestore.restoreWarning', {
                  database: selectedDb || 'main',
                })}
              />
              <Space size={16} wrap>
                <Checkbox
                  checked={stopOnError}
                  disabled={running}
                  onChange={(e) => setStopOnError(e.target.checked)}
                >
                  {t('common.backupRestore.stopOnError')}
                </Checkbox>
                {(isMongo || isPostgresFamilyType(effectiveDbType)) && (
                  <Checkbox
                    checked={dropExisting}
                    disabled={running}
                    onChange={(e) => setDropExisting(e.target.checked)}
                  >
                    {t('common.backupRestore.dropExisting')}
                  </Checkbox>
                )}
              </Space>
            </>
          )}

          {/* 文件路径选择（Wails 原生对话框，可手动编辑也可点按钮选择） */}
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
              {mode === 'backup' ? t('common.savePath') : t('common.backupRestore.backupFile')}
            </div>
            <Space.Compact style={{ width: '100%' }}>
              <Input
                size="small"
                value={filePath}
                disabled={running}
                onChange={(e) => setFilePath(e.target.value)}
                placeholder={
                  mode === 'backup'
                    ? defaultBackupFilename(selectedDb, effectiveDbType, compress)
                    : t('common.backupRestore.selectFilePlaceholder')
                }
                style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                data-testid="backup-file-path-input"
              />
              <Button
                size="small"
                disabled={running}
                icon={mode === 'backup' ? <FolderOutlined /> : <UploadOutlined />}
                onClick={() => void handlePickFile()}
                data-testid="backup-pick-file-btn"
              >
                {mode === 'backup' ? t('common.selectPath') : t('common.selectFile')}
              </Button>
            </Space.Compact>
          </div>

          {/* 实时进度条 */}
          {running && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--background-toolbar)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  marginBottom: 4,
                  color: 'var(--text-secondary)',
                }}
              >
                <span>
                  {mode === 'backup'
                    ? backupProgress?.current_object || t('common.backupRestore.backingUp')
                    : restoreProgress?.current_object || t('common.backupRestore.restoring')}
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {mode === 'backup'
                    ? `${backupProgress?.rows_processed ?? 0} rows · ${formatBytes(backupProgress?.bytes_written ?? 0)}`
                    : `${restoreProgress?.statements_executed ?? 0} ${t('common.backupRestore.statements')}`}
                </span>
              </div>
              <Progress percent={progressPercent} size="small" status="active" />
            </div>
          )}

          {/* 错误提示 */}
          {errorMsg && <Alert type="error" showIcon title={errorMsg} />}

          {/* 成功结果摘要 */}
          {backupResult && (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              title={t('common.backupSuccess')}
              description={
                <div style={{ fontSize: 12, lineHeight: 1.6 }}>
                  <div style={{ wordBreak: 'break-all', fontFamily: 'var(--font-family-code)' }}>
                    {backupResult.file_path}
                  </div>
                  <div>
                    {t('common.backupRestore.backupSummary', {
                      tables: backupResult.tables_backed_up,
                      rows: backupResult.rows_written.toLocaleString(),
                      size: formatBytes(backupResult.bytes_written),
                      duration: formatDuration(backupResult.elapsed_ms),
                    })}
                  </div>
                </div>
              }
            />
          )}

          {restoreResult && (
            <Alert
              type={restoreResult.statements_failed > 0 ? 'warning' : 'success'}
              showIcon
              title={
                restoreResult.statements_failed > 0
                  ? t('common.backupRestore.restoreCompletedWithErrors', {
                      ok: restoreResult.statements_executed,
                      failed: restoreResult.statements_failed,
                    })
                  : t('common.restoreSuccess')
              }
              description={
                <div style={{ fontSize: 12, lineHeight: 1.6 }}>
                  <div>
                    {t('common.backupRestore.restoreSummary', {
                      executed:
                        restoreResult.documents_restored && restoreResult.documents_restored > 0
                          ? restoreResult.documents_restored
                          : restoreResult.statements_executed,
                      duration: formatDuration(restoreResult.elapsed_ms),
                    })}
                  </div>
                  {restoreResult.errors && restoreResult.errors.length > 0 && (
                    <pre
                      style={{
                        margin: '6px 0 0',
                        maxHeight: 120,
                        overflow: 'auto',
                        fontSize: 11,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        background: 'transparent',
                        padding: 0,
                      }}
                    >
                      {restoreResult.errors.join('\n')}
                    </pre>
                  )}
                </div>
              }
            />
          )}
        </div>
      )}
    </Modal>
  );
}

export function BackupRestoreDialog({
  open,
  mode,
  connectionId,
  dbType,
  database,
  onCancel,
  onSuccess,
}: BackupRestoreDialogProps) {
  if (!open) return null;
  return (
    <BackupRestoreBody
      key={`${mode}:${connectionId}:${database ?? ''}`}
      initialMode={mode}
      initialConnectionId={connectionId}
      initialDbType={dbType}
      initialDatabase={database || ''}
      onCancel={onCancel}
      onSuccess={onSuccess}
    />
  );
}
