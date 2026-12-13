import React, { useState, useRef, useEffect } from 'react';
import { Button, Input, Select, Space, Tag, Tooltip } from 'antd';
import { ClearOutlined, SendOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { parseRestRequest } from '../../utils/nosqlConsole';
import { useRestConsoleBridge } from '../../hooks/useNosqlConsoleBridge';

interface HistoryEntry {
  id: string;
  method: string;
  path: string;
  status: number;
  body: string;
  error?: string;
  elapsedMs: number;
}

export interface CouchDBConsoleProps {
  connectionId: string;
  /** 打开时预填的库（从连接树的库节点右键进入） */
  defaultDatabase?: string;
  /** 查询页的 tab key：接上 AI 助手（引用当前命令、把生成的命令写回来） */
  tabKey?: string;
  /** 打开查询页时预填的请求（「方法 路径 + 请求体」的文本；AI 助手新建查询页时带过来） */
  initialCommand?: string;
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'COPY'];

export const CouchDBConsole: React.FC<CouchDBConsoleProps> = ({
  connectionId,
  defaultDatabase,
  tabKey,
  initialCommand,
}) => {
  const { t } = useTranslation();
  const initial = parseRestRequest(initialCommand ?? '');
  const [method, setMethod] = useState(initial?.method ?? 'GET');
  const [path, setPath] = useState(
    initial?.path ??
      (defaultDatabase ? `${defaultDatabase}/_all_docs?include_docs=true&limit=20` : '')
  );
  const [body, setBody] = useState(initial?.body ?? '');
  useRestConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'couchdb',
    database: defaultDatabase,
    method,
    path,
    body,
    setMethod,
    setPath,
    setBody,
    unrecognized: t('common.aiChat.nosql.unrecognizedRest'),
  });

  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries]);

  const send = async () => {
    const target = path.trim();
    if (!target || running) return;
    setRunning(true);
    const started = Date.now();
    try {
      const res = await api.couchDBRequest(connectionId, method, target, body);
      setEntries((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          method,
          path: target,
          status: res.status_code,
          body: res.body,
          error: res.error,
          elapsedMs: res.execution_time_ms || Date.now() - started,
        },
      ]);
    } catch (err: unknown) {
      setEntries((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          method,
          path: target,
          status: 0,
          body: '',
          error: getErrorMessage(err),
          elapsedMs: Date.now() - started,
        },
      ]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ padding: 10, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <Space.Compact style={{ width: '100%' }}>
          <Select
            value={method}
            onChange={setMethod}
            popupMatchSelectWidth={false}
            options={METHODS.map((m) => ({ value: m, label: m }))}
            style={{ width: 108 }}
            data-testid="couchdb-console-method"
          />
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={t('common.couchdb.pathPlaceholder')}
            style={{ fontFamily: 'var(--font-family-code)' }}
            data-testid="couchdb-console-path"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void send();
            }}
          />
          <Tooltip title={t('common.execute')}>
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={running}
              onClick={() => void send()}
              data-testid="couchdb-console-send"
            >
              {t('common.execute')}
            </Button>
          </Tooltip>
        </Space.Compact>
        <Input.TextArea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          placeholder={t('common.couchdb.bodyPlaceholder')}
          style={{ marginTop: 8, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="couchdb-console-body"
        />
      </div>

      <div
        style={{
          padding: '4px 10px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          flexShrink: 0,
        }}
      >
        <Space size={4} wrap>
          {(defaultDatabase
            ? [
                `${defaultDatabase}/_all_docs?include_docs=true&limit=20`,
                `${defaultDatabase}/_design_docs`,
                '_all_dbs',
                '_session',
                '/',
              ]
            : ['_all_dbs', '_session', '/']
          ).map((p) => (
            <Tag
              key={p}
              style={{
                cursor: 'pointer',
                margin: 0,
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
              }}
              onClick={() => {
                setMethod('GET');
                setPath(p);
              }}
            >
              {p}
            </Tag>
          ))}
        </Space>
        <span style={{ flex: 1 }} />
        <Tooltip title={t('common.clearLabel')}>
          <Button
            size="small"
            type="text"
            icon={<ClearOutlined />}
            aria-label={t('common.clearLabel')}
            onClick={() => setEntries([])}
          />
        </Tooltip>
      </div>

      <div
        ref={scrollRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          padding: 12,
          fontFamily: 'var(--font-family-code)',
          fontSize: 12,
          lineHeight: 1.6,
        }}
      >
        {entries.length === 0 ? (
          <div style={{ color: 'var(--text-tertiary)', padding: '16px 4px' }}>
            {t('common.couchdb.consoleHint')}
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Tag style={{ margin: 0, fontFamily: 'var(--font-family-code)' }}>
                  {entry.method}
                </Tag>
                <span style={{ color: 'var(--text-primary)' }}>{entry.path}</span>
                <Tag
                  color={entry.status >= 200 && entry.status < 300 ? 'success' : 'error'}
                  style={{ margin: 0 }}
                >
                  {entry.status || '-'}
                </Tag>
                <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                  {entry.elapsedMs}ms
                </span>
              </div>
              <pre
                style={{
                  margin: '4px 0 0',
                  whiteSpace: 'pre-wrap',
                  color: entry.error ? 'var(--color-error)' : 'var(--text-primary)',
                  background: 'transparent',
                  padding: 0,
                }}
              >
                {entry.error || entry.body}
              </pre>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
