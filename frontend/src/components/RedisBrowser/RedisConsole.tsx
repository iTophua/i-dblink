import React, { useState, useRef, useEffect, useCallback } from 'react';
import { App, Button, Input, Select, Space, Tag, Tooltip } from 'antd';
import { ClearOutlined, CodeOutlined, CopyOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import type { RedisDatabaseInfo } from '../../types/api';
import { parseRedisDbIndex } from '../../utils/dbTypes';
import { useNosqlConsoleBridge } from '../../hooks/useNosqlConsoleBridge';
import { getErrorMessage } from '../../utils/getErrorMessage';

export interface RedisConsoleProps {
  connectionId: string;
  database?: string;
  dbIndex?: number;
  databases?: RedisDatabaseInfo[];
  onDbChange?: (dbIndex: number) => void;
  /** 查询页的 tab key：接上 AI 助手（引用当前命令、把生成的命令写回来） */
  tabKey?: string;
  /** 打开查询页时预填的命令（AI 助手新建查询页时带过来） */
  initialCommand?: string;
}

interface ConsoleEntry {
  id: string;
  dbIndex: number;
  command: string;
  output?: string;
  error?: string;
  elapsedMs: number;
  timestamp: string;
}

const QUICK_COMMANDS = ['PING', 'DBSIZE', 'INFO server', 'SCAN 0 COUNT 20', 'CLIENT LIST'];

export const RedisConsole: React.FC<RedisConsoleProps> = ({
  connectionId,
  database,
  dbIndex: propDbIndex,
  databases: propDatabases,
  onDbChange,
  tabKey,
  initialCommand,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [internalDbIndex, setInternalDbIndex] = useState<number>(() =>
    propDbIndex !== undefined ? propDbIndex : parseRedisDbIndex(database)
  );
  const [dbs, setDbs] = useState<RedisDatabaseInfo[]>(propDatabases ?? []);
  const [command, setCommand] = useState(initialCommand ?? '');
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const listEndRef = useRef<HTMLDivElement>(null);

  const activeDb = propDbIndex !== undefined ? propDbIndex : internalDbIndex;

  useNosqlConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'redis',
    database: `db${activeDb}`,
    getText: () => command,
    // 输入框只有一行、一次执行一条命令：不论追加还是替换都是换掉
    applyCommand: (cmd) => setCommand(cmd),
  });

  useEffect(() => {
    if (propDatabases) {
      setDbs(propDatabases);
      return;
    }
    let alive = true;
    api
      .redisListDatabases(connectionId)
      .then((list) => {
        if (alive) setDbs(list);
      })
      .catch(() => {
        // 退回默认 db0..db15
      });
    return () => {
      alive = false;
    };
  }, [connectionId, propDatabases]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries]);

  const runCommand = useCallback(
    async (rawCmd?: string) => {
      const cmd = (rawCmd ?? command).trim();
      if (!cmd || running) return;
      setRunning(true);
      const started = performance.now();
      try {
        const res = await api.redisExecuteCommand(connectionId, activeDb, cmd);
        setEntries((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            dbIndex: activeDb,
            command: cmd,
            output: res.error ? undefined : res.output,
            error: res.error || undefined,
            elapsedMs: res.execution_time_ms ?? Math.round(performance.now() - started),
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
        setCmdHistory((prev) => [cmd, ...prev.filter((item) => item !== cmd)].slice(0, 50));
        historyIdxRef.current = -1;
        if (!rawCmd) setCommand('');
      } catch (err: unknown) {
        setEntries((prev) => [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            dbIndex: activeDb,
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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runCommand();
      return;
    }
    if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
      e.preventDefault();
      const next = Math.min(historyIdxRef.current + 1, cmdHistory.length - 1);
      historyIdxRef.current = next;
      setCommand(cmdHistory[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = historyIdxRef.current - 1;
      historyIdxRef.current = next;
      setCommand(next >= 0 ? cmdHistory[next] : '');
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(t('common.copied'));
    } catch {
      message.error(t('common.copyFailed'));
    }
  };

  const dbOptions =
    dbs.length > 0
      ? dbs.map((d) => ({
          value: d.index,
          label: `${d.name}${d.keys > 0 ? ` (${d.keys})` : ''}`,
        }))
      : Array.from({ length: 16 }, (_, idx) => ({ value: idx, label: `db${idx}` }));

  return (
    <div
      data-testid="redis-console"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--background-card)',
        overflow: 'hidden',
      }}
    >
      {/* 顶部栏：DB 选择 + 快捷命令 + 清屏 */}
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
          <CodeOutlined style={{ color: '#DC382D' }} />
          <Select
            size="small"
            value={activeDb}
            onChange={(val) => {
              setInternalDbIndex(val);
              onDbChange?.(val);
            }}
            options={dbOptions}
            popupMatchSelectWidth={false}
            style={{ width: 132 }}
            aria-label={t('common.redis.selectDb')}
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

        <Tooltip title={t('common.redis.clearConsole')}>
          <Button
            size="small"
            type="text"
            icon={<ClearOutlined />}
            aria-label={t('common.redis.clearConsole')}
            onClick={() => setEntries([])}
            disabled={entries.length === 0}
          />
        </Tooltip>
      </div>

      {/* 输出区 */}
      <div
        style={{
          flex: 1,
          overflow: 'auto',
          padding: 12,
          fontFamily: 'var(--font-family-code)',
          fontSize: 12,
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
              fontFamily: 'var(--font-family)',
            }}
          >
            {t('common.redis.consoleEmptyHint')}
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface-elevated, var(--background-toolbar))',
                overflow: 'hidden',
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
                  <Tag color="red" style={{ margin: 0, fontSize: 11 }}>
                    db{entry.dbIndex}
                  </Tag>
                  <span
                    style={{
                      color: 'var(--text-primary)',
                      fontWeight: 600,
                      wordBreak: 'break-all',
                    }}
                  >
                    &gt; {entry.command}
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
                      onClick={() => void handleCopy(entry.error ?? entry.output ?? '')}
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
                  maxHeight: 360,
                  overflow: 'auto',
                }}
              >
                {entry.error ? `(error) ${entry.error}` : entry.output}
              </pre>
            </div>
          ))
        )}
        <div ref={listEndRef} />
      </div>

      {/* 底部命令输入 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderTop: '1px solid var(--border)',
          background: 'var(--background-toolbar)',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-family-code)',
            fontSize: 12,
            color: '#DC382D',
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          db{activeDb}&gt;
        </span>
        <Input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('common.redis.commandPlaceholder')}
          style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
          data-testid="redis-console-input"
        />
        <Button
          type="primary"
          size="small"
          icon={<PlayCircleOutlined />}
          loading={running}
          onClick={() => void runCommand()}
          data-testid="redis-console-run"
        >
          {t('common.redis.run')}
        </Button>
      </div>
    </div>
  );
};
