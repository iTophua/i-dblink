import React, { useState, useRef, useEffect } from 'react';
import { Button, Input, Space, Tag, Tooltip } from 'antd';
import { ClearOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useNosqlConsoleBridge } from '../../hooks/useNosqlConsoleBridge';
import { getErrorMessage } from '../../utils/getErrorMessage';

interface ConsoleEntry {
  id: string;
  command: string;
  output: string;
  error?: string;
  elapsedMs: number;
}

export interface MemcachedConsoleProps {
  connectionId: string;
  /** 查询页的 tab key：接上 AI 助手（引用当前命令、把生成的命令写回来） */
  tabKey?: string;
  /** 打开查询页时预填的命令（AI 助手新建查询页时带过来） */
  initialCommand?: string;
}

const QUICK_COMMANDS = [
  'version',
  'stats',
  'stats slabs',
  'stats items',
  'lru_crawler metadump all',
];

export const MemcachedConsole: React.FC<MemcachedConsoleProps> = ({
  connectionId,
  tabKey,
  initialCommand,
}) => {
  const { t } = useTranslation();
  const [command, setCommand] = useState(initialCommand ?? '');

  useNosqlConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'memcached',
    getText: () => command,
    // 输入框只有一行、一次执行一条命令：不论追加还是替换都是换掉
    applyCommand: (cmd) => setCommand(cmd),
  });
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries]);

  const runCommand = async (raw?: string) => {
    const cmd = (raw ?? command).trim();
    if (!cmd || running) return;
    setRunning(true);
    try {
      const res = await api.memcachedExecuteCommand(connectionId, cmd);
      setEntries((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          command: cmd,
          output: res.output || '',
          error: res.error,
          elapsedMs: res.execution_time_ms,
        },
      ]);
      setHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 50));
      setHistIdx(-1);
      if (raw === undefined) setCommand('');
    } catch (err: unknown) {
      setEntries((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          command: cmd,
          output: '',
          error: getErrorMessage(err),
          elapsedMs: 0,
        },
      ]);
    } finally {
      setRunning(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runCommand();
    } else if (e.key === 'ArrowUp' && history.length > 0) {
      e.preventDefault();
      const next = Math.min(histIdx + 1, history.length - 1);
      setHistIdx(next);
      setCommand(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setCommand('');
      } else {
        const next = histIdx - 1;
        setHistIdx(next);
        setCommand(history[next]);
      }
    }
  };

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--background-card)',
        minHeight: 0,
      }}
    >
      <div
        style={{
          padding: '8px 12px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <Space size={4} wrap>
          {QUICK_COMMANDS.map((q) => (
            <Tag
              key={q}
              style={{
                cursor: 'pointer',
                margin: 0,
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
              }}
              onClick={() => void runCommand(q)}
            >
              {q}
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
            {t('common.memcached.consoleHint')}
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
                  &gt; {entry.command}
                </span>
                <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                  {entry.elapsedMs}ms
                </span>
              </div>
              {entry.error ? (
                <pre
                  style={{
                    margin: '4px 0 0',
                    whiteSpace: 'pre-wrap',
                    color: 'var(--color-error)',
                    background: 'transparent',
                    padding: 0,
                  }}
                >
                  {entry.error}
                </pre>
              ) : (
                <pre
                  style={{
                    margin: '4px 0 0',
                    whiteSpace: 'pre-wrap',
                    color: 'var(--text-primary)',
                    background: 'transparent',
                    padding: 0,
                  }}
                >
                  {entry.output}
                </pre>
              )}
            </div>
          ))
        )}
      </div>

      <div
        style={{
          padding: '8px 12px',
          borderTop: '1px solid var(--border)',
          display: 'flex',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <Input
          size="small"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('common.memcached.commandPlaceholder')}
          style={{ fontFamily: 'var(--font-family-code)' }}
          data-testid="memcached-console-input"
        />
        <Button
          size="small"
          type="primary"
          icon={<PlayCircleOutlined />}
          loading={running}
          onClick={() => void runCommand()}
          data-testid="memcached-console-run"
        >
          {t('common.execute')}
        </Button>
      </div>
    </div>
  );
};
