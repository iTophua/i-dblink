import React, { useState, useCallback } from 'react';
import { App, Button, Input, Select, Space, Tag, Tooltip } from 'antd';
import { ClearOutlined, CodeOutlined, CopyOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { getErrorMessage } from '../../utils/getErrorMessage';

export interface ElasticsearchConsoleProps {
  connectionId: string;
  defaultIndex?: string;
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;

export const ElasticsearchConsole: React.FC<ElasticsearchConsoleProps> = ({
  connectionId,
  defaultIndex,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [method, setMethod] = useState<string>(defaultIndex ? 'POST' : 'GET');
  const [path, setPath] = useState<string>(
    defaultIndex ? `${defaultIndex}/_search` : '_cluster/health'
  );
  const [body, setBody] = useState<string>(
    defaultIndex ? '{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}' : ''
  );
  const [running, setRunning] = useState(false);
  const [response, setResponse] = useState<{
    statusCode: number;
    body: string;
    elapsedMs: number;
    error?: string;
  } | null>(null);

  const runRequest = useCallback(
    async (override?: { method: string; path: string; body?: string }) => {
      const m = override?.method ?? method;
      const p = (override?.path ?? path).trim();
      const b = override ? (override.body ?? '') : body;
      if (!p || running) return;
      if (override) {
        setMethod(m);
        setPath(p);
        setBody(b);
      }
      setRunning(true);
      const started = performance.now();
      try {
        const res = await api.esRequest(connectionId, m, p, b);
        setResponse({
          statusCode: res.status_code,
          body: res.body,
          elapsedMs: res.execution_time_ms ?? Math.round(performance.now() - started),
          error: res.error || undefined,
        });
      } catch (err: unknown) {
        setResponse({
          statusCode: 0,
          body: '',
          elapsedMs: Math.round(performance.now() - started),
          error: getErrorMessage(err),
        });
      } finally {
        setRunning(false);
      }
    },
    [body, connectionId, method, path, running]
  );

  return (
    <div
      data-testid="es-console"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--background-card)',
        overflow: 'hidden',
      }}
    >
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
        <Space size={6} wrap>
          <CodeOutlined style={{ color: '#005571' }} />
          {[
            { label: 'GET _cluster/health', method: 'GET', path: '_cluster/health', body: '' },
            { label: 'GET _cat/indices?v', method: 'GET', path: '_cat/indices?v', body: '' },
            {
              label: 'POST _search',
              method: 'POST',
              path: defaultIndex ? `${defaultIndex}/_search` : '_search',
              body: '{\n  "query": {\n    "match_all": {}\n  },\n  "size": 10\n}',
            },
          ].map((preset) => (
            <Button
              key={preset.label}
              size="small"
              type="text"
              style={{
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
                border: '1px solid var(--border)',
                borderRadius: 6,
                height: 24,
                padding: '0 8px',
              }}
              onClick={() => void runRequest(preset)}
            >
              {preset.label}
            </Button>
          ))}
        </Space>
        <Tooltip title={t('common.elasticsearch.clearResponse')}>
          <Button
            size="small"
            type="text"
            icon={<ClearOutlined />}
            aria-label={t('common.elasticsearch.clearResponse')}
            disabled={!response}
            onClick={() => setResponse(null)}
          />
        </Tooltip>
      </div>

      {/* 请求栏 */}
      <div
        style={{
          display: 'flex',
          gap: 8,
          padding: '8px 12px',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <Select
          size="small"
          value={method}
          onChange={setMethod}
          popupMatchSelectWidth={false}
          style={{ width: 108, flexShrink: 0 }}
          options={METHODS.map((m) => ({ value: m, label: m }))}
        />
        <Input
          size="small"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onPressEnter={() => void runRequest()}
          placeholder="_cluster/health 或 my_index/_search"
          style={{ flex: 1, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="es-console-path"
        />
        <Button
          size="small"
          type="primary"
          icon={<PlayCircleOutlined />}
          loading={running}
          onClick={() => void runRequest()}
          data-testid="es-console-run"
        >
          {t('common.elasticsearch.send')}
        </Button>
      </div>

      {/* 左右分栏：请求体 + 响应体 */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            borderRight: '1px solid var(--border)',
            padding: 10,
            minWidth: 0,
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 6 }}>
            {t('common.elasticsearch.requestBody')}
          </div>
          <Input.TextArea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void runRequest();
              }
            }}
            placeholder='{ "query": { "match_all": {} } }'
            style={{
              flex: 1,
              fontFamily: 'var(--font-family-code)',
              fontSize: 12,
              resize: 'none',
            }}
            data-testid="es-console-body"
          />
        </div>

        <div
          style={{
            flex: 1.2,
            display: 'flex',
            flexDirection: 'column',
            padding: 10,
            minWidth: 0,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 6,
            }}
          >
            <Space size={8}>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {t('common.elasticsearch.response')}
              </span>
              {response && response.statusCode > 0 && (
                <Tag
                  color={response.statusCode >= 200 && response.statusCode < 300 ? 'green' : 'red'}
                  style={{ margin: 0, fontSize: 11 }}
                >
                  HTTP {response.statusCode}
                </Tag>
              )}
              {response && (
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {response.elapsedMs}ms
                </span>
              )}
            </Space>
            {response && (
              <Tooltip title={t('common.copy')}>
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined />}
                  aria-label={t('common.copy')}
                  onClick={() => {
                    void navigator.clipboard?.writeText(response.error ?? response.body);
                    message.success(t('common.copied'));
                  }}
                />
              </Tooltip>
            )}
          </div>
          <pre
            style={{
              flex: 1,
              margin: 0,
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--background-toolbar)',
              fontFamily: 'var(--font-family-code)',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              overflow: 'auto',
              color: response?.error ? 'var(--color-error)' : 'var(--text-primary)',
            }}
          >
            {response
              ? response.error
                ? response.error
                : response.body
              : t('common.elasticsearch.consoleEmptyHint')}
          </pre>
        </div>
      </div>
    </div>
  );
};
