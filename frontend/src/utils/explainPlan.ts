/**
 * 执行计划解析：把 MySQL / PostgreSQL / SQLite 的 EXPLAIN 输出归一成统一的「执行计划树」，并标出瓶颈。
 *
 * 设计约束：
 * - 纯函数，不依赖 React / antd / 第三方库。
 * - 对任何输入都不抛异常：认不出的格式返回 engine: 'unknown' 且 roots 为空（界面退回表格展示）；
 *   畸形数据尽力解析出能认的部分，单个字段的类型不对不能让整个解析失败。
 * - 判定格式以数据本身为准（列名、单元格内容），dbType 只在没有 cost 注记的纯文本计划上作辅助提示。
 *
 * 判定顺序：SQLite（id / parent / detail 三列）→ MySQL 传统表格（select_type + table 两列）→
 * 单列内容（EXPLAIN / QUERY PLAN）：能解开成 JSON 的看 query_block（MySQL）还是 Plan（PG），
 * 其余纯文本看 PG 特有的「cost=起点..终点」注记和 Planning / Execution Time 行。
 */

// ───────── 导出类型 ─────────

export type PlanEngine =
  | 'mysql-json'
  | 'mysql-tabular'
  | 'pg-json'
  | 'pg-text'
  | 'sqlite'
  | 'unknown';
export type PlanNodeKind =
  | 'root'
  | 'block'
  | 'table'
  | 'join'
  | 'sort'
  | 'aggregate'
  | 'materialize'
  | 'limit'
  | 'other';
export type PlanFlag =
  | 'full-scan'
  | 'no-index'
  | 'filesort'
  | 'temporary'
  | 'spill'
  | 'high-cost'
  | 'row-amplification'
  | 'slow-actual';
export type PlanSeverity = 'warn' | 'bad';

export interface PlanFlagInfo {
  flag: PlanFlag;
  severity: PlanSeverity;
  /** 数字依据，给界面直接显示（如 "rows=120000"）。界面按 flag 取 i18n 文案，所以这里只放数据不要放需要翻译的句子 */
  detail?: string;
}

export interface PlanNode {
  /** 整棵树内唯一 */
  id: string;
  kind: PlanNodeKind;
  /** 节点标题：表节点是表名，其余是操作名（"Sort" / "Hash Join" / "#1" 查询块） */
  title: string;
  /** 副标题：访问方式 / 查询块类型等（"eq_ref" / "Index Scan using idx_x" / "DERIVED"） */
  subtitle?: string;
  costStart?: number;
  costTotal?: number;
  /** 预估行数 */
  rows?: number;
  loops?: number;
  /** 仅 EXPLAIN ANALYZE */
  actualRows?: number;
  /** 仅 EXPLAIN ANALYZE（毫秒） */
  actualTimeTotal?: number;
  /** MySQL 访问类型（ALL / ref / eq_ref / range …） */
  accessType?: string;
  /** 实际用到的索引 / Index Name */
  index?: string;
  /** 「键: 值」形式的属性行，界面原样按等宽字体展示 */
  details: string[];
  flags: PlanFlagInfo[];
  children: PlanNode[];
}

export interface PlanSummary {
  totalCost?: number;
  estimatedRows?: number;
  actualTimeMs?: number;
  planningTimeMs?: number;
  hasActual: boolean;
}

export interface ParsedPlan {
  engine: PlanEngine;
  roots: PlanNode[];
  summary: PlanSummary;
  /** 整棵树的瓶颈，按严重度排序：bad 在前，同严重度按代价占比降序 */
  hotspots: Array<{ nodeId: string; flag: PlanFlagInfo }>;
}

// ───────── 阈值 ─────────

/** 全表扫描：预估行数达到这个数才值得标 */
const FULL_SCAN_ROWS = 1000;
/** 全表扫描：行数达到这个数，或代价占比达到 FULL_SCAN_COST_SHARE，升级为 bad */
const FULL_SCAN_ROWS_BAD = 10000;
const FULL_SCAN_COST_SHARE = 0.4;
/** 叶子节点的自身代价占总代价的比例：达到前者 warn，达到后者 bad */
const HIGH_COST_WARN = 0.5;
const HIGH_COST_BAD = 0.8;
/** 行放大：扫描行数 / 产出行数 */
const AMPLIFY_RATIO = 10;
const AMPLIFY_RATIO_BAD = 100;
const AMPLIFY_SCANNED_BAD = 100000;
/** PG 的 Sort 节点：预估行数达到这个数才标（小排序很正常） */
const PG_SORT_ROWS = 10000;
/** EXPLAIN ANALYZE：根节点总时间不到这个数（毫秒）就不标慢节点 */
const SLOW_ROOT_MS = 100;
/** 慢节点：自身时间占根节点总时间的比例 */
const SLOW_SHARE = 0.5;
/** 防御畸形输入：递归深度上限 */
const MAX_DEPTH = 200;

// ───────── 通用小工具 ─────────

type RawObject = Record<string, unknown>;

function isObj(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把 JSON / 结果集里的数值统一成 number：MySQL JSON 的数字多是字符串，类型不对时返回 undefined */
function toNum(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return undefined;
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function toStr(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'bigint' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** MySQL 传统表格里「没有值」的单元格：NULL、空串，或字面量 "NULL" */
function isBlankCell(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' || text.toUpperCase() === 'NULL';
  }
  return false;
}

function cellText(value: unknown): string {
  return toStr(value) ?? '';
}

function cell(row: unknown[], index: number): unknown {
  return index >= 0 ? row[index] : undefined;
}

function cellTrim(row: unknown[], index: number): string {
  return index >= 0 ? cellText(row[index]).trim() : '';
}

/** 单元格文本；空值和字面量 "NULL" 一律给空串（索引越界、列不存在时下标为 -1） */
function cellBlank(row: unknown[], index: number): string {
  if (index < 0 || isBlankCell(row[index])) return '';
  return cellText(row[index]).trim();
}

/** 列名大小写不敏感地找列（names 任选其一），找不到返回 -1 */
function columnIndex(columns: string[], ...names: string[]): number {
  for (const name of names) {
    const index = columns.findIndex((column) => column.trim().toLowerCase() === name);
    if (index >= 0) return index;
  }
  return -1;
}

function isTruthy(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return typeof value === 'string' && /^(?:true|1|yes)$/i.test(value.trim());
}

function isFalsy(value: unknown): boolean {
  if (value === false || value === 0) return true;
  return typeof value === 'string' && /^(?:false|0|no)$/i.test(value.trim());
}

/** 给节点赋值，undefined 的不落成属性：界面上 `'x' in node` / toStrictEqual 都干净 */
function setDefined<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined
): void {
  if (value !== undefined) target[key] = value;
}

function newPlanNode(ctx: ParseContext, kind: PlanNodeKind, title: string): PlanNode {
  return { id: ctx.nextId(), kind, title, details: [], flags: [], children: [] };
}

/** 数字给人看的写法：最多两位小数，整数不带小数点 */
function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** 代价占比；任一方没有代价（或总代价为 0）时返回 undefined */
function costShare(
  nodeCost: number | undefined,
  totalCost: number | undefined
): number | undefined {
  if (nodeCost === undefined || totalCost === undefined || totalCost <= 0) return undefined;
  return nodeCost / totalCost;
}

function addSum(total: number | undefined, value: number | undefined): number | undefined {
  if (value === undefined) return total;
  return (total ?? 0) + value;
}

function addFlag(node: PlanNode, flag: PlanFlag, severity: PlanSeverity, detail?: string): void {
  // 同一个标签在一个节点上只留一个：先算好严重度再加
  if (node.flags.some((item) => item.flag === flag)) return;
  node.flags.push(detail === undefined ? { flag, severity } : { flag, severity, detail });
}

/**
 * 把一个值写成「键: 值」属性行。
 * - null / 空值跳过；数组用 `, ` 连接（数组里的对象不算，那是结构不是属性）；
 * - 嵌套对象（cost_info / Buffers / Hash …）摊平成叶子键值：叶子键名本身已经说明归属，
 *   PG 文本版的 `Buckets: 1024  Batches: 1` 也是不带父键的，两种格式对得上。
 */
function pushDetail(out: string[], key: string, value: unknown, depth = 0): void {
  if (value === null || value === undefined || depth > 8) return;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const text = toStr(item);
      if (text !== undefined && text.trim() !== '') parts.push(text);
    }
    if (parts.length > 0) out.push(`${key}: ${parts.join(', ')}`);
    return;
  }
  if (isObj(value)) {
    for (const [name, item] of Object.entries(value)) pushDetail(out, name, item, depth + 1);
    return;
  }
  const text = toStr(value);
  if (text === undefined || text.trim() === '') return;
  // MySQL 的 filtered 是不带 % 的数字，补上单位
  const percent =
    key.toLowerCase() === 'filtered' && typeof value !== 'boolean' && toNum(value) !== undefined;
  out.push(`${key}: ${text.trim()}${percent ? '%' : ''}`);
}

/** 从属性行里按键取值（键大小写不敏感） */
function detailValue(details: string[], key: string): string | undefined {
  const lower = key.toLowerCase();
  for (const line of details) {
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === lower) {
      return line.slice(colon + 1).trim();
    }
  }
  return undefined;
}

/** 从属性行里按键取开头的数字：值后面可能带单位或百分号（"8kB"、"10.00%"） */
function detailNum(details: string[], key: string): number | undefined {
  const value = detailValue(details, key);
  if (value === undefined) return undefined;
  const match = /^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(value);
  return match === null ? undefined : toNum(match[1]);
}

/** 属性行里某个键是 true（MySQL JSON 的 use_filesort: true 这类）；返回命中的那行 */
function detailTrueLine(details: string[], keys: string[]): string | undefined {
  const wanted = keys.map((key) => key.toLowerCase());
  for (const line of details) {
    const colon = line.indexOf(':');
    if (colon <= 0 || !wanted.includes(line.slice(0, colon).trim().toLowerCase())) continue;
    if (isTruthy(line.slice(colon + 1).trim())) return line;
  }
  return undefined;
}

function unknownPlan(): ParsedPlan {
  return { engine: 'unknown', roots: [], summary: { hasActual: false }, hotspots: [] };
}

interface ParseContext {
  nextId: () => string;
  /** MySQL JSON：各表节点在嵌套循环链上的自身代价（prefix_cost 的增量） */
  selfCost: Map<string, number>;
}

function createContext(): ParseContext {
  let seq = 0;
  return {
    nextId: () => `n${++seq}`,
    selfCost: new Map<string, number>(),
  };
}

function tryParseJson(text: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: undefined };
  }
}

/** 多行拼起来是一份 JSON；拼不起来时再按「每行各是一份」试（多语句时有的驱动逐行返回） */
function parseJsonTexts(texts: string[]): unknown[] {
  if (texts.length === 0) return [];
  const whole = tryParseJson(texts.join('\n'));
  if (whole.ok) return [whole.value];
  const out: unknown[] = [];
  for (const text of texts) {
    const parsed = tryParseJson(text);
    if (parsed.ok) out.push(parsed.value);
  }
  return out;
}

/** 解析出树之后的收尾：打瓶颈标签、汇总 hotspots */
function finish(engine: PlanEngine, roots: PlanNode[], ctx: ParseContext): ParsedPlan {
  for (const root of roots) annotateTree(root, engine, ctx.selfCost);
  return {
    engine,
    roots,
    summary: { hasActual: roots.some((root) => root.actualTimeTotal !== undefined) },
    hotspots: collectHotspots(roots),
  };
}

// ───────── 入口：判定格式 ─────────

export function parsePlan(columns: string[], rows: unknown[][], dbType?: string): ParsedPlan {
  try {
    return parsePlanInner(columns, rows, dbType);
  } catch {
    // 任何畸形输入都不能把界面带崩：退回 unknown，界面照常显示表格
    return unknownPlan();
  }
}

function parsePlanInner(columns: string[], rows: unknown[][], dbType?: string): ParsedPlan {
  const cols = Array.isArray(columns)
    ? columns.filter((c): c is string => typeof c === 'string')
    : [];
  const data = Array.isArray(rows) ? rows.filter((r): r is unknown[] => Array.isArray(r)) : [];
  if (cols.length === 0 || data.length === 0) return unknownPlan();

  // 1) SQLite：EXPLAIN QUERY PLAN 固定是 id / parent / notused / detail
  if (['id', 'parent', 'detail'].every((name) => columnIndex(cols, name) >= 0)) {
    return parseSqlite(cols, data);
  }

  // 2) MySQL 传统表格
  if (columnIndex(cols, 'select_type') >= 0 && columnIndex(cols, 'table') >= 0) {
    return parseMysqlTabular(cols, data);
  }

  // 3) 单元格里是整段文本 / JSON 的格式：MySQL JSON、PG JSON、PG 文本
  const named = columnIndex(cols, 'explain', 'query plan');
  const cellIndex = named >= 0 ? named : cols.length === 1 ? 0 : -1;
  if (cellIndex < 0) return unknownPlan();

  const docs: unknown[] = [];
  const texts: string[] = [];
  for (const row of data) {
    const value = row[cellIndex];
    // 有的驱动 / 上层已经把 JSON 解开成对象了
    if (isObj(value) || Array.isArray(value)) docs.push(value);
    // 不能 trim：PG 文本计划的层级靠行首缩进表达，这里只能滤掉空行
    else if (cellText(value).trim() !== '') texts.push(cellText(value));
  }
  const head = texts.join('\n').trim();
  if (head.startsWith('{') || head.startsWith('[')) docs.push(...parseJsonTexts(texts));
  if (docs.length > 0) {
    // 以数据本身为准：有 query_block 的是 MySQL，有 Plan 的是 PG；两种都有时按先出现的算
    const firstMysql = docs.findIndex(isMysqlJsonDoc);
    const firstPg = docs.findIndex(isPgJsonDoc);
    if (firstMysql >= 0 && (firstPg < 0 || firstMysql < firstPg)) {
      return parseMysqlJson(docs.filter(isMysqlJsonDoc));
    }
    if (firstPg >= 0) return parsePgJson(docs.filter(isPgJsonDoc));
    return unknownPlan();
  }

  const lines = texts.flatMap((text) => text.split(/\r?\n/));
  if (looksLikePgText(lines, dbType)) return parsePgText(lines, createContext());
  return unknownPlan();
}

function isMysqlJsonDoc(doc: unknown): boolean {
  if (!isObj(doc)) return false;
  if (isObj(doc.query_block)) return true;
  return MYSQL_OP_KEYS.some((key) => isObj(doc[key]) && isObj(doc[key].query_block));
}

function isPgJsonDoc(doc: unknown): boolean {
  if (Array.isArray(doc)) return doc.some((item) => isObj(item) && isObj(item.Plan));
  return isObj(doc) && isObj(doc.Plan);
}

const PG_RANGE_COST_RE = /\(cost=\d+(?:\.\d+)?\.\.\d+(?:\.\d+)?/;
const PG_TIMES_RE = /^(?:Planning|Execution) Time:\s*\d+(?:\.\d+)?\s*ms\s*$/i;
const PG_ROOT_RE =
  /^(?:(?:Parallel |Index Only |Bitmap Heap |Bitmap Index |Index |Seq |Tid |Subquery |CTE |WorkTable |Function |Values |Foreign |Custom |Sample |Table Function |TID Range )*Scan\b|Nested Loop|Hash Join|Merge Join|Gather|Limit|Sort|Aggregate|GroupAggregate|HashAggregate|WindowAgg|Unique|Append|Result|Materialize|Hash\b|SetOp|Memoize|BitmapAnd|BitmapOr|Incremental Sort|LockRows|ModifyTable)/i;

/** PG 协议家族的连接类型（和 utils/dbTypes 的 isPostgresFamilyType 一致；这里不引它，保持模块自足） */
const PG_FAMILY_TYPES = new Set([
  'postgresql',
  'kingbase',
  'highgo',
  'vastbase',
  'cockroachdb',
  'opengauss',
  'gaussdb',
  'redshift',
  'greenplum',
  'timescaledb',
]);

function looksLikePgText(lines: string[], dbType: string | undefined): boolean {
  // PG 的 cost 永远写成「起点..终点」；MySQL 的 TREE 格式只有一个数（cost=1.20 rows=3），不会误认
  if (lines.some((line) => PG_RANGE_COST_RE.test(line) || PG_TIMES_RE.test(line.trim())))
    return true;
  // EXPLAIN (COSTS OFF) 的计划没有任何注记，只能靠连接类型 + 节点类型关键字。
  // 看开头几行：从 psql 复制来的文本第一行是表头 QUERY PLAN
  if (!dbType) return false;
  if (!PG_FAMILY_TYPES.has(dbType.trim().toLowerCase())) return false;
  const head = lines.filter((line) => line.trim() !== '').slice(0, 3);
  if (head.length === 0) return false;
  return (
    head.some((line) => PG_ROOT_RE.test(line.trim())) &&
    !head.some((line) => /\(cost=[\d.]+\s+rows=/.test(line))
  );
}

// ───────── SQLite ─────────

interface SqliteScan {
  table: string;
  using?: string;
}

/** `SEARCH t USING COVERING INDEX idx (a=?)` → 表名和 USING 后面的访问方式 */
function sqliteScan(detail: string): SqliteScan | undefined {
  const match = /^(?:SCAN|SEARCH)\s+(.+)$/i.exec(detail);
  if (!match) return undefined;
  // 末尾的约束部分 (a=? AND b>?) 不属于表名
  const head = match[1].replace(/\s+\(.*$/, '');
  const using = /^(.*?)\s+USING\s+(.+)$/i.exec(head);
  if (using) return { table: using[1].trim(), using: using[2].trim() };
  return { table: head.trim() };
}

function makeSqliteNode(ctx: ParseContext, detail: string): PlanNode {
  const node = newPlanNode(ctx, 'other', detail);
  const scan = sqliteScan(detail);
  if (scan && !/^\d+\s+SUBQUERY\b/i.test(scan.table)) {
    node.kind = 'table';
    if (scan.using) {
      // 索引名做副标题；覆盖索引按规格只标「COVERING INDEX」，索引名仍放在 index 字段里
      const index = /^(?:(covering)\s+)?index\s+(.+)$/i.exec(scan.using);
      if (index) {
        node.subtitle = index[1] ? 'COVERING INDEX' : index[2];
        node.index = index[2];
      } else {
        node.subtitle = scan.using;
      }
    }
  } else if (/USE TEMP B-TREE/i.test(detail)) {
    // B-TREE 的判断排在 GROUP BY / DISTINCT 前面：`USE TEMP B-TREE FOR GROUP BY` 是排序节点，再带 temporary 标签
    node.kind = 'sort';
  } else if (/CORRELATED|SUBQUERY|CO-ROUTINE|MATERIALIZE/i.test(detail)) {
    // `SCAN 4 SUBQUERY 1` 扫描的是物化结果，不是表
    node.kind = 'materialize';
  } else if (/GROUP BY|DISTINCT|AGGREGATE/i.test(detail)) {
    node.kind = 'aggregate';
  }
  return node;
}

function parseSqlite(cols: string[], data: unknown[][]): ParsedPlan {
  const ctx = createContext();
  const idIdx = columnIndex(cols, 'id');
  const parentIdx = columnIndex(cols, 'parent');
  const detailIdx = columnIndex(cols, 'detail');
  const roots: PlanNode[] = [];
  // SQLite 的 id 在不同子查询之间会重复，parent 只能指向「最近出现」的那个同 id 节点
  const lastById = new Map<number, PlanNode>();
  for (const row of data) {
    const detail = cellTrim(row, detailIdx);
    if (!detail) continue;
    const node = makeSqliteNode(ctx, detail);
    const parentId = toNum(cell(row, parentIdx));
    const parent = parentId !== undefined && parentId !== 0 ? lastById.get(parentId) : undefined;
    // parent 为 0 的是根；父节点找不到（输出被截断）时也按根处理，宁可放平也不丢行
    if (parent) parent.children.push(node);
    else roots.push(node);
    const id = toNum(cell(row, idIdx));
    if (id !== undefined) lastById.set(id, node);
  }
  return finish('sqlite', roots, ctx);
}

// ───────── MySQL 传统表格 ─────────

interface TabularColumns {
  type: number;
  possibleKeys: number;
  key: number;
  keyLen: number;
  ref: number;
  rows: number;
  filtered: number;
  extra: number;
}

function pushCell(
  details: string[],
  key: string,
  row: unknown[],
  index: number,
  suffix = ''
): void {
  if (index < 0 || isBlankCell(row[index])) return;
  details.push(`${key}: ${cellText(row[index]).trim()}${suffix}`);
}

function makeTabularTable(
  ctx: ParseContext,
  table: string,
  row: unknown[],
  idx: TabularColumns
): PlanNode {
  const details: string[] = [];
  pushCell(details, 'possible_keys', row, idx.possibleKeys);
  pushCell(details, 'key_len', row, idx.keyLen);
  pushCell(details, 'ref', row, idx.ref);
  pushCell(details, 'filtered', row, idx.filtered, '%');
  pushCell(details, 'Extra', row, idx.extra);
  // 驱动可能把 NULL 给成 null，也可能给成字面量 "NULL"：两种都当没有值
  const type = cellBlank(row, idx.type);
  const key = cellBlank(row, idx.key);
  const node = newPlanNode(ctx, 'table', table);
  // <derivedN> / <unionN,M> 是派生表的物化结果：访问方式那一列（ALL）对它没有意义，换成 DERIVED
  node.subtitle = /^<derived\d*>$|^<union[\d,]*>$/i.test(table) ? 'DERIVED' : type || undefined;
  setDefined(node, 'accessType', type || undefined);
  setDefined(node, 'index', key || undefined);
  setDefined(node, 'rows', toNum(cell(row, idx.rows)));
  node.details = details;
  return node;
}

function parseMysqlTabular(cols: string[], data: unknown[][]): ParsedPlan {
  const ctx = createContext();
  const idIdx = columnIndex(cols, 'id');
  const selectTypeIdx = columnIndex(cols, 'select_type');
  const tableIdx = columnIndex(cols, 'table');
  const idx: TabularColumns = {
    type: columnIndex(cols, 'type'),
    possibleKeys: columnIndex(cols, 'possible_keys'),
    key: columnIndex(cols, 'key'),
    keyLen: columnIndex(cols, 'key_len', 'key_length'),
    ref: columnIndex(cols, 'ref'),
    rows: columnIndex(cols, 'rows'),
    filtered: columnIndex(cols, 'filtered'),
    extra: columnIndex(cols, 'extra'),
  };

  const roots: PlanNode[] = [];
  /** 打开着的查询块，栈底最外层；id 变小时退回到栈里同 id 的块 */
  const stack: Array<{ node: PlanNode; id: number }> = [];
  const parentOf = new Map<PlanNode, PlanNode | null>();
  /** 上一行生成的节点：id 变大时新块挂在它下面 */
  let prevNode: PlanNode | undefined;

  const attach = (child: PlanNode, parent: PlanNode | null): void => {
    parentOf.set(child, parent);
    if (parent) parent.children.push(child);
    else roots.push(child);
  };
  /** <derivedN> / <subqueryN> 占位行写着它引用的查询块 id：从最近的行往回找 */
  const findPlaceholder = (blockId: number): PlanNode | undefined => {
    const pattern = new RegExp(`^<(?:derived|subquery)${blockId}>$`, 'i');
    for (let b = stack.length - 1; b >= 0; b -= 1) {
      const children = stack[b].node.children;
      for (let c = children.length - 1; c >= 0; c -= 1) {
        if (pattern.test(children[c].title)) return children[c];
      }
    }
    return undefined;
  };

  for (const row of data) {
    const table = cellTrim(row, tableIdx);
    // table 为 NULL（No tables used）的行没有可展示的节点
    if (isBlankCell(row[tableIdx]) || !table) continue;
    const selectType = cellBlank(row, selectTypeIdx);
    const id = toNum(cell(row, idIdx));

    // UNION RESULT：单独一个 materialize 节点，各分支查询块是它的子节点。
    // 派生表里的分支也会以 <union3,4> 作为表名出现（`2 DERIVED <union3,4>`）：
    // 真正的 UNION RESULT 行 id 为空、select_type 是 UNION RESULT，靠这两点区分
    const isUnionResult = id === undefined || /^union\s+result$/i.test(selectType);
    const union = isUnionResult && /^<union\s*([\d\s,]+)>$/i.exec(table);
    if (union) {
      const node = makeTabularTable(ctx, table, row, idx);
      node.kind = 'materialize';
      node.subtitle = 'UNION RESULT';
      const ids = [
        ...new Set(
          union[1]
            .split(/[,\s]+/)
            .map((part) => toNum(part))
            .filter((part): part is number => part !== undefined)
        ),
      ].sort((a, b) => a - b);
      const branches = ids
        .map((branchId) => stack.findLast((block) => block.id === branchId)?.node)
        .filter((block): block is PlanNode => block !== undefined);
      const first = branches[0];
      // 记下 id 最小的分支原来的位置：UNION RESULT 放回那里
      const owner = first ? (parentOf.get(first) ?? null) : null;
      const slot: PlanNode[] = first ? (owner ? owner.children : roots) : roots;
      const position = first ? slot.indexOf(first) : -1;
      for (const branch of branches) {
        const branchOwner = parentOf.get(branch) ?? null;
        const list: PlanNode[] = branchOwner ? branchOwner.children : roots;
        const at = list.indexOf(branch);
        if (at >= 0) list.splice(at, 1);
        parentOf.set(branch, node);
        node.children.push(branch);
      }
      if (first && position >= 0) {
        slot.splice(Math.min(position, slot.length), 0, node);
        parentOf.set(node, owner);
      } else {
        // 一个分支都没找到（输出被截断）：只能当成新的根
        parentOf.set(node, null);
        roots.push(node);
      }
      // 栈退到第一个分支之下：UNION 之后的行属于它的外层
      stack.length = first ? stack.findIndex((block) => block.node === first) : 0;
      prevNode = node;
      continue;
    }

    let target: PlanNode;
    const open = id === undefined ? -1 : stack.findLastIndex((block) => block.id === id);
    if (open < 0 && id === undefined && stack.length > 0) {
      // 没有 id 的普通行：归当前块（正常输出里只有 UNION RESULT 没有 id，它在上面已经处理掉了）
      target = stack[stack.length - 1].node;
    } else if (open >= 0) {
      // 同一个 id 的行（中间隔着别的 id 也算）：回到栈里同 id 的块继续
      stack.length = open + 1;
      target = stack[open].node;
    } else {
      const block = newPlanNode(ctx, 'block', `#${id === undefined ? '?' : fmtNum(id)}`);
      setDefined(block, 'subtitle', selectType || undefined);
      const top = stack[stack.length - 1];
      if (top && id !== undefined && id > top.id) {
        // id 变大：新块是上一行（DERIVED / UNION 行）的子节点，有占位行时挂到占位行下面
        attach(block, findPlaceholder(id) ?? prevNode ?? null);
        // 外层的块还开着，留在栈里：之后 id 回落时接着用
      } else {
        // 栈是空的，或 id 比栈顶小、栈里又没有同 id 的块：是外层的另一个查询 → 另起一棵树
        attach(block, null);
        stack.length = 0;
      }
      stack.push({ node: block, id: id ?? Number.NaN });
      target = block;
    }

    const node = makeTabularTable(ctx, table, row, idx);
    attach(node, target);
    prevNode = node;
  }
  return finish('mysql-tabular', roots, ctx);
}

// ───────── MySQL JSON ─────────

const MYSQL_OP_KEYS = [
  'ordering_operation',
  'grouping_operation',
  'duplicates_removal',
  'sorted_order',
] as const;
type MysqlOpKey = (typeof MYSQL_OP_KEYS)[number];

/** 外层步骤 → 节点类型和操作名 */
const MYSQL_OP_KIND: Record<MysqlOpKey, PlanNodeKind> = {
  ordering_operation: 'sort',
  grouping_operation: 'aggregate',
  duplicates_removal: 'aggregate',
  sorted_order: 'sort',
};
const MYSQL_OP_TITLE: Record<MysqlOpKey, string> = {
  ordering_operation: 'Sort',
  grouping_operation: 'Group',
  duplicates_removal: 'Distinct',
  sorted_order: 'Sort',
};

/** 表对象里按固定顺序输出的属性行（possible_keys / key 为空时不输出） */
const MYSQL_TABLE_DETAIL_ORDER = [
  'possible_keys',
  'key',
  'key_length',
  'ref',
  'rows_produced_per_join',
  'filtered',
  'attached_condition',
  'insert_type',
];
/** 表对象里已经有归宿、不再当属性行输出的键（cost_info 单独处理，见 mysqlTableDetails） */
const MYSQL_TABLE_SKIP_KEYS = new Set([
  'table_name',
  'access_type',
  'key',
  'rows_examined_per_scan',
  'materialized_from_subquery',
  'subquery',
]);
/** 结构性的键：子节点另有来处，不当属性行输出 */
const MYSQL_STRUCTURE_KEYS = new Set([
  'table',
  'nested_loop',
  'query_block',
  'query_specifications',
  'select_list',
  'union_result',
  'materialized_from_subquery',
  'subquery',
]);
/** union_result 里已经进了节点字段、不再当属性行输出的键 */
const MYSQL_UNION_SKIP_KEYS = new Set([
  'table_name',
  'access_type',
  'key',
  'rows_examined_per_scan',
  'query_specifications',
]);
/** 查询块上不作为属性行输出的键：结构性的键，以及已经进了节点的 id / 代价 */
const MYSQL_BLOCK_SKIP_KEYS = new Set<string>([
  ...MYSQL_STRUCTURE_KEYS,
  ...MYSQL_OP_KEYS,
  'select_id',
  'cost_info',
]);

function mysqlTableDetails(table: RawObject): string[] {
  const out: string[] = [];
  for (const key of MYSQL_TABLE_DETAIL_ORDER) {
    if (key in table) pushDetail(out, key, table[key]);
  }
  for (const [key, value] of Object.entries(table)) {
    if (MYSQL_TABLE_DETAIL_ORDER.includes(key) || MYSQL_TABLE_SKIP_KEYS.has(key)) continue;
    if (key === 'cost_info') {
      // prefix_cost 是嵌套循环链上的累计值、已经进了 costTotal；其余几项仍值得看
      if (isObj(value)) {
        for (const [name, item] of Object.entries(value)) {
          if (name !== 'prefix_cost') pushDetail(out, name, item);
        }
      }
      continue;
    }
    pushDetail(out, key, value);
  }
  return out;
}

/** 查询块（或套着它的外层步骤）的总代价：嵌套最浅的那个 query_cost 为准（更靠外层的） */
function outerQueryCost(src: RawObject, depth = 0): number | undefined {
  const own = isObj(src.cost_info) ? toNum(src.cost_info.query_cost) : undefined;
  if (own !== undefined) return own;
  if (depth > 8) return undefined;
  for (const key of MYSQL_OP_KEYS) {
    const op = src[key];
    if (!isObj(op)) continue;
    const cost = outerQueryCost(op, depth + 1);
    if (cost !== undefined) return cost;
  }
  return undefined;
}

function hasNestedBlock(node: PlanNode): boolean {
  return node.children.some(
    (child) => child.kind === 'block' || child.kind === 'materialize' || hasNestedBlock(child)
  );
}

/** 外层步骤自己带了扫描（table / nested_loop）；MariaDB 把 sorted_order 的信息套在 filesort 对象里 */
function hasMysqlBody(op: RawObject): boolean {
  return (
    isObj(op.table) ||
    Array.isArray(op.nested_loop) ||
    isObj(op.filesort) ||
    MYSQL_OP_KEYS.some((key) => isObj(op[key]))
  );
}

function collectOpDetails(out: string[], src: RawObject, depth = 0): void {
  if (depth > 8) return;
  for (const [key, value] of Object.entries(src)) {
    // 套在里面的外层步骤也是结构：它的扫描另有来处（且输入可能有环，不能顺着它无限递归）
    if (MYSQL_STRUCTURE_KEYS.has(key) || MYSQL_OP_KEYS.includes(key as MysqlOpKey)) continue;
    if (key === 'cost_info') {
      // query_cost 是节点的 costTotal
      if (isObj(value)) {
        for (const [name, item] of Object.entries(value)) {
          if (name !== 'query_cost' && name !== 'prefix_cost') pushDetail(out, name, item);
        }
      }
      continue;
    }
    if (isObj(value)) {
      collectOpDetails(out, value, depth + 1);
      continue;
    }
    pushDetail(out, key, value);
  }
}

function makeMysqlOp(key: MysqlOpKey, op: RawObject, ctx: ParseContext): PlanNode {
  const node = newPlanNode(ctx, MYSQL_OP_KIND[key], MYSQL_OP_TITLE[key]);
  setDefined(node, 'costTotal', isObj(op.cost_info) ? toNum(op.cost_info.query_cost) : undefined);
  collectOpDetails(node.details, op);
  return node;
}

function makeMysqlBlock(
  block: RawObject,
  ctx: ParseContext,
  depth: number,
  hint: string | undefined
): PlanNode {
  const node = newPlanNode(ctx, 'block', `#${toNum(block.select_id) ?? '?'}`);
  setDefined(node, 'costTotal', outerQueryCost(block));
  buildMysqlSteps(block, node, ctx, depth);
  // 顶层查询块：里面带子查询 / UNION 的是 PRIMARY，否则是 SIMPLE（和 select_type 的叫法一致）
  node.subtitle = hint ?? (hasNestedBlock(node) ? 'PRIMARY' : 'SIMPLE');
  return node;
}

function makeMysqlTable(table: RawObject, ctx: ParseContext, depth: number): PlanNode {
  const name = toStr(table.table_name)?.trim() || '<unknown>';
  const accessType = toStr(table.access_type)?.trim();
  const key = toStr(table.key)?.trim();
  const materialized = isObj(table.materialized_from_subquery)
    ? table.materialized_from_subquery
    : undefined;
  const node = newPlanNode(ctx, 'table', name);
  setDefined(node, 'subtitle', materialized ? 'DERIVED' : accessType || undefined);
  // prefix_cost 是嵌套循环链上的累计值（含前面各表），不是这张表自己的代价
  setDefined(
    node,
    'costTotal',
    isObj(table.cost_info) ? toNum(table.cost_info.prefix_cost) : undefined
  );
  setDefined(node, 'rows', toNum(table.rows_examined_per_scan));
  setDefined(node, 'accessType', accessType || undefined);
  setDefined(node, 'index', key || undefined);
  node.details = mysqlTableDetails(table);
  if (materialized) {
    // 派生表 / 物化子查询的定义是另一个查询块
    const inner = isObj(materialized.query_block) ? materialized.query_block : materialized;
    node.children.push(makeMysqlBlock(inner, ctx, depth + 1, 'DERIVED'));
  }
  return node;
}

/** 查询块主链上的最后一张表（嵌套循环的最外层） */
function chainTail(node: PlanNode): PlanNode | undefined {
  let found: PlanNode | undefined;
  for (const child of node.children) {
    if (child.kind === 'table') found = child;
  }
  if (found) return found;
  const ops = node.children.filter((child) => child.kind === 'sort' || child.kind === 'aggregate');
  if (ops.length > 0) return chainTail(ops[ops.length - 1]);
  // 外层步骤包着 query_block 的形状：往那唯一的查询块里找
  if (node.children.length === 1 && node.children[0].kind === 'block') {
    return chainTail(node.children[0]);
  }
  return undefined;
}

/**
 * 解析一个「容器」里的执行步骤，依次挂到 parent 上。
 * 容器可以是 query_block、ordering_operation 这类外层步骤、nested_loop 项，或最外层的对象。
 */
function buildMysqlSteps(
  src: RawObject,
  parent: PlanNode,
  ctx: ParseContext,
  depth: number,
  isOp = false
): void {
  if (depth > MAX_DEPTH) return;

  // 1) 套在外面的步骤（排序 / 分组 / 去重）
  let tablesUnderOp = false;
  let lastOp: PlanNode | undefined;
  for (const key of MYSQL_OP_KEYS) {
    const op = src[key];
    if (!isObj(op)) continue;
    const node = makeMysqlOp(key, op, ctx);
    parent.children.push(node);
    if (isObj(op.query_block)) {
      // 外层步骤直接包着 query_block 的形状（部分版本 / 工具把 ordering_operation 放在最外层）
      const block = makeMysqlBlock(op.query_block, ctx, depth + 1, undefined);
      node.children.push(block);
      if (node.costTotal === undefined) setDefined(node, 'costTotal', block.costTotal);
    } else if (hasMysqlBody(op)) {
      buildMysqlSteps(op, node, ctx, depth + 1, true);
    }
    // 步骤自己带了扫描（MySQL：table / nested_loop 在它里面）时表挂在它下面；
    // 否则扫描是它的兄弟（MariaDB：sorted_order 和 nested_loop 并列），表挂在步骤下面才对
    if (node.children.length > 0) tablesUnderOp = true;
    lastOp = node;
  }

  // 2) 本层的 table + nested_loop，顺序即嵌套循环顺序
  const host = tablesUnderOp ? parent : (lastOp ?? parent);
  const body =
    isObj(src.table) || Array.isArray(src.nested_loop)
      ? src
      : isObj(src.filesort)
        ? src.filesort
        : src;
  let prevPrefix: number | undefined;
  const addTable = (table: RawObject): void => {
    const node = makeMysqlTable(table, ctx, depth);
    host.children.push(node);
    // 自身代价 = 本表 prefix_cost − 链上上一张表的 prefix_cost（第一张就是它自己）
    if (node.costTotal !== undefined) {
      ctx.selfCost.set(
        node.id,
        prevPrefix === undefined ? node.costTotal : Math.max(node.costTotal - prevPrefix, 0)
      );
      prevPrefix = node.costTotal;
    }
  };
  if (isObj(body.table)) addTable(body.table);
  if (Array.isArray(body.nested_loop)) {
    for (const item of body.nested_loop) {
      if (!isObj(item)) continue;
      if (isObj(item.table)) {
        addTable(item.table);
      } else if (MYSQL_OP_KEYS.some((key) => isObj(item[key]))) {
        // nested_loop 项里直接套着外层步骤的少见形状
        buildMysqlSteps(item, host, ctx, depth + 1, true);
      }
    }
  }

  // 3) UNION：物化节点，各分支查询块是它的子节点
  const union = src.union_result;
  if (isObj(union)) {
    const node = newPlanNode(ctx, 'materialize', toStr(union.table_name)?.trim() || 'UNION RESULT');
    node.subtitle = 'UNION RESULT';
    setDefined(node, 'accessType', toStr(union.access_type)?.trim() || undefined);
    setDefined(node, 'index', toStr(union.key)?.trim() || undefined);
    setDefined(node, 'rows', toNum(union.rows_examined_per_scan));
    for (const [key, value] of Object.entries(union)) {
      if (!MYSQL_UNION_SKIP_KEYS.has(key)) pushDetail(node.details, key, value);
    }
    if (Array.isArray(union.query_specifications)) {
      for (const spec of union.query_specifications) {
        if (isObj(spec) && isObj(spec.query_block)) {
          node.children.push(makeMysqlBlock(spec.query_block, ctx, depth + 1, 'UNION'));
        }
      }
    }
    parent.children.push(node);
  }

  // 4) select_list 里的子查询：挂到本查询块的表节点下面
  if (Array.isArray(src.select_list)) {
    const hostTable = chainTail(parent);
    for (const item of src.select_list) {
      const subquery = isObj(item) ? item.subquery : undefined;
      if (!isObj(subquery) || !isObj(subquery.query_block)) continue;
      const inner = subquery.query_block;
      const block = makeMysqlBlock(inner, ctx, depth + 1, undefined);
      block.subtitle =
        isTruthy(subquery.dependent) || isTruthy(inner.dependent)
          ? 'DEPENDENT SUBQUERY'
          : isFalsy(subquery.cacheable) || isFalsy(inner.cacheable)
            ? 'UNCACHEABLE SUBQUERY'
            : 'SUBQUERY';
      // 查询块没有表时只能挂在块本身
      (hostTable ?? parent).children.push(block);
    }
  }

  // 5) 块上的其余属性（message: "Impossible WHERE" 这类）。
  // 外层步骤对象的属性已经由 makeMysqlOp 收过，不能在这里再来一遍
  if (!isOp) {
    for (const [key, value] of Object.entries(src)) {
      if (MYSQL_BLOCK_SKIP_KEYS.has(key)) continue;
      pushDetail(parent.details, key, value);
    }
  }
}

function buildMysqlDoc(doc: RawObject, ctx: ParseContext): PlanNode[] {
  if (isObj(doc.query_block)) return [makeMysqlBlock(doc.query_block, ctx, 0, undefined)];
  // 最外层就是排序 / 分组步骤的形状：借用一个不输出的容器走同一条路径
  const holder: PlanNode = {
    id: '',
    kind: 'other',
    title: '',
    details: [],
    flags: [],
    children: [],
  };
  buildMysqlSteps(doc, holder, ctx, 0);
  return holder.children;
}

function parseMysqlJson(docs: unknown[]): ParsedPlan {
  const ctx = createContext();
  // 调用方已经按 isMysqlJsonDoc 筛过，这里只是收窄类型
  const roots = docs.flatMap((doc) => (isObj(doc) ? buildMysqlDoc(doc, ctx) : []));
  const plan = finish('mysql-json', roots, ctx);
  // 多个根（多语句）时取和
  let totalCost: number | undefined;
  let estimatedRows: number | undefined;
  for (const root of roots) {
    totalCost = addSum(totalCost, root.costTotal);
    const tail = chainTail(root);
    estimatedRows = addSum(
      estimatedRows,
      tail ? detailNum(tail.details, 'rows_produced_per_join') : undefined
    );
  }
  setDefined(plan.summary, 'totalCost', totalCost);
  setDefined(plan.summary, 'estimatedRows', estimatedRows);
  return plan;
}

// ───────── PostgreSQL（JSON 与文本共用） ─────────

interface PgNodeSource {
  id: string;
  nodeType: string;
  relation?: string;
  alias?: string;
  indexName?: string;
  joinType?: string;
  costStart?: number;
  costTotal?: number;
  rows?: number;
  actualRows?: number;
  actualTotal?: number;
  loops?: number;
  details: string[];
  children: PlanNode[];
  isRoot: boolean;
}

/** 已经有归宿、不再当属性行输出的 Plan 属性 */
const PG_CONSUMED_KEYS = new Set([
  'Node Type',
  'Startup Cost',
  'Total Cost',
  'Plan Rows',
  'Actual Startup Time',
  'Actual Total Time',
  'Actual Rows',
  'Actual Loops',
  'Plans',
  'Relation Name',
  'Alias',
  'Index Name',
]);

const PG_MATERIZE_TYPES = new Set([
  'materialize',
  'subquery scan',
  'cte scan',
  'worktable scan',
  'function scan',
  'values scan',
  'result',
]);

function pgKindOf(nodeType: string): PlanNodeKind {
  const type = nodeType.trim().toLowerCase();
  // 这几种名字里带 Scan 但不是表扫描，先于通用的 Scan 规则判断
  if (PG_MATERIZE_TYPES.has(type)) return 'materialize';
  // Nested Loop 不带 Join 后缀（带连接类型的才叫 Nested Loop Left Join），同样是连接
  if (type.includes('join') || type === 'nested loop') return 'join';
  if (type.includes('scan')) return 'table';
  if (type === 'sort' || type.endsWith(' sort')) return 'sort';
  if (/aggregate|group|unique|windowagg|setop/.test(type)) return 'aggregate';
  if (type === 'limit') return 'limit';
  return 'other';
}

function makePgNode(ctx: ParseContext, src: PgNodeSource): PlanNode {
  // PG 的最外层节点是整条语句的根：kind 固定为 root，瓶颈判定仍看它的操作类型（标题）。
  // id 由调用方先序分配（JSON 版要先于子节点、文本版按行序），两种格式同一个计划的编号才对得上
  const node: PlanNode = {
    id: src.id,
    kind: src.isRoot ? 'root' : pgKindOf(src.nodeType),
    title: src.nodeType,
    details: [],
    flags: [],
    children: [],
  };
  // 副标题的优先级：关系名（+ 别名）> 索引名 > 连接类型。
  // 索引名已经在 index 字段里，关系名却只有这里能放，所以两者都有时留关系名
  if (src.relation) {
    node.subtitle =
      src.alias && src.alias.toLowerCase() !== src.relation.toLowerCase()
        ? `${src.relation} ${src.alias}`
        : src.relation;
  } else if (src.indexName) {
    node.subtitle = `using ${src.indexName}`;
  } else {
    setDefined(node, 'subtitle', src.joinType);
  }
  setDefined(node, 'costStart', src.costStart);
  setDefined(node, 'costTotal', src.costTotal);
  setDefined(node, 'rows', src.rows);
  setDefined(node, 'loops', src.loops);
  setDefined(node, 'actualRows', src.actualRows);
  setDefined(node, 'actualTimeTotal', src.actualTotal);
  setDefined(node, 'index', src.indexName);
  node.details = src.details;
  node.children = src.children;
  return node;
}

function parsePgJson(docs: unknown[]): ParsedPlan {
  const ctx = createContext();
  const roots: PlanNode[] = [];
  let planning: number | undefined;
  let execution: number | undefined;
  for (const doc of docs) {
    const statements = Array.isArray(doc) ? doc : [doc];
    for (const statement of statements) {
      if (!isObj(statement) || !isObj(statement.Plan)) continue;
      const root = makePgJsonNode(statement.Plan, ctx, 0, true);
      // 语句级的附加信息（Triggers / JIT …）归根节点
      for (const [key, value] of Object.entries(statement)) {
        if (key === 'Plan' || key === 'Planning Time' || key === 'Execution Time') continue;
        pushDetail(root.details, key, value);
      }
      roots.push(root);
      planning = addSum(planning, toNum(statement['Planning Time']));
      execution = addSum(execution, toNum(statement['Execution Time']));
    }
  }
  const plan = finish('pg-json', roots, ctx);
  // 多条语句顺序执行，总耗时 / 总代价 / 总行数相加才有意义：这里一律取和
  setDefined(plan.summary, 'planningTimeMs', planning);
  setDefined(plan.summary, 'actualTimeMs', execution);
  summarizePg(plan, roots);
  return plan;
}

function makePgJsonNode(
  plan: RawObject,
  ctx: ParseContext,
  depth: number,
  isRoot: boolean
): PlanNode {
  const details: string[] = [];
  for (const [key, value] of Object.entries(plan)) {
    if (!PG_CONSUMED_KEYS.has(key)) pushDetail(details, key, value);
  }
  const children: PlanNode[] = [];
  const id = ctx.nextId();
  if (depth < MAX_DEPTH && Array.isArray(plan.Plans)) {
    for (const child of plan.Plans) {
      if (isObj(child)) children.push(makePgJsonNode(child, ctx, depth + 1, false));
    }
  }
  return makePgNode(ctx, {
    id,
    nodeType: toStr(plan['Node Type']) || 'Plan',
    relation: toStr(plan['Relation Name']),
    alias: toStr(plan['Alias']),
    indexName: toStr(plan['Index Name']),
    joinType: toStr(plan['Join Type']),
    costStart: toNum(plan['Startup Cost']),
    costTotal: toNum(plan['Total Cost']),
    rows: toNum(plan['Plan Rows']),
    actualRows: toNum(plan['Actual Rows']),
    actualTotal: toNum(plan['Actual Total Time']),
    loops: toNum(plan['Actual Loops']),
    details,
    children,
    isRoot,
  });
}

/** 按空白切标题；带双引号的标识符（内部 "" 是转义）算一个词 */
function tokenizeTitle(title: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let index = 0;
  while (index < title.length) {
    const char = title[index];
    if (char === '"') {
      let end = index + 1;
      while (end < title.length) {
        if (title[end] === '"') {
          if (title[end + 1] === '"') {
            current += '"';
            end += 2;
            continue;
          }
          break;
        }
        current += title[end];
        end += 1;
      }
      index = end + 1;
      continue;
    }
    if (/\s/.test(char)) {
      if (current !== '') tokens.push(current);
      current = '';
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current !== '') tokens.push(current);
  return tokens;
}

/**
 * 文本版的节点标题 → 节点类型、索引名、关系名、别名：
 * `Index Scan using idx on invoices i` / `Seq Scan on invoice_stores s` / `Parallel Seq Scan on t`
 */
function applyPgTitle(src: PgNodeSource, title: string): void {
  const tokens = tokenizeTitle(title);
  const usingAt = tokens.indexOf('using');
  const onAt = tokens.indexOf('on');
  let typeEnd = tokens.length;
  if (usingAt > 0) typeEnd = Math.min(typeEnd, usingAt);
  if (onAt > 0) typeEnd = Math.min(typeEnd, onAt);
  src.nodeType = tokens.slice(0, typeEnd).join(' ');
  if (usingAt > 0) {
    src.indexName = tokens.slice(usingAt + 1, onAt > usingAt ? onAt : tokens.length).join(' ');
  }
  const targets = onAt > 0 ? tokens.slice(onAt + 1) : [];
  if (targets.length > 0) {
    // 最后一个词是别名；只有一个词时没有别名
    src.relation = targets.length > 1 ? targets.slice(0, -1).join(' ') : targets[0];
    src.alias = targets.length > 1 ? targets[targets.length - 1] : undefined;
  }
}

/** 只在「2 个以上空格 + 键: 」处切开；`Sort Key: a, b` 里的逗号空格不会被动到 */
const PROPERTY_SPLIT_RE = /\s{2,}(?=[A-Za-z][A-Za-z0-9_\- ]*:(?:\s|$))/;

function splitPropertyLine(text: string): string[] {
  return text
    .split(PROPERTY_SPLIT_RE)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function makePgNodeFromText(text: string, ctx: ParseContext, isRoot: boolean): PlanNode {
  // 标题 = 第一个括号注记（cost / actual / never executed）之前的文本
  const cut = text.search(/\s+\((?:cost=|actual\b|never executed\b)/);
  const details: string[] = [];
  const src: PgNodeSource = { id: ctx.nextId(), nodeType: text, details, children: [], isRoot };
  applyPgTitle(src, (cut >= 0 ? text.slice(0, cut) : text).trim());

  const cost = /\(cost=([^)]*)\)/.exec(text);
  const costParts =
    cost === null
      ? null
      : /^([\d.eE+-]+)\.\.([\d.eE+-]+)(?:\s+rows=(\d+))?(?:\s+width=(\d+))?$/.exec(cost[1].trim());
  if (costParts) {
    src.costStart = toNum(costParts[1]);
    src.costTotal = toNum(costParts[2]);
    src.rows = toNum(costParts[3]);
    // JSON 版的 Plan Width 也是属性行，两边保持一致
    if (costParts[4] !== undefined) details.push(`Plan Width: ${costParts[4]}`);
  }
  const actual = /\(actual time=([^)]*)\)/.exec(text);
  const actualParts =
    actual === null
      ? null
      : /^([\d.]+)\.\.([\d.]+)\s+rows=(\d+)(?:\s+loops=(\d+))?$/.exec(actual[1].trim());
  if (actualParts) {
    src.actualTotal = toNum(actualParts[2]);
    src.actualRows = toNum(actualParts[3]);
    src.loops = toNum(actualParts[4]);
  }
  if (/\(never executed\)/.test(text)) details.push('Never Executed: true');
  return makePgNode(ctx, src);
}

/** 行首的 `->`（连同它前后的空白）：带箭头的行是节点行 */
const ARROW_PREFIX = /^(?:\s*->)+\s*/;
/** 「键: 值」形态的行：Trigger / JIT / Settings 等，不是节点 */
const KEY_VALUE_RE = /^[^\s:][^:]*:/;

function parsePgText(lines: string[], ctx: ParseContext): ParsedPlan {
  const roots: PlanNode[] = [];
  /** 当前语句里从根到「最近一个节点」的路径，以及各自的缩进 */
  const path: PlanNode[] = [];
  const indents: number[] = [];
  let planning: number | undefined;
  let execution: number | undefined;

  const addProperty = (text: string, toRoot: boolean): void => {
    const owner = toRoot ? path[0] : path[path.length - 1];
    // 没有节点可归（表头、分隔线）：丢弃
    if (!owner) return;
    for (const part of splitPropertyLine(text)) owner.details.push(part);
  };

  const addNode = (text: string, indent: number): void => {
    // 真实的 PG 输出每个节点行只有一个 `->`，层级靠缩进表达：
    // 缩进不比当前节点深的都是它的兄弟或祖先，先退出去
    while (path.length > 0 && indents[indents.length - 1] >= indent) {
      path.pop();
      indents.pop();
    }
    // 退栈之后才判断是不是根：第二条语句的根不能因为上一条还留在路径上而被当成子节点
    const node = makePgNodeFromText(text, ctx, path.length === 0);
    if (path.length > 0) path[path.length - 1].children.push(node);
    else roots.push(node);
    if (path.length < MAX_DEPTH) {
      path.push(node);
      indents.push(indent);
    }
  };

  for (const line of lines) {
    if (line.trim() === '') continue;

    const arrow = ARROW_PREFIX.exec(line);
    if (arrow) {
      const rest = line.slice(arrow[0].length);
      if (rest !== '') addNode(rest, arrow[0].length);
      continue;
    }

    const text = line.trim();
    const indent = line.length - line.trimStart().length;
    // 带 cost / actual 注记的行一定是节点行（属性行里不会出现括号注记）
    if (
      PG_RANGE_COST_RE.test(text) ||
      /\(actual time=/.test(text) ||
      /\(never executed\)/.test(text)
    ) {
      addNode(text, indent);
      continue;
    }
    // 缩进的属性行归最近的节点
    if (indent > 0) {
      addProperty(text, false);
      continue;
    }

    // 顶层（无缩进）的行：汇总时间，或归到根节点的附加信息
    const time = /^(Planning Time|Execution Time):\s*([\d.]+)\s*ms$/i.exec(text);
    if (time) {
      const value = toNum(time[2]);
      if (value !== undefined) {
        if (time[1].toLowerCase() === 'planning time') {
          planning = addSum(planning, value);
        } else {
          execution = addSum(execution, value);
          // 语句结束：路径收回到根，后面的 JIT 等行归根节点
          if (path.length > 1) {
            path.length = 1;
            indents.length = 1;
          }
        }
      }
      continue;
    }
    // 没有注记的顶层行：认得出节点类型、又不是「键: 值」的是（下一条语句的）根——
    // EXPLAIN (COSTS OFF) 的节点行没有任何注记，只能这样认；其余是 Trigger / JIT / Settings，
    // 以及 `(6 rows)` 这种尾巴，都归到根节点
    if (PG_ROOT_RE.test(text) && !KEY_VALUE_RE.test(text)) addNode(text, 0);
    else addProperty(text, true);
  }

  const plan = finish('pg-text', roots, ctx);
  // 多条语句顺序执行，总耗时相加才有意义：取和
  setDefined(plan.summary, 'planningTimeMs', planning);
  setDefined(plan.summary, 'actualTimeMs', execution);
  summarizePg(plan, roots);
  return plan;
}

/** 多条语句时取各语句根节点的和 */
function summarizePg(plan: ParsedPlan, roots: PlanNode[]): void {
  let totalCost: number | undefined;
  let estimatedRows: number | undefined;
  for (const root of roots) {
    totalCost = addSum(totalCost, root.costTotal);
    estimatedRows = addSum(estimatedRows, root.rows);
  }
  setDefined(plan.summary, 'totalCost', totalCost);
  setDefined(plan.summary, 'estimatedRows', estimatedRows);
  plan.summary.hasActual = roots.some((root) => root.actualTimeTotal !== undefined);
}

// ───────── 瓶颈标签 ─────────

function fullScanSeverity(rows: number, share: number | undefined): PlanSeverity {
  return rows >= FULL_SCAN_ROWS_BAD || (share !== undefined && share >= FULL_SCAN_COST_SHARE)
    ? 'bad'
    : 'warn';
}

function fullScanDetail(rows: number, share: number | undefined): string {
  return `rows=${fmtNum(rows)}${share === undefined ? '' : ` cost=${pct(share)}`}`;
}

function addAmplification(node: PlanNode, scanned: number, kept: number, detail?: string): void {
  if (!(scanned >= FULL_SCAN_ROWS)) return;
  const ratio = kept > 0 ? scanned / kept : Number.POSITIVE_INFINITY;
  if (ratio < AMPLIFY_RATIO) return;
  const ratioText = Number.isFinite(ratio) ? ` (${Math.round(ratio * 100) / 100}x)` : '';
  addFlag(
    node,
    'row-amplification',
    ratio >= AMPLIFY_RATIO_BAD || scanned >= AMPLIFY_SCANNED_BAD ? 'bad' : 'warn',
    (detail ?? `scanned=${fmtNum(scanned)} kept=${fmtNum(kept)}`) + ratioText
  );
}

/** PG 落盘的证据行：external merge、Disk: NkB、Batches: N（N > 1） */
function spillEvidence(details: string[]): string | undefined {
  for (const line of details) {
    if (/^sort method: .*external merge/i.test(line)) return line;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = detailNum([line], key);
    if (key === 'disk' || key === 'disk usage') {
      if (value !== undefined && value > 0) return line;
    } else if (key.endsWith('batches')) {
      if (value !== undefined && value > 1) return line;
    }
  }
  return undefined;
}

function annotateMysql(
  node: PlanNode,
  engine: 'mysql-json' | 'mysql-tabular',
  rootCost: number | undefined
): void {
  // filesort / temporary：JSON 是布尔属性，传统表格在 Extra 里；套在外面的排序 / 分组 / UNION 节点同样适用
  const evidence = (keys: string[], words: string): string | undefined => {
    const line = detailTrueLine(node.details, keys);
    if (line) return line;
    const extra = detailValue(node.details, 'Extra');
    return extra !== undefined && extra.toLowerCase().includes(words)
      ? `Extra: ${extra}`
      : undefined;
  };
  const filesort = evidence(['use_filesort', 'using_filesort'], 'using filesort');
  if (filesort) addFlag(node, 'filesort', 'warn', filesort);
  const temporary = evidence(['using_temporary_table', 'use_temp_table'], 'using temporary');
  if (temporary) addFlag(node, 'temporary', 'warn', temporary);

  if (node.kind !== 'table') return;

  const accessType = node.accessType?.toUpperCase();
  // 派生表 / UNION 结果（表名以 < 开头）上没有索引可言，不算没走索引
  const pseudo = node.title.startsWith('<');
  if (!pseudo && (accessType === 'ALL' || accessType === 'INDEX') && !node.index) {
    const possibleKeys = detailValue(node.details, 'possible_keys');
    addFlag(
      node,
      'no-index',
      'warn',
      possibleKeys
        ? `possible_keys: ${possibleKeys}`
        : accessType
          ? `access_type: ${accessType}`
          : undefined
    );
    // 全表扫描只看 ALL：index 是整条索引扫描
    if (accessType === 'ALL' && node.rows !== undefined && node.rows >= FULL_SCAN_ROWS) {
      const share = costShare(node.costTotal, rootCost);
      addFlag(
        node,
        'full-scan',
        fullScanSeverity(node.rows, share),
        fullScanDetail(node.rows, share)
      );
    }
  }

  if (node.rows === undefined) return;
  if (engine === 'mysql-json') {
    // 扫描行数远多于产出行数
    const produced = detailNum(node.details, 'rows_produced_per_join');
    if (produced !== undefined && produced > 0) addAmplification(node, node.rows, produced);
  } else {
    // 传统表格没有产出行数，filtered 即「扫描的行里留下百分之几」
    const filtered = detailNum(node.details, 'filtered');
    if (filtered !== undefined && filtered <= AMPLIFY_RATIO) {
      addAmplification(
        node,
        node.rows,
        (node.rows * filtered) / 100,
        `rows=${fmtNum(node.rows)} filtered=${fmtNum(filtered)}%`
      );
    }
  }
}

function annotatePg(node: PlanNode, rootCost: number | undefined): void {
  // 按操作类型（标题）判断而不是 kind：最外层节点的 kind 固定是 root
  if (/\bseq scan\b/i.test(node.title) && node.rows !== undefined && node.rows >= FULL_SCAN_ROWS) {
    const share = costShare(node.costTotal, rootCost);
    // PG 的 Seq Scan 没有单独的 no-index：行数够多时和 full-scan 一起给
    addFlag(node, 'no-index', 'warn', `rows=${fmtNum(node.rows)}`);
    addFlag(
      node,
      'full-scan',
      fullScanSeverity(node.rows, share),
      fullScanDetail(node.rows, share)
    );
  }
  if (/(?:^|\s)sort$/i.test(node.title) && node.rows !== undefined && node.rows >= PG_SORT_ROWS) {
    addFlag(node, 'filesort', 'warn', `rows=${fmtNum(node.rows)}`);
  }
  const spill = spillEvidence(node.details);
  if (spill) addFlag(node, 'spill', 'bad', spill);

  // 行放大只在 ANALYZE 下有依据：实际产出和被过滤掉的行数都是实测值
  if (node.actualRows === undefined) return;
  const loops = node.loops ?? 1;
  const ratioOf = (item: { scanned: number; kept: number }): number =>
    item.kept > 0 ? item.scanned / item.kept : Number.POSITIVE_INFINITY;
  let best: { scanned: number; kept: number } | undefined;
  for (const key of ['Rows Removed by Filter', 'Rows Removed by Join Filter']) {
    const removed = detailNum(node.details, key);
    if (removed === undefined || removed <= 0) continue;
    const candidate = {
      scanned: (node.actualRows + removed) * loops,
      kept: node.actualRows * loops,
    };
    if (!best || ratioOf(candidate) > ratioOf(best)) best = candidate;
  }
  if (best) addAmplification(node, best.scanned, best.kept);
}

function annotateSqlite(node: PlanNode): void {
  const scan = sqliteScan(node.title);
  // `SCAN 表`（不带 USING）是全表扫描；带 USING 的是索引扫描，不算。
  // detail 只写表名：虚拟表后面跟着的 `VIRTUAL TABLE INDEX …` 不是表名
  if (node.kind === 'table' && scan && !scan.using) {
    addFlag(node, 'no-index', 'warn', `SCAN ${scan.table.split(/\s+/)[0]}`);
  }
  if (/USE TEMP B-TREE/i.test(node.title)) {
    // detail = FOR 后面的那半句（ORDER BY / RIGHT PART OF ORDER BY / GROUP BY …）
    const purpose = node.title.replace(/^.*USE TEMP B-TREE\s+(?:FOR\s+)?/i, '');
    if (/\bGROUP BY\b|\bDISTINCT\b/i.test(purpose)) addFlag(node, 'temporary', 'warn', purpose);
    else if (/\bORDER BY\b/i.test(purpose)) addFlag(node, 'filesort', 'warn', purpose);
  }
}

function annotateNode(
  node: PlanNode,
  engine: PlanEngine,
  isRoot: boolean,
  rootCost: number | undefined,
  scopeCost: number | undefined,
  selfCost: Map<string, number>
): void {
  switch (engine) {
    case 'mysql-json':
    case 'mysql-tabular':
      annotateMysql(node, engine, rootCost);
      break;
    case 'pg-json':
    case 'pg-text':
      annotatePg(node, rootCost);
      break;
    case 'sqlite':
      annotateSqlite(node);
      break;
    default:
      break;
  }

  // high-cost 只标叶子：join / sort 这类节点的代价是子节点累加出来的，重复标没有意义；
  // 根自己就是整棵树时同理。表格版 / SQLite 没有代价，不标。
  if (isRoot || node.children.length > 0) return;
  const selfCostValue = engine === 'mysql-json' ? selfCost.get(node.id) : node.costTotal;
  const total = engine === 'mysql-json' ? scopeCost : rootCost;
  const share = costShare(selfCostValue, total);
  if (share === undefined || share < HIGH_COST_WARN) return;
  addFlag(
    node,
    'high-cost',
    share >= HIGH_COST_BAD ? 'bad' : 'warn',
    `cost=${fmtNum(selfCostValue ?? 0)} of ${fmtNum(total ?? 0)} (${pct(share)})`
  );
}

function annotateTree(root: PlanNode, engine: PlanEngine, selfCost: Map<string, number>): void {
  // 慢节点只在 EXPLAIN ANALYZE 下、且整条语句本身够慢时才标
  const slowRootTime =
    root.actualTimeTotal !== undefined && root.actualTimeTotal >= SLOW_ROOT_MS
      ? root.actualTimeTotal
      : undefined;

  const visit = (node: PlanNode, inherited: number | undefined, isRoot: boolean): void => {
    // MySQL JSON：表节点不会是别的表节点的祖先，所以「最近的带代价祖先」就是它所在的查询块；
    // PG 的 join / sort 也带代价，必须用根节点的
    const scope =
      engine === 'mysql-json' && node.kind !== 'table' && node.costTotal !== undefined
        ? node.costTotal
        : inherited;
    annotateNode(node, engine, isRoot, root.costTotal, scope, selfCost);
    // 只标满足条件的最深节点：子节点里也有够慢的就交给子节点，免得整条链都是同一个标签
    if (
      node.actualTimeTotal !== undefined &&
      slowRootTime !== undefined &&
      node.actualTimeTotal >= slowRootTime * SLOW_SHARE &&
      !node.children.some(
        (child) =>
          child.actualTimeTotal !== undefined && child.actualTimeTotal >= slowRootTime * SLOW_SHARE
      )
    ) {
      addFlag(
        node,
        'slow-actual',
        'bad',
        `actual=${fmtNum(node.actualTimeTotal)}ms of ${fmtNum(slowRootTime)}ms (${pct(
          node.actualTimeTotal / slowRootTime
        )})`
      );
    }
    for (const child of node.children) visit(child, scope, false);
    // 子树都标完之后再排：同 severity 的标签按声明顺序，bad 在前（界面照着数组顺序显示即可）
    node.flags.sort(compareFlags);
  };
  visit(root, root.costTotal, true);
}

/** 标签的展示顺序，同 PlanFlag 的声明顺序 */
const FLAG_ORDER: PlanFlag[] = [
  'full-scan',
  'no-index',
  'filesort',
  'temporary',
  'spill',
  'high-cost',
  'row-amplification',
  'slow-actual',
];

function compareFlags(a: PlanFlagInfo, b: PlanFlagInfo): number {
  if (a.severity !== b.severity) return a.severity === 'bad' ? -1 : 1;
  return FLAG_ORDER.indexOf(a.flag) - FLAG_ORDER.indexOf(b.flag);
}

function collectHotspots(roots: PlanNode[]): Array<{ nodeId: string; flag: PlanFlagInfo }> {
  interface Entry {
    nodeId: string;
    flag: PlanFlagInfo;
    severity: number;
    share: number;
    order: number;
  }
  const entries: Entry[] = [];
  let order = 0;
  const visit = (node: PlanNode, rootCost: number | undefined): void => {
    // 没有代价的排后面
    const share = costShare(node.costTotal, rootCost) ?? -1;
    for (const flag of node.flags) {
      entries.push({
        nodeId: node.id,
        flag,
        severity: flag.severity === 'bad' ? 0 : 1,
        share,
        order: order++,
      });
    }
    for (const child of node.children) visit(child, rootCost);
  };
  for (const root of roots) visit(root, root.costTotal);
  // Array.prototype.sort 本身是稳定的，order 只是把这一点写明
  return entries
    .sort((a, b) => a.severity - b.severity || b.share - a.share || a.order - b.order)
    .map((entry) => ({ nodeId: entry.nodeId, flag: entry.flag }));
}

// ───────── 树的遍历 ─────────

/** 先序遍历（深度优先）：先访问节点本身，再按顺序访问各子树。depth 从 0 起 */
export function walkPlan(roots: PlanNode[], visit: (node: PlanNode, depth: number) => void): void {
  const seen = new Set<PlanNode>();
  const stack: Array<{ node: PlanNode; depth: number }> = [];
  const list = Array.isArray(roots) ? roots : [];
  // 倒着压栈，弹出来的顺序就是原来的顺序
  for (let index = list.length - 1; index >= 0; index -= 1) {
    stack.push({ node: list[index], depth: 0 });
  }
  while (stack.length > 0) {
    const top = stack.pop();
    if (!top) break;
    // 界面传进来的树万一有环，不能转不出来
    if (!top.node || seen.has(top.node)) continue;
    seen.add(top.node);
    visit(top.node, top.depth);
    const children = Array.isArray(top.node.children) ? top.node.children : [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], depth: top.depth + 1 });
    }
  }
}

/** 按 id 找节点 */
export function findPlanNode(roots: PlanNode[], id: string): PlanNode | undefined {
  let found: PlanNode | undefined;
  walkPlan(roots, (node) => {
    if (found === undefined && node.id === id) found = node;
  });
  return found;
}
