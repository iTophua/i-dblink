/**
 * NoSQL 工作台和 AI 助手之间的桥：
 * 1. 各类库的 profile（语法、代码块标记）
 * 2. REST 请求文本的编解码（方法行 / curl / 只有 JSON / 认不出）
 * 3. 控制台登记表与命令派发：一条命令只由一个控制台接住，结果能回报
 * 4. 文档样本归纳字段
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  claimNosqlInject,
  clearNosqlConsoles,
  formatRestRequest,
  getNosqlProfile,
  inferDocFields,
  injectCommandToConsole,
  joinCommand,
  listNosqlConsoles,
  NOSQL_INJECT_EVENT,
  parseRestRequest,
  readNosqlCommand,
  registerNosqlConsole,
  reportNosqlInjectResult,
} from '../../utils/nosqlConsole';
import { isNoSQLType } from '../../utils/dbTypes';

// 登记表是模块级的：每个用例后清掉，免得互相串
afterEach(() => {
  clearNosqlConsoles();
});

describe('getNosqlProfile', () => {
  it('七类 NoSQL 都有 profile，SQL 库没有', () => {
    for (const t of [
      'redis',
      'valkey',
      'mongodb',
      'elasticsearch',
      'influxdb',
      'memcached',
      'meilisearch',
      'couchdb',
    ]) {
      expect(getNosqlProfile(t)).not.toBeNull();
      expect(isNoSQLType(t)).toBe(true);
    }
    for (const t of ['mysql', 'postgresql', 'sqlite', 'clickhouse', undefined, null]) {
      expect(getNosqlProfile(t)).toBeNull();
    }
  });

  it('文本型 / REST 型控制台分开，代码块标记和语法说明齐备', () => {
    expect(getNosqlProfile('mongodb')?.shape).toBe('text');
    expect(getNosqlProfile('redis')?.shape).toBe('text');
    expect(getNosqlProfile('memcached')?.shape).toBe('text');
    expect(getNosqlProfile('influxdb')?.shape).toBe('text');
    expect(getNosqlProfile('elasticsearch')?.shape).toBe('rest');
    expect(getNosqlProfile('meilisearch')?.shape).toBe('rest');
    expect(getNosqlProfile('couchdb')?.shape).toBe('rest');

    const mongo = getNosqlProfile('mongodb')!;
    expect(mongo.fences[0]).toBe('javascript');
    expect(mongo.syntax.zh).toContain('db.<集合>');
    expect(mongo.syntax.en).toContain('db.<collection>');
    expect(getNosqlProfile('influxdb')?.fences[0]).toBe('flux');
    expect(getNosqlProfile('redis')?.fences).toContain('bash');
    expect(getNosqlProfile('elasticsearch')?.fences).toEqual(['http', 'rest', 'json']);
    // memcached 没有「库」的概念
    expect(getNosqlProfile('memcached')?.scopeLabel).toBeNull();
    expect(getNosqlProfile('elasticsearch')?.scopeLabel?.zh).toBe('索引');
  });
});

describe('parseRestRequest / formatRestRequest', () => {
  it('首行「方法 路径」+ 请求体；路径开头的 / 去掉', () => {
    expect(parseRestRequest('GET /_cat/indices?v')).toEqual({
      method: 'GET',
      path: '_cat/indices?v',
      body: '',
    });
    expect(parseRestRequest('post /my-index/_search\n{"query": {"match_all": {}}}')).toEqual({
      method: 'POST',
      path: 'my-index/_search',
      body: '{"query": {"match_all": {}}}',
    });
    // 只有方法没有路径：认不出
    expect(parseRestRequest('GET\n{}')).toBeNull();
  });

  it('curl 命令：取 -X 的方法、URL 的路径、-d 的数据', () => {
    expect(
      parseRestRequest(
        `curl -X POST "http://localhost:9200/orders/_search" -H 'Content-Type: application/json' -d '{"query": {"match": {"status": "paid"}}}'`
      )
    ).toEqual({
      method: 'POST',
      path: 'orders/_search',
      body: '{"query": {"match": {"status": "paid"}}}',
    });
    // 没写协议的 host:port、--data= 连写、多行 JSON
    expect(
      parseRestRequest(
        `curl localhost:9200/users/_doc/1?refresh=true --data='{\n  "name": "ada"\n}'`
      )
    ).toEqual({
      method: undefined,
      path: 'users/_doc/1?refresh=true',
      body: '{\n  "name": "ada"\n}',
    });
    // 单引号里的双引号、-sS 之类的开关
    expect(parseRestRequest(`curl -sS -XDELETE 'http://es:9200/old-index'`)).toEqual({
      method: 'DELETE',
      path: 'old-index',
      body: '',
    });
  });

  it('只有一段 JSON：只有请求体', () => {
    expect(parseRestRequest('{"q": "blade", "limit": 5}')).toEqual({
      body: '{"q": "blade", "limit": 5}',
    });
    expect(parseRestRequest('[1, 2]')).toEqual({ body: '[1, 2]' });
  });

  it('认不出的返回 null', () => {
    expect(parseRestRequest('')).toBeNull();
    expect(parseRestRequest('   \n  ')).toBeNull();
    expect(parseRestRequest('just some prose')).toBeNull();
    expect(parseRestRequest('42')).toBeNull();
    // 像方法行但后面还有别的词：不是请求
    expect(parseRestRequest('GET me a coffee')).toBeNull();
  });

  it('formatRestRequest 是 parseRestRequest 的逆操作', () => {
    const req = { method: 'POST', path: 'indexes/movies/search', body: '{"q": "x"}' };
    expect(parseRestRequest(formatRestRequest(req))).toEqual(req);
    expect(formatRestRequest({ method: 'GET', path: 'health', body: '  ' })).toBe('GET health');
  });
});

describe('joinCommand', () => {
  it('replace 换掉全部；append 接在后面，控制台本来就空就直接用新命令', () => {
    expect(joinCommand('GET a', 'GET b', 'replace')).toBe('GET b');
    expect(joinCommand('GET a\n', 'GET b', 'append')).toBe('GET a\nGET b');
    expect(joinCommand('   ', 'GET b', 'append')).toBe('GET b');
  });
});

describe('控制台登记表与命令派发', () => {
  const mount = (key: string, tabKey: string | undefined, connectionId: string, text = 'OLD') => {
    const applyCommand = vi.fn();
    const unregister = registerNosqlConsole(key, {
      tabKey,
      connectionId,
      dbType: 'redis',
      getText: () => text,
    });
    return { applyCommand, unregister };
  };

  /** 模拟 useNosqlConsoleBridge 里的监听器 */
  const listen = (
    tabKey: string | undefined,
    connectionId: string,
    applyCommand: (c: string, m: 'append' | 'replace' | 'replace-sql') => string | void
  ) => {
    const handler = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          tabKey?: string;
          connectionId?: string;
          command: string;
          mode: 'append' | 'replace' | 'replace-sql';
        }>
      ).detail;
      if (!detail?.command?.trim()) return;
      const mine = detail.tabKey
        ? detail.tabKey === tabKey
        : !!tabKey && detail.connectionId === connectionId;
      if (!mine || !claimNosqlInject()) return;
      const failure = applyCommand(detail.command, detail.mode);
      if (failure) reportNosqlInjectResult(false, failure);
    };
    window.addEventListener(NOSQL_INJECT_EVENT, handler);
    return () => window.removeEventListener(NOSQL_INJECT_EVENT, handler);
  };

  it('按 tabKey 只发给那一个控制台；同一连接的另一个标签页不接', () => {
    const a = listen('t1', 'c1', () => {});
    const b = listen('t2', 'c1', () => {});
    expect(injectCommandToConsole({ tabKey: 't1', command: 'GET a', mode: 'replace' })).toEqual({
      handled: true,
      applied: true,
      reason: '',
    });
    expect(injectCommandToConsole({ tabKey: 't2', command: 'GET b', mode: 'append' }).handled).toBe(
      true
    );
    // 没有这个标签页
    expect(
      injectCommandToConsole({ tabKey: 't9', command: 'GET c', mode: 'replace' }).handled
    ).toBe(false);
    a();
    b();
  });

  it('没指定 tabKey 时按连接找，且只由一个控制台接住', () => {
    const a = listen('t1', 'c1', () => {});
    const b = listen('t2', 'c1', () => {});
    // 没挂在标签页上的（对象页里的工作台）不接按连接发来的命令
    const c = listen(undefined, 'c1', () => {});
    expect(
      injectCommandToConsole({ connectionId: 'c1', command: 'GET a', mode: 'replace' }).handled
    ).toBe(true);
    expect(
      injectCommandToConsole({ connectionId: 'c-other', command: 'GET a', mode: 'replace' }).handled
    ).toBe(false);
    a();
    b();
    c();
  });

  it('控制台认不出写法：handled 但 applied=false，带回原因', () => {
    const off = listen('t1', 'c1', () => 'unrecognized');
    expect(injectCommandToConsole({ tabKey: 't1', command: 'gibberish', mode: 'replace' })).toEqual(
      {
        handled: true,
        applied: false,
        reason: 'unrecognized',
      }
    );
    off();
    // 空命令不算
    const off2 = listen('t2', 'c1', () => {});
    expect(injectCommandToConsole({ tabKey: 't2', command: '  ', mode: 'replace' }).handled).toBe(
      false
    );
    off2();
  });

  it('登记、注销与读取当前命令', () => {
    const { unregister } = mount('t1', 't1', 'c1', '  GET a  ');
    expect(listNosqlConsoles()).toHaveLength(1);
    expect(readNosqlCommand('t1')).toEqual({ sql: 'GET a', selection: '' });
    expect(readNosqlCommand('t2')).toBeNull();
    unregister();
    expect(listNosqlConsoles()).toHaveLength(0);
    expect(readNosqlCommand('t1')).toBeNull();

    // 空内容当作没有命令
    const empty = mount('t3', 't3', 'c1', '   ');
    expect(readNosqlCommand('t3')).toBeNull();
    empty.unregister();
  });
});

describe('inferDocFields', () => {
  it('从文档样本归纳字段：点路径 + 类型，类型不一致时列出前两种', () => {
    const fields = inferDocFields([
      {
        _id: { $oid: '6500' },
        name: 'ada',
        age: 36,
        tags: ['math', 'x'],
        address: { city: 'London', geo: { lat: 51.5 } },
      },
      { name: 'grace', age: '45', address: { city: 'NYC' } },
      { score: 9.5, active: true, nothing: null },
    ]);
    expect(fields).toEqual([
      '_id: objectId',
      'name: string',
      'age: int | string',
      'tags: array<string>',
      'address: object',
      'address.city: string',
      'address.geo: object',
      'score: float',
      'active: bool',
      'nothing: null',
    ]);
  });

  it('嵌套到 maxDepth 层，字段数有上限，空输入返回空', () => {
    expect(inferDocFields([{ a: { b: { c: { d: 1 } } } }], 1)).toEqual(['a: object']);
    expect(inferDocFields([{ a: { b: 1 } }], 1)).toEqual(['a: object']);
    expect(inferDocFields([{ a: { b: 1 } }], 2)).toEqual(['a: object', 'a.b: int']);
    const wide = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`c${i}`, i]));
    expect(inferDocFields([wide], 2, 60)).toHaveLength(60);
    expect(inferDocFields([])).toEqual([]);
  });
});
