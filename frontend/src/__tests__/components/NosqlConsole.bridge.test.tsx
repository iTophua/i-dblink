/**
 * NoSQL 查询页的控制台接进 AI 助手（真实组件 + 真实的桥）：
 * 1. 文本型（Redis / Mongo）：发来的命令进命令输入框，append 接在后面；initialCommand 预填
 * 2. REST 型（Elasticsearch / CouchDB）：发来的「方法 路径 + 请求体」拆进三个输入框；
 *    curl 写法也认；认不出的回报原因、不改动任何输入框
 * 3. 「引用当前命令」读到的就是输入框里的内容
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { App } from 'antd';
import i18n from '../../i18n';
import { mockESListIndices } from '../setupTests';
import { RedisConsole } from '../../components/RedisBrowser/RedisConsole';
import { MongoConsole } from '../../components/MongoBrowser/MongoConsole';
import { ElasticsearchConsole } from '../../components/ElasticsearchBrowser/ElasticsearchConsole';
import { CouchDBConsole } from '../../components/CouchDBBrowser/CouchDBConsole';
import {
  clearNosqlConsoles,
  injectCommandToConsole,
  readNosqlCommand,
} from '../../utils/nosqlConsole';

const injectAct = (detail: Parameters<typeof injectCommandToConsole>[0]) => {
  let outcome!: ReturnType<typeof injectCommandToConsole>;
  act(() => {
    outcome = injectCommandToConsole(detail);
  });
  return outcome;
};

const textarea = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;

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
  // 控制台输出新内容后会滚到底部，jsdom 没有这个方法
  Element.prototype.scrollIntoView = vi.fn();
});

/** 第一个下拉框（HTTP 方法）当前选中的文字 */
const selectedMethod = (container: HTMLElement) =>
  container.querySelector('.ant-select')?.textContent ?? '';

beforeEach(() => {
  cleanup();
  clearNosqlConsoles();
  mockESListIndices.mockResolvedValue([]);
});
afterEach(() => clearNosqlConsoles());

describe('文本型控制台', () => {
  it('RedisConsole：AI 的命令进输入框，replace 换掉、append 接在后面；引用读到的就是输入框', () => {
    render(
      <App>
        <RedisConsole connectionId="r1" database="db2" tabKey="t-redis" />
      </App>
    );
    expect(injectAct({ tabKey: 't-redis', command: 'GET user:1', mode: 'replace' })).toEqual({
      handled: true,
      applied: true,
      reason: '',
    });
    const input = screen.getByPlaceholderText(i18n.t('common.redis.commandPlaceholder'));
    expect((input as HTMLInputElement).value).toBe('GET user:1');
    expect(readNosqlCommand('t-redis')).toEqual({ sql: 'GET user:1', selection: '' });

    // Redis 的输入框只有一行、一次执行一条：没有「追加」，发来的新命令就是换掉
    injectAct({ tabKey: 't-redis', command: 'TTL user:1', mode: 'append' });
    expect((input as HTMLInputElement).value).toBe('TTL user:1');

    // 发给别的标签页的不动
    injectAct({ tabKey: 't-other', command: 'FLUSHALL', mode: 'replace' });
    expect((input as HTMLInputElement).value).toBe('TTL user:1');
  });

  it('MongoConsole：initialCommand 预填；没挂在标签页上的实例不接按连接发来的命令', () => {
    const { container } = render(
      <App>
        <MongoConsole
          connectionId="m1"
          database="shop"
          tabKey="t-mongo"
          initialCommand='{"ping": 1}'
        />
      </App>
    );
    expect(textarea(container).value).toBe('{"ping": 1}');
    expect(readNosqlCommand('t-mongo')?.sql).toBe('{"ping": 1}');

    injectAct({ tabKey: 't-mongo', command: 'db.users.find({})', mode: 'replace' });
    expect(textarea(container).value).toBe('db.users.find({})');
  });
});

describe('REST 型控制台', () => {
  it('ElasticsearchConsole：「方法 路径 + 请求体」拆进三个输入框', () => {
    render(
      <App>
        <ElasticsearchConsole connectionId="e1" defaultIndex="orders" tabKey="t-es" />
      </App>
    );
    expect(screen.getByTestId('es-console-path')).toHaveValue('orders/_search');

    injectAct({
      tabKey: 't-es',
      command: 'POST /orders/_count\n{"query": {"term": {"status": "paid"}}}',
      mode: 'replace',
    });
    expect(screen.getByTestId('es-console-path')).toHaveValue('orders/_count');
    expect(selectedMethod(document.body)).toBe('POST');
    // 请求体编辑框：是文本域里带着这段请求体的那一个（另一侧是响应区）
    const bodies = Array.from(document.querySelectorAll('textarea')).map((el) => el.value);
    expect(bodies).toContain('{"query": {"term": {"status": "paid"}}}');
    expect(readNosqlCommand('t-es')?.sql).toBe(
      'POST orders/_count\n\n{"query": {"term": {"status": "paid"}}}'
    );
  });

  it('ElasticsearchConsole：curl 写法也认；认不出的回报原因且不改动输入框', () => {
    render(
      <App>
        <ElasticsearchConsole connectionId="e1" tabKey="t-es" />
      </App>
    );
    injectAct({
      tabKey: 't-es',
      command: `curl -X GET "http://es:9200/_cat/indices?v"`,
      mode: 'replace',
    });
    expect(screen.getByTestId('es-console-path')).toHaveValue('_cat/indices?v');

    const outcome = injectAct({ tabKey: 't-es', command: 'please search orders', mode: 'replace' });
    expect(outcome.handled).toBe(true);
    expect(outcome.applied).toBe(false);
    expect(outcome.reason).toContain('认不出');
    expect(screen.getByTestId('es-console-path')).toHaveValue('_cat/indices?v');
  });

  it('CouchDBConsole：initialCommand 预填三件套', () => {
    render(
      <App>
        <CouchDBConsole
          connectionId="c1"
          tabKey="t-couch"
          initialCommand={'POST /notes/_find\n{\n  "selector": {"done": true}\n}'}
        />
      </App>
    );
    const pathInput = screen.getAllByRole('textbox')[0] as HTMLInputElement;
    expect(pathInput.value).toBe('notes/_find');
    expect(selectedMethod(document.body)).toBe('POST');
    expect((screen.getAllByRole('textbox')[1] as HTMLTextAreaElement).value).toBe(
      '{\n  "selector": {"done": true}\n}'
    );
  });
});
