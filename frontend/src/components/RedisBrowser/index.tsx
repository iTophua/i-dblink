import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  App,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Popover,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Tree,
} from 'antd';
import type { DataNode } from 'antd/es/tree';
import {
  ApartmentOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FolderOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  UnorderedListOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type {
  RedisDatabaseInfo,
  RedisKeySummary,
  RedisKeyValue,
  RedisMutateKeyRequest,
} from '../../types/api';
import { parseRedisDbIndex } from '../../utils/dbTypes';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNosqlRefresh } from '../../hooks/useNosqlRefresh';
import { useResizableWidth } from '../../hooks/useResizableWidth';
import { EnhancedEmptyState } from '../LoadingStates';
import { RedisBigKeyDialog } from './RedisBigKeyDialog';
import { RedisConsole } from './RedisConsole';
import { RedisExportDialog } from './RedisExportDialog';
import { RedisImportDialog } from './RedisImportDialog';

export interface RedisBrowserProps {
  connectionId: string;
  database?: string;
}

const TYPE_TAG_COLORS: Record<string, string> = {
  string: 'blue',
  hash: 'purple',
  list: 'cyan',
  set: 'green',
  zset: 'orange',
  stream: 'magenta',
};

const REDIS_TYPES = ['string', 'hash', 'list', 'set', 'zset', 'stream'] as const;

interface NamespaceNode {
  name: string;
  fullPath: string;
  children: Map<string, NamespaceNode>;
  keyItem?: RedisKeySummary;
}

function buildKeyTreeNodes(
  keys: RedisKeySummary[],
  renderLeafTitle: (item: RedisKeySummary, shortName: string) => React.ReactNode
): DataNode[] {
  const root: NamespaceNode = { name: '', fullPath: '', children: new Map() };
  for (const item of keys) {
    const segments = item.key.split(':').filter((s) => s.length > 0);
    if (segments.length <= 1) {
      root.children.set(`__leaf__${item.key}`, {
        name: item.key,
        fullPath: item.key,
        children: new Map(),
        keyItem: item,
      });
      continue;
    }
    let cur = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const path = segments.slice(0, i + 1).join(':');
      let next = cur.children.get(`__dir__${seg}`);
      if (!next) {
        next = { name: seg, fullPath: path, children: new Map() };
        cur.children.set(`__dir__${seg}`, next);
      }
      cur = next;
    }
    const lastSeg = segments[segments.length - 1];
    cur.children.set(`__leaf__${item.key}`, {
      name: lastSeg,
      fullPath: item.key,
      children: new Map(),
      keyItem: item,
    });
  }

  const toAntd = (node: NamespaceNode): DataNode[] => {
    const dirs: DataNode[] = [];
    const leaves: DataNode[] = [];
    for (const child of node.children.values()) {
      if (child.keyItem) {
        leaves.push({
          key: `key::${child.keyItem.key}`,
          isLeaf: true,
          title: renderLeafTitle(child.keyItem, child.name),
        });
      } else {
        const sub = toAntd(child);
        dirs.push({
          key: `ns::${child.fullPath}`,
          isLeaf: false,
          selectable: false,
          title: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <FolderOutlined style={{ color: 'var(--color-warning)' }} />
              <span style={{ fontFamily: 'var(--font-family-code)', fontWeight: 500 }}>
                {child.name}
              </span>
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>({sub.length})</span>
            </span>
          ),
          children: sub,
        });
      }
    }
    return [...dirs, ...leaves];
  };

  return toAntd(root);
}

function formatTTL(ttl: number, persistentLabel: string): string {
  if (ttl < 0) return persistentLabel;
  if (ttl < 60) return `${ttl}s`;
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m ${ttl % 60}s`;
  const h = Math.floor(ttl / 3600);
  const m = Math.floor((ttl % 3600) / 60);
  return `${h}h ${m}m`;
}

function formatBytesShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const RedisBrowser: React.FC<RedisBrowserProps> = ({ connectionId, database }) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [dbOverride, setDbOverride] = useState<{ base: string; value: number } | null>(null);
  const propDbKey = `${connectionId}::${database ?? ''}`;
  const dbIndex =
    dbOverride && dbOverride.base === propDbKey ? dbOverride.value : parseRedisDbIndex(database);
  const [dbs, setDbs] = useState<RedisDatabaseInfo[]>([]);
  const [pattern, setPattern] = useState('*');
  const [appliedPattern, setAppliedPattern] = useState('*');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'tree' | 'list'>('tree');
  const [rightMode, setRightMode] = useState<'inspector' | 'console'>('inspector');
  const { width: leftWidth, resizerProps } = useResizableWidth({
    storageKey: 'redis-browser-left-width',
    defaultWidth: 360,
    minWidth: 280,
    maxWidth: 640,
  });

  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState<number>(0);
  const [hasMore, setHasMore] = useState(false);
  const [dbSize, setDbSize] = useState<number>(0);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [keyDetail, setKeyDetail] = useState<RedisKeyValue | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const setDbIndex = useCallback(
    (next: number) => {
      setDbOverride({ base: propDbKey, value: next });
      setSelectedKey(null);
      setKeyDetail(null);
    },
    [propDbKey]
  );

  // String 编辑状态
  const [stringDraft, setStringDraft] = useState('');
  const [stringViewFmt, setStringViewFmt] = useState<'raw' | 'json'>('raw');
  const [savingValue, setSavingValue] = useState(false);

  // TTL / Rename Popover 状态
  const [ttlPopoverOpen, setTtlPopoverOpen] = useState(false);
  const [ttlDraft, setTtlDraft] = useState<number>(-1);
  const [renamePopoverOpen, setRenamePopoverOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  // 集合项新增状态
  const [newField, setNewField] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newScore, setNewScore] = useState<number>(0);
  const [hashSearch, setHashSearch] = useState('');

  // 新建 Key 弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();
  const createKeyType = Form.useWatch('type', createForm) || 'string';

  // 导出 / 导入 / BigKey 工具弹窗
  const [toolsDialog, setToolsDialog] = useState<'export' | 'import' | 'bigkey' | null>(null);

  const loadDatabases = useCallback(async () => {
    try {
      const list = await api.redisListDatabases(connectionId);
      setDbs(list);
    } catch {
      // 忽略，保留默认 db0..db15
    }
  }, [connectionId]);

  const scanKeys = useCallback(
    async (nextCursor: number, append: boolean, targetPattern?: string, targetType?: string) => {
      setLoadingKeys(true);
      try {
        const res = await api.redisScanKeys({
          connection_id: connectionId,
          db: dbIndex,
          pattern: (targetPattern ?? appliedPattern) || '*',
          key_type: (targetType ?? typeFilter) === 'all' ? '' : (targetType ?? typeFilter),
          cursor: nextCursor,
          count: 150,
        });
        setKeys((prev) => {
          if (!append) return res.keys;
          const map = new Map<string, RedisKeySummary>();
          for (const k of prev) map.set(k.key, k);
          for (const k of res.keys) map.set(k.key, k);
          return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
        });
        setCursor(res.cursor);
        setHasMore(res.has_more);
        setDbSize(res.db_size);
        if (!append) {
          setCheckedKeys(new Set());
        }
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      } finally {
        setLoadingKeys(false);
      }
    },
    [appliedPattern, connectionId, dbIndex, message, typeFilter]
  );

  const loadKeyDetail = useCallback(
    async (key: string, db = dbIndex) => {
      setSelectedKey(key);
      setLoadingDetail(true);
      setRightMode('inspector');
      try {
        const detail = await api.redisGetKey(connectionId, db, key);
        setKeyDetail(detail);
        setStringDraft(detail.string_value ?? '');
        setTtlDraft(detail.ttl);
        setRenameDraft(detail.key);
        setHashSearch('');
        if (detail.type === 'string' && detail.string_value) {
          try {
            const parsed = JSON.parse(detail.string_value);
            if (parsed && typeof parsed === 'object') {
              setStringViewFmt('json');
              setStringDraft(JSON.stringify(parsed, null, 2));
            } else {
              setStringViewFmt('raw');
            }
          } catch {
            setStringViewFmt('raw');
          }
        }
      } catch (err: unknown) {
        setKeyDetail(null);
        message.error(getErrorMessage(err));
      } finally {
        setLoadingDetail(false);
      }
    },
    [connectionId, dbIndex, message]
  );

  useEffect(() => {
    let alive = true;
    api
      .redisListDatabases(connectionId)
      .then((list) => {
        if (alive) setDbs(list);
      })
      .catch(() => {
        // 忽略，保留默认 db0..db15
      });
    return () => {
      alive = false;
    };
  }, [connectionId]);

  useEffect(() => {
    let alive = true;
    api
      .redisScanKeys({
        connection_id: connectionId,
        db: dbIndex,
        pattern: appliedPattern || '*',
        key_type: typeFilter === 'all' ? '' : typeFilter,
        cursor: 0,
        count: 150,
      })
      .then((res) => {
        if (!alive) return;
        setKeys(res.keys);
        setCursor(res.cursor);
        setHasMore(res.has_more);
        setDbSize(res.db_size);
        setCheckedKeys(new Set());
      })
      .catch((err: unknown) => {
        if (alive) message.error(getErrorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [connectionId, dbIndex, appliedPattern, typeFilter, message]);

  const handleRefreshAll = () => {
    void loadDatabases();
    void scanKeys(0, false);
    if (selectedKey) {
      void loadKeyDetail(selectedKey);
    }
  };

  useNosqlRefresh(connectionId, database, () => {
    void loadDatabases();
    void scanKeys(0, false);
  });

  const handleSaveString = async () => {
    if (!keyDetail) return;
    setSavingValue(true);
    try {
      await api.redisSetKey({
        connection_id: connectionId,
        db: dbIndex,
        key: keyDetail.key,
        type: 'string',
        ttl: keyDetail.ttl > 0 ? keyDetail.ttl : 0,
        string_value: stringDraft,
      });
      message.success(t('common.redis.saved'));
      await loadKeyDetail(keyDetail.key);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    } finally {
      setSavingValue(false);
    }
  };

  const handleApplyTTL = async (ttlSec: number) => {
    if (!keyDetail) return;
    try {
      await api.redisSetTTL(connectionId, dbIndex, keyDetail.key, ttlSec);
      setTtlPopoverOpen(false);
      message.success(t('common.redis.ttlUpdated'));
      await loadKeyDetail(keyDetail.key);
      void scanKeys(0, false);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const handleRenameKey = async () => {
    if (!keyDetail || !renameDraft.trim() || renameDraft.trim() === keyDetail.key) return;
    const nextName = renameDraft.trim();
    try {
      await api.redisRenameKey(connectionId, dbIndex, keyDetail.key, nextName);
      setRenamePopoverOpen(false);
      message.success(t('common.redis.renamed'));
      await scanKeys(0, false);
      await loadKeyDetail(nextName);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const handleDeleteKeys = async (targetKeys: string[]) => {
    if (targetKeys.length === 0) return;
    try {
      const deleted = await api.redisDeleteKeys(connectionId, dbIndex, targetKeys);
      message.success(t('common.redis.deletedCount', { count: deleted }));
      if (selectedKey && targetKeys.includes(selectedKey)) {
        setSelectedKey(null);
        setKeyDetail(null);
      }
      await loadDatabases();
      await scanKeys(0, false);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const handleMutate = async (
    payload: Omit<RedisMutateKeyRequest, 'connection_id' | 'db' | 'key'>
  ) => {
    if (!keyDetail) return;
    try {
      await api.redisMutateKey({
        connection_id: connectionId,
        db: dbIndex,
        key: keyDetail.key,
        ...payload,
      });
      setNewField('');
      setNewValue('');
      setNewScore(0);
      await loadKeyDetail(keyDetail.key);
    } catch (err: unknown) {
      message.error(getErrorMessage(err));
    }
  };

  const handleCreateKey = async () => {
    try {
      const values = await createForm.validateFields();
      setCreating(true);
      const keyName = String(values.key).trim();
      const keyType = String(values.type || 'string');
      const ttl = Number(values.ttl || 0);
      const rawVal = String(values.value ?? '');

      if (keyType === 'string') {
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'string',
          ttl,
          string_value: rawVal,
        });
      } else if (keyType === 'hash') {
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'hash',
          ttl,
          hash_entries: [{ field: String(values.field || 'field1'), value: rawVal }],
        });
      } else if (keyType === 'list') {
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'list',
          ttl,
          list_items: [rawVal],
        });
      } else if (keyType === 'set') {
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'set',
          ttl,
          set_members: [rawVal],
        });
      } else if (keyType === 'zset') {
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'zset',
          ttl,
          zset_members: [{ member: rawVal, score: Number(values.score || 0) }],
        });
      } else if (keyType === 'stream') {
        let fields: Record<string, string> = {};
        try {
          const parsed = JSON.parse(rawVal || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const [k, v] of Object.entries(parsed)) {
              fields[k] = String(v);
            }
          }
        } catch {
          fields = { message: rawVal };
        }
        if (Object.keys(fields).length === 0) {
          fields = { message: rawVal || 'event' };
        }
        await api.redisSetKey({
          connection_id: connectionId,
          db: dbIndex,
          key: keyName,
          type: 'stream',
          ttl,
          stream_fields: fields,
        });
      }

      setCreateOpen(false);
      createForm.resetFields();
      message.success(t('common.redis.keyCreated'));
      await loadDatabases();
      await scanKeys(0, false);
      await loadKeyDetail(keyName);
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(getErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const formattedJsonPreview = useMemo(() => {
    if (stringViewFmt !== 'json') return null;
    try {
      return JSON.stringify(JSON.parse(stringDraft), null, 2);
    } catch {
      return null;
    }
  }, [stringDraft, stringViewFmt]);

  const treeData = useMemo(() => {
    if (viewMode !== 'tree') return [];
    return buildKeyTreeNodes(keys, (item, shortName) => (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          width: '100%',
        }}
        onClick={(e) => {
          e.stopPropagation();
          void loadKeyDetail(item.key);
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <Tag
            color={TYPE_TAG_COLORS[item.type] || 'default'}
            style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px', flexShrink: 0 }}
          >
            {item.type.slice(0, 3).toUpperCase()}
          </Tag>
          <span
            style={{
              fontFamily: 'var(--font-family-code)',
              fontSize: 12,
              fontWeight: selectedKey === item.key ? 600 : 400,
              color: selectedKey === item.key ? 'var(--color-primary)' : 'var(--text-primary)',
              whiteSpace: 'nowrap',
            }}
            title={item.key}
          >
            {shortName}
          </span>
        </span>
      </div>
    ));
  }, [keys, loadKeyDetail, selectedKey, viewMode]);

  const dbOptions =
    dbs.length > 0
      ? dbs.map((d) => ({
          value: d.index,
          label: `${d.name}${d.keys > 0 ? ` (${d.keys})` : ''}`,
        }))
      : Array.from({ length: 16 }, (_, idx) => ({ value: idx, label: `db${idx}` }));

  const filteredHashEntries = useMemo(() => {
    const list = keyDetail?.hash_entries ?? [];
    if (!hashSearch.trim()) return list;
    const q = hashSearch.toLowerCase();
    return list.filter(
      (e) => e.field.toLowerCase().includes(q) || e.value.toLowerCase().includes(q)
    );
  }, [hashSearch, keyDetail?.hash_entries]);

  const renderValueEditor = () => {
    if (!keyDetail) return null;

    switch (keyDetail.type) {
      case 'string':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Segmented
                size="small"
                value={stringViewFmt}
                onChange={(v) => {
                  const next = v as 'raw' | 'json';
                  setStringViewFmt(next);
                  if (next === 'json') {
                    try {
                      setStringDraft(JSON.stringify(JSON.parse(stringDraft), null, 2));
                    } catch {
                      // 非合法 JSON，保持原文本
                    }
                  } else if (keyDetail?.string_value) {
                    // 切回 Text：若尚未编辑过格式化内容，恢复原始字符串；否则压缩回单行 JSON
                    try {
                      const origPretty = JSON.stringify(
                        JSON.parse(keyDetail.string_value),
                        null,
                        2
                      );
                      if (stringDraft === origPretty) {
                        setStringDraft(keyDetail.string_value);
                      }
                    } catch {
                      // ignore
                    }
                  }
                }}
                options={[
                  { value: 'raw', label: 'Text' },
                  { value: 'json', label: 'JSON' },
                ]}
              />
              <Space size={6}>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => {
                    void navigator.clipboard?.writeText(stringDraft);
                    message.success(t('common.copied'));
                  }}
                >
                  {t('common.copy')}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={savingValue}
                  onClick={() => void handleSaveString()}
                  data-testid="redis-save-string"
                >
                  {t('common.save')}
                </Button>
              </Space>
            </div>
            {stringViewFmt === 'json' && formattedJsonPreview === null && (
              <div style={{ fontSize: 12, color: 'var(--color-warning)' }}>
                {t('common.redis.invalidJsonNotice')}
              </div>
            )}
            <Input.TextArea
              value={stringDraft}
              onChange={(e) => setStringDraft(e.target.value)}
              style={{
                flex: 1,
                fontFamily: 'var(--font-family-code)',
                fontSize: 12,
                lineHeight: 1.55,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                resize: 'none',
              }}
              data-testid="redis-string-textarea"
            />
          </div>
        );

      case 'hash':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Input
                size="small"
                prefix={<SearchOutlined />}
                placeholder={t('common.redis.filterHashPlaceholder')}
                value={hashSearch}
                onChange={(e) => setHashSearch(e.target.value)}
                style={{ width: 200 }}
                allowClear
              />
              <Input
                size="small"
                placeholder={t('common.redis.fieldName')}
                value={newField}
                onChange={(e) => setNewField(e.target.value)}
                style={{ width: 150 }}
              />
              <Input
                size="small"
                placeholder={t('common.redis.fieldValue')}
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                style={{ flex: 1, minWidth: 150 }}
              />
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!newField.trim()}
                onClick={() =>
                  void handleMutate({ action: 'hset', field: newField.trim(), value: newValue })
                }
              >
                {t('common.redis.addOrUpdate')}
              </Button>
            </div>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <Table
                size="small"
                rowKey="field"
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                dataSource={filteredHashEntries}
                columns={[
                  {
                    title: 'Field',
                    dataIndex: 'field',
                    width: '32%',
                    render: (v: string) => (
                      <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: 'Value',
                    dataIndex: 'value',
                    render: (v: string) => (
                      <span
                        style={{
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 12,
                          wordBreak: 'break-all',
                        }}
                      >
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: '',
                    width: 68,
                    render: (_: unknown, row: { field: string; value: string }) => (
                      <Space size={4}>
                        <Tooltip title={t('common.edit')}>
                          <Button
                            size="small"
                            type="text"
                            icon={<EditOutlined />}
                            aria-label={t('common.edit')}
                            onClick={() => {
                              setNewField(row.field);
                              setNewValue(row.value);
                            }}
                          />
                        </Tooltip>
                        <Tooltip title={t('common.delete')}>
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            aria-label={t('common.delete')}
                            onClick={() => void handleMutate({ action: 'hdel', field: row.field })}
                          />
                        </Tooltip>
                      </Space>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );

      case 'list':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                size="small"
                placeholder={t('common.redis.newItemValue')}
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                style={{ flex: 1 }}
              />
              <Button
                size="small"
                disabled={!newValue}
                onClick={() => void handleMutate({ action: 'lpush', value: newValue })}
              >
                LPUSH
              </Button>
              <Button
                size="small"
                type="primary"
                disabled={!newValue}
                onClick={() => void handleMutate({ action: 'rpush', value: newValue })}
              >
                RPUSH
              </Button>
            </div>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <Table
                size="small"
                rowKey="idx"
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                dataSource={(keyDetail.list_items ?? []).map((v, idx) => ({ idx, value: v }))}
                columns={[
                  { title: '#', dataIndex: 'idx', width: 64 },
                  {
                    title: 'Value',
                    dataIndex: 'value',
                    render: (v: string) => (
                      <span
                        style={{
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 12,
                          wordBreak: 'break-all',
                        }}
                      >
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: '',
                    width: 48,
                    render: (_: unknown, row: { value: string }) => (
                      <Tooltip title={t('common.delete')}>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => void handleMutate({ action: 'lrem', value: row.value })}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );

      case 'set':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                size="small"
                placeholder={t('common.redis.newMember')}
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                style={{ flex: 1 }}
              />
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!newValue}
                onClick={() => void handleMutate({ action: 'sadd', value: newValue })}
              >
                SADD
              </Button>
            </div>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <Table
                size="small"
                rowKey="member"
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                dataSource={(keyDetail.set_members ?? []).map((m) => ({ member: m }))}
                columns={[
                  {
                    title: 'Member',
                    dataIndex: 'member',
                    render: (v: string) => (
                      <span
                        style={{
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 12,
                          wordBreak: 'break-all',
                        }}
                      >
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: '',
                    width: 48,
                    render: (_: unknown, row: { member: string }) => (
                      <Tooltip title={t('common.delete')}>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => void handleMutate({ action: 'srem', value: row.member })}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );

      case 'zset':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                size="small"
                placeholder={t('common.redis.newMember')}
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                style={{ flex: 1 }}
              />
              <InputNumber
                size="small"
                placeholder="Score"
                value={newScore}
                onChange={(v) => setNewScore(Number(v ?? 0))}
                style={{ width: 120 }}
              />
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!newValue}
                onClick={() =>
                  void handleMutate({ action: 'zadd', value: newValue, score: newScore })
                }
              >
                ZADD
              </Button>
            </div>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <Table
                size="small"
                rowKey="member"
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                dataSource={keyDetail.zset_members ?? []}
                columns={[
                  {
                    title: 'Score',
                    dataIndex: 'score',
                    width: 110,
                    render: (s: number) => (
                      <Tag
                        color="orange"
                        style={{ margin: 0, fontFamily: 'var(--font-family-code)' }}
                      >
                        {s}
                      </Tag>
                    ),
                  },
                  {
                    title: 'Member',
                    dataIndex: 'member',
                    render: (v: string) => (
                      <span
                        style={{
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 12,
                          wordBreak: 'break-all',
                        }}
                      >
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: '',
                    width: 48,
                    render: (_: unknown, row: { member: string }) => (
                      <Tooltip title={t('common.delete')}>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => void handleMutate({ action: 'zrem', value: row.member })}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );

      case 'stream':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                size="small"
                placeholder={t('common.redis.streamJsonPlaceholder')}
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                style={{ flex: 1, fontFamily: 'var(--font-family-code)' }}
              />
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!newValue.trim()}
                onClick={() => {
                  let fields: Record<string, string> = {};
                  try {
                    const parsed = JSON.parse(newValue);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                      for (const [k, v] of Object.entries(parsed)) {
                        fields[k] = String(v);
                      }
                    }
                  } catch {
                    fields = { message: newValue };
                  }
                  void handleMutate({ action: 'xadd', fields });
                }}
              >
                XADD
              </Button>
            </div>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <Table
                size="small"
                rowKey="id"
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                dataSource={keyDetail.stream_entries ?? []}
                columns={[
                  {
                    title: 'ID',
                    dataIndex: 'id',
                    width: 170,
                    render: (v: string) => (
                      <span style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                        {v}
                      </span>
                    ),
                  },
                  {
                    title: 'Fields',
                    dataIndex: 'fields',
                    render: (fields: Record<string, string>) => (
                      <pre
                        style={{
                          margin: 0,
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 11,
                          whiteSpace: 'pre-wrap',
                        }}
                      >
                        {JSON.stringify(fields)}
                      </pre>
                    ),
                  },
                  {
                    title: '',
                    width: 48,
                    render: (_: unknown, row: { id: string }) => (
                      <Tooltip title={t('common.delete')}>
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('common.delete')}
                          onClick={() => void handleMutate({ action: 'xdel', entry_id: row.id })}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div
      data-testid="redis-browser"
      style={{
        display: 'flex',
        height: '100%',
        width: '100%',
        overflow: 'hidden',
        background: 'var(--background-card)',
      }}
    >
      {/* 左侧 Key 列表/树 */}
      <div
        style={{
          width: leftWidth,
          minWidth: 280,
          maxWidth: 640,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* 顶栏：DB 选择 + 新建 + 刷新 */}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Select
              size="small"
              value={dbIndex}
              onChange={(val) => setDbIndex(val)}
              options={dbOptions}
              popupMatchSelectWidth={false}
              style={{ flex: 1, minWidth: 0 }}
              data-testid="redis-db-select"
            />
            <Tooltip title={t('common.redis.newKey')}>
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                aria-label={t('common.redis.newKey')}
                onClick={() => {
                  createForm.resetFields();
                  createForm.setFieldsValue({ type: 'string', ttl: 0 });
                  setCreateOpen(true);
                }}
                data-testid="redis-new-key-btn"
              />
            </Tooltip>
            <Tooltip title={t('common.refresh')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                aria-label={t('common.refresh')}
                loading={loadingKeys}
                onClick={handleRefreshAll}
              />
            </Tooltip>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <Input
              size="small"
              prefix={<SearchOutlined />}
              placeholder={t('common.redis.patternPlaceholder')}
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              onPressEnter={() => setAppliedPattern(pattern.trim() || '*')}
              allowClear
              onClear={() => {
                setPattern('*');
                setAppliedPattern('*');
              }}
              style={{ flex: 1, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
              data-testid="redis-pattern-input"
            />
            <Select
              size="small"
              value={typeFilter}
              onChange={setTypeFilter}
              popupMatchSelectWidth={false}
              styles={{ popup: { root: { minWidth: 120 } } }}
              style={{ width: 108, flexShrink: 0 }}
              options={[
                { value: 'all', label: t('common.all') },
                ...REDIS_TYPES.map((rt) => ({ value: rt, label: rt.toUpperCase() })),
              ]}
              data-testid="redis-type-select"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title={t('common.redisTools.exportTooltip')}>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={() => setToolsDialog('export')}
                style={{ flex: 1, fontSize: 12 }}
                data-testid="redis-export-btn"
              >
                {t('common.export')}
              </Button>
            </Tooltip>
            <Tooltip title={t('common.redisTools.importTooltip')}>
              <Button
                size="small"
                icon={<UploadOutlined />}
                onClick={() => setToolsDialog('import')}
                style={{ flex: 1, fontSize: 12 }}
                data-testid="redis-import-btn"
              >
                {t('common.import')}
              </Button>
            </Tooltip>
            <Tooltip title={t('common.redisTools.bigKeyTooltip')}>
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                onClick={() => setToolsDialog('bigkey')}
                style={{ flex: 1, fontSize: 12 }}
                data-testid="redis-bigkey-btn"
              >
                {t('common.redisTools.bigKeyShort')}
              </Button>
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
            <span>{t('common.redis.keyCountSummary', { loaded: keys.length, total: dbSize })}</span>
            <Space size={4}>
              {checkedKeys.size > 0 && (
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => void handleDeleteKeys(Array.from(checkedKeys))}
                  style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                >
                  {t('common.delete')} ({checkedKeys.size})
                </Button>
              )}
              <Tooltip title={t('common.redis.treeView')}>
                <Button
                  size="small"
                  type={viewMode === 'tree' ? 'primary' : 'text'}
                  icon={<ApartmentOutlined />}
                  aria-label={t('common.redis.treeView')}
                  onClick={() => setViewMode('tree')}
                />
              </Tooltip>
              <Tooltip title={t('common.redis.listView')}>
                <Button
                  size="small"
                  type={viewMode === 'list' ? 'primary' : 'text'}
                  icon={<UnorderedListOutlined />}
                  aria-label={t('common.redis.listView')}
                  onClick={() => setViewMode('list')}
                />
              </Tooltip>
            </Space>
          </div>
        </div>

        {/* Key 列表区域 */}
        <div style={{ flex: 1, overflow: 'auto', padding: '6px 6px' }}>
          {loadingKeys && keys.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : keys.length === 0 ? (
            <EnhancedEmptyState
              icon={<KeyOutlined style={{ fontSize: 28, color: 'var(--text-tertiary)' }} />}
              title={t('common.redis.noKeysTitle')}
              description={t('common.redis.noKeysDesc')}
            />
          ) : viewMode === 'tree' ? (
            <Tree
              blockNode
              showLine={{ showLeafIcon: false }}
              treeData={treeData}
              selectedKeys={selectedKey ? [`key::${selectedKey}`] : []}
              style={{ background: 'transparent', minWidth: '100%', width: 'max-content' }}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {keys.map((item) => {
                const isSelected = selectedKey === item.key;
                return (
                  <div
                    key={item.key}
                    onClick={() => void loadKeyDetail(item.key)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 8px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      background: isSelected
                        ? 'var(--row-selected-bg, var(--background-hover))'
                        : 'transparent',
                    }}
                  >
                    <Checkbox
                      checked={checkedKeys.has(item.key)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        setCheckedKeys((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(item.key);
                          else next.delete(item.key);
                          return next;
                        });
                      }}
                    />
                    <Tag
                      color={TYPE_TAG_COLORS[item.type] || 'default'}
                      style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}
                    >
                      {item.type.slice(0, 3).toUpperCase()}
                    </Tag>
                    <span
                      style={{
                        flex: 1,
                        fontFamily: 'var(--font-family-code)',
                        fontSize: 12,
                        fontWeight: isSelected ? 600 : 400,
                        color: isSelected ? 'var(--color-primary)' : 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={item.key}
                    >
                      {item.key}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {hasMore && (
            <div style={{ padding: '8px 4px', textAlign: 'center' }}>
              <Button
                size="small"
                block
                loading={loadingKeys}
                onClick={() => void scanKeys(cursor, true)}
              >
                {t('common.redis.loadMore')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* 左右分栏拖拽调节柄 */}
      <div {...resizerProps} />

      {/* 右侧：键值详情 / 命令控制台 */}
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
          }}
        >
          <Segmented
            size="small"
            value={rightMode}
            onChange={(v) => setRightMode(v as 'inspector' | 'console')}
            options={[
              {
                value: 'inspector',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <KeyOutlined />
                    {t('common.redis.keyInspector')}
                  </span>
                ),
              },
              {
                value: 'console',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <CodeOutlined />
                    {t('common.redis.cliConsole')}
                  </span>
                ),
              },
            ]}
          />

          {rightMode === 'inspector' && keyDetail && (
            <Space size={6}>
              <Tooltip title={t('common.refresh')}>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  aria-label={t('common.refresh')}
                  onClick={() => void loadKeyDetail(keyDetail.key)}
                />
              </Tooltip>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => void handleDeleteKeys([keyDetail.key])}
              >
                {t('common.delete')}
              </Button>
            </Space>
          )}
        </div>

        {rightMode === 'console' ? (
          <RedisConsole
            connectionId={connectionId}
            dbIndex={dbIndex}
            databases={dbs}
            onDbChange={(nextDb) => setDbIndex(nextDb)}
          />
        ) : loadingDetail ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Spin />
          </div>
        ) : !keyDetail ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EnhancedEmptyState
              icon={<KeyOutlined style={{ fontSize: 32, color: 'var(--text-tertiary)' }} />}
              title={t('common.redis.selectKeyHint')}
              description={t('common.redis.selectKeySubHint')}
            />
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              overflow: 'hidden',
            }}
          >
            {/* Key 元信息头部：键名允许自然换行，TTL 与元信息在下方独立成行避免挤压截断 */}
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
                <Tag
                  color={TYPE_TAG_COLORS[keyDetail.type] || 'default'}
                  style={{ margin: 0, marginTop: 1, fontWeight: 600, flexShrink: 0 }}
                >
                  {keyDetail.type.toUpperCase()}
                </Tag>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 13,
                    fontWeight: 600,
                    lineHeight: 1.45,
                    color: 'var(--text-primary)',
                    wordBreak: 'break-all',
                    overflowWrap: 'anywhere',
                  }}
                  title={keyDetail.key}
                  data-testid="redis-detail-key-name"
                >
                  {keyDetail.key}
                </span>
                <Space size={2} style={{ flexShrink: 0 }}>
                  <Tooltip title={t('common.copy')}>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      aria-label={t('common.copy')}
                      onClick={() => {
                        void navigator.clipboard?.writeText(keyDetail.key);
                        message.success(t('common.copied'));
                      }}
                    />
                  </Tooltip>
                  <Popover
                    open={renamePopoverOpen}
                    onOpenChange={(o) => {
                      setRenamePopoverOpen(o);
                      if (o) setRenameDraft(keyDetail.key);
                    }}
                    trigger="click"
                    title={t('common.redis.renameKey')}
                    content={
                      <Space>
                        <Input
                          size="small"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onPressEnter={() => void handleRenameKey()}
                          style={{ width: 240, fontFamily: 'var(--font-family-code)' }}
                        />
                        <Button size="small" type="primary" onClick={() => void handleRenameKey()}>
                          {t('common.confirm')}
                        </Button>
                      </Space>
                    }
                  >
                    <Tooltip title={t('common.redis.renameKey')}>
                      <Button
                        size="small"
                        type="text"
                        icon={<EditOutlined />}
                        aria-label={t('common.redis.renameKey')}
                      />
                    </Tooltip>
                  </Popover>
                </Space>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Popover
                  open={ttlPopoverOpen}
                  onOpenChange={(o) => {
                    setTtlPopoverOpen(o);
                    if (o) setTtlDraft(keyDetail.ttl);
                  }}
                  trigger="click"
                  title={t('common.redis.editTtl')}
                  content={
                    <Space>
                      <InputNumber
                        size="small"
                        value={ttlDraft}
                        onChange={(v) => setTtlDraft(Number(v ?? -1))}
                        min={-1}
                        style={{ width: 110 }}
                      />
                      <Button size="small" onClick={() => void handleApplyTTL(-1)}>
                        {t('common.redis.persist')}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => void handleApplyTTL(ttlDraft)}
                      >
                        {t('common.save')}
                      </Button>
                    </Space>
                  }
                >
                  <Tag
                    icon={<ClockCircleOutlined />}
                    color={keyDetail.ttl >= 0 ? 'gold' : 'default'}
                    style={{ margin: 0, cursor: 'pointer' }}
                  >
                    TTL: {formatTTL(keyDetail.ttl, t('common.redis.persistent'))}
                  </Tag>
                </Popover>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {t('common.redis.lengthLabel')}: {keyDetail.length}
                  {keyDetail.memory_bytes ? ` · ${formatBytesShort(keyDetail.memory_bytes)}` : ''}
                  {keyDetail.encoding ? ` · ${keyDetail.encoding}` : ''}
                </span>
              </div>
            </div>

            {renderValueEditor()}
          </div>
        )}
      </div>

      {/* 新建 Key 弹窗 */}
      <Modal
        open={createOpen}
        title={t('common.redis.newKey')}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreateKey()}
        confirmLoading={creating}
        destroyOnHidden
        width={480}
      >
        <Form form={createForm} layout="vertical" preserve={false}>
          <Form.Item
            name="key"
            label={t('common.redis.keyName')}
            rules={[{ required: true, message: t('common.redis.keyNameRequired') }]}
          >
            <Input placeholder="app:user:1001" style={{ fontFamily: 'var(--font-family-code)' }} />
          </Form.Item>
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item name="type" label={t('common.redis.keyType')} style={{ width: 160 }}>
              <Select options={REDIS_TYPES.map((rt) => ({ value: rt, label: rt.toUpperCase() }))} />
            </Form.Item>
            <Form.Item
              name="ttl"
              label={t('common.redis.ttlSecondsOptional')}
              style={{ width: 200 }}
            >
              <InputNumber min={0} style={{ width: '100%' }} placeholder="0" />
            </Form.Item>
          </Space>
          {createKeyType === 'hash' && (
            <Form.Item
              name="field"
              label={t('common.redis.fieldName')}
              rules={[{ required: true, message: t('common.redis.fieldRequired') }]}
            >
              <Input placeholder="name" />
            </Form.Item>
          )}
          {createKeyType === 'zset' && (
            <Form.Item name="score" label="Score" initialValue={0}>
              <InputNumber style={{ width: '100%' }} />
            </Form.Item>
          )}
          <Form.Item
            name="value"
            label={
              createKeyType === 'stream'
                ? t('common.redis.streamFieldsLabel')
                : t('common.redis.keyValue')
            }
          >
            <Input.TextArea
              rows={4}
              placeholder={createKeyType === 'stream' ? '{"event":"login","uid":"1001"}' : 'value'}
              style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
            />
          </Form.Item>
        </Form>
      </Modal>

      {toolsDialog === 'export' && (
        <RedisExportDialog
          connectionId={connectionId}
          db={dbIndex}
          defaultPattern={appliedPattern}
          dbs={dbOptions.map((o) => ({ index: o.value, label: o.label }))}
          onClose={() => setToolsDialog(null)}
        />
      )}

      {toolsDialog === 'import' && (
        <RedisImportDialog
          connectionId={connectionId}
          db={dbIndex}
          dbs={dbOptions.map((o) => ({ index: o.value, label: o.label }))}
          onClose={() => setToolsDialog(null)}
          // 跑过一次就刷新（包括取消 / 失败：那之前写进去的键已经在库里了）
          onImported={() => {
            void loadDatabases();
            void scanKeys(0, false);
          }}
        />
      )}

      {toolsDialog === 'bigkey' && (
        <RedisBigKeyDialog
          connectionId={connectionId}
          db={dbIndex}
          defaultPattern={appliedPattern}
          dbs={dbOptions.map((o) => ({ index: o.value, label: o.label }))}
          onClose={() => setToolsDialog(null)}
          onViewKey={(key, db) => {
            setToolsDialog(null);
            // 分析时选的库可能不是页面当前的库：切过去再打开这个键
            if (db !== dbIndex) setDbIndex(db);
            void loadKeyDetail(key, db);
          }}
        />
      )}
    </div>
  );
};
