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
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  SettingOutlined,
  TableOutlined,
  CodeOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { MeiliHit, MeiliIndexInfo } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { EnhancedEmptyState } from '../LoadingStates';
import { promptCreateMeiliIndex } from '../ConnectionTree/utils/nosqlPrompts';
import { MeilisearchConsole } from './MeilisearchConsole';

export interface MeilisearchBrowserProps {
  connectionId: string;
  initialIndex?: string;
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

export const MeilisearchBrowser: React.FC<MeilisearchBrowserProps> = ({
  connectionId,
  initialIndex,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [indices, setIndices] = useState<MeiliIndexInfo[]>([]);
  const [indexOverride, setIndexOverride] = useState<string | null>(null);
  const [loadingIndices, setLoadingIndices] = useState(false);
  const activeIndex = indexOverride ?? initialIndex ?? indices[0]?.uid ?? '';

  const [tab, setTab] = useState<'search' | 'settings' | 'console'>('search');
  const [viewMode, setViewMode] = useState<'table' | 'json'>('table');

  const [queryInput, setQueryInput] = useState('');
  const [filterInput, setFilterInput] = useState('');
  const [sortInput, setSortInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [appliedSort, setAppliedSort] = useState('');
  const [page, setPage] = useState(1);
  const [searchTick, setSearchTick] = useState(0);

  const [hits, setHits] = useState<MeiliHit[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [totalHits, setTotalHits] = useState(0);
  const [processingMs, setProcessingMs] = useState(0);
  const [loadingHits, setLoadingHits] = useState(false);

  const [settingsJson, setSettingsJson] = useState('{}');
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [docModal, setDocModal] = useState<{ open: boolean; bodyJson: string }>({
    open: false,
    bodyJson: '{\n  "id": "",\n  "title": ""\n}',
  });
  const [savingDoc, setSavingDoc] = useState(false);

  const loadIndices = useCallback(async () => {
    setLoadingIndices(true);
    try {
      setIndices(await api.meiliListIndices(connectionId));
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingIndices(false);
    }
  }, [connectionId, message]);

  useEffect(() => {
    let alive = true;
    api
      .meiliListIndices(connectionId)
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
    if (!activeIndex || tab !== 'search') return;
    let alive = true;
    const sortRules = appliedSort
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    api
      .meiliSearch({
        connection_id: connectionId,
        index: activeIndex,
        query: appliedQuery,
        filter: appliedFilter,
        sort: sortRules.length > 0 ? sortRules : undefined,
        offset: (page - 1) * PAGE_SIZE,
        limit: PAGE_SIZE,
      })
      .then((res) => {
        if (!alive) return;
        setHits(res.hits);
        setColumns(res.columns);
        setTotalHits(res.estimated_total_hits);
        setProcessingMs(res.processing_time_ms);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [
    activeIndex,
    appliedFilter,
    appliedQuery,
    appliedSort,
    connectionId,
    message,
    page,
    searchTick,
    tab,
  ]);

  useEffect(() => {
    if (!activeIndex || tab !== 'settings') return;
    let alive = true;
    api
      .meiliGetSettings(connectionId, activeIndex)
      .then((json) => {
        if (alive) setSettingsJson(json);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [activeIndex, connectionId, message, tab]);

  useNosqlRefresh(connectionId, initialIndex, () => {
    void loadIndices();
    setSearchTick((n) => n + 1);
  });

  const handleRunSearch = () => {
    setPage(1);
    setAppliedQuery(queryInput);
    setAppliedFilter(filterInput.trim());
    setAppliedSort(sortInput.trim());
    setSearchTick((n) => n + 1);
  };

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
      await api.meiliPutDocuments(connectionId, activeIndex, docModal.bodyJson);
      setDocModal((prev) => ({ ...prev, open: false }));
      message.success(t('common.meilisearch.docSaved'));
      void loadIndices();
      setSearchTick((n) => n + 1);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSavingDoc(false);
    }
  };

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      if (!activeIndex) return;
      setLoadingHits(true);
      try {
        await api.meiliDeleteDocument(connectionId, activeIndex, docId);
        message.success(t('common.meilisearch.docDeleted'));
        void loadIndices();
        setSearchTick((n) => n + 1);
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      } finally {
        setLoadingHits(false);
      }
    },
    [activeIndex, connectionId, loadIndices, message, t]
  );

  const handleSaveSettings = async () => {
    if (!activeIndex) return;
    try {
      JSON.parse(settingsJson);
    } catch (err: unknown) {
      message.error(`${t('common.mongodb.invalidJson')}: ${getErrorMessage(err)}`);
      return;
    }
    setSavingSettings(true);
    try {
      await api.meiliUpdateSettings(connectionId, activeIndex, settingsJson);
      message.success(t('common.meilisearch.settingsSaved'));
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const activeInfo = indices.find((i) => i.uid === activeIndex);

  const tableRows = useMemo(
    () =>
      hits.map((h, idx) => {
        const row: Record<string, unknown> & { __key: string; __hit: MeiliHit } = {
          __key: `${h.id}-${idx}`,
          __hit: h,
        };
        for (const c of columns) row[c] = h.doc?.[c];
        return row;
      }),
    [columns, hits]
  );

  const tableColumns: ColumnsType<Record<string, unknown>> = useMemo(
    () => [
      ...columns.map((c) => ({
        title: c,
        dataIndex: c,
        key: c,
        ellipsis: true,
        width: c === 'id' ? 140 : undefined,
        render: (val: unknown) => (
          <span
            style={{
              fontFamily: c === 'id' ? 'var(--font-family-code)' : undefined,
              fontSize: 12,
            }}
          >
            {formatCell(val)}
          </span>
        ),
      })),
      {
        title: '',
        key: '__actions',
        width: 84,
        fixed: 'right' as const,
        render: (_: unknown, row: Record<string, unknown>) => {
          const hit = row.__hit as MeiliHit;
          return (
            <Space size={2}>
              <Tooltip title={t('common.edit')}>
                <Button
                  size="small"
                  type="text"
                  icon={<EditOutlined />}
                  aria-label={t('common.edit')}
                  onClick={() => setDocModal({ open: true, bodyJson: hit.doc_json })}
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
          );
        },
      },
    ],
    [columns, handleDeleteDoc, t]
  );

  return (
    <div
      data-testid="meilisearch-browser"
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: 'var(--background-card)',
      }}
    >
      {/* 顶栏 */}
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
        <SearchOutlined style={{ color: 'var(--color-primary)' }} />
        <Select
          size="small"
          showSearch
          value={activeIndex || undefined}
          onChange={(v) => {
            setIndexOverride(v);
            setPage(1);
          }}
          loading={loadingIndices}
          popupMatchSelectWidth={false}
          options={indices.map((i) => ({
            value: i.uid,
            label: `${i.uid} (${i.number_of_documents})`,
          }))}
          style={{ minWidth: 220 }}
          data-testid="meili-index-select"
        />
        {activeInfo?.primary_key && (
          <Tag style={{ margin: 0, fontSize: 11 }}>PK: {activeInfo.primary_key}</Tag>
        )}
        <Tooltip title={t('common.refresh')}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loadingIndices}
            aria-label={t('common.refresh')}
            onClick={() => {
              void loadIndices();
              setSearchTick((n) => n + 1);
            }}
          />
        </Tooltip>
        <Tooltip title={t('common.meilisearch.createIndex')}>
          <Button
            size="small"
            icon={<PlusOutlined />}
            aria-label={t('common.meilisearch.createIndex')}
            onClick={() =>
              promptCreateMeiliIndex({
                connectionId,
                message,
                t,
                onDone: () => {
                  void loadIndices();
                  window.dispatchEvent(
                    new CustomEvent('nosql-refresh', { detail: { connectionId } })
                  );
                },
              })
            }
          />
        </Tooltip>
        <Button
          size="small"
          type="primary"
          icon={<PlusOutlined />}
          disabled={!activeIndex}
          onClick={() =>
            setDocModal({
              open: true,
              bodyJson: '{\n  "id": "",\n  "title": ""\n}',
            })
          }
          data-testid="meili-add-doc-btn"
        >
          {t('common.meilisearch.addDocument')}
        </Button>
        <span style={{ flex: 1 }} />
        <Segmented
          size="small"
          value={tab}
          onChange={(v) => setTab(v as 'search' | 'settings' | 'console')}
          options={[
            { value: 'search', label: t('common.meilisearch.searchTab') },
            {
              value: 'settings',
              label: (
                <Space size={4}>
                  <SettingOutlined />
                  {t('common.meilisearch.settingsTab')}
                </Space>
              ),
            },
            { value: 'console', label: t('common.meilisearch.consoleTabTitle') },
          ]}
        />
      </div>

      {/* 主体 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {tab === 'console' ? (
          <MeilisearchConsole connectionId={connectionId} defaultIndex={activeIndex} />
        ) : !activeIndex ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EnhancedEmptyState
              icon={<SearchOutlined />}
              title={t('common.meilisearch.noIndexTitle')}
              description={t('common.meilisearch.noIndexDesc')}
            />
          </div>
        ) : tab === 'settings' ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              padding: 12,
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {t('common.meilisearch.settingsHint')}
              </span>
              <span style={{ flex: 1 }} />
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={loadingSettings}
                onClick={() => {
                  setLoadingSettings(true);
                  api
                    .meiliGetSettings(connectionId, activeIndex)
                    .then(setSettingsJson)
                    .catch((err: unknown) => message.error(getErrorMessage(err)))
                    .finally(() => setLoadingSettings(false));
                }}
              >
                {t('common.refresh')}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<SaveOutlined />}
                loading={savingSettings}
                onClick={() => void handleSaveSettings()}
                data-testid="meili-save-settings-btn"
              >
                {t('common.save')}
              </Button>
            </div>
            <Input.TextArea
              value={settingsJson}
              onChange={(e) => setSettingsJson(e.target.value)}
              style={{
                flex: 1,
                minHeight: 0,
                resize: 'none',
                fontFamily: 'var(--font-family-code)',
                fontSize: 12,
              }}
              data-testid="meili-settings-editor"
            />
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* 搜索条 */}
            <div
              style={{
                padding: '8px 12px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                flexShrink: 0,
              }}
            >
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
                placeholder={t('common.meilisearch.queryPlaceholder')}
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                onPressEnter={handleRunSearch}
                style={{ width: 240 }}
                data-testid="meili-search-input"
              />
              <Input
                size="small"
                allowClear
                placeholder={t('common.meilisearch.filterPlaceholder')}
                value={filterInput}
                onChange={(e) => setFilterInput(e.target.value)}
                onPressEnter={handleRunSearch}
                style={{ width: 200, fontFamily: 'var(--font-family-code)' }}
              />
              <Input
                size="small"
                allowClear
                placeholder={t('common.meilisearch.sortPlaceholder')}
                value={sortInput}
                onChange={(e) => setSortInput(e.target.value)}
                onPressEnter={handleRunSearch}
                style={{ width: 160, fontFamily: 'var(--font-family-code)' }}
              />
              <Button
                size="small"
                type="primary"
                onClick={handleRunSearch}
                data-testid="meili-search-btn"
              >
                {t('common.search')}
              </Button>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {t('common.meilisearch.hitsSummary', { count: totalHits, ms: processingMs })}
              </span>
              <span style={{ flex: 1 }} />
              <Segmented
                size="small"
                value={viewMode}
                onChange={(v) => setViewMode(v as 'table' | 'json')}
                options={[
                  { value: 'table', icon: <TableOutlined />, label: t('common.table') },
                  { value: 'json', icon: <CodeOutlined />, label: 'JSON' },
                ]}
              />
            </div>

            <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 10 }}>
              <Spin spinning={loadingHits}>
                {hits.length === 0 ? (
                  <div style={{ padding: '40px 0' }}>
                    <EnhancedEmptyState
                      icon={<SearchOutlined />}
                      title={t('common.meilisearch.noHits')}
                    />
                  </div>
                ) : viewMode === 'table' ? (
                  <Table
                    size="small"
                    rowKey="__key"
                    columns={tableColumns}
                    dataSource={tableRows}
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {hits.map((hit, idx) => (
                      <div
                        key={`${hit.id}-${idx}`}
                        style={{
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: 10,
                          background: 'var(--background-toolbar)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 6,
                            marginBottom: 6,
                          }}
                        >
                          <Tag
                            style={{
                              margin: 0,
                              fontFamily: 'var(--font-family-code)',
                              whiteSpace: 'normal',
                              wordBreak: 'break-all',
                            }}
                          >
                            {hit.id}
                          </Tag>
                          <span style={{ flex: 1 }} />
                          <Space size={2} style={{ flexShrink: 0 }}>
                            <Button
                              size="small"
                              type="text"
                              icon={<CopyOutlined />}
                              aria-label={t('common.copy')}
                              onClick={() => {
                                navigator.clipboard.writeText(hit.doc_json).then(
                                  () => message.success(t('common.copiedToClipboard')),
                                  () => {}
                                );
                              }}
                            />
                            <Button
                              size="small"
                              type="text"
                              icon={<EditOutlined />}
                              aria-label={t('common.edit')}
                              onClick={() => setDocModal({ open: true, bodyJson: hit.doc_json })}
                            />
                            <Button
                              size="small"
                              type="text"
                              danger
                              icon={<DeleteOutlined />}
                              aria-label={t('common.delete')}
                              onClick={() => void handleDeleteDoc(hit.id)}
                            />
                          </Space>
                        </div>
                        <pre
                          style={{
                            margin: 0,
                            fontSize: 12,
                            fontFamily: 'var(--font-family-code)',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            background: 'transparent',
                            padding: 0,
                          }}
                        >
                          {hit.doc_json}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </Spin>
            </div>

            <div
              style={{
                padding: '6px 12px',
                borderTop: '1px solid var(--border)',
                textAlign: 'right',
                flexShrink: 0,
              }}
            >
              <Pagination
                size="small"
                simple
                current={page}
                pageSize={PAGE_SIZE}
                total={Math.max(totalHits, hits.length)}
                onChange={setPage}
                showSizeChanger={false}
              />
            </div>
          </div>
        )}
      </div>

      <Modal
        open={docModal.open}
        title={t('common.meilisearch.addDocument')}
        onOk={() => void handleSaveDoc()}
        onCancel={() => setDocModal((prev) => ({ ...prev, open: false }))}
        confirmLoading={savingDoc}
        destroyOnHidden
      >
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
          {t('common.meilisearch.docModalHint')}
        </div>
        <Input.TextArea
          value={docModal.bodyJson}
          onChange={(e) => setDocModal((prev) => ({ ...prev, bodyJson: e.target.value }))}
          rows={12}
          style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="meili-doc-modal-editor"
        />
      </Modal>
    </div>
  );
};
