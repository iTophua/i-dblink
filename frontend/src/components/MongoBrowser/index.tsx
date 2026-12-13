import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Button,
  Input,
  Modal,
  Pagination,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApartmentOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  KeyOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TableOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { IndexInfo, MongoDocument } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { EnhancedEmptyState } from '../LoadingStates';
import { MongoExportDialog } from './MongoExportDialog';
import { MongoImportDialog } from './MongoImportDialog';

export interface MongoBrowserProps {
  connectionId: string;
  database: string;
  collection: string;
}

function formatCellValue(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return '';
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if (typeof obj.$oid === 'string') return `ObjectId("${obj.$oid}")`;
    if (typeof obj.$date === 'string') return obj.$date;
    try {
      const s = JSON.stringify(v);
      return s.length > 120 ? s.slice(0, 117) + '...' : s;
    } catch {
      return String(v);
    }
  }
  return String(v);
}

export const MongoBrowser: React.FC<MongoBrowserProps> = ({
  connectionId,
  database,
  collection,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [viewMode, setViewMode] = useState<'json' | 'table' | 'indexes' | 'aggregate'>('json');
  const [filterInput, setFilterInput] = useState('{}');
  const [sortInput, setSortInput] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('{}');
  const [appliedSort, setAppliedSort] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [reloadTick, setReloadTick] = useState(0);

  const [docs, setDocs] = useState<MongoDocument[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [loading, setLoading] = useState(false);

  // 索引
  const [indexes, setIndexes] = useState<IndexInfo[]>([]);
  const [loadingIndexes, setLoadingIndexes] = useState(false);

  // 聚合管道
  const [pipelineInput, setPipelineInput] = useState(
    '[\n  { "$match": {} },\n  { "$limit": 20 }\n]'
  );
  const [aggDocs, setAggDocs] = useState<MongoDocument[]>([]);
  const [aggElapsedMs, setAggElapsedMs] = useState<number | null>(null);
  const [runningAgg, setRunningAgg] = useState(false);

  // 插入 / 编辑文档弹窗
  const [editorModal, setEditorModal] = useState<{
    open: boolean;
    mode: 'insert' | 'edit';
    idJson?: string;
    jsonText: string;
  }>({ open: false, mode: 'insert', jsonText: '{\n  \n}' });
  const [savingDoc, setSavingDoc] = useState(false);

  // 导入 / 导出集合弹窗
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.mongoFindDocuments({
        connection_id: connectionId,
        database,
        collection,
        filter: appliedFilter,
        sort: appliedSort,
        skip: (page - 1) * pageSize,
        limit: pageSize,
      });
      setDocs(res.documents);
      setColumns(res.columns);
      setTotal(res.total);
      setElapsedMs(res.execution_time_ms);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [appliedFilter, appliedSort, collection, connectionId, database, message, page, pageSize]);

  useEffect(() => {
    let alive = true;
    api
      .mongoFindDocuments({
        connection_id: connectionId,
        database,
        collection,
        filter: appliedFilter,
        sort: appliedSort,
        skip: (page - 1) * pageSize,
        limit: pageSize,
      })
      .then((res) => {
        if (!alive) return;
        setDocs(res.documents);
        setColumns(res.columns);
        setTotal(res.total);
        setElapsedMs(res.execution_time_ms);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [
    appliedFilter,
    appliedSort,
    collection,
    connectionId,
    database,
    message,
    page,
    pageSize,
    reloadTick,
  ]);

  useEffect(() => {
    if (viewMode !== 'indexes') return;
    let alive = true;
    api
      .getIndexes(connectionId, collection, database)
      .then((list) => {
        if (alive) setIndexes(list);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [collection, connectionId, database, message, viewMode]);

  // 连接树上刷新库 / 清空 / 删除集合后跟着重拉文档
  useNosqlRefresh(connectionId, database, () => {
    setReloadTick((n) => n + 1);
  });

  const handleApplyQuery = () => {
    setPage(1);
    setAppliedFilter(filterInput.trim() || '{}');
    setAppliedSort(sortInput.trim());
    setReloadTick((n) => n + 1);
  };

  const handleResetQuery = () => {
    setFilterInput('{}');
    setSortInput('');
    setPage(1);
    setAppliedFilter('{}');
    setAppliedSort('');
    setReloadTick((n) => n + 1);
  };

  const handleSaveEditor = async () => {
    const raw = editorModal.jsonText.trim();
    try {
      JSON.parse(raw);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }

    setSavingDoc(true);
    try {
      if (editorModal.mode === 'insert') {
        const res = await api.mongoInsertDocument(connectionId, database, collection, raw);
        message.success(t('common.mongodb.insertedCount', { count: res.inserted_count }));
      } else if (editorModal.idJson) {
        await api.mongoUpdateDocument(connectionId, database, collection, editorModal.idJson, raw);
        message.success(t('common.mongodb.documentUpdated'));
      }
      setEditorModal((prev) => ({ ...prev, open: false }));
      await fetchDocuments();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSavingDoc(false);
    }
  };

  const handleDeleteDoc = useCallback(
    async (doc: MongoDocument) => {
      if (!doc.id_json) return;
      try {
        const deleted = await api.mongoDeleteDocuments(connectionId, database, collection, [
          doc.id_json,
        ]);
        message.success(t('common.mongodb.deletedCount', { count: deleted }));
        await fetchDocuments();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
    [collection, connectionId, database, fetchDocuments, message, t]
  );

  const handleRunAggregate = async () => {
    setRunningAgg(true);
    try {
      const res = await api.mongoAggregate(connectionId, database, collection, pipelineInput);
      setAggDocs(res.documents);
      setAggElapsedMs(res.execution_time_ms);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setRunningAgg(false);
    }
  };

  const refreshIndexes = async () => {
    setLoadingIndexes(true);
    try {
      const list = await api.getIndexes(connectionId, collection, database);
      setIndexes(list);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingIndexes(false);
    }
  };

  const tableColumns = useMemo<ColumnsType<Record<string, unknown>>>(() => {
    const base: ColumnsType<Record<string, unknown>> = columns.map((col) => ({
      title: col,
      dataIndex: col,
      key: col,
      ellipsis: true,
      width: col === '_id' ? 220 : 180,
      render: (val: unknown) => (
        <span
          style={{
            fontFamily: 'var(--font-family-code)',
            fontSize: 12,
            color: val === null ? 'var(--text-tertiary)' : 'var(--text-primary)',
          }}
        >
          {formatCellValue(val)}
        </span>
      ),
    }));
    base.push({
      title: '',
      dataIndex: '__actions',
      key: '__actions',
      ellipsis: false,
      width: 78,
      render: (_: unknown, row: Record<string, unknown>) => {
        const meta = row.__meta as MongoDocument | undefined;
        if (!meta) return null;
        return (
          <Space size={4}>
            <Tooltip title={t('common.edit')}>
              <Button
                size="small"
                type="text"
                icon={<EditOutlined />}
                aria-label={t('common.edit')}
                onClick={() =>
                  setEditorModal({
                    open: true,
                    mode: 'edit',
                    idJson: meta.id_json,
                    jsonText: meta.json,
                  })
                }
              />
            </Tooltip>
            <Tooltip title={t('common.delete')}>
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                aria-label={t('common.delete')}
                onClick={() => void handleDeleteDoc(meta)}
              />
            </Tooltip>
          </Space>
        );
      },
    });
    return base;
  }, [columns, handleDeleteDoc, t]);

  const tableDataSource = useMemo(
    () =>
      docs.map((d, idx) => ({
        ...d.doc,
        __rowKey: d.id_json || String(idx),
        __meta: d,
      })),
    [docs]
  );

  return (
    <div
      data-testid="mongo-browser"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--background-card)',
        overflow: 'hidden',
      }}
    >
      {/* 顶栏：视图切换 + 操作按钮 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 12px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--background-toolbar)',
          flexWrap: 'wrap',
        }}
      >
        <Space size={8} wrap>
          <Segmented
            size="small"
            value={viewMode}
            onChange={(v) => setViewMode(v as 'json' | 'table' | 'indexes' | 'aggregate')}
            options={[
              {
                value: 'json',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <CodeOutlined />
                    JSON
                  </span>
                ),
              },
              {
                value: 'table',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <TableOutlined />
                    {t('common.mongodb.tableView')}
                  </span>
                ),
              },
              {
                value: 'indexes',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <KeyOutlined />
                    {t('common.mongodb.indexesTab')}
                  </span>
                ),
              },
              {
                value: 'aggregate',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <ApartmentOutlined />
                    {t('common.mongodb.aggregateTab')}
                  </span>
                ),
              },
            ]}
          />
          <Tag color="green" style={{ margin: 0, fontFamily: 'var(--font-family-code)' }}>
            {database}.{collection}
          </Tag>
          {(viewMode === 'json' || viewMode === 'table') && (
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              {t('common.mongodb.docCountSummary', { total, ms: elapsedMs })}
            </span>
          )}
        </Space>

        <Space size={6}>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            onClick={() => setExportOpen(true)}
            data-testid="mongo-export-btn"
          >
            {t('common.export')}
          </Button>
          <Button
            size="small"
            icon={<UploadOutlined />}
            onClick={() => setImportOpen(true)}
            data-testid="mongo-import-btn"
          >
            {t('common.import')}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            onClick={() =>
              setEditorModal({
                open: true,
                mode: 'insert',
                jsonText: '{\n  "name": ""\n}',
              })
            }
            data-testid="mongo-insert-btn"
          >
            {t('common.mongodb.insertDoc')}
          </Button>
          <Tooltip title={t('common.refresh')}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              aria-label={t('common.refresh')}
              loading={loading || loadingIndexes}
              onClick={() => {
                if (viewMode === 'indexes') void refreshIndexes();
                else void fetchDocuments();
              }}
            />
          </Tooltip>
        </Space>
      </div>

      {/* Filter / Sort 查询栏 */}
      {(viewMode === 'json' || viewMode === 'table') && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--background-card)',
            flexWrap: 'wrap',
          }}
        >
          <Input
            size="small"
            prefix={
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11, marginRight: 4 }}>
                <SearchOutlined style={{ marginRight: 4 }} />
                Filter
              </span>
            }
            value={filterInput}
            onChange={(e) => setFilterInput(e.target.value)}
            onPressEnter={handleApplyQuery}
            placeholder='{ "status": "active" }'
            style={{ flex: 2, minWidth: 220, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
            data-testid="mongo-filter-input"
          />
          <Input
            size="small"
            prefix={
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11, marginRight: 4 }}>
                Sort
              </span>
            }
            value={sortInput}
            onChange={(e) => setSortInput(e.target.value)}
            onPressEnter={handleApplyQuery}
            placeholder='{ "_id": -1 }'
            style={{ flex: 1, minWidth: 160, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
            data-testid="mongo-sort-input"
          />
          <Button
            size="small"
            type="primary"
            onClick={handleApplyQuery}
            loading={loading}
            data-testid="mongo-find-btn"
          >
            {t('common.mongodb.find')}
          </Button>
          <Button size="small" onClick={handleResetQuery}>
            {t('common.reset')}
          </Button>
        </div>
      )}

      {/* 主内容区域 */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12 }}>
        {viewMode === 'json' &&
          (loading && docs.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center' }}>
              <Spin />
            </div>
          ) : docs.length === 0 ? (
            <EnhancedEmptyState
              icon={<CodeOutlined style={{ fontSize: 28, color: 'var(--text-tertiary)' }} />}
              title={t('common.mongodb.noDocsTitle')}
              description={t('common.mongodb.noDocsDesc')}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {docs.map((doc, idx) => (
                <div
                  key={doc.id_json || idx}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: 'var(--surface-elevated, var(--background-toolbar))',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 10px',
                      borderBottom: '1px solid var(--border)',
                      background: 'var(--background-toolbar)',
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: 'var(--font-family-code)',
                        fontSize: 11,
                        lineHeight: 1.5,
                        wordBreak: 'break-all',
                        overflowWrap: 'anywhere',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      #{(page - 1) * pageSize + idx + 1} · _id: {formatCellValue(doc.doc._id)}
                    </span>
                    <Space size={4} style={{ flexShrink: 0 }}>
                      <Tooltip title={t('common.copy')}>
                        <Button
                          size="small"
                          type="text"
                          icon={<CopyOutlined />}
                          aria-label={t('common.copy')}
                          onClick={() => {
                            void navigator.clipboard?.writeText(doc.json);
                            message.success(t('common.copied'));
                          }}
                        />
                      </Tooltip>
                      <Tooltip title={t('common.edit')}>
                        <Button
                          size="small"
                          type="text"
                          icon={<EditOutlined />}
                          aria-label={t('common.edit')}
                          onClick={() =>
                            setEditorModal({
                              open: true,
                              mode: 'edit',
                              idJson: doc.id_json,
                              jsonText: doc.json,
                            })
                          }
                        />
                      </Tooltip>
                      <Tooltip title={t('common.delete')}>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => void handleDeleteDoc(doc)}
                        />
                      </Tooltip>
                    </Space>
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: '8px 12px',
                      fontFamily: 'var(--font-family-code)',
                      fontSize: 12,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {doc.json}
                  </pre>
                </div>
              ))}
            </div>
          ))}

        {viewMode === 'table' && (
          <Table
            size="small"
            loading={loading}
            rowKey="__rowKey"
            dataSource={tableDataSource}
            columns={tableColumns}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}

        {viewMode === 'indexes' && (
          <Table
            size="small"
            loading={loadingIndexes}
            rowKey={(r) => `${r.index_name}-${r.seq_in_index}`}
            dataSource={indexes}
            pagination={false}
            columns={[
              {
                title: t('common.mongodb.indexName'),
                dataIndex: 'index_name',
                render: (v: string) => (
                  <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>{v}</span>
                ),
              },
              {
                title: t('common.mongodb.indexKeys'),
                dataIndex: 'column_name',
                render: (v: string) => (
                  <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>{v}</span>
                ),
              },
              {
                title: t('common.mongodb.indexFlags'),
                render: (_: unknown, r: IndexInfo) => (
                  <Space size={4}>
                    {r.is_primary && <Tag color="blue">PRIMARY</Tag>}
                    {r.is_unique && <Tag color="green">UNIQUE</Tag>}
                  </Space>
                ),
              },
            ]}
          />
        )}

        {viewMode === 'aggregate' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.mongodb.pipelineHint')}
              </span>
              <Space size={8}>
                {aggElapsedMs !== null && (
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {aggDocs.length} docs · {aggElapsedMs}ms
                  </span>
                )}
                <Button
                  size="small"
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  loading={runningAgg}
                  onClick={() => void handleRunAggregate()}
                  data-testid="mongo-run-agg-btn"
                >
                  {t('common.mongodb.runPipeline')}
                </Button>
              </Space>
            </div>
            <Input.TextArea
              rows={5}
              value={pipelineInput}
              onChange={(e) => setPipelineInput(e.target.value)}
              style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
              data-testid="mongo-pipeline-textarea"
            />
            {aggDocs.length > 0 && (
              <pre
                style={{
                  margin: 0,
                  padding: 12,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 12,
                  whiteSpace: 'pre-wrap',
                }}
              >
                {JSON.stringify(
                  aggDocs.map((d) => d.doc),
                  null,
                  2
                )}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* 底部分页条 */}
      {(viewMode === 'json' || viewMode === 'table') && total > 0 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '6px 12px',
            borderTop: '1px solid var(--border)',
            background: 'var(--background-toolbar)',
          }}
        >
          <Pagination
            size="small"
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger
            pageSizeOptions={[10, 20, 50, 100]}
            onChange={(nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            }}
          />
        </div>
      )}

      {/* 插入 / 编辑文档弹窗 */}
      <Modal
        open={editorModal.open}
        title={
          editorModal.mode === 'insert'
            ? t('common.mongodb.insertDoc')
            : t('common.mongodb.editDoc')
        }
        onCancel={() => setEditorModal((prev) => ({ ...prev, open: false }))}
        onOk={() => void handleSaveEditor()}
        confirmLoading={savingDoc}
        width={620}
        destroyOnHidden
      >
        <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--text-tertiary)' }}>
          {t('common.mongodb.extJsonHint')}
        </div>
        <Input.TextArea
          rows={14}
          value={editorModal.jsonText}
          onChange={(e) => setEditorModal((prev) => ({ ...prev, jsonText: e.target.value }))}
          style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="mongo-doc-editor"
        />
      </Modal>

      {exportOpen && (
        <MongoExportDialog
          connectionId={connectionId}
          database={database}
          collection={collection}
          onClose={() => setExportOpen(false)}
        />
      )}

      {importOpen && (
        <MongoImportDialog
          connectionId={connectionId}
          database={database}
          collection={collection}
          onClose={(didRun) => {
            setImportOpen(false);
            if (didRun) setReloadTick((n) => n + 1);
          }}
        />
      )}
    </div>
  );
};
