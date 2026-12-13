/**
 * AI 助手的 SQL 工具函数在 NoSQL 工作台下的用法：
 * 1. 引用的内容随消息发送时用指定的代码块标记（不是写死的 sql）
 * 2. 快捷动作有 NoSQL 版本：没有「转换方言」，措辞从 SQL 换成命令
 * 3. 写命令时该落到哪个查询页
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { composeUserContent, toRequestHistory } from '../../utils/aiChat';
import { buildQuickActions } from '../../components/AIChatPanel/quickActions';
import { planNosqlApply } from '../../utils/nosqlConsole';
import type { ChatMessage } from '../../stores/aiChatStore';

const t = ((key: string) => key) as TFunction;

describe('composeUserContent / toRequestHistory', () => {
  it('默认用 sql 代码块；NoSQL 工作台用该库的代码块标记', () => {
    expect(composeUserContent('解释', 'SELECT 1', '当前编辑器中的 SQL：')).toBe(
      '解释\n\n当前编辑器中的 SQL：\n```sql\nSELECT 1\n```'
    );
    expect(composeUserContent('解释', 'GET a', '当前控制台中的命令：', 'bash')).toBe(
      '解释\n\n当前控制台中的命令：\n```bash\nGET a\n```'
    );
    expect(composeUserContent('解释', '  ', 'x')).toBe('解释');
  });

  it('历史消息也按同一个标记拼', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: '查一下',
        attachedSql: 'GET a',
      },
      { id: 'a1', role: 'assistant', content: '好的', status: 'done' },
    ];
    expect(toRequestHistory(messages, '命令：', 'bash').map((m) => m.content)).toEqual([
      '查一下\n\n命令：\n```bash\nGET a\n```',
      '好的',
    ]);
  });
});

describe('buildQuickActions 的 NoSQL 版本', () => {
  it('不传产品名是 SQL 版本（含转换方言）；传了就是命令版本', () => {
    const sql = buildQuickActions(t, 'zh-CN');
    expect(sql.map((a) => a.key)).toEqual(['generate', 'explain', 'optimize', 'convert']);

    const redis = buildQuickActions(t, 'zh-CN', 'Redis');
    expect(redis.map((a) => a.key)).toEqual(['generate', 'explain', 'optimize']);
    expect(redis[0].title).toBe('common.aiChat.qaNosqlGenerateTitle');
    expect(redis[0].prompt).toBe('帮我写一条 Redis 命令：');
    expect(redis[1].requiresSql).toBe(true);
    expect(redis[1].autoSend).toBe(true);
    expect(redis[2].prompt).toContain('语义等价的优化写法');

    const en = buildQuickActions(t, 'en-US', 'MongoDB');
    expect(en[0].prompt).toBe('Write a MongoDB command that ');
    expect(en[1].prompt).toContain('correctness or performance risks');

    // 空串 / null 当作没传
    expect(buildQuickActions(t, 'zh-CN', null).map((a) => a.key)).toContain('convert');
  });
});

describe('planNosqlApply', () => {
  const tabs = [
    { key: 'q1', connectionId: 'm1' },
    { key: 'q2', connectionId: 'm1' },
    { key: 'q3', connectionId: 'r1' },
  ];

  it('当前活动页就是该连接的查询页：直接写', () => {
    expect(
      planNosqlApply({
        aiConnectionId: 'm1',
        activeTab: { type: 'sql', key: 'q2', connectionId: 'm1' },
        openTabs: tabs,
      })
    ).toEqual({ kind: 'active', tabKey: 'q2' });
  });

  it('活动页是别的（对象页 / 别的连接的查询页）：找该连接最早打开的查询页', () => {
    expect(
      planNosqlApply({ aiConnectionId: 'm1', activeTab: { type: 'objects' }, openTabs: tabs })
    ).toEqual({
      kind: 'existing',
      tabKey: 'q1',
    });
    expect(
      planNosqlApply({
        aiConnectionId: 'r1',
        activeTab: { type: 'sql', key: 'q2', connectionId: 'm1' },
        openTabs: tabs,
      })
    ).toEqual({ kind: 'existing', tabKey: 'q3' });
    expect(planNosqlApply({ aiConnectionId: 'r1', activeTab: undefined, openTabs: tabs })).toEqual({
      kind: 'existing',
      tabKey: 'q3',
    });
  });

  it('该连接还没有查询页：新建', () => {
    expect(
      planNosqlApply({ aiConnectionId: 'es1', activeTab: { type: 'objects' }, openTabs: tabs })
    ).toEqual({ kind: 'new' });
    expect(planNosqlApply({ aiConnectionId: 'es1', openTabs: [] })).toEqual({ kind: 'new' });
  });
});
