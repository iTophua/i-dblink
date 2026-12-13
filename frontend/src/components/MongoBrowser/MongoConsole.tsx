import React, { useState, useEffect, useCallback, useRef } from 'react';
import { App, Button, Input, Select, Space, Tag, Tooltip } from 'antd';
import { ClearOutlined, CodeOutlined, CopyOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { joinCommand } from '../../utils/nosqlConsole';
import { useNosqlConsoleBridge } from '../../hooks/useNosqlConsoleBridge';
import { api } from '../../api';
import { getErrorMessage } from '../../utils/getErrorMessage';

export interface MongoConsoleProps {
  connectionId: string;
  database?: string;
  availableDatabases?: string[];
  /** 查询页的 tab key：接上 AI 助手（引用当前命令、把生成的命令写回来） */
  tabKey?: string;
  /** 打开查询页时预填的命令（AI 助手新建查询页时带过来） */
  initialCommand?: string;
}

interface MongoConsoleEntry {
  id: string;
  database: string;
  command: string;
  output?: string;
  error?: string;
  elapsedMs: number;
  timestamp: string;
}

const QUICK_COMMANDS = ['{"ping": 1}', '{"listCollections": 1}', '{"dbStats": 1}'];

export const MongoConsole: React.FC<MongoConsoleProps> = ({
  connectionId,
  database,
  availableDatabases,
  tabKey,
  initialCommand,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [dbOverride, setDbOverride] = useState<string | null>(null);
  const [dbs, setDbs] = useState<string[]>(availableDatabases ?? []);
  const [command, setCommand] = useState(initialCommand ?? '');
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<MongoConsoleEntry[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  const activeDb = dbOverride ?? database ?? dbs[0] ?? 'admin';

  useNosqlConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'mongodb',
    database: activeDb,
    getText: () => command,
    applyCommand: (cmd, mode) => setCommand((prev) => joinCommand(prev, cmd, mode)),
  });

  useEffect(() => {
    if (availableDatabases && availableDatabases.length > 0) return;
    let alive = true;
    api
      .getDatabases(connectionId)
      .then((list) => {
        if (alive) setDbs(list);
      })
      .catch(() => {
        // 忽略
      });
    return () => {
      alive = false;
    };
  }, [availableDatabases, connectionId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries]);

  const runCommand = useCallback(
    async (raw?: string) => {
      const cmd = (raw ?? command).trim();
      if (!cmd || running) return;
      setRunning(true);
      const started = performance.now();
      try {
        const res = await api.mongoRunCommand(connectionId, activeDb, cmd);
        setEntries((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            database: activeDb,
            command: cmd,
            output: res.error ? undefined : res.output,
            error: res.error || undefined,
            elapsedMs: res.execution_time_ms ?? Math.round(performance.now() - started),
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
        if (!raw) setCommand('');
      } catch (err: unknown) {
        setEntries((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            database: activeDb,
            command: cmd,
            error: getErrorMessage(err),
            elapsedMs: Math.round(performance.now() - started),
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
      } finally {
        setRunning(false);
      }
    },
    [activeDb, command, connectionId, running]
  );

  const dbList = availableDatabases && availableDatabases.length > 0 ? availableDatabases : dbs;
  const dbOptions = (dbList.length > 0 ? dbList : ['admin']).map((name) => ({
    value: name,
    label: name,
  }));

  return (
    <div
      data-testid="mongo-console"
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
        <Space size={8} wrap>
          <CodeOutlined style={{ color: '#00AA55' }} />
          <Select
            size="small"
            value={activeDb}
            onChange={(val) => setDbOverride(val)}
            options={dbOptions}
            popupMatchSelectWidth={false}
            style={{ width: 168 }}
            aria-label={t('common.mongodb.selectDatabase')}
          />
          {QUICK_COMMANDS.map((q) => (
            <Button
              key={q}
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
              onClick={() => void runCommand(q)}
            >
              {q}
            </Button>
          ))}
        </Space>
        <Tooltip title={t('common.mongodb.clearConsole')}>
          <Button
            size="small"
            type="text"
            icon={<ClearOutlined />}
            aria-label={t('common.mongodb.clearConsole')}
            onClick={() => setEntries([])}
            disabled={entries.length === 0}
          />
        </Tooltip>
      </div>

      <div
        style={{
          flex: 1,
          overflow: 'auto',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {entries.length === 0 ? (
          <div
            style={{
              margin: 'auto',
              textAlign: 'center',
              color: 'var(--text-tertiary)',
              fontSize: 13,
            }}
          >
            {t('common.mongodb.consoleEmptyHint')}
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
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
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 10px',
                  borderBottom: '1px solid var(--border)',
                  background: 'var(--background-toolbar)',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
                    {entry.database}
                  </Tag>
                  <span
                    style={{
                      fontFamily: 'var(--font-family-code)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      wordBreak: 'break-all',
                    }}
                  >
                    {entry.command}
                  </span>
                </div>
                <Space size={6}>
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                    {entry.elapsedMs}ms · {entry.timestamp}
                  </span>
                  <Tooltip title={t('common.copy')}>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      aria-label={t('common.copy')}
                      onClick={() => {
                        void navigator.clipboard?.writeText(entry.error ?? entry.output ?? '');
                        message.success(t('common.copied'));
                      }}
                    />
                  </Tooltip>
                </Space>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '8px 10px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  color: entry.error ? 'var(--color-error)' : 'var(--text-primary)',
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 12,
                  maxHeight: 380,
                  overflow: 'auto',
                }}
              >
                {entry.error ? entry.error : entry.output}
              </pre>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 8,
          padding: '8px 12px',
          borderTop: '1px solid var(--border)',
          background: 'var(--background-toolbar)',
        }}
      >
        <Input.TextArea
          autoSize={{ minRows: 1, maxRows: 4 }}
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void runCommand();
            }
          }}
          placeholder={t('common.mongodb.commandPlaceholder')}
          style={{ fontFamily: 'var(--font-family-code)', fontSize: 12, flex: 1 }}
          data-testid="mongo-console-input"
        />
        <Button
          type="primary"
          size="small"
          icon={<PlayCircleOutlined />}
          loading={running}
          onClick={() => void runCommand()}
          data-testid="mongo-console-run"
        >
          {t('common.mongodb.run')}
        </Button>
      </div>
    </div>
  );
};
