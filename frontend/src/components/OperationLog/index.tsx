import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Drawer,
  Tag,
  Empty,
  Button,
  Space,
  Select,
  Spin,
  App,
  Input,
  Segmented,
  Switch,
  Tooltip,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import {
  LinkOutlined,
  DisconnectOutlined,
  SearchOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClearOutlined,
  ReloadOutlined,
  CopyOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  CodeOutlined,
  StopOutlined,
  CloudUploadOutlined,
  CloudDownloadOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  AuditOutlined,
  DeleteOutlined,
} from '@ant-design/icons';
import { api } from '../../api';
import type { OperationHistoryRecord, LogFileInfo, LogLineEntry } from '../../types/api';
import { useAppStore } from '../../stores/appStore';

interface OperationLogProps {
  open: boolean;
  onClose: () => void;
  defaultTab?: 'audit' | 'diagnostic';
}

const actionIconMap: Record<string, React.ReactNode> = {
  connect: <LinkOutlined style={{ color: 'var(--color-success)' }} />,
  disconnect: <DisconnectOutlined style={{ color: 'var(--text-tertiary)' }} />,
  query: <SearchOutlined style={{ color: 'var(--color-primary)' }} />,
  ddl: <CodeOutlined style={{ color: 'var(--color-warning)' }} />,
  backup: <CloudDownloadOutlined style={{ color: 'var(--color-primary)' }} />,
  restore: <CloudUploadOutlined style={{ color: 'var(--color-warning)' }} />,
  nosql: <ThunderboltOutlined style={{ color: 'var(--color-primary)' }} />,
  blocked: <StopOutlined style={{ color: 'var(--color-warning)' }} />,
};

const actionLabelMap: Record<string, string> = {
  connect: 'common.mainLayout.connect',
  disconnect: 'common.mainLayout.disconnectConnection',
  query: 'common.executeQuery',
  ddl: 'common.operationLog.actionDdl',
  backup: 'common.operationLog.actionBackup',
  restore: 'common.operationLog.actionRestore',
  nosql: 'common.operationLog.actionNosql',
  blocked: 'common.operationLog.actionBlocked',
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function levelTagColor(level: string): string {
  switch (level) {
    case 'ERROR':
      return 'error';
    case 'WARN':
      return 'warning';
    case 'DEBUG':
      return 'default';
    default:
      return 'processing';
  }
}

export const OperationLog: React.FC<OperationLogProps> = ({
  open,
  onClose,
  defaultTab = 'audit',
}) => {
  const { t, i18n } = useTranslation();
  const { message, modal } = App.useApp();
  const connections = useAppStore((s) => s.connections);

  const [activeTab, setActiveTab] = useState<'audit' | 'diagnostic'>(defaultTab);

  // ── 操作审计状态 ──
  const [records, setRecords] = useState<OperationHistoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [connFilter, setConnFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'error'>('all');
  const [searchText, setSearchText] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // ── 诊断日志状态 ──
  const [logFiles, setLogFiles] = useState<LogFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [diagLevel, setDiagLevel] = useState<string>('all');
  const [diagKeyword, setDiagKeyword] = useState<string>('');
  const [diagEntries, setDiagEntries] = useState<LogLineEntry[]>([]);
  const [diagMeta, setDiagMeta] = useState({ total: 0, matched: 0, fileSize: 0 });
  const [diagLoading, setDiagLoading] = useState(false);
  const [logLevel, setLogLevel] = useState<'info' | 'debug'>('info');
  const [autoRefresh, setAutoRefresh] = useState(false);

  const connNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of connections) {
      map.set(c.id, c.name);
    }
    return map;
  }, [connections]);

  const fetchHistory = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.getConnectionHistory(500);
      setRecords((result || []) as OperationHistoryRecord[]);
    } catch {
      setRecords([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDiagLog = useCallback(
    async (filename?: string) => {
      setDiagLoading(true);
      try {
        const res = await api.readLogFile({
          filename: filename ?? selectedFile,
          level: diagLevel,
          keyword: diagKeyword,
          limit: 500,
        });
        setDiagEntries(res.entries || []);
        setDiagMeta({
          total: res.total_lines || 0,
          matched: res.matched_lines || 0,
          fileSize: res.file_size || 0,
        });
        if (!filename && !selectedFile && res.filename) {
          setSelectedFile(res.filename);
        }
      } catch {
        setDiagEntries([]);
        setDiagMeta({ total: 0, matched: 0, fileSize: 0 });
      } finally {
        setDiagLoading(false);
      }
    },
    [selectedFile, diagLevel, diagKeyword]
  );

  const fetchDiagFilesAndLevel = useCallback(async () => {
    try {
      const [files, lv] = await Promise.all([api.listLogFiles(), api.getLogLevel()]);
      setLogFiles(files);
      setLogLevel(lv);
      const fallback = files[0]?.name || '';
      setSelectedFile((prev) => (prev && files.some((f) => f.name === prev) ? prev : fallback));
      if (!fallback) {
        setDiagEntries([]);
        setDiagMeta({ total: 0, matched: 0, fileSize: 0 });
      }
    } catch {
      setLogFiles([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      if (activeTab === 'audit') {
        void fetchHistory();
      } else {
        void fetchDiagFilesAndLevel();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [open, activeTab, fetchHistory, fetchDiagFilesAndLevel]);

  useEffect(() => {
    if (!open || activeTab !== 'diagnostic' || !selectedFile) return;
    const timer = setTimeout(() => {
      void fetchDiagLog(selectedFile);
    }, 80);
    return () => clearTimeout(timer);
  }, [open, activeTab, selectedFile, diagLevel, diagKeyword, fetchDiagLog]);

  useEffect(() => {
    if (!open || activeTab !== 'diagnostic' || !autoRefresh || !selectedFile) return;
    const interval = setInterval(() => {
      void fetchDiagLog(selectedFile);
    }, 3000);
    return () => clearInterval(interval);
  }, [open, activeTab, autoRefresh, selectedFile, fetchDiagLog]);

  const connectionOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of records) {
      if (!r.connection_id) continue;
      const name = r.connection_name || connNameMap.get(r.connection_id) || r.connection_id;
      if (!seen.has(r.connection_id)) {
        seen.set(r.connection_id, name);
      }
    }
    return [
      { value: 'all', label: t('common.operationLog.allConnections') },
      ...Array.from(seen.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [records, connNameMap, t]);

  const filteredRecords = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return records.filter((r) => {
      if (actionFilter !== 'all' && r.action !== actionFilter) return false;
      if (connFilter !== 'all' && r.connection_id !== connFilter) return false;
      if (statusFilter === 'success' && !r.success) return false;
      if (statusFilter === 'error' && r.success) return false;
      if (!q) return true;
      const connName = (r.connection_name || connNameMap.get(r.connection_id) || '').toLowerCase();
      return (
        connName.includes(q) ||
        (r.database_name || '').toLowerCase().includes(q) ||
        (r.detail || '').toLowerCase().includes(q) ||
        (r.error_message || '').toLowerCase().includes(q) ||
        (r.action || '').toLowerCase().includes(q)
      );
    });
  }, [records, actionFilter, connFilter, statusFilter, searchText, connNameMap]);

  const handleClearAudit = useCallback(() => {
    modal.confirm({
      title: t('common.operationLog.clearTitle'),
      content: t('common.operationLog.clearConfirm'),
      okText: t('common.confirm'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api.clearConnectionHistory();
          setRecords([]);
          message.success(t('common.operationLog.cleared'));
        } catch {
          message.error(t('common.operationLog.clearFailed'));
        }
      },
    });
  }, [modal, message, t]);

  const handleExportAudit = useCallback(() => {
    const payload = JSON.stringify(filteredRecords, null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `idblink-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(t('common.operationLog.exported'));
  }, [filteredRecords, message, t]);

  const handleCopyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        message.success(t('common.operationLog.copied'));
      } catch {
        message.error(t('common.copyFailed'));
      }
    },
    [message, t]
  );

  const handleToggleDebug = useCallback(
    async (checked: boolean) => {
      const next = checked ? 'debug' : 'info';
      try {
        await api.setLogLevel(next);
        setLogLevel(next);
        message.success(
          checked ? t('common.operationLog.debugEnabled') : t('common.operationLog.debugDisabled')
        );
      } catch (err) {
        message.error(err instanceof Error ? err.message : String(err));
      }
    },
    [message, t]
  );

  const handleClearOldLogs = useCallback(async () => {
    try {
      const count = await api.clearOldLogFiles();
      if (count > 0) {
        message.success(t('common.operationLog.clearedOldLogs', { count }));
      } else {
        message.info(t('common.operationLog.noOldLogs'));
      }
      await fetchDiagFilesAndLevel();
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }, [fetchDiagFilesAndLevel, message, t]);

  const formatTime = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      if (Number.isNaN(d.getTime())) return dateStr;
      const now = new Date();
      const isToday =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
      const lang = i18n.language || 'zh-CN';
      const time = d.toLocaleTimeString(lang, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      if (isToday) return time;
      return `${d.toLocaleDateString(lang, { month: '2-digit', day: '2-digit' })} ${time}`;
    } catch {
      return dateStr;
    }
  };

  return (
    <Drawer
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span>{t('common.operationLog.title')}</span>
          <Segmented
            size="small"
            value={activeTab}
            onChange={(val) => setActiveTab(val as 'audit' | 'diagnostic')}
            options={[
              {
                value: 'audit',
                label: (
                  <Space size={4}>
                    <AuditOutlined />
                    <span>{t('common.operationLog.tabAudit')}</span>
                  </Space>
                ),
              },
              {
                value: 'diagnostic',
                label: (
                  <Space size={4}>
                    <FileTextOutlined />
                    <span>{t('common.operationLog.tabDiagnostic')}</span>
                  </Space>
                ),
              },
            ]}
          />
        </div>
      }
      open={open}
      onClose={onClose}
      size={720}
      placement="right"
      extra={
        activeTab === 'audit' ? (
          <Space size={6}>
            <Tooltip title={t('common.refresh')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                aria-label={t('common.refresh')}
                onClick={() => void fetchHistory()}
              />
            </Tooltip>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={handleExportAudit}
              disabled={filteredRecords.length === 0}
            >
              {t('common.operationLog.exportJson')}
            </Button>
            <Button
              size="small"
              danger
              icon={<ClearOutlined />}
              onClick={handleClearAudit}
              disabled={records.length === 0}
            >
              {t('common.operationLog.clear')}
            </Button>
          </Space>
        ) : (
          <Space size={6}>
            <Tooltip title={t('common.refresh')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                aria-label={t('common.refresh')}
                onClick={() => {
                  void fetchDiagFilesAndLevel();
                  if (selectedFile) void fetchDiagLog(selectedFile);
                }}
              />
            </Tooltip>
            <Button
              size="small"
              icon={<CopyOutlined />}
              disabled={diagEntries.length === 0}
              onClick={() => void handleCopyText(diagEntries.map((e) => e.raw).join('\n'))}
            >
              {t('common.operationLog.copyAll')}
            </Button>
            <Button
              size="small"
              icon={<FolderOpenOutlined />}
              onClick={() => void api.openLogFolder()}
            >
              {t('common.operationLog.openFolder')}
            </Button>
          </Space>
        )
      }
      styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%' } }}
    >
      {activeTab === 'audit' ? (
        <>
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--background-toolbar)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
              placeholder={t('common.operationLog.searchPlaceholder')}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              style={{ flex: '1 1 200px', minWidth: 160 }}
            />
            <Select
              size="small"
              value={connFilter}
              onChange={setConnFilter}
              style={{ width: 150 }}
              popupMatchSelectWidth={false}
              options={connectionOptions}
            />
            <Select
              size="small"
              value={actionFilter}
              onChange={setActionFilter}
              style={{ width: 130 }}
              popupMatchSelectWidth={false}
              options={[
                { value: 'all', label: t('common.operationLog.allActions') },
                { value: 'connect', label: t('common.mainLayout.connect') },
                { value: 'disconnect', label: t('common.mainLayout.disconnectConnection') },
                { value: 'query', label: t('common.executeQuery') },
                { value: 'ddl', label: t('common.operationLog.actionDdl') },
                { value: 'backup', label: t('common.operationLog.actionBackup') },
                { value: 'restore', label: t('common.operationLog.actionRestore') },
                { value: 'nosql', label: t('common.operationLog.actionNosql') },
                { value: 'blocked', label: t('common.operationLog.actionBlocked') },
              ]}
            />
            <Select
              size="small"
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as 'all' | 'success' | 'error')}
              style={{ width: 100 }}
              popupMatchSelectWidth={false}
              options={[
                { value: 'all', label: t('common.operationLog.allStatus') },
                { value: 'success', label: t('common.success') },
                { value: 'error', label: t('common.error') },
              ]}
            />
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {loading ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
                <Spin />
              </div>
            ) : filteredRecords.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('common.operationLog.empty')}
                style={{ marginTop: 64 }}
              />
            ) : (
              filteredRecords.map((item) => {
                const connLabel =
                  item.connection_name || connNameMap.get(item.connection_id) || item.connection_id;
                const detailText = item.detail || '';
                const isLong = detailText.length > 140 || (item.error_message || '').length > 140;
                const expanded = !!expandedIds[item.id];
                return (
                  <div
                    key={item.id}
                    data-testid="audit-log-item"
                    style={{
                      padding: '10px 14px',
                      borderBottom: '1px solid var(--border-light, var(--border))',
                      display: 'flex',
                      gap: 10,
                      alignItems: 'flex-start',
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 28,
                        height: 28,
                        borderRadius: 6,
                        flexShrink: 0,
                        marginTop: 2,
                        background: item.success
                          ? 'var(--color-success-alpha-15)'
                          : 'var(--color-error-alpha-15)',
                        fontSize: 13,
                      }}
                    >
                      {actionIconMap[item.action] || <SearchOutlined />}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Space size={6} wrap>
                          <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {t(actionLabelMap[item.action] || item.action)}
                          </span>
                          {connLabel && <Tag style={{ margin: 0, fontSize: 11 }}>{connLabel}</Tag>}
                          {item.db_type && (
                            <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                              {item.db_type.toUpperCase()}
                            </Tag>
                          )}
                          {item.database_name && (
                            <Tag style={{ margin: 0, fontSize: 11 }}>{item.database_name}</Tag>
                          )}
                          {item.success ? (
                            <Tag
                              color="success"
                              style={{
                                fontSize: 11,
                                lineHeight: '16px',
                                padding: '0 5px',
                                margin: 0,
                              }}
                            >
                              <CheckCircleOutlined /> {t('common.success')}
                            </Tag>
                          ) : (
                            <Tag
                              color="error"
                              style={{
                                fontSize: 11,
                                lineHeight: '16px',
                                padding: '0 5px',
                                margin: 0,
                              }}
                            >
                              <CloseCircleOutlined /> {t('common.error')}
                            </Tag>
                          )}
                        </Space>
                        <Space size={8} style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                          {typeof item.duration_ms === 'number' && item.duration_ms > 0 && (
                            <span>{item.duration_ms}ms</span>
                          )}
                          {typeof item.affected_rows === 'number' && item.affected_rows > 0 && (
                            <span>
                              {t('common.operationLog.rowsUnit', { count: item.affected_rows })}
                            </span>
                          )}
                          <span>{formatTime(item.created_at)}</span>
                        </Space>
                      </div>

                      {detailText && (
                        <div
                          style={{
                            marginTop: 6,
                            padding: '5px 8px',
                            borderRadius: 6,
                            background: 'var(--background-toolbar)',
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontSize: 11,
                            color: 'var(--text-secondary)',
                            whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            // anywhere：优先在空白处折行，实在放不下的长标识符才从中间断
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {detailText}
                        </div>
                      )}

                      {item.error_message && (
                        <div
                          style={{
                            marginTop: 4,
                            fontSize: 11,
                            color: 'var(--color-error)',
                            whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {item.error_message}
                        </div>
                      )}

                      {(detailText || item.error_message) && (
                        <div style={{ marginTop: 4, display: 'flex', gap: 8 }}>
                          {isLong && (
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: 'auto', fontSize: 11 }}
                              onClick={() =>
                                setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                              }
                            >
                              {expanded
                                ? t('common.operationLog.collapse')
                                : t('common.operationLog.expand')}
                            </Button>
                          )}
                          <Button
                            type="link"
                            size="small"
                            icon={<CopyOutlined />}
                            style={{ padding: 0, height: 'auto', fontSize: 11 }}
                            onClick={() =>
                              void handleCopyText(
                                [detailText, item.error_message].filter(Boolean).join('\n')
                              )
                            }
                          >
                            {t('common.operationLog.copyDetail')}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--background-toolbar)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Select
                size="small"
                value={selectedFile || undefined}
                onChange={(v) => setSelectedFile(v)}
                style={{ width: 326 }}
                popupMatchSelectWidth={false}
                options={logFiles.map((f) => ({
                  value: f.name,
                  label: `${f.name} (${formatBytes(f.size)})${f.active ? ` · ${t('common.operationLog.activeFile')}` : ''}`,
                }))}
              />
              <Select
                size="small"
                value={diagLevel}
                onChange={setDiagLevel}
                style={{ width: 110 }}
                popupMatchSelectWidth={false}
                options={[
                  { value: 'all', label: t('common.operationLog.allLevels') },
                  { value: 'ERROR', label: 'ERROR' },
                  { value: 'WARN', label: 'WARN' },
                  { value: 'INFO', label: 'INFO' },
                  { value: 'DEBUG', label: 'DEBUG' },
                ]}
              />
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
                placeholder={t('common.operationLog.diagSearchPlaceholder')}
                value={diagKeyword}
                onChange={(e) => setDiagKeyword(e.target.value)}
                style={{ flex: '1 1 180px', minWidth: 140 }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                fontSize: 12,
              }}
            >
              <Space size={14}>
                <Space size={6}>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {t('common.operationLog.debugMode')}
                  </span>
                  <Switch
                    size="small"
                    checked={logLevel === 'debug'}
                    onChange={(checked) => void handleToggleDebug(checked)}
                    aria-label={t('common.operationLog.debugMode')}
                  />
                </Space>
                <Space size={6}>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {t('common.operationLog.autoRefresh')}
                  </span>
                  <Switch
                    size="small"
                    checked={autoRefresh}
                    onChange={setAutoRefresh}
                    aria-label={t('common.operationLog.autoRefresh')}
                  />
                </Space>
              </Space>

              <Space size={10}>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {t('common.operationLog.matchedStats', {
                    matched: diagMeta.matched,
                    total: diagMeta.total,
                  })}
                  {diagMeta.fileSize > 0 ? ` · ${formatBytes(diagMeta.fileSize)}` : ''}
                </Typography.Text>
                <Button
                  size="small"
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() => void handleClearOldLogs()}
                >
                  {t('common.operationLog.clearOldLogs')}
                </Button>
              </Space>
            </div>
          </div>

          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '8px 12px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11,
              lineHeight: 1.55,
            }}
          >
            {diagLoading ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
                <Spin />
              </div>
            ) : diagEntries.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('common.operationLog.diagnosticEmpty')}
                style={{ marginTop: 64 }}
              />
            ) : (
              diagEntries.map((entry) => (
                <div
                  key={`${entry.line_no}-${entry.timestamp}`}
                  data-testid="diag-log-line"
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '4px 6px',
                    borderBottom: '1px solid var(--border-light, var(--border))',
                  }}
                >
                  <span
                    style={{
                      color: 'var(--text-tertiary)',
                      minWidth: 34,
                      textAlign: 'right',
                      userSelect: 'none',
                      flexShrink: 0,
                    }}
                  >
                    {entry.line_no}
                  </span>
                  <Tag
                    color={levelTagColor(entry.level)}
                    style={{
                      margin: 0,
                      fontSize: 10,
                      lineHeight: '16px',
                      padding: '0 4px',
                      flexShrink: 0,
                    }}
                  >
                    {entry.level}
                  </Tag>
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {entry.timestamp && (
                      <span style={{ color: 'var(--text-tertiary)', marginRight: 8 }}>
                        {entry.timestamp}
                      </span>
                    )}
                    <span>{entry.message}</span>
                  </div>
                  <Tooltip title={t('common.copy')}>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      aria-label={t('common.copy')}
                      onClick={() => void handleCopyText(entry.raw)}
                      style={{ flexShrink: 0 }}
                    />
                  </Tooltip>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </Drawer>
  );
};
