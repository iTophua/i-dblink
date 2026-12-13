/**
 * AI 助手在 NoSQL 工作台下：
 * 1. 上下文是 Redis / MongoDB 这类连接时，用该库的语法出题、带该库的环境线索，不读表结构
 * 2. 快捷动作换成命令版（没有「转换方言」），引用按钮的文案跟着换
 * 3. 回复里的命令代码块可以写入：代码块标记按库类型认；只能放一条命令的控制台（Redis）只有「替换」
 * 4. 引用当前命令：随消息发送时用该库的代码块标记和小标题
 * 5. 上下文条不读列信息
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { App } from 'antd';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return {
    ...actual,
    useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }),
  };
});

vi.mock('../../services/aiService', () => ({
  streamChat: vi.fn(),
}));

import { streamChat } from '../../services/aiService';
import {
  mockAIChatCreateSession,
  mockAIChatListSessions,
  mockAIChatSaveMessages,
  mockGetAllColumns,
  mockMongoFindDocuments,
  mockRedisScanKeys,
} from '../setupTests';
import { AIChatPanel } from '../../components/AIChatPanel';
import { useAIStore } from '../../stores/aiStore';
import { useAIChatStore } from '../../stores/aiChatStore';
import type { Connection } from '../../stores/appStore';

const mockStreamChat = vi.mocked(streamChat);

const connections = [
  { id: 'r1', name: '缓存', db_type: 'redis' },
  { id: 'm1', name: '文档库', db_type: 'mongodb' },
  { id: 's1', name: '订单库', db_type: 'mysql' },
] as unknown as Connection[];

function renderPanel(props: Partial<React.ComponentProps<typeof AIChatPanel>> = {}) {
  const onApplySQL = vi.fn();
  render(
    <App>
      <AIChatPanel
        connections={connections}
        selectedConnectionId={null}
        connectionDatabases={{ r1: [{ database: 'db0', loaded: true }] }}
        onApplySQL={onApplySQL}
        onOpenSettings={vi.fn()}
        {...props}
      />
    </App>
  );
  return { onApplySQL };
}

const typeAndSend = async (text: string) => {
  const input = await screen.findByTestId('ai-composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByTestId('ai-send'));
};

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** 让流式回复一次性给出完整内容 */
const replyWith = (content: string) => {
  mockStreamChat.mockImplementation(async (_messages, onChunk) => {
    onChunk?.(content);
    return content;
  });
};

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

beforeEach(() => {
  useAIChatStore.setState({
    panelVisible: true,
    messages: [],
    streaming: false,
    connectionId: 'r1',
    selectedDatabases: ['db0'],
    selectedTables: {},
    sessionId: null,
    sessions: [],
    conversationSeq: 0,
  });
  useAIStore.setState({ enabled: true, ready: true, checkStatus: vi.fn(async () => undefined) });
  mockStreamChat.mockReset();
  mockGetAllColumns.mockReset();
  mockAIChatListSessions.mockReset().mockResolvedValue([]);
  mockAIChatCreateSession.mockReset().mockResolvedValue(undefined);
  mockAIChatSaveMessages.mockReset().mockResolvedValue(undefined);
  mockRedisScanKeys.mockReset().mockResolvedValue({
    keys: [{ key: 'user:1', type: 'string', ttl: -1 }],
    cursor: 0,
    has_more: false,
    db_size: 12,
  });
  replyWith('');
});

describe('AIChatPanel 的 NoSQL 工作台模式', () => {
  it('上下文是 Redis：system prompt 用 Redis 语法和环境，不读表结构', async () => {
    renderPanel();
    await typeAndSend('怎么查所有的键');
    await flush();

    expect(mockStreamChat).toHaveBeenCalledTimes(1);
    const messages = mockStreamChat.mock.calls[0][0];
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('你是 Redis 专家助手');
    expect(messages[0].content).toContain('```bash');
    expect(messages[0].content).toContain('db0: about 12 keys');
    expect(messages[0].content).not.toContain('表结构');
    expect(mockGetAllColumns).not.toHaveBeenCalled();
    expect(mockRedisScanKeys).toHaveBeenCalledWith({
      connection_id: 'r1',
      db: 0,
      pattern: '*',
      cursor: 0,
      count: 200,
    });
  });

  it('快捷动作是命令版：没有「转换方言」；引用按钮的文案跟着换', async () => {
    renderPanel({ getActiveSql: () => ({ sql: 'GET a', selection: '' }) });
    await screen.findByTestId('ai-context-pill');
    // 引导语不再说「表结构 / SQL」
    expect(screen.getByTestId('ai-chat-empty')).toHaveTextContent('common.aiChat.nosqlEmptyHint');
    expect(screen.getByTestId('ai-chat-empty')).not.toHaveTextContent('common.aiChat.emptyHint');
    expect(screen.getByTestId('ai-quick-generate')).toHaveTextContent(
      'common.aiChat.qaNosqlGenerateTitle'
    );
    expect(screen.queryByTestId('ai-quick-convert')).toBeNull();
    expect(screen.getByTestId('ai-attach-sql')).toHaveAttribute(
      'aria-label',
      'common.aiChat.attachCommand'
    );

    // 「生成命令」把提示词填进输入框
    // testid 在外层的格子上，点击处理在内层按钮上
    fireEvent.click(screen.getByTestId('ai-quick-generate').querySelector('button')!);
    expect((screen.getByTestId('ai-composer-input') as HTMLTextAreaElement).value).toBe(
      '帮我写一条 Redis 命令：'
    );
  });

  it('引用当前命令：随消息发送时用该库的小标题和代码块标记', async () => {
    renderPanel({ getActiveSql: () => ({ sql: 'GET user:1', selection: '' }) });
    fireEvent.click(await screen.findByTestId('ai-attach-sql'));
    expect(screen.getByTestId('ai-composer-attach')).toHaveTextContent(
      'common.aiChat.attachedCommand'
    );
    await typeAndSend('这条命令是干什么的');
    await flush();
    const user = mockStreamChat.mock.calls[0][0].at(-1)!;
    expect(user.role).toBe('user');
    expect(user.content).toBe(
      '这条命令是干什么的\n\n当前控制台中的命令：\n```bash\nGET user:1\n```'
    );
  });

  it('回复里的命令代码块可以写入：按库类型认代码块标记，点「替换」回调 onApplySQL', async () => {
    const { onApplySQL } = renderPanel();
    replyWith('用这个：\n\n```bash\nSCAN 0 MATCH user:* COUNT 100\n```\n\n```json\n{"a": 1}\n```');
    await typeAndSend('列出用户键');
    await flush();
    await flush();

    const blocks = screen.getAllByTestId('ai-code-block');
    expect(blocks).toHaveLength(2);
    // Redis 的输入框只有一行：代码块上只有「替换」，没有「插入」
    const actions = blocks[0].querySelectorAll('.ai-code-block-action');
    expect(actions).toHaveLength(2); // 替换 + 复制
    expect(blocks[0]).toHaveTextContent('common.aiChat.replace');
    expect(blocks[0]).not.toHaveTextContent('common.aiChat.insert');
    // json 代码块不是 Redis 命令：只有复制
    expect(blocks[1].querySelectorAll('.ai-code-block-action')).toHaveLength(1);

    fireEvent.click(screen.getByText('common.aiChat.replace'));
    expect(onApplySQL).toHaveBeenCalledWith('SCAN 0 MATCH user:* COUNT 100', 'replace');
  });

  it('MongoDB：javascript 代码块可以写入，「插入 / 替换」都有', async () => {
    useAIChatStore.setState({ connectionId: 'm1', selectedDatabases: ['shop'] });
    mockMongoFindDocuments.mockReset().mockResolvedValue({
      documents: [],
      columns: [],
      total: 0,
      execution_time_ms: 1,
    });
    const { onApplySQL } = renderPanel();
    replyWith('```javascript\ndb.users.find({age: {$gt: 18}})\n```');
    await typeAndSend('查成年人');
    await flush();
    await flush();

    expect(mockStreamChat.mock.calls[0][0][0].content).toContain('```javascript');
    const block = screen.getByTestId('ai-code-block');
    expect(block).toHaveTextContent('common.aiChat.insert');
    expect(block).toHaveTextContent('common.aiChat.replace');
    fireEvent.click(screen.getByText('common.aiChat.insert'));
    expect(onApplySQL).toHaveBeenCalledWith('db.users.find({age: {$gt: 18}})', 'append');
  });

  it('上下文条：NoSQL 只到库这一层，不去读列信息；提示语换成 NoSQL 的', async () => {
    renderPanel();
    fireEvent.click(await screen.findByTestId('ai-context-pill'));
    expect(await screen.findByTestId('ai-context-picker')).toHaveTextContent(
      'common.aiChat.nosqlContextHint'
    );
    expect(screen.getByTestId('ai-context-summary')).toHaveTextContent(
      'common.aiChat.nosqlContextSummary'
    );
    // 库那一行不能展开（没有表这一层）
    expect(document.querySelector('.ai-ctx-db-name.is-plain')).toHaveTextContent('db0');
    await waitFor(() => expect(mockGetAllColumns).not.toHaveBeenCalled());
  });

  it('切回 SQL 连接：还是原来的 SQL 模式', async () => {
    renderPanel();
    await screen.findByTestId('ai-context-pill');
    act(() => {
      useAIChatStore.setState({ connectionId: 's1', selectedDatabases: ['shop'] });
    });
    expect(await screen.findByTestId('ai-quick-convert')).toBeInTheDocument();
    expect(screen.getByTestId('ai-attach-sql')).toHaveAttribute(
      'aria-label',
      'common.aiChat.attachSql'
    );
  });
});
