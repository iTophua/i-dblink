import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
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
  DeleteOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  BarChartOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { MemcachedItem, MemcachedKeyMeta } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { useResizableWidth } from '../../hooks/useResizableWidth';
import { EnhancedEmptyState } from '../LoadingStates';
import { MemcachedConsole } from './MemcachedConsole';

export interface MemcachedBrowserProps {
  connectionId: string;
}

function formatExp(exp: number, neverLabel: string): string {
  if (!exp || exp < 0) return neverLabel;
  return new Date(exp * 1000).toLocaleString();
}

export const MemcachedBrowser: React.FC<MemcachedBrowserProps> = ({ connectionId }) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { width: leftWidth, resizerProps } = useResizableWidth({
    storageKey: 'memcached-browser-left-width',
    defaultWidth: 340,
    minWidth: 260,
    maxWidth: 600,
  });

  const [keys, setKeys] = useState<MemcachedKeyMeta[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [pattern, setPattern] = useState('');
  const [appliedPattern, setAppliedPattern] = useState('');
  const [loadingKeys, setLoadingKeys] = useState(false);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [item, setItem] = useState<MemcachedItem | null>(null);
  const [loadingItem, setLoadingItem] = useState(false);
  const [valueDraft, setValueDraft] = useState('');
  const [flagsDraft, setFlagsDraft] = useState<number>(0);
  const [ttlDraft, setTtlDraft] = useState<number>(0);
  const [viewFmt, setViewFmt] = useState<'raw' | 'json'>('raw');
  const [saving, setSaving] = useState(false);

  const [rightTab, setRightTab] = useState<'inspector' | 'stats' | 'console'>('inspector');
  const [stats, setStats] = useState<Record<string, string>>({});
  const [loadingStats, setLoadingStats] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();

  const loadKeys = useCallback(
    async (nextPattern?: string) => {
      setLoadingKeys(true);
      try {
        const res = await api.memcachedListKeys(connectionId, nextPattern ?? appliedPattern, 300);
        setKeys(res.keys);
        setTotalItems(res.total_items);
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      } finally {
        setLoadingKeys(false);
      }
    },
    [appliedPattern, connectionId, message]
  );

  const loadKeyDetail = useCallback(
    async (key: string) => {
      setSelectedKey(key);
      setRightTab('inspector');
      setLoadingItem(true);
      try {
        const detail = await api.memcachedGetKey(connectionId, key);
        setItem(detail);
        setValueDraft(detail.value ?? '');
        setFlagsDraft(detail.flags ?? 0);
        setTtlDraft(0);
        try {
          const parsed = JSON.parse(detail.value);
          setViewFmt(parsed && typeof parsed === 'object' ? 'json' : 'raw');
        } catch {
          setViewFmt('raw');
        }
      } catch (err: unknown) {
        setItem(null);
        message.error(getErrorMessage(err));
      } finally {
        setLoadingItem(false);
      }
    },
    [connectionId, message]
  );

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      setStats(await api.memcachedStats(connectionId));
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setLoadingStats(false);
    }
  }, [connectionId, message]);

  useEffect(() => {
    let alive = true;
    api
      .memcachedListKeys(connectionId, appliedPattern, 300)
      .then((res) => {
        if (!alive) return;
        setKeys(res.keys);
        setTotalItems(res.total_items);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [appliedPattern, connectionId, message]);

  useEffect(() => {
    if (rightTab !== 'stats') return;
    let alive = true;
    api
      .memcachedStats(connectionId)
      .then((s) => {
        if (alive) setStats(s);
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [connectionId, message, rightTab]);

  useNosqlRefresh(connectionId, undefined, () => {
    void loadKeys();
    if (rightTab === 'stats') void loadStats();
  });

  const handleSaveValue = async () => {
    if (!selectedKey) return;
    setSaving(true);
    try {
      await api.memcachedSetKey({
        connection_id: connectionId,
        key: selectedKey,
        value: valueDraft,
        flags: flagsDraft,
        ttl: ttlDraft,
      });
      message.success(t('common.memcached.saved'));
      await loadKeyDetail(selectedKey);
      await loadKeys();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (key: string) => {
    try {
      await api.memcachedDeleteKey(connectionId, key);
      message.success(t('common.memcached.deleted'));
      if (selectedKey === key) {
        setSelectedKey(null);
        setItem(null);
      }
      await loadKeys();
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const handleCreateKey = async () => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      const key = String(vals.key).trim();
      await api.memcachedSetKey({
        connection_id: connectionId,
        key,
        value: String(vals.value ?? ''),
        flags: Number(vals.flags ?? 0),
        ttl: Number(vals.ttl ?? 0),
      });
      setCreateOpen(false);
      createForm.resetFields();
      message.success(t('common.memcached.saved'));
      await loadKeys();
      await loadKeyDetail(key);
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(getErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const formattedJson = useMemo(() => {
    if (viewFmt !== 'json') return valueDraft;
    try {
      return JSON.stringify(JSON.parse(valueDraft), null, 2);
    } catch {
      return valueDraft;
    }
  }, [valueDraft, viewFmt]);

  const statsRows = useMemo(
    () =>
      Object.entries(stats)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([metric, val]) => ({ key: metric, metric, val })),
    [stats]
  );

  const statsColumns: ColumnsType<{ key: string; metric: string; val: string }> = [
    { title: t('common.memcached.statName'), dataIndex: 'metric', key: 'metric', width: 220 },
    { title: t('common.memcached.statValue'), dataIndex: 'val', key: 'val' },
  ];

  return (
    <div
      data-testid="memcached-browser"
      style={{
        height: '100%',
        display: 'flex',
        minHeight: 0,
        background: 'var(--background-card)',
        overflow: 'hidden',
      }}
    >
      {/* 左侧键列表 */}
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
        <div
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
            placeholder={t('common.memcached.searchPlaceholder')}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onPressEnter={() => setAppliedPattern(pattern.trim())}
            style={{ flex: 1 }}
            data-testid="memcached-key-search"
          />
          <Tooltip title={t('common.memcached.newKey')}>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              aria-label={t('common.memcached.newKey')}
              onClick={() => setCreateOpen(true)}
              data-testid="memcached-new-key-btn"
            />
          </Tooltip>
          <Tooltip title={t('common.refresh')}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loadingKeys}
              aria-label={t('common.refresh')}
              onClick={() => void loadKeys()}
            />
          </Tooltip>
        </div>

        <div
          style={{
            padding: '4px 10px',
            borderBottom: '1px solid var(--border)',
            fontSize: 11,
            color: 'var(--text-tertiary)',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>{t('common.memcached.keysCount', { count: keys.length })}</span>
          <span>{t('common.memcached.totalItems', { count: totalItems })}</span>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 6 }}>
          <Spin spinning={loadingKeys} size="small">
            {keys.length === 0 ? (
              <div
                style={{
                  padding: '24px 8px',
                  textAlign: 'center',
                  color: 'var(--text-tertiary)',
                  fontSize: 12,
                }}
              >
                {t('common.memcached.noKeys')}
              </div>
            ) : (
              keys.map((k) => {
                const active = selectedKey === k.key;
                return (
                  <div
                    key={k.key}
                    onClick={() => void loadKeyDetail(k.key)}
                    data-testid={`memcached-key-${k.key}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      marginBottom: 2,
                      background: active ? 'var(--row-selected-bg)' : 'transparent',
                    }}
                  >
                    <KeyOutlined
                      style={{ color: 'var(--color-primary)', fontSize: 12, flexShrink: 0 }}
                    />
                    <span
                      title={k.key}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontFamily: 'var(--font-family-code)',
                        fontSize: 12,
                      }}
                    >
                      {k.key}
                    </span>
                    <Tag style={{ margin: 0, fontSize: 10 }}>{k.size}B</Tag>
                  </div>
                );
              })
            )}
          </Spin>
        </div>
      </div>

      {/* 左右分栏拖拽调节柄 */}
      <div {...resizerProps} />

      {/* 右侧工作区：值查看/编辑 | 统计信息 | CLI 控制台 */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <Segmented
            size="small"
            value={rightTab}
            onChange={(v) => setRightTab(v as 'inspector' | 'stats' | 'console')}
            options={[
              {
                value: 'inspector',
                label: (
                  <Space size={4}>
                    <KeyOutlined />
                    {t('common.memcached.valueTab')}
                  </Space>
                ),
              },
              {
                value: 'stats',
                label: (
                  <Space size={4}>
                    <BarChartOutlined />
                    {t('common.memcached.statsTab')}
                  </Space>
                ),
              },
              {
                value: 'console',
                label: (
                  <Space size={4}>
                    <CodeOutlined />
                    {t('common.memcached.consoleTabTitle')}
                  </Space>
                ),
              },
            ]}
          />
          {rightTab === 'stats' && (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loadingStats}
              onClick={() => void loadStats()}
            >
              {t('common.refresh')}
            </Button>
          )}
        </div>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {rightTab === 'console' ? (
            <MemcachedConsole connectionId={connectionId} />
          ) : rightTab === 'stats' ? (
            <div style={{ flex: 1, overflow: 'auto', padding: 12 }}>
              <Table
                size="small"
                loading={loadingStats}
                columns={statsColumns}
                dataSource={statsRows}
                pagination={false}
              />
            </div>
          ) : !selectedKey ? (
            <div
              style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <EnhancedEmptyState
                icon={<KeyOutlined />}
                title={t('common.memcached.selectKeyTitle')}
                description={t('common.memcached.selectKeyDesc')}
              />
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                padding: 14,
                gap: 12,
                overflow: 'hidden',
              }}
            >
              {/* 键元信息卡片：两行布局避免长键名与操作按钮/元信息互相挤压 */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontFamily: 'var(--font-family-code)',
                      fontWeight: 600,
                      fontSize: 13,
                      lineHeight: 1.45,
                      wordBreak: 'break-all',
                      overflowWrap: 'anywhere',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {selectedKey}
                  </span>
                  <Space size={6} style={{ flexShrink: 0 }}>
                    <Segmented
                      size="small"
                      value={viewFmt}
                      onChange={(v) => setViewFmt(v as 'raw' | 'json')}
                      options={[
                        { value: 'raw', label: 'Raw' },
                        { value: 'json', label: 'JSON' },
                      ]}
                    />
                    <Tooltip title={t('common.copy')}>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        aria-label={t('common.copy')}
                        onClick={() => {
                          navigator.clipboard.writeText(valueDraft).then(
                            () => message.success(t('common.copiedToClipboard')),
                            () => {}
                          );
                        }}
                      />
                    </Tooltip>
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => void handleDeleteKey(selectedKey)}
                    >
                      {t('common.delete')}
                    </Button>
                  </Space>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {item && (
                    <>
                      <Tag style={{ margin: 0 }}>{item.bytes} B</Tag>
                      {item.cas ? <Tag style={{ margin: 0 }}>CAS: {item.cas}</Tag> : null}
                      {(() => {
                        const meta = keys.find((k) => k.key === selectedKey);
                        return meta ? (
                          <Tag style={{ margin: 0 }}>
                            {t('common.memcached.expiresAt')}:{' '}
                            {formatExp(meta.exp, t('common.memcached.neverExpire'))}
                          </Tag>
                        ) : null;
                      })()}
                    </>
                  )}
                  <span style={{ flex: 1 }} />
                  <Space size={8} wrap>
                    <Space size={4}>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Flags:</span>
                      <InputNumber
                        size="small"
                        min={0}
                        value={flagsDraft}
                        onChange={(v) => setFlagsDraft(v ?? 0)}
                        style={{ width: 90 }}
                      />
                    </Space>
                    <Space size={4}>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>TTL (s):</span>
                      <InputNumber
                        size="small"
                        min={0}
                        value={ttlDraft}
                        onChange={(v) => setTtlDraft(v ?? 0)}
                        style={{ width: 110 }}
                      />
                    </Space>
                    <Button
                      size="small"
                      type="primary"
                      icon={<SaveOutlined />}
                      loading={saving}
                      onClick={() => void handleSaveValue()}
                      data-testid="memcached-save-btn"
                    >
                      {t('common.save')}
                    </Button>
                  </Space>
                </div>
              </div>

              {loadingItem ? (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Spin />
                </div>
              ) : (
                <Input.TextArea
                  value={viewFmt === 'json' ? formattedJson : valueDraft}
                  onChange={(e) => {
                    setViewFmt('raw');
                    setValueDraft(e.target.value);
                  }}
                  style={{
                    flex: 1,
                    minHeight: 0,
                    resize: 'none',
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 12,
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={createOpen}
        title={t('common.memcached.newKey')}
        onOk={() => void handleCreateKey()}
        onCancel={() => setCreateOpen(false)}
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form
          form={createForm}
          layout="vertical"
          preserve={false}
          initialValues={{ flags: 0, ttl: 0 }}
        >
          <Form.Item name="key" label={t('common.memcached.keyName')} rules={[{ required: true }]}>
            <Input placeholder="user:1001" style={{ fontFamily: 'var(--font-family-code)' }} />
          </Form.Item>
          <Space size={12}>
            <Form.Item name="flags" label="Flags">
              <InputNumber min={0} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="ttl" label="TTL (s, 0 = ∞)">
              <InputNumber min={0} style={{ width: 160 }} />
            </Form.Item>
          </Space>
          <Form.Item name="value" label={t('common.memcached.valueLabel')}>
            <Input.TextArea rows={5} style={{ fontFamily: 'var(--font-family-code)' }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
