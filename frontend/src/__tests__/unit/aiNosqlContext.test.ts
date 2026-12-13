/**
 * AI 助手在 NoSQL 工作台下的上下文：
 * 1. 各类库分别整理出「有哪些库 / 索引、里面有哪些集合和字段」
 * 2. 勾选了库就细看那几个，没勾选各类型自己挑；任何一步失败都只是少一段线索
 * 3. system prompt 按这类库的语法出题，不要 SQL
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api } from '../../api';
import {
  buildNosqlContext,
  buildNosqlSystemPrompt,
  commandLabelFor,
} from '../../utils/aiNosqlContext';
import { getNosqlProfile } from '../../utils/nosqlConsole';

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('buildNosqlContext', () => {
  it('Redis：键数量、键名前缀及类型、样本键', async () => {
    vi.spyOn(api, 'redisScanKeys').mockResolvedValue({
      keys: [
        { key: 'user:1', type: 'string', ttl: -1 },
        { key: 'user:2', type: 'hash', ttl: -1 },
        { key: 'user:3', type: 'string', ttl: -1 },
        { key: 'session:abc', type: 'string', ttl: 600 },
      ],
      cursor: 0,
      has_more: false,
      db_size: 1200,
    });
    const ctx = await buildNosqlContext({ connectionId: 'r1', dbType: 'redis', scopes: ['db0'] });
    expect(api.redisScanKeys).toHaveBeenCalledWith({
      connection_id: 'r1',
      db: 0,
      pattern: '*',
      cursor: 0,
      count: 200,
    });
    expect(ctx.text).toBe(
      [
        'db0: about 1200 keys (4 sampled)',
        '  user:* (3 sampled, type: string/hash)',
        '  session:abc (1 sampled, type: string)',
        '  sample keys: user:1, user:2, user:3, session:abc',
      ].join('\n')
    );
    expect(ctx.chars).toBe(ctx.text.length);
  });

  it('Redis：没勾选库时看 db0；扫描出错只留一句说明', async () => {
    const scan = vi.spyOn(api, 'redisScanKeys');
    scan.mockResolvedValueOnce({
      keys: [],
      cursor: 0,
      has_more: false,
      db_size: 0,
      error: 'NOAUTH',
    });
    const ctx = await buildNosqlContext({ connectionId: 'r1', dbType: 'valkey', scopes: [] });
    expect(scan.mock.calls[0][0].db).toBe(0);
    expect(ctx.text).toBe('db0: scan failed (NOAUTH)');

    scan.mockRejectedValueOnce(new Error('connection refused'));
    const failed = await buildNosqlContext({
      connectionId: 'r1',
      dbType: 'redis',
      scopes: ['db3'],
    });
    expect(failed.text).toBe('db3: scan failed (connection refused)');
  });

  it('MongoDB：勾选的库列出集合，前三个集合带样本字段', async () => {
    vi.spyOn(api, 'getTablesCategorized').mockResolvedValue({
      tables: [
        { table_name: 'users' },
        { table_name: 'orders' },
        { table_name: 'logs' },
        { table_name: 'zzz' },
      ],
      views: [],
    } as never);
    const find = vi.spyOn(api, 'mongoFindDocuments').mockImplementation(async (req) =>
      req.collection === 'logs'
        ? { documents: [], columns: [], total: 0, execution_time_ms: 1, error: 'boom' }
        : {
            documents: [{ id_json: '{}', json: '{}', doc: { name: 'ada', age: 36 } }],
            columns: ['name', 'age'],
            total: 1,
            execution_time_ms: 1,
          }
    );
    const ctx = await buildNosqlContext({
      connectionId: 'm1',
      dbType: 'mongodb',
      scopes: ['shop'],
    });
    expect(api.getTablesCategorized).toHaveBeenCalledWith('m1', 'shop');
    expect(find).toHaveBeenCalledTimes(3);
    expect(ctx.text).toBe(
      [
        'database shop: collections users, orders, logs, zzz',
        '  users: name: string, age: int',
        '  orders: name: string, age: int',
      ].join('\n')
    );
  });

  it('MongoDB：没勾选库时取前三个库（跳过系统库），取不到库列表就什么都不给', async () => {
    vi.spyOn(api, 'getDatabases').mockResolvedValue(['admin', 'local', 'shop', 'blog']);
    vi.spyOn(api, 'getTablesCategorized').mockResolvedValue({ tables: [], views: [] } as never);
    const ctx = await buildNosqlContext({ connectionId: 'm1', dbType: 'mongodb', scopes: [] });
    expect(ctx.text).toBe(
      ['database shop: collections (none)', 'database blog: collections (none)'].join('\n')
    );

    vi.spyOn(api, 'getDatabases').mockRejectedValue(new Error('nope'));
    const none = await buildNosqlContext({ connectionId: 'm1', dbType: 'mongodb', scopes: [] });
    expect(none).toEqual({ text: '', chars: 0 });
  });

  it('Elasticsearch：索引清单 + 所选索引的字段映射；系统索引和点开头的不要', async () => {
    vi.spyOn(api, 'esListIndices').mockResolvedValue([
      {
        index: '.kibana',
        health: 'green',
        status: 'open',
        docs_count: 9,
        store_size: '1kb',
        pri_shards: 1,
        rep_shards: 0,
        is_system: false,
      },
      {
        index: 'orders',
        health: 'green',
        status: 'open',
        docs_count: 42,
        store_size: '1mb',
        pri_shards: 1,
        rep_shards: 0,
        is_system: false,
      },
    ]);
    vi.spyOn(api, 'esGetMapping').mockResolvedValue({
      index: 'orders',
      mapping_json: '{}',
      settings_json: '{}',
      fields: [
        { name: 'status', type: 'keyword' },
        { name: 'amount', type: 'double' },
      ],
    });
    const ctx = await buildNosqlContext({
      connectionId: 'e1',
      dbType: 'elasticsearch',
      scopes: ['orders'],
    });
    expect(ctx.text).toBe(
      ['indices (1): orders', 'index orders (42 docs): status: keyword, amount: double'].join('\n')
    );
  });

  it('Meilisearch / InfluxDB / CouchDB：清单 + 所选项的设置 / measurement / 字段', async () => {
    vi.spyOn(api, 'meiliListIndices').mockResolvedValue([
      { uid: 'movies', primary_key: 'id', number_of_documents: 7, is_indexing: false },
    ]);
    vi.spyOn(api, 'meiliGetSettings').mockResolvedValue(
      JSON.stringify({
        searchableAttributes: ['title', 'overview'],
        filterableAttributes: ['genre'],
        sortableAttributes: [],
      })
    );
    expect(
      (await buildNosqlContext({ connectionId: 's1', dbType: 'meilisearch', scopes: ['movies'] }))
        .text
    ).toBe(
      [
        'indices (1): movies',
        'index movies (7 docs, primary key: id): searchableAttributes: title, overview; filterableAttributes: genre',
      ].join('\n')
    );

    vi.spyOn(api, 'influxListBuckets').mockResolvedValue([
      { id: 'b1', name: 'metrics', retention_seconds: 86400 },
    ]);
    vi.spyOn(api, 'influxListMeasurements').mockResolvedValue(['cpu', 'mem']);
    expect(
      (await buildNosqlContext({ connectionId: 'i1', dbType: 'influxdb', scopes: [] })).text
    ).toBe(
      ['buckets (1): metrics (retention 1d)', 'bucket metrics: measurements cpu, mem'].join('\n')
    );

    vi.spyOn(api, 'couchDBListDatabases').mockResolvedValue([
      { name: '_users', doc_count: 3, doc_del_count: 0, disk_size: 1, is_system: true },
      { name: 'notes', doc_count: 12, doc_del_count: 0, disk_size: 1, is_system: false },
    ]);
    vi.spyOn(api, 'couchDBListDocs').mockResolvedValue({
      documents: [{ id: 'a', doc: { title: 'x', done: true }, doc_json: '{}' }],
      columns: ['title', 'done'],
      total: 12,
      execution_time_ms: 1,
    });
    expect(
      (await buildNosqlContext({ connectionId: 'c1', dbType: 'couchdb', scopes: ['notes'] })).text
    ).toBe(
      ['databases (1): notes (12 docs)', 'database notes: fields title: string, done: bool'].join(
        '\n'
      )
    );
  });

  it('Memcached：条目总数和键样本', async () => {
    vi.spyOn(api, 'memcachedListKeys').mockResolvedValue({
      keys: [{ key: 'a', size: 1, exp: 0, slab_id: 1 }],
      total_items: 99,
    });
    expect(
      (await buildNosqlContext({ connectionId: 'c1', dbType: 'memcached', scopes: [] })).text
    ).toBe('about 99 items; sample keys (1): a');
  });

  it('列表类接口直接失败：上下文为空，不抛异常', async () => {
    vi.spyOn(api, 'esListIndices').mockRejectedValue(new Error('down'));
    await expect(
      buildNosqlContext({ connectionId: 'e1', dbType: 'elasticsearch', scopes: [] })
    ).resolves.toEqual({ text: '', chars: 0 });
  });

  it('上下文超过上限时截断', async () => {
    vi.spyOn(api, 'memcachedListKeys').mockResolvedValue({
      keys: Array.from({ length: 30 }, (_, i) => ({
        key: `k${i}${'x'.repeat(900)}`,
        size: 1,
        exp: 0,
        slab_id: 1,
      })),
      total_items: 30,
    });
    const ctx = await buildNosqlContext({ connectionId: 'c1', dbType: 'memcached', scopes: [] });
    expect(ctx.chars).toBe(20_001);
    expect(ctx.text.endsWith('…')).toBe(true);
  });
});

describe('buildNosqlSystemPrompt', () => {
  it('中文：说明是哪类库、不要 SQL、控制台的语法和代码块标记、环境', () => {
    const prompt = buildNosqlSystemPrompt({
      profile: getNosqlProfile('redis')!,
      contextText: 'db0: about 10 keys',
      language: 'zh-CN',
    });
    expect(prompt).toContain('你是 Redis 专家助手');
    expect(prompt).toContain('不要给 SQL');
    expect(prompt).toContain('```bash');
    expect(prompt).toContain('一行一条 Redis 命令');
    expect(prompt).toContain('真实存在的库 / 索引 / 集合 / 字段');
    expect(prompt).toContain('当前环境：\ndb0: about 10 keys');
    // REST 型控制台用 http 代码块
    expect(
      buildNosqlSystemPrompt({ profile: getNosqlProfile('elasticsearch')!, language: 'zh-CN' })
    ).toContain('```http');
  });

  it('英文：没有环境时不提环境', () => {
    const prompt = buildNosqlSystemPrompt({
      profile: getNosqlProfile('mongodb')!,
      contextText: '  ',
      language: 'en-US',
    });
    expect(prompt).toContain('You are a MongoDB expert assistant');
    expect(prompt).toContain('```javascript');
    expect(prompt).toContain('answer in English');
    expect(prompt).not.toContain('Environment');
    expect(commandLabelFor('en-US')).toBe('Command from the console:');
    expect(commandLabelFor('zh-CN')).toBe('当前控制台中的命令：');
  });
});
