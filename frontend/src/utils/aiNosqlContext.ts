/**
 * AI 助手在 NoSQL 工作台下的上下文：按库的类型整理「有哪些库 / 索引、里面有哪些集合和字段」，
 * 以及这种情况下的 system prompt。
 *
 * NoSQL 没有统一的元数据接口，这里各取所需：能取到字段 / 映射的给字段，取不到的给键名样本。
 * 全部 best-effort——任何一步失败只少一段线索，不阻断对话。
 */
import { api } from '../api';
import {
  isCouchDBType,
  isElasticsearchType,
  isInfluxDBType,
  isMemcachedType,
  isMeilisearchType,
  isMongoDBType,
  isRedisType,
} from './dbTypes';
import { inferDocFields, type NosqlProfile } from './nosqlConsole';

export interface NosqlContextInput {
  connectionId: string;
  dbType: string;
  /** 上下文条里勾选的「库」（索引 / bucket…）；没勾选时各类型自己挑几个有代表性的 */
  scopes: string[];
}

export interface NosqlContext {
  /** 喂给模型的环境说明；为空表示什么都没取到 */
  text: string;
  chars: number;
}

/** 列多少个库 / 索引，以及给几个取详细信息（字段、设置）。防止大库把上下文撑爆 */
const MAX_SCOPES_LISTED = 40;
const MAX_SCOPES_DETAILED = 3;
/** 上下文的总长度上限 */
const CONTEXT_MAX_CHARS = 20_000;

const cut = (s: string, n = 160): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 「db0」→ 0；认不出返回 -1 */
function redisDbIndex(scope: string): number {
  const m = /^db(\d+)$/i.exec(scope.trim());
  return m ? Number(m[1]) : -1;
}

/**
 * 键名的写法：纯数字、或 16 位以上的十六进制串（哈希 / UUID）那一段换成 *。
 * user:1 → user:*，session:a3f19c0e5b7d4c2f → session:*，cache:config → cache:config（原样）
 */
function redisKeyPattern(key: string): string {
  const parts = key.split(':');
  const masked = parts.map((p) => (/^\d+$/.test(p) || /^[0-9a-f-]{16,}$/i.test(p) ? '*' : p));
  return masked.every((p) => p === '*') ? key : masked.join(':');
}

async function redisLines(connectionId: string, scopes: string[]): Promise<string[]> {
  const indexes = scopes
    .map(redisDbIndex)
    .filter((n) => n >= 0)
    .slice(0, 4);
  const targets = indexes.length > 0 ? indexes : [0];
  const lines: string[] = [];
  for (const db of targets) {
    try {
      const res = await api.redisScanKeys({
        connection_id: connectionId,
        db,
        pattern: '*',
        cursor: 0,
        count: 200,
      });
      if (res.error) {
        lines.push(`db${db}: scan failed (${cut(res.error)})`);
        continue;
      }
      const keys = res.keys ?? [];
      lines.push(`db${db}: about ${res.db_size} keys (${keys.length} sampled)`);
      // 键名里把「像 id 的那段」换成 *，得到的写法就是这类库的「表」：
      // 能看出存了哪些业务对象、各是什么类型
      const prefixes = new Map<string, { count: number; types: Set<string> }>();
      for (const k of keys) {
        const prefix = redisKeyPattern(k.key);
        const entry = prefixes.get(prefix) ?? { count: 0, types: new Set<string>() };
        entry.count += 1;
        if (k.type) entry.types.add(k.type);
        prefixes.set(prefix, entry);
      }
      const top = [...prefixes.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 12);
      for (const [prefix, entry] of top) {
        lines.push(
          `  ${prefix} (${entry.count} sampled${entry.types.size ? `, type: ${[...entry.types].join('/')}` : ''})`
        );
      }
      const samples = keys.slice(0, 8).map((k) => k.key);
      if (samples.length > 0) lines.push(`  sample keys: ${samples.join(', ')}`);
    } catch (err) {
      lines.push(`db${db}: scan failed (${cut(err instanceof Error ? err.message : String(err))})`);
    }
  }
  return lines;
}

async function mongoLines(connectionId: string, scopes: string[]): Promise<string[]> {
  let databases = scopes.slice(0, MAX_SCOPES_DETAILED);
  if (databases.length === 0) {
    try {
      const all = await api.getDatabases(connectionId);
      databases = all
        .filter((d) => !['admin', 'local', 'config'].includes(d))
        .slice(0, MAX_SCOPES_DETAILED);
    } catch {
      return [];
    }
  }
  const lines: string[] = [];
  for (const db of databases) {
    try {
      const result = await api.getTablesCategorized(connectionId, db);
      const collections = (result.tables ?? [])
        .map((t) => t.table_name)
        .slice(0, MAX_SCOPES_LISTED);
      lines.push(
        `database ${db}: collections ${collections.length > 0 ? collections.join(', ') : '(none)'}`
      );
      // 只对前几个集合取样归纳字段：每张都取的话大库会拖慢发送
      for (const collection of collections.slice(0, 3)) {
        try {
          const res = await api.mongoFindDocuments({
            connection_id: connectionId,
            database: db,
            collection,
            skip: 0,
            limit: 5,
          });
          if (res.error) continue;
          const fields = inferDocFields((res.documents ?? []).map((d) => d.doc ?? {}));
          if (fields.length > 0) lines.push(`  ${collection}: ${fields.join(', ')}`);
        } catch {
          // 这张集合取不到样本，跳过
        }
      }
    } catch {
      // 这个库取不到集合列表，跳过
    }
  }
  return lines;
}

async function elasticLines(connectionId: string, scopes: string[]): Promise<string[]> {
  let indices: Array<{ name: string; docs: number }>;
  try {
    indices = (await api.esListIndices(connectionId))
      .filter((i) => !i.is_system && !i.index.startsWith('.'))
      .map((i) => ({ name: i.index, docs: i.docs_count }));
  } catch {
    return [];
  }
  const lines = [
    `indices (${indices.length}): ${indices
      .slice(0, MAX_SCOPES_LISTED)
      .map((i) => i.name)
      .join(', ')}`,
  ];
  const picked = scopes.length > 0 ? scopes : indices.slice(0, 2).map((i) => i.name);
  for (const name of picked.slice(0, MAX_SCOPES_DETAILED)) {
    try {
      const mapping = await api.esGetMapping(connectionId, name);
      if (mapping.error || mapping.fields.length === 0) continue;
      const docs = indices.find((i) => i.name === name)?.docs;
      lines.push(
        `index ${name}${docs !== undefined ? ` (${docs} docs)` : ''}: ${mapping.fields
          .slice(0, 60)
          .map((f) => `${f.name}: ${f.type}`)
          .join(', ')}`
      );
    } catch {
      // 这个索引取不到映射，跳过
    }
  }
  return lines;
}

async function meiliLines(connectionId: string, scopes: string[]): Promise<string[]> {
  let indices: MeiliIndex[];
  try {
    indices = await api.meiliListIndices(connectionId);
  } catch {
    return [];
  }
  const lines = [
    `indices (${indices.length}): ${indices
      .slice(0, MAX_SCOPES_LISTED)
      .map((i) => i.uid)
      .join(', ')}`,
  ];
  const picked = scopes.length > 0 ? scopes : indices.slice(0, 2).map((i) => i.uid);
  for (const uid of picked.slice(0, MAX_SCOPES_DETAILED)) {
    const info = indices.find((i) => i.uid === uid);
    try {
      const settings: unknown = JSON.parse(await api.meiliGetSettings(connectionId, uid));
      const s =
        settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {};
      const attr = (key: string): string | null => {
        const value = s[key];
        return Array.isArray(value) && value.length > 0
          ? `${key}: ${(value as unknown[]).join(', ')}`
          : null;
      };
      const parts = [
        attr('searchableAttributes'),
        attr('filterableAttributes'),
        attr('sortableAttributes'),
      ].filter((p): p is string => p !== null);
      lines.push(
        `index ${uid} (${info?.number_of_documents ?? '?'} docs${info?.primary_key ? `, primary key: ${info.primary_key}` : ''})${
          parts.length > 0 ? `: ${parts.join('; ')}` : ''
        }`
      );
    } catch {
      lines.push(`index ${uid} (${info?.number_of_documents ?? '?'} docs)`);
    }
  }
  return lines;
}

type MeiliIndex = Awaited<ReturnType<typeof api.meiliListIndices>>[number];

async function influxLines(connectionId: string, scopes: string[]): Promise<string[]> {
  let buckets: Array<{ name: string; retention: number }>;
  try {
    buckets = (await api.influxListBuckets(connectionId)).map((b) => ({
      name: b.name,
      retention: b.retention_seconds,
    }));
  } catch {
    return [];
  }
  const lines = [
    `buckets (${buckets.length}): ${buckets
      .slice(0, MAX_SCOPES_LISTED)
      .map((b) => `${b.name} (retention ${Math.round(b.retention / 86400)}d)`)
      .join(', ')}`,
  ];
  const picked = scopes.length > 0 ? scopes : buckets.slice(0, 2).map((b) => b.name);
  for (const name of picked.slice(0, MAX_SCOPES_DETAILED)) {
    try {
      const measurements = await api.influxListMeasurements(connectionId, name);
      lines.push(
        `bucket ${name}: measurements ${measurements.slice(0, MAX_SCOPES_LISTED).join(', ')}`
      );
    } catch {
      // 这个 bucket 取不到 measurement，跳过
    }
  }
  return lines;
}

async function couchLines(connectionId: string, scopes: string[]): Promise<string[]> {
  let dbs: Array<{ name: string; docs: number }>;
  try {
    dbs = (await api.couchDBListDatabases(connectionId))
      .filter((d) => !d.is_system && !d.name.startsWith('_'))
      .map((d) => ({ name: d.name, docs: d.doc_count }));
  } catch {
    return [];
  }
  const lines = [
    `databases (${dbs.length}): ${dbs
      .slice(0, MAX_SCOPES_LISTED)
      .map((d) => `${d.name} (${d.docs} docs)`)
      .join(', ')}`,
  ];
  const picked = scopes.length > 0 ? scopes : dbs.slice(0, 2).map((d) => d.name);
  for (const name of picked.slice(0, MAX_SCOPES_DETAILED)) {
    try {
      const res = await api.couchDBListDocs(connectionId, name, '', 0, 5);
      if (res.error) continue;
      const fields = inferDocFields((res.documents ?? []).map((d) => d.doc ?? {}));
      if (fields.length > 0) lines.push(`database ${name}: fields ${fields.join(', ')}`);
    } catch {
      // 这个库取不到样本，跳过
    }
  }
  return lines;
}

async function memcachedLines(connectionId: string): Promise<string[]> {
  try {
    const res = await api.memcachedListKeys(connectionId, '', 30);
    if (res.error) return [`keys: list failed (${cut(res.error)})`];
    const keys = (res.keys ?? []).map((k) => k.key);
    return [
      `about ${res.total_items} items; sample keys (${keys.length}): ${keys.join(', ') || '(none)'}`,
    ];
  } catch (err) {
    return [`keys: list failed (${cut(err instanceof Error ? err.message : String(err))})`];
  }
}

/** 按库的类型整理当前环境（有哪些库 / 索引 / 集合 / 字段）。任何一步失败都只是少一段线索 */
export async function buildNosqlContext(input: NosqlContextInput): Promise<NosqlContext> {
  const { connectionId, dbType, scopes } = input;
  let lines: string[] = [];
  try {
    if (isRedisType(dbType)) lines = await redisLines(connectionId, scopes);
    else if (isMongoDBType(dbType)) lines = await mongoLines(connectionId, scopes);
    else if (isElasticsearchType(dbType)) lines = await elasticLines(connectionId, scopes);
    else if (isMeilisearchType(dbType)) lines = await meiliLines(connectionId, scopes);
    else if (isInfluxDBType(dbType)) lines = await influxLines(connectionId, scopes);
    else if (isCouchDBType(dbType)) lines = await couchLines(connectionId, scopes);
    else if (isMemcachedType(dbType)) lines = await memcachedLines(connectionId);
  } catch {
    lines = [];
  }
  let text = lines.join('\n');
  if (text.length > CONTEXT_MAX_CHARS) text = `${text.slice(0, CONTEXT_MAX_CHARS)}…`;
  return { text, chars: text.length };
}

export interface NosqlSystemPromptInput {
  profile: NosqlProfile;
  contextText?: string;
  /** 界面语言：zh 开头用中文提示词 */
  language: string;
}

/** NoSQL 工作台下的 system prompt（这类库的语法 + 环境 + 输出约定） */
export function buildNosqlSystemPrompt({
  profile,
  contextText,
  language,
}: NosqlSystemPromptInput): string {
  const zh = language.toLowerCase().startsWith('zh');
  const fence = profile.fences[0];
  const context = contextText?.trim();
  if (zh) {
    let prompt = `你是 ${profile.product} 专家助手，帮助用户编写、分析、排查命令和查询。\n\n`;
    prompt += '要求：\n';
    prompt += `- 这是 ${profile.product}，不要给 SQL；命令必须能直接粘贴到控制台执行，控制台接受的语法是：${profile.syntax.zh}\n`;
    prompt += `- 命令放在 \`\`\`${fence} 代码块中，一个代码块只放一条可直接执行的命令\n`;
    if (context)
      prompt +=
        '- 只使用下方环境里真实存在的库 / 索引 / 集合 / 字段，不要臆造；环境里没有的信息先说明是假设\n';
    prompt += '- 会改数据或结构的命令（删除、清空、覆盖写、改设置等）先提醒影响范围\n';
    prompt += '- 不确定的地方明确说明，不要编造\n';
    prompt += '- 解释保持简洁，使用中文\n';
    if (context) prompt += `\n当前环境：\n${context}\n`;
    return prompt;
  }
  let prompt = `You are a ${profile.product} expert assistant that helps write, analyze and troubleshoot commands and queries.\n\n`;
  prompt += 'Rules:\n';
  prompt += `- This is ${profile.product}: do not give SQL. Commands must run in the console as-is; the console accepts: ${profile.syntax.en}\n`;
  prompt += `- Put each command in a \`\`\`${fence} code block, exactly one executable command per block\n`;
  if (context)
    prompt +=
      '- Only use databases / indexes / collections / fields that exist in the environment below; never invent names, and state when something is an assumption\n';
  prompt +=
    '- For commands that change data or structure (delete, flush, overwrite, change settings), warn about the impact first\n';
  prompt += '- Say so when you are unsure; do not make things up\n';
  prompt += '- Keep explanations concise and answer in English\n';
  if (context) prompt += `\nEnvironment:\n${context}\n`;
  return prompt;
}

/** 用户消息里引用控制台命令时的小标题（随界面语言） */
export function commandLabelFor(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '当前控制台中的命令：'
    : 'Command from the console:';
}
