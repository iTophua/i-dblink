import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Button,
  Input,
  Modal,
  Pagination,
  Segmented,
  Select,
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
  FileTextOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { CouchDBDatabaseInfo, CouchDBDocument } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { useResizableWidth } from '../../hooks/useResizableWidth';
import { EnhancedEmptyState } from '../LoadingStates';
import { promptCreateCouchDBDatabase } from '../ConnectionTree/utils/nosqlPrompts';
import { CouchDBConsole } from './CouchDBConsole';

export interface CouchDBBrowserProps {
  connectionId: string;
  initialDatabase?: string;
}

const PAGE_SIZE = 20;

function formatCell(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined) return '';
  if (typeof val === 'object') {
    try {
      const s = JSON.stringify(val);
      return s.length > 100 ? `${s.slice(0, 97)}...` : s;
    } catch {
      return String(val);
    }
  }
  return String(val);
}

type DocRow = CouchDBDocument & { rowKey: string; preview: string };

export const CouchDBBrowser: React.FC<CouchDBBrowserProps> = ({
  connectionId,
  initialDatabase,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { width: leftWidth, resizerProps } = useResizableWidth({
    storageKey: 'couchdb-browser-left-width',
    defaultWidth: 360,
    minWidth: 260,
    maxWidth: 600,
  });

  const [databases, setDatabases] = useState<CouchDBDatabaseInfo[]>([]);
  const [dbOverride, setDbOverride] = useState<string | null>(null);
  const [loadingDbs, setLoadingDbs] = useState(false);
  const activeDatabase =
    dbOverride ??
    initialDatabase ??
    databases.find((d) => !d.is_system)?.name ??
    databases[0]?.name ??
    '';

  const [tab, setTab] = useState<'docs' | 'find' | 'console'>('docs');

  // 文档列表（_all_docs）
  const [prefix, setPrefix] = useState('');
  const [page, setPage] = useState(1);
  const [docs, setDocs] = useState<CouchDBDocument[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  // Mango 查询
  const [mangoInput, setMangoInput] = useState('{\n  "selector": {},\n  "limit": 20\n}');
  const [mangoDocs, setMangoDocs] = useState<CouchDBDocument[]>([]);
  const [mangoColumns, setMangoColumns] = useState<string[]>([]);
  const [mangoElapsed, setMangoElapsed] = useState(0);
  const [runningMango, setRunningMango] = useState(false);

  // 新建文档
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState('{\n  "_id": "",\n  "type": ""\n}');
  const [creating, setCreating] = useState(false);

  const loadDatabases = useCallback(async () => {
    setLoadingDbs(true);
    try {
      setDatabases(await api.couchDBListDatabases(connectionId));
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingDbs(false);
    }
  }, [connectionId, message]);

  const loadDocs = useCallback(async () => {
    if (!activeDatabase) return;
    setLoadingDocs(true);
    try {
      const res = await api.couchDBListDocs(
        connectionId,
        activeDatabase,
        prefix.trim(),
        (page - 1) * PAGE_SIZE,
        PAGE_SIZE
      );
      setDocs(res.documents);
      setTotal(res.total);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingDocs(false);
    }
  }, [activeDatabase, connectionId, message, page, prefix]);

  useEffect(() => {
    let alive = true;
    api
      .couchDBListDatabases(connectionId)
      .then((list) => {
        if (alive) setDatabases(list);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [connectionId, message]);

  useEffect(() => {
    if (tab !== 'docs' || !activeDatabase) return;
    let alive = true;
    api
      .couchDBListDocs(
        connectionId,
        activeDatabase,
        prefix.trim(),
        (page - 1) * PAGE_SIZE,
        PAGE_SIZE
      )
      .then((res) => {
        if (!alive) return;
        setDocs(res.documents);
        setTotal(res.total);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [activeDatabase, connectionId, message, page, prefix, tab]);

  useNosqlRefresh(connectionId, initialDatabase, () => {
    void loadDatabases();
    if (tab === 'docs') void loadDocs();
  });

  const selectDoc = (doc: CouchDBDocument) => {
    setSelectedId(doc.id);
    setDraft(doc.doc_json);
  };

  const saveDoc = async () => {
    if (!activeDatabase || !selectedId) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(draft);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }
    setSaving(true);
    try {
      await api.couchDBPutDoc(connectionId, activeDatabase, selectedId, JSON.stringify(parsed));
      message.success(t('common.couchdb.docSaved'));
      await loadDocs();
      const fresh = (
        await api.couchDBListDocs(connectionId, activeDatabase, selectedId, 0, 1)
      ).documents.find((d) => d.id === selectedId);
      if (fresh) selectDoc(fresh);
      void loadDatabases();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const deleteDoc = async (doc: CouchDBDocument) => {
    if (!activeDatabase || !doc.rev) return;
    try {
      await api.couchDBDeleteDoc(connectionId, activeDatabase, doc.id, doc.rev);
      message.success(t('common.couchdb.docDeleted'));
      if (selectedId === doc.id) {
        setSelectedId(null);
        setDraft('');
      }
      await loadDocs();
      void loadDatabases();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const runMango = async () => {
    if (!activeDatabase || runningMango) return;
    try {
      JSON.parse(mangoInput);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }
    setRunningMango(true);
    try {
      const res = await api.couchDBFind(connectionId, activeDatabase, mangoInput);
      setMangoDocs(res.documents);
      setMangoColumns(res.columns);
      setMangoElapsed(res.execution_time_ms);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setRunningMango(false);
    }
  };

  const createDoc = async () => {
    if (!activeDatabase) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(createDraft);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }
    setCreating(true);
    try {
      const docId = typeof parsed._id === 'string' ? parsed._id.trim() : '';
      const res = await api.couchDBPutDoc(
        connectionId,
        activeDatabase,
        docId,
        JSON.stringify(parsed)
      );
      setCreateOpen(false);
      setCreateDraft('{\n  "_id": "",\n  "type": ""\n}');
      message.success(t('common.couchdb.docSaved'));
      void loadDatabases();
      await loadDocs();
      const fresh = (
        await api.couchDBListDocs(connectionId, activeDatabase, res.id, 0, 1)
      ).documents.find((d) => d.id === res.id);
      if (fresh) selectDoc(fresh);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const activeInfo = databases.find((d) => d.name === activeDatabase);

  const docRows: DocRow[] = useMemo(
    () =>
      docs.map((d, idx) => {
        const doc = d.doc ?? {};
        const preview = Object.keys(doc)
          .filter((k) => !k.startsWith('_'))
          .slice(0, 3)
          .map((k) => `${k}: ${formatCell(doc[k])}`)
          .join(' · ');
        return { ...d, rowKey: d.id || `row-${idx}`, preview };
      }),
    [docs]
  );

  const mangoRows = useMemo(
    () =>
      mangoDocs.map((d, idx) => {
        const row: Record<string, unknown> & { rowKey: string } = { rowKey: d.id || `m-${idx}` };
        for (const c of mangoColumns) row[c] = d.doc?.[c];
        return row;
      }),
    [mangoDocs, mangoColumns]
  );

  const mangoTableColumns: ColumnsType<Record<string, unknown>> = mangoColumns.map((c) => ({
    title: c,
    dataIndex: c,
    key: c,
    ellipsis: true,
    width: c === '_id' ? 220 : undefined,
    render: (val: unknown) => (
      <span
        style={{
          fontFamily: c.startsWith('_') ? 'var(--font-family-code)' : undefined,
          fontSize: 12,
        }}
      >
        {formatCell(val)}
      </span>
    ),
  }));

  return (
    <div
      data-testid="couchdb-browser"
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: 'var(--background-card)',
      }}
    >
      {/* 顶栏：库选择 + 刷新 + 新建文档 + 视图切换 */}
      <div
        style={{
          padding: '8px 12px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexShrink: 0,
          flexWrap: 'wrap',
        }}
      >
        <DatabaseOutlined style={{ color: 'var(--color-error)' }} />
        <Select
          size="small"
          showSearch
          value={activeDatabase || undefined}
          onChange={(v) => {
            setDbOverride(v);
            setPage(1);
            setSelectedId(null);
            setMangoDocs([]);
          }}
          loading={loadingDbs}
          popupMatchSelectWidth={false}
          options={databases.map((d) => ({
            value: d.name,
            label: d.is_system ? `${d.name} (system)` : `${d.name} (${d.doc_count})`,
          }))}
          style={{ minWidth: 220 }}
          data-testid="couchdb-db-select"
        />
        {activeInfo && (
          <Tag style={{ margin: 0, fontSize: 11 }}>
            {t('common.couchdb.docCount', { count: activeInfo.doc_count })}
          </Tag>
        )}
        <Tooltip title={t('common.refresh')}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loadingDbs}
            aria-label={t('common.refresh')}
            onClick={() => {
              void loadDatabases();
              void loadDocs();
            }}
          />
        </Tooltip>
        <Tooltip title={t('common.couchdb.createDatabase')}>
          <Button
            size="small"
            icon={<PlusOutlined />}
            aria-label={t('common.couchdb.createDatabase')}
            onClick={() =>
              promptCreateCouchDBDatabase({
                connectionId,
                message,
                t,
                onDone: () => {
                  void loadDatabases();
                  window.dispatchEvent(
                    new CustomEvent('nosql-refresh', { detail: { connectionId } })
                  );
                },
              })
            }
          />
        </Tooltip>
        <Tooltip title={t('common.couchdb.newDocument')}>
          <Button
            size="small"
            type="primary"
            icon={<FileTextOutlined />}
            disabled={!activeDatabase}
            onClick={() => setCreateOpen(true)}
            data-testid="couchdb-new-doc-btn"
          >
            {t('common.couchdb.newDocument')}
          </Button>
        </Tooltip>
        <span style={{ flex: 1 }} />
        <Segmented
          size="small"
          value={tab}
          onChange={(v) => setTab(v as 'docs' | 'find' | 'console')}
          options={[
            { value: 'docs', label: t('common.couchdb.docsTab') },
            { value: 'find', label: t('common.couchdb.findTab') },
            { value: 'console', label: t('common.couchdb.consoleTabTitle') },
          ]}
        />
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {tab === 'console' ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <CouchDBConsole connectionId={connectionId} defaultDatabase={activeDatabase} />
          </div>
        ) : tab === 'find' ? (
          <div style={{ flex: 1, minWidth: 0, display: 'flex', overflow: 'hidden' }}>
            <div
              style={{
                width: 320,
                flexShrink: 0,
                borderRight: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                padding: 10,
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.couchdb.mangoHint')}
              </div>
              <Input.TextArea
                value={mangoInput}
                onChange={(e) => setMangoInput(e.target.value)}
                style={{
                  flex: 1,
                  minHeight: 160,
                  resize: 'none',
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 12,
                }}
                data-testid="couchdb-mango-input"
              />
              <Space>
                <Button
                  size="small"
                  type="primary"
                  icon={<CodeOutlined />}
                  loading={runningMango}
                  disabled={!activeDatabase}
                  onClick={() => void runMango()}
                  data-testid="couchdb-mango-run"
                >
                  {t('common.execute')}
                </Button>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {mangoElapsed}ms · {mangoDocs.length}
                </span>
              </Space>
            </div>
            <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 10 }}>
              <Table
                size="small"
                rowKey="rowKey"
                columns={mangoTableColumns}
                dataSource={mangoRows}
                pagination={{ pageSize: 50, size: 'small' }}
                locale={{ emptyText: t('common.couchdb.noResults') }}
              />
            </div>
          </div>
        ) : (
          <>
            {/* 文档列表 */}
            <div
              style={{
                width: leftWidth,
                minWidth: 260,
                maxWidth: 600,
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
              }}
            >
              <div style={{ padding: '8px 10px', display: 'flex', gap: 6, alignItems: 'center' }}>
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
                  placeholder={t('common.couchdb.idPrefixPlaceholder')}
                  value={prefix}
                  onChange={(e) => {
                    setPrefix(e.target.value);
                    setPage(1);
                  }}
                  style={{ flex: 1 }}
                  data-testid="couchdb-prefix-input"
                />
              </div>
              <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <Spin spinning={loadingDocs} size="small">
                  {docRows.length === 0 ? (
                    <div
                      style={{
                        padding: '24px 12px',
                        textAlign: 'center',
                        color: 'var(--text-tertiary)',
                        fontSize: 12,
                      }}
                    >
                      {t('common.couchdb.noDocuments')}
                    </div>
                  ) : (
                    docRows.map((row) => {
                      const active = selectedId === row.id;
                      return (
                        <div
                          key={row.rowKey}
                          data-testid={`couchdb-doc-${row.id}`}
                          onClick={() => selectDoc(row)}
                          style={{
                            padding: '6px 10px',
                            cursor: 'pointer',
                            background: active ? 'var(--row-selected-bg)' : 'transparent',
                            borderBottom: '1px solid var(--border)',
                          }}
                        >
                          <div
                            style={{
                              fontFamily: 'var(--font-family-code)',
                              fontSize: 12,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {row.id}
                          </div>
                          <div
                            title={row.preview}
                            style={{
                              fontSize: 11,
                              color: 'var(--text-tertiary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              marginTop: 1,
                            }}
                          >
                            {row.preview || `_rev ${row.rev}`}
                          </div>
                        </div>
                      );
                    })
                  )}
                </Spin>
              </div>
              <div
                style={{
                  padding: '6px 10px',
                  borderTop: '1px solid var(--border)',
                  textAlign: 'right',
                }}
              >
                <Pagination
                  size="small"
                  simple
                  current={page}
                  pageSize={PAGE_SIZE}
                  total={Math.max(total, docRows.length)}
                  onChange={setPage}
                  showSizeChanger={false}
                />
              </div>
            </div>

            {/* 左右分栏拖拽调节柄 */}
            <div {...resizerProps} />

            {/* 文档详情 / 编辑 */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
              }}
            >
              {selectedId ? (
                <>
                  <div
                    style={{
                      padding: '8px 12px',
                      borderBottom: '1px solid var(--border)',
                      background: 'var(--background-toolbar)',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 8,
                      flexWrap: 'wrap',
                      flexShrink: 0,
                    }}
                  >
                    <div
                      style={{
                        flex: 1,
                        minWidth: 160,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 12,
                          fontWeight: 600,
                          lineHeight: 1.45,
                          wordBreak: 'break-all',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {selectedId}
                      </span>
                      {docs.find((d) => d.id === selectedId)?.rev && (
                        <Tag
                          style={{ margin: 0, fontFamily: 'var(--font-family-code)', fontSize: 10 }}
                        >
                          {docs.find((d) => d.id === selectedId)?.rev}
                        </Tag>
                      )}
                    </div>
                    <Space size={6} style={{ flexShrink: 0 }}>
                      <Tooltip title={t('common.copy')}>
                        <Button
                          size="small"
                          type="text"
                          icon={<CopyOutlined />}
                          aria-label={t('common.copy')}
                          onClick={() => {
                            navigator.clipboard.writeText(draft).then(
                              () => message.success(t('common.copiedToClipboard')),
                              () => {}
                            );
                          }}
                        />
                      </Tooltip>
                      <Button
                        size="small"
                        type="primary"
                        icon={<SaveOutlined />}
                        loading={saving}
                        onClick={() => void saveDoc()}
                        data-testid="couchdb-save-btn"
                      >
                        {t('common.save')}
                      </Button>
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={!docs.find((d) => d.id === selectedId)?.rev}
                        onClick={() => {
                          const doc = docs.find((d) => d.id === selectedId);
                          if (doc) void deleteDoc(doc);
                        }}
                        data-testid="couchdb-delete-btn"
                      >
                        {t('common.delete')}
                      </Button>
                    </Space>
                  </div>
                  <Input.TextArea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    style={{
                      flex: 1,
                      minHeight: 0,
                      border: 'none',
                      borderRadius: 0,
                      resize: 'none',
                      fontFamily: 'var(--font-family-code)',
                      fontSize: 12,
                      padding: 12,
                    }}
                    data-testid="couchdb-doc-editor"
                  />
                </>
              ) : (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <EnhancedEmptyState
                    icon={<FileTextOutlined />}
                    title={t('common.couchdb.selectDocTitle')}
                    description={t('common.couchdb.selectDocDesc')}
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <Modal
        open={createOpen}
        title={t('common.couchdb.newDocument')}
        onOk={() => void createDoc()}
        onCancel={() => setCreateOpen(false)}
        confirmLoading={creating}
        destroyOnHidden
      >
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
          {t('common.couchdb.newDocHint')}
        </div>
        <Input.TextArea
          value={createDraft}
          onChange={(e) => setCreateDraft(e.target.value)}
          rows={12}
          style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="couchdb-new-doc-editor"
        />
      </Modal>
    </div>
  );
};
