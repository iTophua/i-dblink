import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Button,
  Checkbox,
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
  CodeOutlined,
  CopyOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SwapOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { ESDocument, ESIndexInfo, ESMappingResponse } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { useResizableWidth } from '../../hooks/useResizableWidth';
import { EnhancedEmptyState } from '../LoadingStates';
import { ElasticsearchConsole } from './ElasticsearchConsole';
import { ESExportDialog } from './ESExportDialog';
import { ESReindexDialog } from './ESReindexDialog';

export interface ElasticsearchBrowserProps {
  connectionId: string;
  initialIndex?: string;
}

const HEALTH_DOT_COLORS: Record<string, string> = {
  green: '#22c55e',
  yellow: '#eab308',
  red: '#ef4444',
};

function formatSourceCell(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined) return '';
  if (typeof val === 'object') {
    try {
      const s = JSON.stringify(val);
      return s.length > 100 ? s.slice(0, 97) + '...' : s;
    } catch {
      return String(val);
    }
  }
  return String(val);
}

export const ElasticsearchBrowser: React.FC<ElasticsearchBrowserProps> = ({
  connectionId,
  initialIndex,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { width: leftWidth, resizerProps } = useResizableWidth({
    storageKey: 'es-browser-left-width',
    defaultWidth: 320,
    minWidth: 240,
    maxWidth: 560,
  });

  const [indices, setIndices] = useState<ESIndexInfo[]>([]);
  const [loadingIndices, setLoadingIndices] = useState(false);
  const [indexSearch, setIndexSearch] = useState('');
  const [hideSystem, setHideSystem] = useState(true);

  const [selectedIndexOverride, setSelectedIndexOverride] = useState<string | null>(null);
  const activeIndex =
    selectedIndexOverride ??
    initialIndex ??
    indices.find((i) => !i.is_system)?.index ??
    indices[0]?.index ??
    '';

  const [tab, setTab] = useState<'docs' | 'mapping' | 'console'>('docs');
  const [docView, setDocView] = useState<'json' | 'table'>('json');
  const [queryInput, setQueryInput] = useState('{}');
  const [appliedQuery, setAppliedQuery] = useState('{}');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchTick, setSearchTick] = useState(0);

  const [hits, setHits] = useState<ESDocument[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [tookMs, setTookMs] = useState(0);
  const [loadingDocs, setLoadingDocs] = useState(false);

  const [mapping, setMapping] = useState<ESMappingResponse | null>(null);
  const [loadingMapping, setLoadingMapping] = useState(false);

  // 新建索引弹窗
  const [createIdxOpen, setCreateIdxOpen] = useState(false);
  const [newIdxName, setNewIdxName] = useState('');
  const [newIdxBody, setNewIdxBody] = useState(
    '{\n  "settings": {\n    "number_of_shards": 1,\n    "number_of_replicas": 0\n  }\n}'
  );
  const [creatingIdx, setCreatingIdx] = useState(false);

  // 写入 / 编辑文档弹窗
  const [docModal, setDocModal] = useState<{
    open: boolean;
    docId: string;
    bodyJson: string;
    isEdit: boolean;
  }>({ open: false, docId: '', bodyJson: '{\n  \n}', isEdit: false });
  const [savingDoc, setSavingDoc] = useState(false);

  // 导出 / Reindex 弹窗
  const [exportOpen, setExportOpen] = useState(false);
  const [reindexOpen, setReindexOpen] = useState(false);

  const loadIndices = useCallback(async () => {
    setLoadingIndices(true);
    try {
      const list = await api.esListIndices(connectionId);
      setIndices(list);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingIndices(false);
    }
  }, [connectionId, message]);

  useEffect(() => {
    let alive = true;
    api
      .esListIndices(connectionId)
      .then((list) => {
        if (alive) setIndices(list);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [connectionId, message]);

  useEffect(() => {
    if (!activeIndex || tab !== 'docs') return;
    let alive = true;
    api
      .esSearch({
        connection_id: connectionId,
        index: activeIndex,
        query_json: appliedQuery,
        from: (page - 1) * pageSize,
        size: pageSize,
      })
      .then((res) => {
        if (!alive) return;
        setHits(res.hits);
        setColumns(res.columns);
        setTotal(res.total);
        setTookMs(res.took_ms);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [activeIndex, appliedQuery, connectionId, message, page, pageSize, searchTick, tab]);

  useEffect(() => {
    if (!activeIndex || tab !== 'mapping') return;
    let alive = true;
    api
      .esGetMapping(connectionId, activeIndex)
      .then((res) => {
        if (alive) setMapping(res);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [activeIndex, connectionId, message, tab]);

  // 连接树上刷新 / 新建 / 删除索引后跟着重拉；被删的正好是当前索引时回到列表里的第一个
  useNosqlRefresh(connectionId, initialIndex, () => {
    void api
      .esListIndices(connectionId)
      .then((list) => {
        setIndices(list);
        setSelectedIndexOverride((prev) => {
          const current = prev ?? initialIndex;
          if (current && list.some((item) => item.index === current)) return prev;
          return list.find((item) => !item.is_system)?.index ?? list[0]?.index ?? null;
        });
      })
      .catch((err: unknown) => {
        message.error(getErrorMessage(err));
      });
  });

  const reloadDocs = useCallback(async () => {
    if (!activeIndex) return;
    setLoadingDocs(true);
    try {
      const res = await api.esSearch({
        connection_id: connectionId,
        index: activeIndex,
        query_json: appliedQuery,
        from: (page - 1) * pageSize,
        size: pageSize,
      });
      setHits(res.hits);
      setColumns(res.columns);
      setTotal(res.total);
      setTookMs(res.took_ms);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingDocs(false);
    }
  }, [activeIndex, appliedQuery, connectionId, message, page, pageSize]);

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      if (!activeIndex) return;
      try {
        await api.esDeleteDocument(connectionId, activeIndex, docId);
        message.success(t('common.elasticsearch.docDeleted'));
        await reloadDocs();
        void loadIndices();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
    [activeIndex, connectionId, loadIndices, message, reloadDocs, t]
  );

  const handleSaveDoc = async () => {
    if (!activeIndex) return;
    try {
      JSON.parse(docModal.bodyJson);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }
    setSavingDoc(true);
    try {
      await api.esPutDocument(connectionId, activeIndex, docModal.docId.trim(), docModal.bodyJson);
      setDocModal((prev) => ({ ...prev, open: false }));
      message.success(t('common.elasticsearch.docSaved'));
      await reloadDocs();
      void loadIndices();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSavingDoc(false);
    }
  };

  const handleCreateIndex = async () => {
    const name = newIdxName.trim();
    if (!name) return;
    setCreatingIdx(true);
    try {
      await api.esCreateIndex(connectionId, name, newIdxBody.trim());
      setCreateIdxOpen(false);
      setNewIdxName('');
      message.success(t('common.elasticsearch.indexCreated', { name }));
      await loadIndices();
      setSelectedIndexOverride(name);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setCreatingIdx(false);
    }
  };

  const handleDeleteIndex = async (idxName: string) => {
    try {
      await api.esDeleteIndex(connectionId, idxName);
      message.success(t('common.elasticsearch.indexDeleted', { name: idxName }));
      if (activeIndex === idxName) {
        setSelectedIndexOverride(null);
      }
      await loadIndices();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const dialogIndices = useMemo(
    () => indices.map((i) => ({ index: i.index, docsCount: i.docs_count })),
    [indices]
  );

  const visibleIndices = useMemo(() => {
    const q = indexSearch.trim().toLowerCase();
    return indices.filter((item) => {
      if (hideSystem && item.is_system) return false;
      if (q && !item.index.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [hideSystem, indexSearch, indices]);

  const tableColumns = useMemo<ColumnsType<Record<string, unknown>>>(() => {
    const cols: ColumnsType<Record<string, unknown>> = columns.map((col) => ({
      title: col,
      dataIndex: col,
      key: col,
      ellipsis: true,
      width: col === '_id' ? 180 : 180,
      render: (val: unknown) => (
        <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
          {formatSourceCell(val)}
        </span>
      ),
    }));
    cols.push({
      title: '',
      dataIndex: '__actions',
      key: '__actions',
      width: 78,
      render: (_: unknown, row: Record<string, unknown>) => {
        const meta = row.__meta as ESDocument | undefined;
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
                  setDocModal({
                    open: true,
                    docId: meta.id,
                    bodyJson: meta.source_json,
                    isEdit: true,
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
                onClick={() => void handleDeleteDoc(meta.id)}
              />
            </Tooltip>
          </Space>
        );
      },
    });
    return cols;
  }, [columns, handleDeleteDoc, t]);

  return (
    <div
      data-testid="es-browser"
      style={{
        display: 'flex',
        height: '100%',
        width: '100%',
        overflow: 'hidden',
        background: 'var(--background-card)',
      }}
    >
      {/* 左侧索引列表 */}
      <div
        style={{
          width: leftWidth,
          minWidth: 240,
          maxWidth: 560,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--background-toolbar)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 6 }}>
            <Input
              size="small"
              prefix={<SearchOutlined />}
              placeholder={t('common.elasticsearch.filterIndices')}
              value={indexSearch}
              onChange={(e) => setIndexSearch(e.target.value)}
              allowClear
              style={{ flex: 1 }}
            />
            <Tooltip title={t('common.elasticsearch.createIndex')}>
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                aria-label={t('common.elasticsearch.createIndex')}
                onClick={() => setCreateIdxOpen(true)}
                data-testid="es-new-index-btn"
              />
            </Tooltip>
            <Tooltip title={t('common.refresh')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                aria-label={t('common.refresh')}
                loading={loadingIndices}
                onClick={() => void loadIndices()}
              />
            </Tooltip>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-tertiary)',
            }}
          >
            <span>{t('common.elasticsearch.indexCount', { count: visibleIndices.length })}</span>
            <Checkbox
              checked={hideSystem}
              onChange={(e) => setHideSystem(e.target.checked)}
              style={{ fontSize: 11 }}
            >
              {t('common.elasticsearch.hideSystem')}
            </Checkbox>
          </div>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: 6 }}>
          {loadingIndices && indices.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : visibleIndices.length === 0 ? (
            <EnhancedEmptyState
              icon={<DatabaseOutlined style={{ fontSize: 24, color: 'var(--text-tertiary)' }} />}
              title={t('common.elasticsearch.noIndices')}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {visibleIndices.map((item) => {
                const selected = item.index === activeIndex;
                return (
                  <div
                    key={item.index}
                    onClick={() => {
                      setSelectedIndexOverride(item.index);
                      setPage(1);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      background: selected
                        ? 'var(--row-selected-bg, var(--background-hover))'
                        : 'transparent',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: HEALTH_DOT_COLORS[item.health] || '#94a3b8',
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontFamily: 'var(--font-family-code)',
                            fontSize: 12,
                            fontWeight: selected ? 600 : 400,
                            color: selected ? 'var(--color-primary)' : 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={item.index}
                        >
                          {item.index}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingLeft: 13 }}>
                        {item.docs_count} docs{item.store_size ? ` · ${item.store_size}` : ''}
                      </div>
                    </div>
                    <Tooltip title={t('common.delete')}>
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={t('common.delete')}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteIndex(item.index);
                        }}
                      />
                    </Tooltip>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 左右分栏拖拽调节柄 */}
      <div {...resizerProps} />

      {/* 右侧内容 */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--background-toolbar)',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={8} wrap>
            <Segmented
              size="small"
              value={tab}
              onChange={(v) => setTab(v as 'docs' | 'mapping' | 'console')}
              options={[
                { value: 'docs', label: t('common.elasticsearch.docsTab') },
                {
                  value: 'mapping',
                  label: (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <KeyOutlined />
                      Mapping
                    </span>
                  ),
                },
                {
                  value: 'console',
                  label: (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <CodeOutlined />
                      {t('common.elasticsearch.restConsole')}
                    </span>
                  ),
                },
              ]}
            />
            {activeIndex && (
              <Tag color="cyan" style={{ margin: 0, fontFamily: 'var(--font-family-code)' }}>
                {activeIndex}
              </Tag>
            )}
          </Space>

          {tab === 'docs' && activeIndex && (
            <Space size={6}>
              <Segmented
                size="small"
                value={docView}
                onChange={(v) => setDocView(v as 'json' | 'table')}
                options={[
                  { value: 'json', label: 'JSON' },
                  {
                    value: 'table',
                    label: (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <TableOutlined />
                        {t('common.mongodb.tableView')}
                      </span>
                    ),
                  },
                ]}
              />
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={() => setExportOpen(true)}
                data-testid="es-export-btn"
              >
                {t('common.esTransfer.exportBtn')}
              </Button>
              <Button
                size="small"
                icon={<SwapOutlined />}
                onClick={() => setReindexOpen(true)}
                data-testid="es-reindex-btn"
              >
                {t('common.esTransfer.reindexBtn')}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                onClick={() =>
                  setDocModal({
                    open: true,
                    docId: '',
                    bodyJson: '{\n  "title": ""\n}',
                    isEdit: false,
                  })
                }
                data-testid="es-put-doc-btn"
              >
                {t('common.elasticsearch.putDoc')}
              </Button>
            </Space>
          )}
        </div>

        {tab === 'console' ? (
          <ElasticsearchConsole
            connectionId={connectionId}
            defaultIndex={activeIndex || undefined}
          />
        ) : !activeIndex ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EnhancedEmptyState
              icon={<DatabaseOutlined style={{ fontSize: 32, color: 'var(--text-tertiary)' }} />}
              title={t('common.elasticsearch.selectIndexHint')}
            />
          </div>
        ) : tab === 'mapping' ? (
          <div
            style={{
              flex: 1,
              overflow: 'auto',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>
                {t('common.elasticsearch.fieldsSummary', { count: mapping?.fields.length ?? 0 })}
              </span>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={loadingMapping}
                onClick={async () => {
                  setLoadingMapping(true);
                  try {
                    setMapping(await api.esGetMapping(connectionId, activeIndex));
                  } finally {
                    setLoadingMapping(false);
                  }
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
            <Table
              size="small"
              rowKey="name"
              dataSource={mapping?.fields ?? []}
              pagination={{ pageSize: 50, hideOnSinglePage: true }}
              columns={[
                {
                  title: 'Field',
                  dataIndex: 'name',
                  render: (v: string) => (
                    <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>{v}</span>
                  ),
                },
                {
                  title: 'Type',
                  dataIndex: 'type',
                  width: 160,
                  render: (v: string) => <Tag color="blue">{v}</Tag>,
                },
              ]}
            />
            {mapping?.mapping_json && (
              <pre
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 12,
                  whiteSpace: 'pre-wrap',
                }}
              >
                {mapping.mapping_json}
              </pre>
            )}
          </div>
        ) : (
          <>
            <div
              style={{
                display: 'flex',
                gap: 8,
                padding: '8px 12px',
                borderBottom: '1px solid var(--border)',
                alignItems: 'center',
              }}
            >
              <Input
                size="small"
                prefix={
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 11, marginRight: 4 }}>
                    <SearchOutlined style={{ marginRight: 4 }} />
                    DSL
                  </span>
                }
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                onPressEnter={() => {
                  setPage(1);
                  setAppliedQuery(queryInput.trim() || '{}');
                  setSearchTick((n) => n + 1);
                }}
                placeholder='{ "match_all": {} }'
                style={{ flex: 1, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                data-testid="es-query-input"
              />
              <Button
                size="small"
                type="primary"
                loading={loadingDocs}
                onClick={() => {
                  setPage(1);
                  setAppliedQuery(queryInput.trim() || '{}');
                  setSearchTick((n) => n + 1);
                }}
                data-testid="es-search-btn"
              >
                {t('common.elasticsearch.search')}
              </Button>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                {total} hits · {tookMs}ms
              </span>
            </div>

            <div style={{ flex: 1, overflow: 'auto', padding: 12 }}>
              {docView === 'table' ? (
                <Table
                  size="small"
                  rowKey="__rowKey"
                  loading={loadingDocs}
                  dataSource={hits.map((h) => ({
                    _id: h.id,
                    ...h.source,
                    __rowKey: h.id,
                    __meta: h,
                  }))}
                  columns={tableColumns}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              ) : hits.length === 0 ? (
                <EnhancedEmptyState
                  icon={<SearchOutlined style={{ fontSize: 28, color: 'var(--text-tertiary)' }} />}
                  title={t('common.elasticsearch.noHits')}
                />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {hits.map((hit) => (
                    <div
                      key={hit.id}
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
                          _id: {hit.id} · _score: {hit.score}
                        </span>
                        <Space size={4} style={{ flexShrink: 0 }}>
                          <Tooltip title={t('common.copy')}>
                            <Button
                              size="small"
                              type="text"
                              icon={<CopyOutlined />}
                              aria-label={t('common.copy')}
                              onClick={() => {
                                void navigator.clipboard?.writeText(hit.source_json);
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
                                setDocModal({
                                  open: true,
                                  docId: hit.id,
                                  bodyJson: hit.source_json,
                                  isEdit: true,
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
                              onClick={() => void handleDeleteDoc(hit.id)}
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
                        }}
                      >
                        {hit.source_json}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {total > 0 && (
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
                  onChange={(p, s) => {
                    setPage(p);
                    setPageSize(s);
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* 新建索引弹窗 */}
      <Modal
        open={createIdxOpen}
        title={t('common.elasticsearch.createIndex')}
        onCancel={() => setCreateIdxOpen(false)}
        onOk={() => void handleCreateIndex()}
        confirmLoading={creatingIdx}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input
            placeholder={t('common.elasticsearch.indexNamePlaceholder')}
            value={newIdxName}
            onChange={(e) => setNewIdxName(e.target.value)}
            style={{ fontFamily: 'var(--font-family-code)' }}
          />
          <Input.TextArea
            rows={8}
            value={newIdxBody}
            onChange={(e) => setNewIdxBody(e.target.value)}
            style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          />
        </div>
      </Modal>

      {/* 写入 / 编辑文档弹窗 */}
      <Modal
        open={docModal.open}
        title={docModal.isEdit ? t('common.mongodb.editDoc') : t('common.elasticsearch.putDoc')}
        onCancel={() => setDocModal((prev) => ({ ...prev, open: false }))}
        onOk={() => void handleSaveDoc()}
        confirmLoading={savingDoc}
        width={600}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input
            placeholder={t('common.elasticsearch.docIdOptional')}
            value={docModal.docId}
            disabled={docModal.isEdit}
            onChange={(e) => setDocModal((prev) => ({ ...prev, docId: e.target.value }))}
            style={{ fontFamily: 'var(--font-family-code)' }}
          />
          <Input.TextArea
            rows={12}
            value={docModal.bodyJson}
            onChange={(e) => setDocModal((prev) => ({ ...prev, bodyJson: e.target.value }))}
            style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          />
        </div>
      </Modal>
      {/* 导出 / Reindex 弹窗 */}
      {exportOpen && (
        <ESExportDialog
          connectionId={connectionId}
          indices={dialogIndices}
          defaultIndex={activeIndex}
          onClose={() => setExportOpen(false)}
        />
      )}

      {reindexOpen && (
        <ESReindexDialog
          connectionId={connectionId}
          indices={dialogIndices}
          defaultIndex={activeIndex}
          onClose={() => setReindexOpen(false)}
          onFinished={() => {
            void loadIndices();
          }}
        />
      )}
    </div>
  );
};
