export type DatabaseType =
  | 'mysql'
  | 'postgresql'
  | 'sqlite'
  | 'sqlserver'
  | 'oracle'
  | 'mariadb'
  | 'dameng'
  | 'kingbase'
  | 'highgo'
  | 'vastbase'
  | 'clickhouse'
  | 'tdengine'
  | 'redis'
  | 'mongodb'
  | 'tidb'
  | 'cockroachdb'
  | 'oceanbase'
  | 'opengauss'
  | 'doris'
  | 'starrocks'
  | 'valkey'
  | 'elasticsearch'
  | 'influxdb'
  | 'gaussdb'
  | 'redshift'
  | 'greenplum'
  | 'timescaledb'
  | 'memcached'
  | 'couchdb'
  | 'meilisearch';

export type ConnectionStatus = 'connected' | 'disconnected' | 'loading';

export interface ConnectionInput {
  id?: string;
  name: string;
  db_type: DatabaseType;
  host: string;
  port: number;
  username: string;
  password?: string;
  database?: string;
  group_id?: string;
  color?: string;
  // SSH 隧道配置
  ssh_enabled?: boolean;
  ssh_host?: string;
  ssh_port?: number;
  ssh_username?: string;
  ssh_auth_method?: 'password' | 'key';
  ssh_password?: string;
  ssh_private_key_path?: string;
  ssh_passphrase?: string;
  // SSL/TLS 配置
  ssl_enabled?: boolean;
  ssl_ca_path?: string;
  ssl_cert_path?: string;
  ssl_key_path?: string;
  ssl_skip_verify?: boolean;
  /** 环境标签：prod / staging / test / dev，空串为未设置 */
  environment?: string;
  /** 只读保护：开启后在后端拦截所有写操作 */
  read_only?: boolean;
}

export interface ConnectionOutput {
  id: string;
  name: string;
  db_type: DatabaseType;
  host: string;
  port: number;
  username: string;
  database?: string;
  group_id?: string;
  status: ConnectionStatus;
  color?: string;
  environment?: string;
  read_only?: boolean;
  /** SSH/SSL 非机密配置（编辑对话框回显用；机密凭据不随连接返回） */
  ssh_enabled?: boolean;
  ssh_host?: string;
  ssh_port?: number;
  ssh_username?: string;
  ssh_auth_method?: string;
  ssh_private_key_path?: string;
  ssl_enabled?: boolean;
  ssl_ca_path?: string;
  ssl_cert_path?: string;
  ssl_key_path?: string;
}

export interface GroupInput {
  id?: string;
  name: string;
  icon: string;
  color: string;
  parent_id?: string;
}

export interface GroupOutput {
  id: string;
  name: string;
  icon: string;
  color: string;
  parent_id?: string;
}

export interface TableInfo {
  table_name: string;
  table_type: string;
  schema?: string;
  row_count?: number;
  comment?: string;
  engine?: string;
  data_size?: string;
  index_size?: string;
  create_time?: string;
  update_time?: string;
  collation?: string;
}

export interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_key?: string;
  column_default?: string;
  extra?: string;
  comment?: string;
}

export interface IndexInfo {
  index_name: string;
  column_name: string;
  is_unique: boolean;
  is_primary: boolean;
  seq_in_index: number;
}

export interface ForeignKeyInfo {
  constraint_name: string;
  column_name: string;
  referenced_table: string;
  referenced_column: string;
}

export interface TriggerInfo {
  name: string;
  event: string;
  timing: string;
  table: string;
}

export interface SequenceInfo {
  sequence_name: string;
  data_type: string;
  start_value: string;
  minimum_value: string;
  maximum_value: string;
  increment: string;
  cycle_option: string;
}

/** 树上「存储过程 / 函数 / 触发器 / 序列」四个目录对应的那一类对象 */
export type RoutineKind = 'procedure' | 'function' | 'trigger' | 'sequence';

/** 对象页当前列的是哪一类：表、视图，或上面四类之一 */
export type ObjectTypeFilter = 'all' | 'table' | 'view' | RoutineKind;

export interface CheckConstraintInfo {
  constraint_name: string;
  check_clause: string;
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  rows_affected?: number;
  error?: string;
  execution_time_ms?: number;
  /** 后端因 maxRows 提前停止扫描：还有更多行未返回 */
  truncated?: boolean;
}

/** 脚本批量执行结果（ExecuteScriptBatch）：逐语句结果，错误在对应条目的 error */
export interface ScriptResult {
  results: QueryResult[];
  cancelled?: boolean;
  total_time_ms?: number;
}

export interface DatabaseObject {
  type: 'table' | 'view' | 'procedure' | 'function' | 'trigger';
  name: string;
  schema?: string;
  comment?: string;
}

// ── AI 对话历史（backend/localdb.AIChatSession / AIChatMessage） ──

/** 对话会话：时间戳为 RFC3339 字符串（纳秒精度） */
export interface AIChatSession {
  id: string;
  title: string;
  connection_id?: string | null;
  context_json: string;
  created_at: string;
  updated_at: string;
}

/** 持久化的对话消息 */
export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: string;
  error?: string;
  elapsed_ms?: number | null;
  attached_sql?: string;
}

/** 一次批量写入：upserts 按 id 插入或覆盖，deletes 按 id 删除 */
export interface AIChatMessageBatch {
  upserts: StoredChatMessage[];
  deletes: string[];
}

// ── ER 图（backend/models/er.go） ──

export interface ERColumn {
  name: string;
  data_type: string;
  nullable: boolean;
  is_pk: boolean;
  comment?: string;
}

/** ER 图里的表节点。id 在 PG 系下是 "schema.table"，其余是表名 */
export interface ERTable {
  id: string;
  name: string;
  schema?: string;
  comment: string;
  columns: ERColumn[];
}

/** 一条外键关系（复合外键按列拆成多条，seq 是列在约束里的顺序） */
export interface EREdge {
  name?: string;
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
  seq: number;
}

export interface ERDiagram {
  tables: ERTable[];
  edges: EREdge[];
  warnings?: string[];
  /** 走了通用路径（逐表查外键，较慢） */
  slow_path?: boolean;
}

// ── 数据对比（backend/models/data_compare.go） ──

export interface DataCompareRequest {
  source_connection_id: string;
  source_database?: string;
  source_table: string;
  target_connection_id: string;
  target_database?: string;
  target_table: string;
  /** 匹配行用的键；留空用源表主键 */
  key_columns?: string[];
  /** 每侧最多读取的行数 */
  max_rows?: number;
  /** 生成的同步语句上限 */
  max_statements?: number;
}

/** 单元格的展示值（后端已转成文本并限长） */
export interface DataCompareCell {
  is_null: boolean;
  value: string;
}

export interface DataCompareRow {
  key: Record<string, DataCompareCell>;
  /** 仅在源表的行带整行内容 */
  row?: Record<string, DataCompareCell>;
}

export interface DataCompareChange {
  column: string;
  source: DataCompareCell;
  target: DataCompareCell;
}

export interface DataCompareModified {
  key: Record<string, DataCompareCell>;
  changes: DataCompareChange[];
}

export interface DataCompareResult {
  key_columns: string[];
  compare_columns: string[];
  source_only_columns: string[];
  target_only_columns: string[];
  source_rows: number;
  target_rows: number;
  same_count: number;
  modified_count: number;
  source_only_count: number;
  target_only_count: number;
  /** 任一侧超过行数上限提前停止：上面的数字只是已读取部分的 */
  truncated: boolean;
  warnings: string[];
  modified: DataCompareModified[];
  source_only: DataCompareRow[];
  target_only: DataCompareRow[];
  /** 同步 SQL：把目标表改成和源表一致。只生成，不执行 */
  sql: string;
  sql_counts: { update: number; insert: number; delete: number };
  sql_truncated: boolean;
}

// ── Redis（backend/api/redis.go） ──

export interface RedisDatabaseInfo {
  index: number;
  name: string;
  keys: number;
  expires: number;
}

export interface RedisKeySummary {
  key: string;
  type: string;
  ttl: number; // 秒；-1 永不过期，-2 不存在
}

export interface RedisScanRequest {
  connection_id: string;
  db: number;
  pattern?: string;
  key_type?: string;
  cursor: number;
  count?: number;
}

export interface RedisScanResponse {
  keys: RedisKeySummary[];
  cursor: number;
  has_more: boolean;
  db_size: number;
  error?: string;
}

export interface RedisHashEntry {
  field: string;
  value: string;
}

export interface RedisZSetMember {
  member: string;
  score: number;
}

export interface RedisStreamEntry {
  id: string;
  fields: Record<string, string>;
}

export interface RedisKeyValue {
  key: string;
  type: string;
  ttl: number;
  encoding?: string;
  memory_bytes?: number;
  length: number;
  string_value?: string;
  hash_entries?: RedisHashEntry[];
  list_items?: string[];
  set_members?: string[];
  zset_members?: RedisZSetMember[];
  stream_entries?: RedisStreamEntry[];
  error?: string;
}

export interface RedisSetKeyRequest {
  connection_id: string;
  db: number;
  key: string;
  type: string;
  ttl: number;
  string_value?: string;
  hash_entries?: RedisHashEntry[];
  list_items?: string[];
  set_members?: string[];
  zset_members?: RedisZSetMember[];
  stream_fields?: Record<string, string>;
}

export interface RedisMutateKeyRequest {
  connection_id: string;
  db: number;
  key: string;
  action:
    | 'hset'
    | 'hdel'
    | 'lpush'
    | 'rpush'
    | 'lset'
    | 'lrem'
    | 'sadd'
    | 'srem'
    | 'zadd'
    | 'zrem'
    | 'xadd'
    | 'xdel';
  field?: string;
  value?: string;
  index?: number;
  score?: number;
  fields?: Record<string, string>;
  entry_id?: string;
}

export interface RedisCommandResponse {
  output: string;
  raw?: unknown;
  execution_time_ms: number;
  error?: string;
}

// ── MongoDB（backend/api/mongodb.go） ──

export interface MongoDocument {
  id_json: string;
  json: string;
  doc: Record<string, unknown>;
}

export interface MongoFindRequest {
  connection_id: string;
  database: string;
  collection: string;
  filter?: string;
  sort?: string;
  projection?: string;
  skip: number;
  limit: number;
}

export interface MongoFindResponse {
  documents: MongoDocument[];
  columns: string[];
  total: number;
  execution_time_ms: number;
  error?: string;
}

export interface MongoInsertResponse {
  inserted_count: number;
  inserted_ids?: string[];
  error?: string;
}

export interface MongoCommandResponse {
  output: string;
  documents?: MongoDocument[];
  columns?: string[];
  execution_time_ms: number;
  error?: string;
}

// ── Elasticsearch（backend/api/elasticsearch.go） ──

export interface ESIndexInfo {
  index: string;
  health: string;
  status: string;
  docs_count: number;
  store_size: string;
  pri_shards: number;
  rep_shards: number;
  is_system: boolean;
}

export interface ESDocument {
  id: string;
  index: string;
  score: number;
  source_json: string;
  source: Record<string, unknown>;
}

export interface ESSearchRequest {
  connection_id: string;
  index: string;
  query_json?: string;
  from: number;
  size: number;
}

export interface ESSearchResponse {
  hits: ESDocument[];
  columns: string[];
  total: number;
  took_ms: number;
  execution_time_ms: number;
  error?: string;
}

export interface ESMappingField {
  name: string;
  type: string;
}

export interface ESMappingResponse {
  index: string;
  mapping_json: string;
  settings_json: string;
  fields: ESMappingField[];
  error?: string;
}

export interface ESRequestResponse {
  status_code: number;
  body: string;
  execution_time_ms: number;
  error?: string;
}

// ── NoSQL 文件导入导出（backend/api/mongo_transfer.go、es_transfer.go、redis_transfer.go） ──
// 选项类的字段名沿用后端 JSON 标签（camelCase），结果类沿用 snake_case

/** 文件导出结果（MongoDB / Elasticsearch / Redis 共用） */
export interface TransferResult {
  path: string;
  /** 导出的文档 / 命中条数 / 键数 */
  rows: number;
  bytes: number;
  duration_ms: number;
  /** 因 Limit / MaxDocs 提前停止 */
  truncated: boolean;
}

/** 文件导入结果（MongoDB / Redis 共用） */
export interface ImportResult {
  path: string;
  /** 文件里的记录数 */
  read: number;
  inserted: number;
  /** upsert 命中并更新的条数 */
  modified: number;
  failed: number;
  duration_ms: number;
  /** 最多保留前 20 条，带行号 */
  errors: string[];
  /** 导入被中止、目标保持原样：只在 dropFirst 时出现 */
  aborted: boolean;
}

export interface MongoExportOptions {
  /** JSON / Extended JSON 查询文档，空 = 全部 */
  filter: string;
  /** JSON 投影，空 = 全部字段 */
  projection: string;
  /** JSON 排序文档，如 {"createdAt":-1} */
  sort: string;
  /** 0 = 不限 */
  limit: number;
  /** jsonl | json | csv */
  format: string;
}

export interface MongoImportOptions {
  path: string;
  /** 空 = 按文件内容自动识别 | jsonl | json | csv */
  format: string;
  /** insert（默认） | upsert */
  mode: string;
  /** upsert 的匹配字段，默认 ["_id"] */
  upsertKeys: string[] | null;
  /** 出错即停；默认 false：跳过出错文档继续 */
  stopOnError: boolean;
  /** 导入完成后用导入的数据替换整个集合（先导进临时集合，全部成功才对调） */
  dropFirst: boolean;
  /** 默认 500，夹到 1..5000 */
  batchSize: number;
}

export interface ESExportOptions {
  /** 查询 DSL 的 query 子句，空 = match_all */
  query: string;
  /** true 时每行只输出 _source */
  sourceOnly: boolean;
  /** 0 = 不限 */
  maxDocs: number;
  /** 默认 1000，夹到 1..10000 */
  batchSize: number;
}

export interface ESReindexOptions {
  /** 源端过滤的 query 子句 */
  query: string;
  /** 空 = index | create */
  destOpType: string;
  /** ingest pipeline */
  pipeline: string;
  /** proceed（默认） | abort */
  conflicts: string;
  /** 默认 1000 */
  batchSize: number;
  requireAlias: boolean;
}

export interface ESReindexHandle {
  taskId: string;
}

export interface ESReindexTaskStatus {
  taskId: string;
  completed: boolean;
  total: number;
  created: number;
  updated: number;
  noops: number;
  versionConflicts: number;
  /** 失败条数 */
  failures: number;
  /** 完成时的总耗时 */
  tookMs: number;
  /** 未完成时的已运行时间 */
  runningTimeMs: number;
  /** 任务级错误（已完成但失败时），没有就是空串 */
  error: string;
}

/**
 * 可取消的后端调用：cancel() 让这个 promise 立刻以取消结束（拒绝，err.name === 'CancelError'），
 * 同时通知后端停掉那次调用。只有走 Ctx 绑定的方法才会真的停，见 api 里的导出 / 导入封装
 */
export type CancellableTask<T> = Promise<T> & { cancel(): void };

export interface RedisExportOptions {
  db: number;
  /** 默认 *；keys 非空时忽略 */
  pattern: string;
  /** 指定键名（与 pattern 二选一，优先） */
  keys: string[] | null;
  /** json（默认，可再导入） | commands（RESTORE 命令脚本） */
  format: string;
  /** null = 默认 true：导出 TTL，commands 格式里写 EXPIRE */
  includeTtl: boolean | null;
  /** 0 = 不限 */
  limit: number;
  /** 单个集合类键最多导出的元素个数，0 = 不限 */
  maxElementsPerKey: number;
}

export interface RedisImportOptions {
  path: string;
  db: number;
  /** overwrite（默认） | skip */
  mode: string;
  /** 导入前 FLUSHDB 该库 */
  flushDb: boolean;
  /** file（默认，按文件里记录的 ttl 还原） | keep（沿用目标已有键的 ttl） | none */
  ttlMode: string;
  /** 默认 200，夹到 1..5000 */
  batchSize: number;
}

export interface RedisBigKey {
  key: string;
  /** string / list / set / zset / hash / stream */
  type: string;
  encoding: string;
  /** 元素个数（string 为字节数） */
  elements: number;
  /** 估算字节数 */
  bytes: number;
  /** MEMORY USAGE 的结果；未启用或取不到为 0 */
  memory: number;
  /** 秒；-1 = 永不过期 */
  ttl: number;
}

export interface RedisBigKeyOptions {
  db: number;
  pattern: string;
  /** SCAN 的 COUNT，默认 1000 */
  sampleCount: number;
  /** 默认 100，夹到 1..1000 */
  topN: number;
  /** null = 默认 true：逐键 MEMORY USAGE；false 只按元素个数 / 字节数估 */
  useMemory: boolean | null;
  /** 0 = 不限；扫到这么多键就停 */
  maxKeys: number;
}

export interface RedisBigKeyTypeStat {
  type: string;
  count: number;
  bytes: number;
  memory: number;
}

export interface RedisBigKeyResult {
  keys: RedisBigKey[];
  byType: RedisBigKeyTypeStat[];
  scanned: number;
  /** 因 maxKeys 提前停止 */
  truncated: boolean;
  /** 认不出 / 读取失败而跳过的键数 */
  skipped: number;
  duration_ms: number;
  /** 给人看的说明，如「MEMORY USAGE 不可用，已按元素大小统计」 */
  note: string;
}

// ── Redis 慢日志（backend/api/redis_slowlog.go） ──

export interface RedisSlowLogEntry {
  id: number;
  /** Unix 秒 */
  timestamp: number;
  durationMs: number;
  /** 命令和参数，超长截到 500 字符 */
  command: string;
  client?: string;
  name?: string;
}

export interface RedisSlowLogResult {
  entries: RedisSlowLogEntry[];
  /** 慢日志被关掉或条数上限为 0 */
  disabled: boolean;
  /** slowlog-max-len */
  limit: number;
}

// ── 实时监控（backend/api/monitor_metrics.go） ──

export interface MonitorMetric {
  /** 标准指标 key（connections.active、memory.used_bytes…）或 <组>.<名字> 的扩展 key */
  key: string;
  value: number;
  /** 空 = 个数 | bytes | ms | seconds | ratio（0..1） */
  unit: string;
}

export interface MonitorInfoRow {
  key: string;
  value: string;
}

export interface MonitorSample {
  dbType: string;
  sampledAtMs: number;
  supported: boolean;
  unsupportedReason?: string;
  gauges: MonitorMetric[];
  counters: MonitorMetric[];
  info: MonitorInfoRow[];
  warnings: string[];
}

export interface MonitorActivity {
  supported: boolean;
  unsupportedReason?: string;
  columns: string[];
  rows: string[][];
  truncated: boolean;
  warnings: string[];
}

// ── InfluxDB（backend/api/influxdb.go） ──

export interface InfluxBucketInfo {
  id: string;
  name: string;
  org_id?: string;
  type?: string;
  retention_seconds: number;
}

export interface InfluxQueryResponse {
  columns: string[];
  rows: string[][];
  raw_csv?: string;
  execution_time_ms: number;
  error?: string;
}

// ── Memcached（backend/api/memcached.go） ──

export interface MemcachedKeyMeta {
  key: string;
  size: number;
  exp: number;
  slab_id: number;
  cas?: number;
}

export interface MemcachedListKeysResponse {
  keys: MemcachedKeyMeta[];
  total_items: number;
  error?: string;
}

export interface MemcachedItem {
  key: string;
  value: string;
  flags: number;
  bytes: number;
  cas?: number;
  found: boolean;
}

export interface MemcachedSetKeyRequest {
  connection_id: string;
  key: string;
  value: string;
  flags?: number;
  ttl?: number;
}

export interface MemcachedCommandResponse {
  output: string;
  execution_time_ms: number;
  error?: string;
}

// ── CouchDB（backend/api/couchdb.go） ──

export interface CouchDBDatabaseInfo {
  name: string;
  doc_count: number;
  doc_del_count: number;
  disk_size: number;
  is_system: boolean;
}

export interface CouchDBDocument {
  id: string;
  rev?: string;
  doc: Record<string, unknown>;
  doc_json: string;
}

export interface CouchDBDocsResponse {
  documents: CouchDBDocument[];
  columns: string[];
  total: number;
  execution_time_ms: number;
  error?: string;
}

export interface CouchDBPutDocResponse {
  id: string;
  rev: string;
  error?: string;
}

export interface CouchDBRequestResponse {
  status_code: number;
  body: string;
  execution_time_ms: number;
  error?: string;
}

// ── Meilisearch（backend/api/meilisearch.go） ──

export interface MeiliIndexInfo {
  uid: string;
  primary_key?: string;
  number_of_documents: number;
  is_indexing: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface MeiliHit {
  id: string;
  doc: Record<string, unknown>;
  doc_json: string;
}

export interface MeiliSearchRequest {
  connection_id: string;
  index: string;
  query?: string;
  filter?: string;
  sort?: string[];
  offset?: number;
  limit?: number;
}

export interface MeiliSearchResponse {
  hits: MeiliHit[];
  columns: string[];
  estimated_total_hits: number;
  processing_time_ms: number;
  execution_time_ms: number;
  error?: string;
}

export interface MeiliRequestResponse {
  status_code: number;
  body: string;
  execution_time_ms: number;
  error?: string;
}

// ── 数据库备份与恢复（backend/api/backup.go） ──

export interface BackupToolCheckResponse {
  available: boolean;
  path?: string;
  builtin_supported?: boolean;
  cli_available?: boolean;
  cli_path?: string;
  cli_tool_name?: string;
  restore_cli_available?: boolean;
  restore_cli_path?: string;
  restore_cli_tool_name?: string;
  default_ext?: string;
  error?: string;
}

export interface BackupOptions {
  connection_id: string;
  database: string;
  tables?: string[];
  include_structure: boolean;
  include_data: boolean;
  include_drop: boolean;
  include_views: boolean;
  compress: boolean;
  engine?: 'auto' | 'builtin' | 'cli';
  file_path: string;
}

export interface BackupProgress {
  phase: 'preparing' | 'running' | 'done';
  current: number;
  total: number;
  current_object?: string;
  rows_processed: number;
  bytes_written: number;
}

export interface BackupResult {
  file_path: string;
  engine_used: string;
  tables_backed_up: number;
  rows_written: number;
  bytes_written: number;
  elapsed_ms: number;
  compressed: boolean;
  warnings?: string[];
}

export interface RestoreOptions {
  connection_id: string;
  database: string;
  file_path: string;
  engine?: 'auto' | 'builtin' | 'cli';
  stop_on_error: boolean;
  drop_existing: boolean;
}

export interface RestoreProgress {
  phase: 'preparing' | 'running' | 'done';
  bytes_read: number;
  total_bytes: number;
  statements_executed: number;
  statements_failed: number;
  current_object?: string;
}

export interface RestoreResult {
  engine_used: string;
  statements_executed: number;
  statements_failed: number;
  documents_restored?: number;
  elapsed_ms: number;
  warnings?: string[];
  errors?: string[];
}

export interface OperationHistoryRecord {
  id: string;
  connection_id: string;
  connection_name?: string;
  db_type?: string;
  database_name?: string;
  action: string;
  detail?: string;
  duration_ms?: number;
  affected_rows?: number;
  success: boolean;
  error_message: string;
  created_at: string;
}

export interface LogFileInfo {
  name: string;
  size: number;
  mod_time: string;
  active: boolean;
}

export interface ReadLogFileRequest {
  filename?: string;
  level?: string;
  keyword?: string;
  limit?: number;
}

export interface LogLineEntry {
  line_no: number;
  timestamp: string;
  level: string;
  message: string;
  raw: string;
}

export interface ReadLogFileResult {
  filename: string;
  file_size: number;
  total_lines: number;
  matched_lines: number;
  truncated: boolean;
  entries: LogLineEntry[];
}
