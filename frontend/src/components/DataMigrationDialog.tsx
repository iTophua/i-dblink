import { useState, useCallback, useEffect, useMemo } from 'react';
import {
  Modal,
  Steps,
  Select,
  Button,
  App,
  Table,
  Space,
  Switch,
  InputNumber,
  Input,
  Tag,
  Alert,
  Tooltip,
} from 'antd';
import {
  SwapOutlined,
  DatabaseOutlined,
  TableOutlined,
  PlayCircleOutlined,
  SearchOutlined,
  LinkOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ArrowRightOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../stores/appStore';
import { isNoSQLType } from '../utils/dbTypes';
import { api } from '../api';
import { getErrorMessage } from '../utils/getErrorMessage';

export interface DataMigrationDialogProps {
  open: boolean;
  onClose: () => void;
  /** 预填的源连接与库（从主界面当前选中项带入） */
  preset?: { connectionId?: string; database?: string } | null;
  /** 点击「连接」按钮时复用主界面的建连流程（含密码弹窗兜底） */
  onConnectConnection?: (connectionId: string) => Promise<void>;
}

interface MigrationTablePreview {
  table_name: string;
  row_count: number;
  columns: { column_name: string; data_type: string; is_nullable: string }[];
  compatible: boolean;
  warnings: string[];
}

interface MigrationTableResult {
  table_name: string;
  row_count: number;
  time_ms: number;
  success: boolean;
  error: string;
}

export function DataMigrationDialog({
  open,
  onClose,
  preset,
  onConnectConnection,
}: DataMigrationDialogProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const connections = useAppStore((s) => s.connections);

  const [currentStep, setCurrentStep] = useState(0);
  const [sourceConnId, setSourceConnId] = useState('');
  const [sourceDatabase, setSourceDatabase] = useState('');
  const [targetConnId, setTargetConnId] = useState('');
  const [targetDatabase, setTargetDatabase] = useState('');

  const [sourceDbCache, setSourceDbCache] = useState<{ key: string; items: string[] }>({
    key: '',
    items: [],
  });
  const [targetDbCache, setTargetDbCache] = useState<{ key: string; items: string[] }>({
    key: '',
    items: [],
  });
  const [connectingSide, setConnectingSide] = useState<'source' | 'target' | null>(null);

  const [tableCache, setTableCache] = useState<{
    key: string;
    items: { name: string; rows: number }[];
  }>({ key: '', items: [] });
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableSearch, setTableSearch] = useState('');

  const [previewData, setPreviewData] = useState<MigrationTablePreview[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [createTable, setCreateTable] = useState(true);
  const [dropExisting, setDropExisting] = useState(false);
  const [truncateTarget, setTruncateTarget] = useState(false);
  const [batchSize, setBatchSize] = useState(500);

  const [migrating, setMigrating] = useState(false);
  const [migrationResult, setMigrationResult] = useState<MigrationTableResult[]>([]);
  const [totalMigratedRows, setTotalMigratedRows] = useState(0);

  const sourceConn = useMemo(
    () => connections.find((c) => c.id === sourceConnId),
    [connections, sourceConnId]
  );
  const targetConn = useMemo(
    () => connections.find((c) => c.id === targetConnId),
    [connections, targetConnId]
  );

  const canLoadSourceDbs = Boolean(open && sourceConnId && sourceConn?.status === 'connected');
  const sourceDatabases =
    canLoadSourceDbs && sourceDbCache.key === sourceConnId ? sourceDbCache.items : [];
  const loadingSourceDbs = canLoadSourceDbs && sourceDbCache.key !== sourceConnId;

  const canLoadTargetDbs = Boolean(open && targetConnId && targetConn?.status === 'connected');
  const targetDatabases =
    canLoadTargetDbs && targetDbCache.key === targetConnId ? targetDbCache.items : [];
  const loadingTargetDbs = canLoadTargetDbs && targetDbCache.key !== targetConnId;

  const canLoadTables = Boolean(
    open &&
      sourceConnId &&
      sourceConn?.status === 'connected' &&
      (sourceDatabase || sourceConn?.db_type === 'sqlite')
  );
  const tableKey = `${sourceConnId}\u0000${sourceDatabase}`;
  const tables = useMemo(
    () => (canLoadTables && tableCache.key === tableKey ? tableCache.items : []),
    [canLoadTables, tableCache, tableKey]
  );
  const loadingTables = canLoadTables && tableCache.key !== tableKey;

  // 打开时按当前已连接的选中项自动预填源端，减少重复选择
  useEffect(() => {
    if (!open || !preset?.connectionId) return;
    const conn = connections.find((c) => c.id === preset.connectionId);
    if (!conn) return;
    queueMicrotask(() => {
      setSourceConnId(conn.id);
      setSourceDatabase(preset.database || conn.database || '');
    });
    // 仅在打开时预填一次，不覆盖用户后续修改
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 加载源数据库列表
  useEffect(() => {
    if (!canLoadSourceDbs) return;
    let cancelled = false;
    api
      .getDatabases(sourceConnId)
      .then((list) => {
        if (!cancelled) setSourceDbCache({ key: sourceConnId, items: list ?? [] });
      })
      .catch(() => {
        if (!cancelled) setSourceDbCache({ key: sourceConnId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [canLoadSourceDbs, sourceConnId]);

  // 加载目标数据库列表
  useEffect(() => {
    if (!canLoadTargetDbs) return;
    let cancelled = false;
    api
      .getDatabases(targetConnId)
      .then((list) => {
        if (!cancelled) setTargetDbCache({ key: targetConnId, items: list ?? [] });
      })
      .catch(() => {
        if (!cancelled) setTargetDbCache({ key: targetConnId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [canLoadTargetDbs, targetConnId]);

  // 加载源表列表
  useEffect(() => {
    if (!canLoadTables) return;
    let cancelled = false;
    api
      .getTables(sourceConnId, sourceDatabase || undefined)
      .then((list) => {
        if (cancelled) return;
        const tableList = (
          (list as unknown as { table_name: string; row_count?: number }[]) ?? []
        ).map((item) => ({
          name: item.table_name,
          rows: item.row_count ?? 0,
        }));
        setTableCache({ key: tableKey, items: tableList });
      })
      .catch(() => {
        if (!cancelled) setTableCache({ key: tableKey, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [canLoadTables, sourceConnId, sourceDatabase, tableKey]);

  const handleClose = useCallback(() => {
    if (migrating) return;
    setCurrentStep(0);
    setSourceConnId('');
    setSourceDatabase('');
    setTargetConnId('');
    setTargetDatabase('');
    setSelectedTables([]);
    setTableSearch('');
    setPreviewData([]);
    setMigrationResult([]);
    setTotalMigratedRows(0);
    setMigrating(false);
    setLoadingPreview(false);
    onClose();
  }, [migrating, onClose]);

  const handleSourceConnChange = (id: string) => {
    const conn = connections.find((c) => c.id === id);
    setSourceConnId(id);
    setSourceDatabase(conn?.database || '');
    setSelectedTables([]);
    setPreviewData([]);
    setMigrationResult([]);
  };

  const handleTargetConnChange = (id: string) => {
    const conn = connections.find((c) => c.id === id);
    setTargetConnId(id);
    setTargetDatabase(conn?.database || '');
    setPreviewData([]);
    setMigrationResult([]);
  };

  const handleSwapSides = () => {
    setSourceConnId(targetConnId);
    setSourceDatabase(targetDatabase);
    setTargetConnId(sourceConnId);
    setTargetDatabase(sourceDatabase);
    setSelectedTables([]);
    setPreviewData([]);
    setMigrationResult([]);
  };

  const handleConnectSide = async (side: 'source' | 'target', connId: string) => {
    if (!connId || !onConnectConnection) return;
    setConnectingSide(side);
    try {
      await onConnectConnection(connId);
    } finally {
      setConnectingSide(null);
    }
  };

  const handlePreview = useCallback(async () => {
    if (selectedTables.length === 0) {
      message.warning(t('common.migration.selectTablesFirst'));
      return;
    }
    setLoadingPreview(true);
    try {
      const result = (await api.getMigrationPreview(
        sourceConnId,
        targetConnId,
        sourceDatabase,
        targetDatabase,
        selectedTables
      )) as unknown as { tables: MigrationTablePreview[]; warnings: string[] };
      setPreviewData(result.tables ?? []);
      setMigrationResult([]);
      setCurrentStep(2);
    } catch (err) {
      message.error(`${t('common.migration.previewFailed')}: ${getErrorMessage(err)}`);
    } finally {
      setLoadingPreview(false);
    }
  }, [sourceConnId, targetConnId, sourceDatabase, targetDatabase, selectedTables, message, t]);

  const handleMigrate = useCallback(async () => {
    setMigrating(true);
    try {
      const result = (await api.executeMigration(
        sourceConnId,
        targetConnId,
        sourceDatabase,
        targetDatabase,
        selectedTables,
        {
          create_table: createTable,
          drop_existing: dropExisting,
          truncate_target: truncateTarget,
          batch_size: batchSize,
        }
      )) as unknown as {
        tables: MigrationTableResult[];
        total_rows: number;
        success: boolean;
        error: string;
      };
      setMigrationResult(result.tables ?? []);
      setTotalMigratedRows(result.total_rows ?? 0);
      if (result.success) {
        message.success(t('common.migration.success'));
      } else {
        message.warning(result.error || t('common.migration.partialFailure'));
      }
    } catch (err) {
      message.error(`${t('common.migration.failed')}: ${getErrorMessage(err)}`);
    } finally {
      setMigrating(false);
    }
  }, [
    sourceConnId,
    targetConnId,
    sourceDatabase,
    targetDatabase,
    selectedTables,
    createTable,
    dropExisting,
    truncateTarget,
    batchSize,
    message,
    t,
  ]);

  const sourceNeedsDb = sourceConn?.db_type !== 'sqlite';
  const targetNeedsDb = targetConn?.db_type !== 'sqlite';
  const sourceReady =
    Boolean(sourceConnId) &&
    sourceConn?.status === 'connected' &&
    (!sourceNeedsDb || Boolean(sourceDatabase));
  const targetReady =
    Boolean(targetConnId) &&
    targetConn?.status === 'connected' &&
    (!targetNeedsDb || Boolean(targetDatabase));
  const isSameTarget =
    sourceReady &&
    targetReady &&
    sourceConnId === targetConnId &&
    (sourceDatabase || '') === (targetDatabase || '');

  const canProceedStep0 = sourceReady && targetReady && !isSameTarget;
  const canProceedStep1 = selectedTables.length > 0;

  // 已连接排在前面，过滤掉 NoSQL 连接（数据迁移面向关系型表）
  const connectionOptions = useMemo(() => {
    const sorted = connections
      .filter((c) => !isNoSQLType(c.db_type))
      .sort((a, b) => {
        if (a.status === 'connected' && b.status !== 'connected') return -1;
        if (a.status !== 'connected' && b.status === 'connected') return 1;
        return a.name.localeCompare(b.name);
      });
    return sorted.map((c) => ({
      value: c.id,
      label:
        c.status === 'connected'
          ? `${c.name} (${c.db_type})`
          : `${c.name} (${c.db_type}) · ${t('common.dataCompare.notConnected')}`,
    }));
  }, [connections, t]);

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((tb) => tb.name.toLowerCase().includes(q));
  }, [tables, tableSearch]);

  const stepItems = [
    { title: t('common.migration.stepEndpoints'), icon: <DatabaseOutlined /> },
    { title: t('common.migration.stepTables'), icon: <TableOutlined /> },
    { title: t('common.migration.stepExecute'), icon: <PlayCircleOutlined /> },
  ];

  const tableColumns = [
    {
      title: t('common.migration.tableName'),
      dataIndex: 'name',
      key: 'name',
      render: (name: string) => (
        <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>{name}</span>
      ),
    },
    {
      title: t('common.migration.estimatedRows'),
      dataIndex: 'rows',
      key: 'rows',
      width: 130,
      align: 'right' as const,
      render: (v: number) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toLocaleString()}</span>
      ),
    },
  ];

  const completedCount = migrationResult.filter((r) => r.success).length;
  const failedCount = migrationResult.filter((r) => !r.success).length;

  const summaryBanner = (
    <div className="tool-summary-strip">
      <span className="tool-summary-chip">
        <DatabaseOutlined aria-hidden="true" />
        <strong>{sourceConn?.name || '-'}</strong>
        {sourceDatabase && <span className="tool-summary-sep">/</span>}
        {sourceDatabase && <span>{sourceDatabase}</span>}
      </span>
      <ArrowRightOutlined style={{ color: 'var(--text-tertiary)', fontSize: 12 }} />
      <span className="tool-summary-chip">
        <DatabaseOutlined aria-hidden="true" />
        <strong>{targetConn?.name || '-'}</strong>
        {targetDatabase && <span className="tool-summary-sep">/</span>}
        {targetDatabase && <span>{targetDatabase}</span>}
      </span>
      {selectedTables.length > 0 && (
        <Tag color="blue" style={{ marginLeft: 'auto', marginInlineEnd: 0 }}>
          {t('common.migration.selectedTablesCount', { count: selectedTables.length })}
        </Tag>
      )}
    </div>
  );

  return (
    <Modal
      title={
        <Space size={8}>
          <SwapOutlined />
          <span>{t('common.migration.title')}</span>
        </Space>
      }
      open={open}
      onCancel={handleClose}
      mask={{ closable: !migrating }}
      width={860}
      destroyOnHidden
      transitionName=""
      maskTransitionName=""
      footer={
        <Space>
          <Button onClick={handleClose} disabled={migrating}>
            {migrationResult.length > 0 ? t('common.close') : t('common.cancel')}
          </Button>
          {currentStep > 0 && !migrating && (
            <Button
              onClick={() => {
                setMigrationResult([]);
                setCurrentStep((s) => s - 1);
              }}
            >
              {t('common.back')}
            </Button>
          )}
          {currentStep === 0 && (
            <Button
              type="primary"
              disabled={!canProceedStep0}
              onClick={() => setCurrentStep(1)}
              data-testid="migration-next-step0"
            >
              {t('common.next')}
            </Button>
          )}
          {currentStep === 1 && (
            <Button
              type="primary"
              disabled={!canProceedStep1}
              loading={loadingPreview}
              onClick={handlePreview}
              data-testid="migration-preview-btn"
            >
              {t('common.migration.preview')}
            </Button>
          )}
          {currentStep === 2 && migrationResult.length === 0 && (
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={migrating}
              onClick={handleMigrate}
              data-testid="migration-execute-btn"
            >
              {t('common.migration.execute')}
            </Button>
          )}
        </Space>
      }
    >
      <Steps current={currentStep} items={stepItems} size="small" style={{ marginBottom: 20 }} />

      {/* Step 0: 并排选择源与目标（支持同连接跨库 + 未连接一键连接） */}
      {currentStep === 0 && (
        <Space orientation="vertical" style={{ width: '100%' }} size={14}>
          <Alert type="info" showIcon title={t('common.migration.crossDbNotice')} />

          <div className="tool-sides-grid">
            {/* 源端卡片 */}
            <div className="tool-side-card">
              <div className="tool-side-card-title">
                <span>{t('common.migration.stepSource')}</span>
                {sourceConn && (
                  <Tag
                    color={sourceConn.status === 'connected' ? 'green' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {sourceConn.db_type.toUpperCase()}
                  </Tag>
                )}
              </div>
              <div className="tool-field">
                <div className="tool-field-label">{t('common.migration.sourceConnection')}</div>
                <Select
                  placeholder={t('common.migration.selectConnection')}
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  value={sourceConnId || undefined}
                  onChange={handleSourceConnChange}
                  options={connectionOptions}
                  data-testid="migration-source-conn"
                />
              </div>
              {sourceConn && sourceConn.status !== 'connected' ? (
                <div className="tool-connect-prompt">
                  <span>{t('common.migration.connectionNotConnected')}</span>
                  {onConnectConnection && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<LinkOutlined />}
                      loading={connectingSide === 'source'}
                      onClick={() => handleConnectSide('source', sourceConn.id)}
                    >
                      {t('common.mainLayout.connect')}
                    </Button>
                  )}
                </div>
              ) : (
                sourceConnId &&
                sourceNeedsDb && (
                  <div className="tool-field">
                    <div className="tool-field-label">{t('common.migration.sourceDatabase')}</div>
                    <Select
                      placeholder={t('common.migration.selectDatabase')}
                      style={{ width: '100%' }}
                      value={sourceDatabase || undefined}
                      onChange={(val) => {
                        setSourceDatabase(val);
                        setSelectedTables([]);
                      }}
                      loading={loadingSourceDbs}
                      options={sourceDatabases.map((d) => ({ value: d, label: d, title: d }))}
                      showSearch
                      optionFilterProp="label"
                      popupMatchSelectWidth={false}
                      styles={{ popup: { root: { minWidth: 280, maxWidth: 480 } } }}
                      data-testid="migration-source-db"
                    />
                  </div>
                )
              )}
            </div>

            {/* 互换按钮 */}
            <div className="tool-sides-swap">
              <Tooltip title={t('common.dataCompare.swap')}>
                <Button
                  size="small"
                  icon={<SwapOutlined />}
                  onClick={handleSwapSides}
                  aria-label={t('common.dataCompare.swap')}
                  data-testid="migration-swap"
                />
              </Tooltip>
            </div>

            {/* 目标端卡片 */}
            <div className="tool-side-card">
              <div className="tool-side-card-title">
                <span>{t('common.migration.stepTarget')}</span>
                {targetConn && (
                  <Tag
                    color={targetConn.status === 'connected' ? 'green' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {targetConn.db_type.toUpperCase()}
                  </Tag>
                )}
              </div>
              <div className="tool-field">
                <div className="tool-field-label">{t('common.migration.targetConnection')}</div>
                <Select
                  placeholder={t('common.migration.selectConnection')}
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  value={targetConnId || undefined}
                  onChange={handleTargetConnChange}
                  options={connectionOptions}
                  data-testid="migration-target-conn"
                />
              </div>
              {targetConn && targetConn.status !== 'connected' ? (
                <div className="tool-connect-prompt">
                  <span>{t('common.migration.connectionNotConnected')}</span>
                  {onConnectConnection && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<LinkOutlined />}
                      loading={connectingSide === 'target'}
                      onClick={() => handleConnectSide('target', targetConn.id)}
                    >
                      {t('common.mainLayout.connect')}
                    </Button>
                  )}
                </div>
              ) : (
                targetConnId &&
                targetNeedsDb && (
                  <div className="tool-field">
                    <div className="tool-field-label">{t('common.migration.targetDatabase')}</div>
                    <Select
                      placeholder={t('common.migration.selectDatabase')}
                      style={{ width: '100%' }}
                      value={targetDatabase || undefined}
                      onChange={setTargetDatabase}
                      loading={loadingTargetDbs}
                      options={targetDatabases.map((d) => ({ value: d, label: d, title: d }))}
                      showSearch
                      optionFilterProp="label"
                      popupMatchSelectWidth={false}
                      styles={{ popup: { root: { minWidth: 280, maxWidth: 480 } } }}
                      data-testid="migration-target-db"
                    />
                  </div>
                )
              )}
            </div>
          </div>

          {isSameTarget && (
            <Alert type="warning" showIcon title={t('common.migration.sameSourceTargetWarn')} />
          )}
        </Space>
      )}

      {/* Step 1: 选择要迁移的表 */}
      {currentStep === 1 && (
        <Space orientation="vertical" style={{ width: '100%' }} size={12}>
          {summaryBanner}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Input
              size="small"
              prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
              placeholder={t('common.dumpSqlDialog.searchTables')}
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              allowClear
              style={{ width: 260 }}
            />
            <Space size={6}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.migration.selectedTables')}:{' '}
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {selectedTables.length} / {tables.length}
                </Tag>
              </span>
              <Button
                size="small"
                onClick={() => setSelectedTables(filteredTables.map((tb) => tb.name))}
              >
                {t('common.selectAll')}
              </Button>
              <Button size="small" onClick={() => setSelectedTables([])}>
                {t('common.deselectAll')}
              </Button>
            </Space>
          </div>
          <Table
            dataSource={filteredTables}
            columns={tableColumns}
            rowKey="name"
            size="small"
            loading={loadingTables}
            pagination={{ pageSize: 20, size: 'small', showSizeChanger: false }}
            rowSelection={{
              selectedRowKeys: selectedTables,
              preserveSelectedRowKeys: true,
              onChange: (keys) => setSelectedTables(keys as string[]),
            }}
            scroll={{ y: 300 }}
          />
        </Space>
      )}

      {/* Step 2: 选项配置、兼容性预览与执行结果 */}
      {currentStep === 2 && (
        <Space orientation="vertical" style={{ width: '100%' }} size={14}>
          {summaryBanner}

          {migrationResult.length === 0 ? (
            <>
              <div className="tool-options-card">
                <div className="tool-options-grid-2col">
                  <div className="tool-switch-row">
                    <span>{t('common.migration.createTable')}</span>
                    <Switch size="small" checked={createTable} onChange={setCreateTable} />
                  </div>
                  <div className="tool-switch-row">
                    <span>{t('common.migration.dropExisting')}</span>
                    <Switch
                      size="small"
                      checked={dropExisting}
                      disabled={!createTable}
                      onChange={setDropExisting}
                    />
                  </div>
                  <div className="tool-switch-row">
                    <span>{t('common.migration.truncateTarget')}</span>
                    <Switch size="small" checked={truncateTarget} onChange={setTruncateTarget} />
                  </div>
                  <div className="tool-switch-row">
                    <span>{t('common.migration.batchSize')}</span>
                    <InputNumber
                      size="small"
                      min={100}
                      max={10000}
                      step={100}
                      value={batchSize}
                      onChange={(v) => setBatchSize(v ?? 500)}
                      style={{ width: 96 }}
                    />
                  </div>
                </div>
              </div>

              {previewData.length > 0 && (
                <div>
                  <div className="tool-field-label" style={{ marginBottom: 6 }}>
                    {t('common.migration.previewTitle')}
                  </div>
                  <Table<MigrationTablePreview>
                    size="small"
                    rowKey="table_name"
                    dataSource={previewData}
                    pagination={false}
                    scroll={{ y: 240 }}
                    columns={[
                      {
                        title: t('common.migration.tableName'),
                        dataIndex: 'table_name',
                        key: 'table_name',
                        render: (name: string) => (
                          <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                            {name}
                          </span>
                        ),
                      },
                      {
                        title: t('common.migration.columnsCount'),
                        key: 'cols',
                        width: 80,
                        align: 'right',
                        render: (_: unknown, row) => row.columns?.length ?? 0,
                      },
                      {
                        title: t('common.migration.estimatedRows'),
                        dataIndex: 'row_count',
                        key: 'row_count',
                        width: 110,
                        align: 'right',
                        render: (v: number) => (v ?? 0).toLocaleString(),
                      },
                      {
                        title: t('common.status'),
                        key: 'status',
                        render: (_: unknown, row) => (
                          <Space orientation="vertical" size={2}>
                            <Tag color={row.compatible ? 'green' : 'orange'}>
                              {row.compatible
                                ? t('common.migration.compatible')
                                : t('common.migration.hasWarnings')}
                            </Tag>
                            {row.warnings?.length > 0 && (
                              <span style={{ fontSize: 11, color: 'var(--color-warning)' }}>
                                {row.warnings.join('; ')}
                              </span>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                </div>
              )}
            </>
          ) : (
            <div>
              <div className="tool-result-stats" style={{ marginBottom: 12 }}>
                <Tag color="green" icon={<CheckCircleOutlined />}>
                  {t('common.migration.success')}: {completedCount}
                </Tag>
                {failedCount > 0 && (
                  <Tag color="red" icon={<CloseCircleOutlined />}>
                    {t('common.migration.failed')}: {failedCount}
                  </Tag>
                )}
                <Tag>
                  {t('common.migration.totalRowsStat', {
                    count: totalMigratedRows.toLocaleString(),
                  })}
                </Tag>
              </div>
              <Table<MigrationTableResult>
                dataSource={migrationResult}
                size="small"
                pagination={false}
                scroll={{ y: 280 }}
                rowKey="table_name"
                columns={[
                  {
                    title: t('common.migration.tableName'),
                    dataIndex: 'table_name',
                    key: 'table_name',
                    render: (name: string) => (
                      <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                        {name}
                      </span>
                    ),
                  },
                  {
                    title: t('common.migration.migratedRows'),
                    dataIndex: 'row_count',
                    key: 'row_count',
                    width: 110,
                    align: 'right',
                    render: (v: number) => v.toLocaleString(),
                  },
                  {
                    title: t('common.migration.time'),
                    dataIndex: 'time_ms',
                    key: 'time_ms',
                    width: 85,
                    align: 'right',
                    render: (v: number) => `${(v / 1000).toFixed(2)}s`,
                  },
                  {
                    title: t('common.status'),
                    dataIndex: 'success',
                    key: 'success',
                    render: (v: boolean, record: MigrationTableResult) =>
                      v ? (
                        <Tag color="green">{t('common.migration.success')}</Tag>
                      ) : (
                        <Space orientation="vertical" size={2}>
                          <Tag color="red">{t('common.migration.failed')}</Tag>
                          {record.error && (
                            <span style={{ fontSize: 11, color: 'var(--color-error)' }}>
                              {record.error}
                            </span>
                          )}
                        </Space>
                      ),
                  },
                ]}
              />
            </div>
          )}
        </Space>
      )}
    </Modal>
  );
}
