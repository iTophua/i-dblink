import { Browser, Events } from '@wailsio/runtime';
import {
  BackupDatabase,
  BackupDatabaseWithOptions,
  BatchImport,
  BeginTransaction,
  CancelBackupRestore,
  CancelDumpSQL,
  CancelUpdateDownload,
  CheckBackupTool,
  CheckForUpdate,
  ClearConnectionHistory,
  ClearOldLogFiles,
  CommitTransaction,
  CompareSchema,
  ConnectDatabase,
  CancelDatabaseConnect,
  CreateUser,
  DeleteConnection,
  DeleteGroup,
  DeleteSnippet,
  DisconnectAllConnections,
  DisconnectDatabase,
  DownloadUpdate,
  DumpDatabaseToFile,
  DropDatabase,
  DropTable,
  DropUser,
  DropView,
  ExecuteDDL,
  ExecuteQuery,
  ExecuteQueryLimited,
  ExecuteScriptBatch,
  CancelScriptBatch,
  GetAllColumns,
  GetAppVersion,
  GetColumns,
  GetConnectionHistory,
  GetConnections,
  GetConnectionPassword,
  GetConnectionSSHCredentials,
  GetDatabaseDDL,
  GetDatabases,
  GetEvents,
  GetForeignKeys,
  GetFunctionBody,
  GetLogLevel,
  ListLogFiles,
  ReadLogFile,
  SetLogLevel,
  SetConnectionOptions,
  GetFunctions,
  GetGroups,
  GetIndexes,
  GetPendingUpdate,
  GetProcedureBody,
  GetProcedures,
  GetReleaseHistory,
  GetRoutines,
  GetServerInfo,
  GetServerStatus,
  GetSnippets,
  GetTableDDL,
  GetTablePrivileges,
  GetTables,
  GetTablesCategorized,
  GetTableStructure,
  GetTransactionStatus,
  GetTriggers,
  GetUserPrivileges,
  GetUsers,
  GrantPrivilege,
  InstallPendingUpdate,
  InstallUpdate,
  MaintainTable,
  QuitApp,
  RenameTable,
  RestoreDatabase,
  RestoreDatabaseWithOptions,
  RevokePrivilege,
  RollbackTransaction,
  SaveBackupFileDialog,
  SaveConnection,
  SaveGroup,
  SaveSnippet,
  StageUpdate,
  StreamExportTable,
  ReadSqlFile,
  SetCloseGuardState,
  SetMenuLanguage,
  SetShortcutRecording,
  ShowDevTools,
  OpenBackupFileDialog,
  OpenResultPopup,
  SaveSqlFileDialog,
  SaveStartupTheme,
  WriteSqlFile,
  ReadImportFile,
  TakePendingOpenFile,
  TestConnection,
  TruncateTable,
  UpdateConnectionPassword,
  SaveFavorite,
  GetFavorites,
  DeleteFavorite,
  ExportConnections,
  ExportConnectionsByID,
  ImportConnections,
  ImportNavicatConnections,
  GetProcessList,
  KillProcess,
  GetSequences,
  ResetSequence,
  GetSchemas,
  CreateSchema,
  DropSchema,
  GetCheckConstraints,
  RedisListDatabases,
  RedisScanKeys,
  RedisGetKey,
  RedisSetKey,
  RedisMutateKey,
  RedisSetTTL,
  RedisRenameKey,
  RedisDeleteKeys,
  RedisFlushDB,
  RedisExecuteCommand,
  MongoFindDocuments,
  MongoInsertDocument,
  MongoUpdateDocument,
  MongoDeleteDocuments,
  MongoAggregate,
  MongoCreateCollection,
  MongoRunCommand,
  ESListIndices,
  ESSearch,
  ESGetMapping,
  ESPutDocument,
  ESDeleteDocument,
  ESCreateIndex,
  ESDeleteIndex,
  ESRequest,
  GetMonitorSample,
  GetMonitorActivity,
  CancelMonitorOperation,
  GetRedisSlowLog,
  RedisExportKeysToFileCtx,
  RedisImportFileCtx,
  RedisAnalyzeBigKeysCtx,
  MongoExportCollectionToFileCtx,
  MongoImportFileCtx,
  ESExportIndexToFileCtx,
  ESReindexCtx,
  ESGetTaskStatusCtx,
  ESCancelTaskCtx,
  InfluxListBuckets,
  InfluxListMeasurements,
  InfluxQuery,
  InfluxWrite,
  MemcachedListKeys,
  MemcachedGetKey,
  MemcachedSetKey,
  MemcachedDeleteKey,
  MemcachedStats,
  MemcachedFlushAll,
  MemcachedExecuteCommand,
  CouchDBListDatabases,
  CouchDBCreateDatabase,
  CouchDBDeleteDatabase,
  CouchDBListDocs,
  CouchDBFind,
  CouchDBPutDoc,
  CouchDBDeleteDoc,
  CouchDBRequest,
  MeiliListIndices,
  MeiliCreateIndex,
  MeiliDeleteIndex,
  MeiliSearch,
  MeiliPutDocuments,
  MeiliDeleteDocument,
  MeiliGetSettings,
  MeiliUpdateSettings,
  MeiliRequest,
} from '../../bindings/idblink/backend/app';
import type {
  ConnectionOutput,
  GroupInput,
  GroupOutput,
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  QueryResult,
  ScriptResult,
  AIChatSession,
  StoredChatMessage,
  AIChatMessageBatch,
  ERDiagram,
  DataCompareRequest,
  DataCompareResult,
  RedisDatabaseInfo,
  RedisScanRequest,
  RedisScanResponse,
  RedisKeyValue,
  RedisSetKeyRequest,
  RedisMutateKeyRequest,
  RedisCommandResponse,
  MongoFindRequest,
  MongoFindResponse,
  MongoInsertResponse,
  MongoCommandResponse,
  ESIndexInfo,
  ESSearchRequest,
  ESSearchResponse,
  ESMappingResponse,
  ESRequestResponse,
  CancellableTask,
  TransferResult,
  ImportResult,
  MongoExportOptions,
  MongoImportOptions,
  ESExportOptions,
  ESReindexOptions,
  ESReindexHandle,
  ESReindexTaskStatus,
  RedisExportOptions,
  RedisImportOptions,
  RedisBigKeyOptions,
  RedisBigKeyResult,
  RedisSlowLogResult,
  MonitorSample,
  MonitorActivity,
  InfluxBucketInfo,
  InfluxQueryResponse,
  MemcachedListKeysResponse,
  MemcachedItem,
  MemcachedSetKeyRequest,
  MemcachedCommandResponse,
  CouchDBDatabaseInfo,
  CouchDBDocsResponse,
  CouchDBPutDocResponse,
  CouchDBRequestResponse,
  MeiliIndexInfo,
  MeiliSearchRequest,
  MeiliSearchResponse,
  MeiliRequestResponse,
  BackupToolCheckResponse,
  BackupOptions,
  BackupResult,
  RestoreOptions,
  RestoreResult,
} from '../types/api';

/**
 * v2 EventsOn 兼容层：v3 的 Events.On 回调收到 WailsEvent（.name/.data），此处解包出 data。
 * 返回取消订阅函数（v2 行为一致）。
 */
export function EventsOn<T = unknown>(name: string, cb: (data: T) => void): () => void {
  return Events.On(name, (ev) => cb(ev.data as T));
}
export { ConnectDatabase, DisconnectDatabase, UpdateConnectionPassword };

export interface TablesResult {
  tables: TableInfo[];
  views: TableInfo[];
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_notes: string;
  download_url: string;
  asset_name?: string;
  asset_url?: string;
  asset_size?: number;
  checksum_url?: string;
  can_auto_install: boolean;
  install_mode: 'replace_restart' | 'run_installer' | 'manual' | string;
  published_at: string;
}

export interface UpdateDownloadProgress {
  phase: 'downloading' | 'verifying' | 'ready' | 'error' | 'cancelled';
  downloaded: number;
  total: number;
  percent: number;
  speed_bytes: number;
  file_path?: string;
  verified?: boolean;
  error?: string;
}

export interface DownloadUpdateResult {
  file_path: string;
  asset_name: string;
  verified: boolean;
  can_auto_install: boolean;
  install_mode: 'replace_restart' | 'run_installer' | 'manual' | string;
}

export interface InstallUpdateResult {
  action: 'restarting' | 'launching_installer' | 'opened_installer' | 'revealed' | string;
  message?: string;
}

export interface PendingUpdateInfo {
  version: string;
  asset_name: string;
  file_path: string;
  verified: boolean;
  can_auto_install: boolean;
  install_mode: 'replace_restart' | 'run_installer' | 'manual' | string;
  ready_at: string;
}

export interface ReleaseNoteItem {
  tag_name: string;
  name: string;
  body: string;
  published_at: string;
  html_url: string;
  prerelease: boolean;
}

export interface DumpSQLOptions {
  connection_id: string;
  database: string;
  tables: string[];
  include_drop: boolean;
  include_create: boolean;
  include_data: boolean;
  include_views: boolean;
  batch_insert_size: number;
  max_rows_per_table: number;
  path: string;
}

export interface DumpSQLProgress {
  phase: 'preparing' | 'dumping' | 'done';
  table_index: number;
  total_tables: number;
  current_table: string;
  rows_written: number;
  bytes_written: number;
}

export interface DumpSQLResult {
  path: string;
  tables_dumped: number;
  views_dumped: number;
  rows_written: number;
  bytes_written: number;
  elapsed_ms: number;
  warnings?: string[];
}

// ── AI 类型 ──

export interface AICloudConfig {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  apiKeyMask: string;
  model: string;
}

export interface AICloudConfigInput {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  apiKey: string; // 空字符串表示不修改已有 key
  model: string;
}

export interface AIConnTestResult {
  success: boolean;
  message: string;
}

export interface AIPresetProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}

export interface AIModel {
  id: string;
  owned_by?: string;
}

export interface AIModelsRequest {
  baseUrl?: string;
  apiKey?: string; // 空则后端用已存的 key
}

export interface AITaskResult {
  taskId: string;
  result: string;
  provider: string;
}

export interface AIStatus {
  enabled: boolean;
  ready: boolean;
}

export interface MCPConfigInfo {
  executablePath: string;
  platform: string;
  isDev: boolean;
  configJSON: string;
  configPath: string;
  tools: string;
}

export interface AITaskRequest {
  taskId: string;
  requestId?: string;
  sourceDialect?: string;
  targetDialect?: string;
  sql?: string;
  naturalInput?: string;
  databaseType?: string;
  tableInfo?: string;
  context?: Record<string, string>;
  /** 通用聊天任务（taskId="chat"）透传到后端，支持多轮对话 */
  messages?: AIChatMessage[];
}

/** AI 聊天消息（前端透传到后端 Provider） */
export interface AIChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** SQL 报错诊断的上下文（后端收集的涉及表 DDL、找不到的表的相近名字） */
export interface SQLDiagnoseContext {
  dbType: string;
  tableDdl?: string;
  missingTables?: { table: string; candidates: string[] }[];
  warnings?: string[];
}

/** SQL 优化上下文（后端收集的真实执行计划 + 涉及表 DDL） */
export interface SQLOptimizeContext {
  dbType: string;
  explainPlan?: string;
  tableDdl?: string;
  warnings?: string[];
}

export interface TableStructure {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreign_keys: ForeignKeyInfo[];
}

export const api = {
  async testConnection(
    dbType: string,
    host: string,
    port: number,
    username: string,
    password: string,
    database?: string,
    sshConfig?: {
      ssh_enabled?: boolean;
      ssh_host?: string;
      ssh_port?: number;
      ssh_username?: string;
      ssh_auth_method?: 'password' | 'key';
      ssh_password?: string;
      ssh_private_key_path?: string;
      ssh_passphrase?: string;
    },
    sslConfig?: {
      ssl_enabled?: boolean;
      ssl_ca_path?: string;
      ssl_cert_path?: string;
      ssl_key_path?: string;
      ssl_skip_verify?: boolean;
    }
  ): Promise<void> {
    const input = {
      name: '',
      db_type: dbType,
      host,
      port,
      username,
      password,
      database,
      ssh_enabled: sshConfig?.ssh_enabled || false,
      ssh_host: sshConfig?.ssh_host,
      ssh_port: sshConfig?.ssh_port,
      ssh_username: sshConfig?.ssh_username,
      ssh_auth_method: sshConfig?.ssh_auth_method,
      ssh_password: sshConfig?.ssh_password,
      ssh_private_key_path: sshConfig?.ssh_private_key_path,
      ssh_passphrase: sshConfig?.ssh_passphrase,
      ssl_enabled: sslConfig?.ssl_enabled || false,
      ssl_ca_path: sslConfig?.ssl_ca_path,
      ssl_cert_path: sslConfig?.ssl_cert_path,
      ssl_key_path: sslConfig?.ssl_key_path,
      ssl_skip_verify: sslConfig?.ssl_skip_verify || false,
    };
    await TestConnection(input);
  },

  /** 获取连接的已存密码明文（仅编辑时回显用） */
  async getConnectionPassword(connectionId: string): Promise<string> {
    return await GetConnectionPassword(connectionId);
  },

  /** 获取连接的已存 SSH 密码/口令明文（仅编辑时回显用） */
  async getConnectionSSHCredentials(
    connectionId: string
  ): Promise<{ password: string; passphrase: string }> {
    return await GetConnectionSSHCredentials(connectionId);
  },

  async connectConnection(connectionId: string): Promise<void> {
    await ConnectDatabase(connectionId);
  },

  async cancelConnection(connectionId: string): Promise<void> {
    await CancelDatabaseConnect(connectionId);
  },

  async disconnectConnection(connectionId: string): Promise<void> {
    await DisconnectDatabase(connectionId);
  },

  async getConnections(): Promise<ConnectionOutput[]> {
    const result = await GetConnections();
    return result as unknown as ConnectionOutput[];
  },

  async saveConnection(input: {
    id?: string;
    name: string;
    db_type: string;
    host: string;
    port: number;
    username: string;
    password?: string;
    database?: string;
    group_id?: string;
    color?: string;
    ssh_enabled?: boolean;
    ssh_host?: string;
    ssh_port?: number;
    ssh_username?: string;
    ssh_auth_method?: string;
    ssh_password?: string;
    ssh_private_key_path?: string;
    ssh_passphrase?: string;
    ssl_enabled?: boolean;
    ssl_ca_path?: string;
    ssl_cert_path?: string;
    ssl_key_path?: string;
    ssl_skip_verify?: boolean;
    environment?: string;
    read_only?: boolean;
  }): Promise<ConnectionOutput> {
    const connInput = {
      id: input.id,
      name: input.name,
      db_type: input.db_type,
      host: input.host,
      port: input.port,
      username: input.username,
      password: input.password,
      database: input.database,
      group_id: input.group_id,
      color: input.color,
      ssh_enabled: input.ssh_enabled || false,
      ssh_host: input.ssh_host,
      ssh_port: input.ssh_port,
      ssh_username: input.ssh_username,
      ssh_auth_method: input.ssh_auth_method,
      ssh_password: input.ssh_password,
      ssh_private_key_path: input.ssh_private_key_path,
      ssh_passphrase: input.ssh_passphrase,
      ssl_enabled: input.ssl_enabled || false,
      ssl_ca_path: input.ssl_ca_path,
      ssl_cert_path: input.ssl_cert_path,
      ssl_key_path: input.ssl_key_path,
      ssl_skip_verify: input.ssl_skip_verify || false,
      environment: input.environment || '',
      read_only: !!input.read_only,
    };
    const result = await SaveConnection(connInput);
    return result as unknown as ConnectionOutput;
  },

  /**
   * 只改连接的环境标签与只读开关（连接树右键菜单的快捷开关）。
   * 只读保护读的是存储里的标记，改完立即生效，不需要重连。
   */
  async setConnectionOptions(
    connectionId: string,
    environment: string,
    readOnly: boolean
  ): Promise<void> {
    await SetConnectionOptions(connectionId, environment, readOnly);
  },

  async updateConnectionPassword(connectionId: string, password: string): Promise<void> {
    await UpdateConnectionPassword(connectionId, password);
  },

  async deleteConnection(id: string): Promise<void> {
    await DeleteConnection(id);
  },

  async reorderConnections(orders: Record<string, number>): Promise<void> {
    const { ReorderConnections } = await import('../../bindings/idblink/backend/app');
    await ReorderConnections(orders);
  },

  async batchDeleteConnections(ids: string[]): Promise<void> {
    const { BatchDeleteConnections } = await import('../../bindings/idblink/backend/app');
    await BatchDeleteConnections(ids);
  },

  async getGroups(): Promise<GroupOutput[]> {
    const result = await GetGroups();
    return result as unknown as GroupOutput[];
  },

  async saveGroup(input: GroupInput): Promise<GroupOutput> {
    const result = await SaveGroup(input as any);
    return result as unknown as GroupOutput;
  },

  async deleteGroup(id: string): Promise<void> {
    await DeleteGroup(id);
  },

  async getDatabases(connectionId: string): Promise<string[]> {
    return (await GetDatabases(connectionId)) ?? [];
  },

  async getTables(connectionId: string, database?: string): Promise<TableInfo[]> {
    const result = await GetTables(connectionId, database ?? null);
    return result as unknown as TableInfo[];
  },

  async getTablesCategorized(
    connectionId: string,
    database?: string,
    search?: string
  ): Promise<TablesResult> {
    const result = await GetTablesCategorized(connectionId, database ?? null, search ?? null);
    return result as unknown as TablesResult;
  },

  async getTableStructure(
    connectionId: string,
    tableName: string,
    database?: string
  ): Promise<TableStructure> {
    const result = await GetTableStructure(connectionId, tableName, database ?? null);
    return result as unknown as TableStructure;
  },

  async getColumns(
    connectionId: string,
    tableName: string,
    database?: string
  ): Promise<ColumnInfo[]> {
    const result = await GetColumns(connectionId, tableName, database ?? null);
    return result as unknown as ColumnInfo[];
  },

  async getAllColumns(
    connectionId: string,
    database?: string
  ): Promise<Record<string, ColumnInfo[]>> {
    const result = await GetAllColumns(connectionId, database ?? null);
    return result.tables as unknown as Record<string, ColumnInfo[]>;
  },

  async getIndexes(
    connectionId: string,
    tableName: string,
    database?: string
  ): Promise<IndexInfo[]> {
    const result = await GetIndexes(connectionId, tableName, database ?? null);
    return result as unknown as IndexInfo[];
  },

  async getForeignKeys(
    connectionId: string,
    tableName: string,
    database?: string
  ): Promise<ForeignKeyInfo[]> {
    const result = await GetForeignKeys(connectionId, tableName, database ?? null);
    return result as unknown as ForeignKeyInfo[];
  },

  async getProcedures(connectionId: string, database?: string): Promise<string[]> {
    return (await GetProcedures(connectionId, database ?? null)) ?? [];
  },

  async getFunctions(connectionId: string, database?: string): Promise<string[]> {
    return (await GetFunctions(connectionId, database ?? null)) ?? [];
  },

  async getProcedureBody(
    connectionId: string,
    procedureName: string,
    database?: string
  ): Promise<string> {
    return await GetProcedureBody(connectionId, procedureName, database ?? null);
  },

  async getFunctionBody(
    connectionId: string,
    functionName: string,
    database?: string
  ): Promise<string> {
    return await GetFunctionBody(connectionId, functionName, database ?? null);
  },

  async executeQuery(
    connectionId: string,
    sql: string,
    database?: string,
    signal?: AbortSignal,
    opts?: { useTransaction?: boolean; maxRows?: number; sessionId?: string }
  ): Promise<QueryResult> {
    // Wails binding 调用本身无法被 abort；用 Promise.race 让 UI 在 abort 时立即响应，
    // 后端查询仍会继续到完成（结果被丢弃）。真正的后端取消需要扩展 binding 接口。
    // useTransaction: false = 绕过活跃事务走自动提交（默认 null = 有事务则进事务）
    // maxRows: 传入时后端扫描到该行数即停（truncated=true），避免整表拉回后才截断
    const txFlag = opts?.useTransaction === undefined ? null : opts.useTransaction;
    const session = opts?.sessionId ?? '';
    const binding =
      opts?.maxRows != null && opts.maxRows > 0
        ? ExecuteQueryLimited(connectionId, sql, database ?? null, txFlag, opts.maxRows, session)
        : ExecuteQuery(connectionId, sql, database ?? null, txFlag, session);
    if (!signal) {
      const result = await binding;
      return result as unknown as QueryResult;
    }
    const abortPromise = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
    try {
      const result = await Promise.race([binding, abortPromise]);
      return result as unknown as QueryResult;
    } catch (e) {
      // 若 abort 触发，给后端 binding 注册 catch 避免 unhandled rejection
      // （binding 仍会 resolve/reject，但结果已无意义）
      binding.catch(() => {});
      throw e;
    }
  },

  /**
   * 批量顺序执行整个脚本：一次绑定调用执行全部语句。
   * 替代前端逐语句循环（逐条各付一次 IPC 往返 + 前端渲染churn + 逐条历史提交）。
   * 语句出错不中断；cancelToken 配合 cancelScriptBatch 在语句间真正停止后端执行。
   */
  async executeScriptBatch(
    connectionId: string,
    statements: string[],
    database?: string,
    signal?: AbortSignal,
    opts?: { useTransaction?: boolean; maxRows?: number; cancelToken?: string; sessionId?: string }
  ): Promise<ScriptResult> {
    const txFlag = opts?.useTransaction === undefined ? null : opts.useTransaction;
    const binding = ExecuteScriptBatch(
      connectionId,
      statements,
      database ?? null,
      txFlag,
      opts?.sessionId ?? '',
      opts?.maxRows ?? 0,
      opts?.cancelToken ?? ''
    );
    if (!signal) {
      const result = await binding;
      return result as unknown as ScriptResult;
    }
    const abortPromise = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
    try {
      const result = await Promise.race([binding, abortPromise]);
      return result as unknown as ScriptResult;
    } catch (e) {
      binding.catch(() => {});
      throw e;
    }
  },

  /** 请求中止指定 token 的脚本批量执行（后端在语句间生效） */
  cancelScriptBatch(cancelToken: string): void {
    if (cancelToken) {
      CancelScriptBatch(cancelToken).catch(() => {});
    }
  },

  async executeDDL(
    connectionId: string,
    sql: string,
    database?: string,
    sessionId = ''
  ): Promise<void> {
    await ExecuteDDL(connectionId, sql, database ?? null, sessionId);
  },

  async truncateTable(connectionId: string, tableName: string, database?: string): Promise<void> {
    await TruncateTable(connectionId, tableName, database ?? null);
  },

  async dropTable(connectionId: string, tableName: string, database?: string): Promise<void> {
    await DropTable(connectionId, tableName, database ?? null);
  },

  async dropDatabase(connectionId: string, database: string): Promise<void> {
    await DropDatabase(connectionId, database);
  },

  async dropView(connectionId: string, viewName: string, database?: string): Promise<void> {
    await DropView(connectionId, viewName, database ?? null);
  },

  async renameTable(
    connectionId: string,
    oldName: string,
    newName: string,
    database?: string
  ): Promise<void> {
    await RenameTable(connectionId, oldName, newName, database ?? null);
  },

  async maintainTable(
    connectionId: string,
    tableName: string,
    operation: string,
    database?: string
  ): Promise<void> {
    await MaintainTable(connectionId, tableName, operation, database ?? null);
  },

  /**
   * database：事务开在这个库的连接池上（空 = 连接默认库）。事务创建后不再变，
   * 之后同会话的语句必须带同一个库，带别的库会被后端拒绝
   */
  async beginTransaction(connectionId: string, sessionId: string, database = ''): Promise<void> {
    await BeginTransaction(connectionId, sessionId, database);
  },

  /** 返回是否确有事务被提交/回滚（false = 没有等待中的事务，可能已被超时回滚） */
  async commitTransaction(connectionId: string, sessionId: string): Promise<boolean> {
    return await CommitTransaction(connectionId, sessionId);
  },

  async rollbackTransaction(connectionId: string, sessionId: string): Promise<boolean> {
    return await RollbackTransaction(connectionId, sessionId);
  },

  async getTransactionStatus(connectionId: string, sessionId: string): Promise<boolean> {
    return await GetTransactionStatus(connectionId, sessionId);
  },

  async getServerInfo(
    connectionId: string,
    database?: string
  ): Promise<{
    version?: string;
    server_type?: string;
    character_set?: string;
    collation?: string;
    uptime?: string;
    max_connections?: number;
  }> {
    const result = await GetServerInfo(connectionId, database ?? null);
    return result as unknown as {
      version?: string;
      server_type?: string;
      character_set?: string;
      collation?: string;
      uptime?: string;
      max_connections?: number;
    };
  },

  async getServerStatus(connectionId: string): Promise<{
    version: string;
    uptime: string;
    connections: { current: number; max: number; active: number; idle: number };
    memory?: { used: string; total: string; bufferPool?: string };
    variables?: Record<string, string>;
    error?: string;
  }> {
    const result = await GetServerStatus(connectionId);
    return result as unknown as {
      version: string;
      uptime: string;
      connections: { current: number; max: number; active: number; idle: number };
      memory?: { used: string; total: string; bufferPool?: string };
      variables?: Record<string, string>;
      error?: string;
    };
  },

  async getTableDDL(connectionId: string, tableName: string, database?: string): Promise<string[]> {
    return (await GetTableDDL(connectionId, tableName, database ?? null)) ?? [];
  },

  async getDatabaseDDL(connectionId: string, database: string): Promise<string> {
    return await GetDatabaseDDL(connectionId, database);
  },

  async getTriggers(connectionId: string, database?: string): Promise<any[]> {
    const result = await GetTriggers(connectionId, database ?? null);
    return result as any[];
  },

  async getEvents(connectionId: string, database?: string): Promise<any[]> {
    const result = await GetEvents(connectionId, database ?? null);
    return result as any[];
  },

  async saveSnippet(params: {
    id?: string;
    name: string;
    sql_text: string;
    db_type?: string;
    category?: string;
    tags?: string;
    is_private?: boolean;
  }): Promise<string> {
    return await SaveSnippet(
      params.id ?? null,
      params.name,
      params.sql_text,
      params.db_type ?? null,
      params.category ?? null,
      params.tags ?? null,
      params.is_private || false
    );
  },

  async getSnippets(): Promise<any[]> {
    const result = await GetSnippets();
    return result as any[];
  },

  async deleteSnippet(id: string): Promise<void> {
    await DeleteSnippet(id);
  },

  async saveFavorite(params: {
    id?: string;
    type: string;
    name: string;
    connection_id?: string;
    database?: string;
    table_name?: string;
    sql_text?: string;
    tags?: string;
  }): Promise<string> {
    return await SaveFavorite(
      params.id ?? '',
      params.type,
      params.name,
      params.connection_id ?? null,
      params.database ?? null,
      params.table_name ?? null,
      params.sql_text ?? null,
      params.tags ?? ''
    );
  },

  async getFavorites(): Promise<any[]> {
    const result = await GetFavorites();
    return result as any[];
  },

  async deleteFavorite(id: string): Promise<void> {
    await DeleteFavorite(id);
  },

  async streamExportTable(
    connectionId: string,
    tableName: string,
    database?: string,
    batchSize?: number,
    whereClause?: string
  ): Promise<any> {
    return await StreamExportTable(
      connectionId,
      tableName,
      database ?? null,
      batchSize ?? null,
      whereClause ?? null
    );
  },

  async checkBackupTool(dbType: string): Promise<BackupToolCheckResponse> {
    const result = await CheckBackupTool(dbType);
    return (result ?? { available: false }) as unknown as BackupToolCheckResponse;
  },

  async backup(params: {
    connectionId: string;
    database: string;
    tables?: string[];
    includeStructure: boolean;
    includeData: boolean;
    filePath: string;
  }): Promise<{ file_path?: string; error?: string }> {
    const result = await BackupDatabase(
      params.connectionId,
      params.database,
      params.tables || [],
      params.includeStructure,
      params.includeData,
      params.filePath
    );
    return result as unknown as { file_path?: string; error?: string };
  },

  async backupWithOptions(opts: BackupOptions): Promise<BackupResult> {
    const result = await BackupDatabaseWithOptions(
      opts as unknown as Parameters<typeof BackupDatabaseWithOptions>[0]
    );
    return result as unknown as BackupResult;
  },

  async restore(params: {
    connectionId: string;
    database: string;
    filePath: string;
  }): Promise<{ error?: string }> {
    const result = await RestoreDatabase(params.connectionId, params.database, params.filePath);
    return result as unknown as { error?: string };
  },

  async restoreWithOptions(opts: RestoreOptions): Promise<RestoreResult> {
    const result = await RestoreDatabaseWithOptions(
      opts as unknown as Parameters<typeof RestoreDatabaseWithOptions>[0]
    );
    return result as unknown as RestoreResult;
  },

  async cancelBackupRestore(): Promise<void> {
    await CancelBackupRestore();
  },

  async saveBackupFileDialog(
    defaultName: string,
    dbType: string,
    compressed = false
  ): Promise<string> {
    return (await SaveBackupFileDialog(defaultName, dbType, compressed)) ?? '';
  },

  async openBackupFileDialog(dbType: string): Promise<string> {
    return (await OpenBackupFileDialog(dbType)) ?? '';
  },

  async getUsers(connectionId: string, database?: string): Promise<any> {
    return await GetUsers(connectionId, database ?? null);
  },

  async getUserPrivileges(
    connectionId: string,
    username: string,
    host: string,
    database?: string
  ): Promise<any> {
    return await GetUserPrivileges(connectionId, username, host, database ?? null);
  },

  async getTablePrivileges(
    connectionId: string,
    username: string,
    host: string,
    database?: string
  ): Promise<any[]> {
    const result = await GetTablePrivileges(connectionId, username, host, database ?? null);
    return result as any[];
  },

  async createUser(params: {
    connectionId: string;
    username: string;
    password: string;
    host: string;
    database?: string;
  }): Promise<void> {
    await CreateUser(
      params.connectionId,
      params.username,
      params.password,
      params.host,
      params.database ?? null
    );
  },

  async dropUser(params: {
    connectionId: string;
    username: string;
    host: string;
    database?: string;
  }): Promise<void> {
    await DropUser(params.connectionId, params.username, params.host, params.database ?? null);
  },

  async grantPrivilege(params: {
    connectionId: string;
    username: string;
    host: string;
    privileges: string[];
    databaseAll: boolean;
    database?: string;
    table?: string;
  }): Promise<void> {
    await GrantPrivilege(
      params.connectionId,
      params.username,
      params.host,
      params.privileges,
      params.databaseAll,
      params.database ?? null,
      params.table ?? null
    );
  },

  async revokePrivilege(params: {
    connectionId: string;
    username: string;
    host: string;
    privileges: string[];
    databaseAll: boolean;
    database?: string;
    table?: string;
  }): Promise<void> {
    await RevokePrivilege(
      params.connectionId,
      params.username,
      params.host,
      params.privileges,
      params.databaseAll,
      params.database ?? null,
      params.table ?? null
    );
  },

  async compareSchema(params: {
    sourceConnectionId: string;
    sourceDatabase: string;
    targetConnectionId: string;
    targetDatabase: string;
    tableName?: string;
  }): Promise<any> {
    return await CompareSchema(
      params.sourceConnectionId,
      params.sourceDatabase,
      params.targetConnectionId,
      params.targetDatabase,
      params.tableName ?? null
    );
  },

  async batchImport(params: {
    connectionId: string;
    database?: string;
    tableName: string;
    mode: string;
    primaryKey?: string;
    rows: Record<string, any>[];
  }): Promise<{
    success_count: number;
    failed_count: number;
    total_count: number;
    last_error?: string;
  }> {
    const result = await BatchImport(
      params.connectionId,
      params.database ?? null,
      params.tableName,
      params.mode,
      params.primaryKey ?? null,
      params.rows
    );
    return result as unknown as {
      success_count: number;
      failed_count: number;
      total_count: number;
      last_error?: string;
    };
  },

  async getProcessList(connectionId: string, database?: string): Promise<any[]> {
    const result = await GetProcessList(connectionId, database ?? null);
    return result as unknown as any[];
  },

  async killProcess(
    connectionId: string,
    database: string,
    processId: string,
    serial?: string
  ): Promise<void> {
    await KillProcess(connectionId, database, processId, serial ?? '');
  },

  /** 读取本地 SQL 脚本文件（双击打开/拖放载入，仅 .sql/.txt ≤5MB） */
  async readSqlFile(path: string): Promise<string> {
    return await ReadSqlFile(path);
  },

  /** 原生保存 SQL 对话框，返回路径（取消为空串） */
  async saveSqlFileDialog(defaultName: string): Promise<string> {
    return (await SaveSqlFileDialog(defaultName)) ?? '';
  },

  /** 读取拖放的导入文件（白名单类型，base64），供导入向导预填 */
  async readImportFile(path: string): Promise<{ name: string; data: string }> {
    const result = await ReadImportFile(path);
    return result ?? { name: '', data: '' };
  },

  /** 把 SQL 内容写入指定路径 */
  async writeSqlFile(path: string, content: string): Promise<void> {
    await WriteSqlFile(path, content);
  },

  /** 创建独立「查询结果」弹窗，返回 popupId */
  async openResultPopup(): Promise<string> {
    return (await OpenResultPopup()) ?? '';
  },

  /** 上报关闭保护状态（数据 tab 存在未保存修改时为 true） */
  async setCloseGuardState(dataDirty: boolean): Promise<void> {
    await SetCloseGuardState(dataDirty);
  },

  /** 上报快捷键录制 / 按键搜索状态，让 macOS 原生菜单与 KeyBindings 暂停触发并转发按键 */
  async setShortcutRecording(active: boolean): Promise<void> {
    try {
      await SetShortcutRecording(active);
    } catch {
      // 纯浏览器环境无 Wails 运行时，忽略
    }
  },

  /** 同步界面语言到后端并实时刷新原生系统菜单栏与托盘菜单文案 */
  async setMenuLanguage(lang: string): Promise<void> {
    try {
      await SetMenuLanguage(lang);
    } catch {
      // 纯浏览器环境无 Wails 运行时，忽略
    }
  },

  /** 断开全部活跃连接及 SSH 隧道 */
  async disconnectAllConnections(): Promise<void> {
    await DisconnectAllConnections();
  },

  /** 将整个数据库或指定表/视图流式转储为本地 .sql 文件（支持进度事件与中途取消） */
  async dumpDatabaseToFile(options: DumpSQLOptions): Promise<DumpSQLResult> {
    const result = await DumpDatabaseToFile(options);
    return result as unknown as DumpSQLResult;
  },

  /** 取消正在进行的 SQL 转储 */
  async cancelDumpSQL(): Promise<void> {
    await CancelDumpSQL();
  },

  /** 打开开发者工具（macOS 走原生 WebKit 私有 API，生产包需 devtools tag 构建） */
  async showDevTools(): Promise<void> {
    await ShowDevTools();
  },

  /**
   * 记录当前主题（浅色 / 深色两种外观下的窗口底色 + 原生外观模式）。下次启动时后端赶在窗口
   * 创建前拿它给原生窗口定底色，深色用户不再先闪一下浅色
   */
  async saveStartupTheme(
    lightBackground: string,
    darkBackground: string,
    nativeMode: string
  ): Promise<void> {
    await SaveStartupTheme(lightBackground, darkBackground, nativeMode);
  },

  /** 取走冷启动待打开的 .sql 文件路径（双击文件启动应用场景，取后即清） */
  async takePendingOpenFile(): Promise<string> {
    return (await TakePendingOpenFile()) ?? '';
  },

  async quitApp(): Promise<void> {
    await QuitApp();
  },

  async getConnectionHistory(limit: number = 100): Promise<any[]> {
    try {
      return (await GetConnectionHistory(limit)) ?? [];
    } catch {
      return [];
    }
  },

  async clearConnectionHistory(): Promise<void> {
    await ClearConnectionHistory();
  },

  async exportConnections(): Promise<string> {
    return await ExportConnections();
  },

  async exportConnectionsByIds(ids: string[]): Promise<string> {
    return await ExportConnectionsByID(ids);
  },

  async importConnections(jsonStr: string, overwrite: boolean): Promise<any> {
    return await ImportConnections(jsonStr, overwrite);
  },

  async importNavicatConnections(ncxContent: string, overwrite: boolean): Promise<number> {
    return await ImportNavicatConnections(ncxContent, overwrite);
  },

  async getSequences(connectionId: string, database?: string): Promise<any[]> {
    const result = await GetSequences(connectionId, database ?? null);
    return result as unknown as any[];
  },

  async resetSequence(
    connectionId: string,
    database: string,
    sequenceName: string,
    value: number
  ): Promise<void> {
    await ResetSequence(connectionId, database, sequenceName, value);
  },

  async getSchemas(connectionId: string, database?: string): Promise<string[]> {
    return (await GetSchemas(connectionId, database ?? null)) ?? [];
  },

  async createSchema(connectionId: string, database: string, schemaName: string): Promise<void> {
    await CreateSchema(connectionId, database, schemaName);
  },

  async dropSchema(connectionId: string, database: string, schemaName: string): Promise<void> {
    await DropSchema(connectionId, database, schemaName);
  },

  async getCheckConstraints(
    connectionId: string,
    tableName: string,
    database?: string
  ): Promise<{ constraint_name: string; check_clause: string }[]> {
    const result = await GetCheckConstraints(connectionId, tableName, database ?? null);
    return result as unknown as { constraint_name: string; check_clause: string }[];
  },

  // ── 文档生成 ──

  async generateDatabaseDoc(
    connectionId: string,
    database: string,
    options: {
      include_views: boolean;
      include_procedures: boolean;
      include_functions: boolean;
      include_triggers: boolean;
      include_indexes: boolean;
      include_foreign_keys: boolean;
      include_row_counts: boolean;
      include_ddl: boolean;
    },
    lang: string
  ): Promise<string> {
    const { GenerateDatabaseDoc } = await import('../../bindings/idblink/backend/app');
    const result = await GenerateDatabaseDoc(connectionId, database, options, lang);
    return result as unknown as string;
  },

  // ── 自动更新 ──

  async checkForUpdate(): Promise<UpdateInfo> {
    const result = await CheckForUpdate();
    return result as unknown as UpdateInfo;
  },

  async downloadUpdate(
    assetURL: string,
    assetName: string,
    checksumURL = ''
  ): Promise<DownloadUpdateResult> {
    const result = await DownloadUpdate(assetURL, assetName, checksumURL);
    return result as unknown as DownloadUpdateResult;
  },

  async cancelUpdateDownload(): Promise<void> {
    await CancelUpdateDownload();
  },

  async installUpdate(filePath: string): Promise<InstallUpdateResult> {
    const result = await InstallUpdate(filePath);
    return result as unknown as InstallUpdateResult;
  },

  async stageUpdate(
    version: string,
    assetURL: string,
    assetName: string,
    checksumURL = ''
  ): Promise<PendingUpdateInfo> {
    const result = await StageUpdate(version, assetURL, assetName, checksumURL);
    return result as unknown as PendingUpdateInfo;
  },

  async getPendingUpdate(): Promise<PendingUpdateInfo | null> {
    const result = await GetPendingUpdate();
    return (result ?? null) as unknown as PendingUpdateInfo | null;
  },

  async installPendingUpdate(): Promise<InstallUpdateResult> {
    const result = await InstallPendingUpdate();
    return result as unknown as InstallUpdateResult;
  },

  async openExternalURL(url: string): Promise<void> {
    if (!url) return;
    try {
      await Browser.OpenURL(url);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  async getAppVersion(): Promise<string> {
    return await GetAppVersion();
  },

  async getReleaseHistory(limit = 10): Promise<ReleaseNoteItem[]> {
    const result = await GetReleaseHistory(limit);
    return (result ?? []) as unknown as ReleaseNoteItem[];
  },

  // ── Redis 原生操作 ──

  async redisListDatabases(connectionId: string): Promise<RedisDatabaseInfo[]> {
    const result = await RedisListDatabases(connectionId);
    return (result ?? []) as unknown as RedisDatabaseInfo[];
  },

  async redisScanKeys(req: RedisScanRequest): Promise<RedisScanResponse> {
    const result = await RedisScanKeys(req as any);
    return (result ?? { keys: [], cursor: 0, has_more: false, db_size: 0 }) as unknown as RedisScanResponse;
  },

  async redisGetKey(connectionId: string, dbIndex: number, key: string): Promise<RedisKeyValue> {
    const result = await RedisGetKey(connectionId, dbIndex, key);
    return result as unknown as RedisKeyValue;
  },

  async redisSetKey(req: RedisSetKeyRequest): Promise<void> {
    await RedisSetKey(req as any);
  },

  async redisMutateKey(req: RedisMutateKeyRequest): Promise<void> {
    await RedisMutateKey(req as any);
  },

  async redisSetTTL(
    connectionId: string,
    dbIndex: number,
    key: string,
    ttlSeconds: number
  ): Promise<void> {
    await RedisSetTTL(connectionId, dbIndex, key, ttlSeconds);
  },

  async redisRenameKey(
    connectionId: string,
    dbIndex: number,
    oldKey: string,
    newKey: string
  ): Promise<void> {
    await RedisRenameKey(connectionId, dbIndex, oldKey, newKey);
  },

  async redisDeleteKeys(
    connectionId: string,
    dbIndex: number,
    keys: string[]
  ): Promise<number> {
    return (await RedisDeleteKeys(connectionId, dbIndex, keys)) ?? 0;
  },

  async redisFlushDB(connectionId: string, dbIndex: number): Promise<void> {
    await RedisFlushDB(connectionId, dbIndex);
  },

  async redisExecuteCommand(
    connectionId: string,
    dbIndex: number,
    command: string
  ): Promise<RedisCommandResponse> {
    const result = await RedisExecuteCommand(connectionId, dbIndex, command);
    return result as unknown as RedisCommandResponse;
  },

  // ── MongoDB 原生操作 ──

  async mongoFindDocuments(req: MongoFindRequest): Promise<MongoFindResponse> {
    const result = await MongoFindDocuments(req as any);
    return (result ?? {
      documents: [],
      columns: [],
      total: 0,
      execution_time_ms: 0,
    }) as unknown as MongoFindResponse;
  },

  async mongoInsertDocument(
    connectionId: string,
    database: string,
    collection: string,
    documentJSON: string
  ): Promise<MongoInsertResponse> {
    const result = await MongoInsertDocument(connectionId, database, collection, documentJSON);
    return result as unknown as MongoInsertResponse;
  },

  async mongoUpdateDocument(
    connectionId: string,
    database: string,
    collection: string,
    idJSON: string,
    documentJSON: string
  ): Promise<void> {
    await MongoUpdateDocument(connectionId, database, collection, idJSON, documentJSON);
  },

  async mongoDeleteDocuments(
    connectionId: string,
    database: string,
    collection: string,
    idJSONs: string[]
  ): Promise<number> {
    return (await MongoDeleteDocuments(connectionId, database, collection, idJSONs)) ?? 0;
  },

  async mongoAggregate(
    connectionId: string,
    database: string,
    collection: string,
    pipelineJSON: string
  ): Promise<MongoFindResponse> {
    const result = await MongoAggregate(connectionId, database, collection, pipelineJSON);
    return (result ?? {
      documents: [],
      columns: [],
      total: 0,
      execution_time_ms: 0,
    }) as unknown as MongoFindResponse;
  },

  async mongoCreateCollection(
    connectionId: string,
    database: string,
    collection: string
  ): Promise<void> {
    await MongoCreateCollection(connectionId, database, collection);
  },

  async mongoRunCommand(
    connectionId: string,
    database: string,
    command: string
  ): Promise<MongoCommandResponse> {
    const result = await MongoRunCommand(connectionId, database, command);
    return result as unknown as MongoCommandResponse;
  },

  // ── Elasticsearch 原生操作 ──

  async esListIndices(connectionId: string): Promise<ESIndexInfo[]> {
    const result = await ESListIndices(connectionId);
    return (result ?? []) as unknown as ESIndexInfo[];
  },

  async esSearch(req: ESSearchRequest): Promise<ESSearchResponse> {
    const result = await ESSearch(req as any);
    return (result ?? {
      hits: [],
      columns: [],
      total: 0,
      took_ms: 0,
      execution_time_ms: 0,
    }) as unknown as ESSearchResponse;
  },

  async esGetMapping(connectionId: string, index: string): Promise<ESMappingResponse> {
    const result = await ESGetMapping(connectionId, index);
    return (result ?? {
      index,
      mapping_json: '{}',
      settings_json: '{}',
      fields: [],
    }) as unknown as ESMappingResponse;
  },

  async esPutDocument(
    connectionId: string,
    index: string,
    docId: string,
    bodyJSON: string
  ): Promise<string> {
    return (await ESPutDocument(connectionId, index, docId, bodyJSON)) ?? '';
  },

  async esDeleteDocument(connectionId: string, index: string, docId: string): Promise<void> {
    await ESDeleteDocument(connectionId, index, docId);
  },

  async esCreateIndex(connectionId: string, index: string, bodyJSON = ''): Promise<void> {
    await ESCreateIndex(connectionId, index, bodyJSON);
  },

  async esDeleteIndex(connectionId: string, index: string): Promise<void> {
    await ESDeleteIndex(connectionId, index);
  },

  async esRequest(
    connectionId: string,
    method: string,
    path: string,
    body = ''
  ): Promise<ESRequestResponse> {
    const result = await ESRequest(connectionId, method, path, body);
    return result as unknown as ESRequestResponse;
  },

  // ── NoSQL 文件导入导出 / Reindex / BigKey ──
  // 长操作（导出、导入、分析）走 Ctx 绑定：调用方 cancel() 时后端那一次调用跟着停。
  // 取消后 promise 以 CancelError 拒绝（isCancelError），不算失败

  /** MongoDB 集合导出到文件（jsonl / json / csv） */
  mongoExportCollectionToFile(
    connectionId: string,
    database: string,
    collection: string,
    opts: MongoExportOptions,
    path: string
  ): CancellableTask<TransferResult> {
    return MongoExportCollectionToFileCtx(
      connectionId,
      database,
      collection,
      opts,
      path
    ) as unknown as CancellableTask<TransferResult>;
  },

  /** MongoDB 从文件导入（jsonl / json / csv，自动识别） */
  mongoImportFile(
    connectionId: string,
    database: string,
    collection: string,
    opts: MongoImportOptions
  ): CancellableTask<ImportResult> {
    return MongoImportFileCtx(
      connectionId,
      database,
      collection,
      opts
    ) as unknown as CancellableTask<ImportResult>;
  },

  /** Elasticsearch 索引导出为 JSON Lines */
  esExportIndexToFile(
    connectionId: string,
    index: string,
    opts: ESExportOptions,
    path: string
  ): CancellableTask<TransferResult> {
    return ESExportIndexToFileCtx(
      connectionId,
      index,
      opts,
      path
    ) as unknown as CancellableTask<TransferResult>;
  },

  /** 提交 Elasticsearch 后台 Reindex 任务，拿到任务 ID 后轮询 esGetTaskStatus */
  async esReindex(
    connectionId: string,
    sourceIndex: string,
    destIndex: string,
    opts: ESReindexOptions
  ): Promise<ESReindexHandle> {
    const result = await ESReindexCtx(connectionId, sourceIndex, destIndex, opts);
    return (result ?? { taskId: '' }) as unknown as ESReindexHandle;
  },

  async esGetTaskStatus(connectionId: string, taskId: string): Promise<ESReindexTaskStatus> {
    const result = await ESGetTaskStatusCtx(connectionId, taskId);
    return (result ?? {
      taskId,
      completed: false,
      total: 0,
      created: 0,
      updated: 0,
      noops: 0,
      versionConflicts: 0,
      failures: 0,
      tookMs: 0,
      runningTimeMs: 0,
      error: '',
    }) as unknown as ESReindexTaskStatus;
  },

  async esCancelTask(connectionId: string, taskId: string): Promise<void> {
    await ESCancelTaskCtx(connectionId, taskId);
  },

  /** Redis 键导出到文件（json 可再导入；commands 是 RESTORE 命令脚本） */
  redisExportKeysToFile(
    connectionId: string,
    opts: RedisExportOptions,
    path: string
  ): CancellableTask<TransferResult> {
    return RedisExportKeysToFileCtx(
      connectionId,
      opts,
      path
    ) as unknown as CancellableTask<TransferResult>;
  },

  /** Redis 从本工具导出的 json 文件导入键 */
  redisImportFile(connectionId: string, opts: RedisImportOptions): CancellableTask<ImportResult> {
    return RedisImportFileCtx(connectionId, opts) as unknown as CancellableTask<ImportResult>;
  },

  /** Redis BigKey 分析：全程只读命令（SCAN + TYPE + 个数 / 元素，可选 MEMORY USAGE） */
  redisAnalyzeBigKeys(
    connectionId: string,
    opts: RedisBigKeyOptions
  ): CancellableTask<RedisBigKeyResult> {
    return RedisAnalyzeBigKeysCtx(connectionId, opts) as unknown as CancellableTask<RedisBigKeyResult>;
  },

  /** Redis 慢日志（SLOWLOG GET）；limit 夹到 1..200 */
  async getRedisSlowLog(connectionId: string, limit?: number): Promise<RedisSlowLogResult> {
    const result = await GetRedisSlowLog(connectionId, limit ?? 128);
    return (result ?? { entries: [], disabled: false, limit: 0 }) as unknown as RedisSlowLogResult;
  },

  // ── 实时监控 ──

  /** 一次实时采样：各库按自己有的部分填 gauges / counters / info，不支持时 supported=false（不报错） */
  async getMonitorSample(connectionId: string, database?: string): Promise<MonitorSample> {
    const result = await GetMonitorSample(connectionId, database ?? null);
    const sample = (result ?? {}) as unknown as MonitorSample;
    return {
      ...sample,
      gauges: sample.gauges ?? [],
      counters: sample.counters ?? [],
      info: sample.info ?? [],
      warnings: sample.warnings ?? [],
    };
  },

  /** 当前在跑的操作 / 会话（Redis、MongoDB、ClickHouse）；其余库 supported=false，走进程列表 */
  async getMonitorActivity(connectionId: string, database?: string): Promise<MonitorActivity> {
    const result = await GetMonitorActivity(connectionId, database ?? null);
    const activity = (result ?? {}) as unknown as MonitorActivity;
    return {
      ...activity,
      columns: activity.columns ?? [],
      rows: activity.rows ?? [],
      warnings: activity.warnings ?? [],
    };
  },

  /** 取消一条正在运行的操作（写操作，只读连接上会被拦） */
  async cancelMonitorOperation(
    connectionId: string,
    database: string,
    operationId: string
  ): Promise<void> {
    await CancelMonitorOperation(connectionId, database, operationId);
  },

  // ── InfluxDB 原生操作 ──

  async influxListBuckets(connectionId: string): Promise<InfluxBucketInfo[]> {
    const result = await InfluxListBuckets(connectionId);
    return (result ?? []) as unknown as InfluxBucketInfo[];
  },

  async influxListMeasurements(connectionId: string, bucket: string): Promise<string[]> {
    return (await InfluxListMeasurements(connectionId, bucket)) ?? [];
  },

  async influxQuery(connectionId: string, fluxQuery: string): Promise<InfluxQueryResponse> {
    const result = await InfluxQuery(connectionId, fluxQuery);
    return (result ?? {
      columns: [],
      rows: [],
      execution_time_ms: 0,
    }) as unknown as InfluxQueryResponse;
  },

  async influxWrite(
    connectionId: string,
    bucket: string,
    lineProtocol: string,
    precision = 'ns'
  ): Promise<void> {
    await InfluxWrite(connectionId, bucket, lineProtocol, precision);
  },

  // ── Memcached 原生操作 ──

  async memcachedListKeys(
    connectionId: string,
    pattern = '',
    limit = 200
  ): Promise<MemcachedListKeysResponse> {
    const result = await MemcachedListKeys(connectionId, pattern, limit);
    return (result ?? { keys: [], total_items: 0 }) as unknown as MemcachedListKeysResponse;
  },

  async memcachedGetKey(connectionId: string, key: string): Promise<MemcachedItem> {
    const result = await MemcachedGetKey(connectionId, key);
    return (result ?? {
      key,
      value: '',
      flags: 0,
      bytes: 0,
      found: false,
    }) as unknown as MemcachedItem;
  },

  async memcachedSetKey(req: MemcachedSetKeyRequest): Promise<void> {
    // 前端接口类型与绑定生成的模型字段一致，按结构转换即可
    await MemcachedSetKey(req as unknown as Parameters<typeof MemcachedSetKey>[0]);
  },

  async memcachedDeleteKey(connectionId: string, key: string): Promise<boolean> {
    return (await MemcachedDeleteKey(connectionId, key)) ?? false;
  },

  async memcachedStats(connectionId: string, subcommand = ''): Promise<Record<string, string>> {
    const result = await MemcachedStats(connectionId, subcommand);
    return (result ?? {}) as Record<string, string>;
  },

  async memcachedFlushAll(connectionId: string): Promise<void> {
    await MemcachedFlushAll(connectionId);
  },

  async memcachedExecuteCommand(
    connectionId: string,
    command: string
  ): Promise<MemcachedCommandResponse> {
    const result = await MemcachedExecuteCommand(connectionId, command);
    return (result ?? { output: '', execution_time_ms: 0 }) as unknown as MemcachedCommandResponse;
  },

  // ── CouchDB 原生操作 ──

  async couchDBListDatabases(connectionId: string): Promise<CouchDBDatabaseInfo[]> {
    const result = await CouchDBListDatabases(connectionId);
    return (result ?? []) as unknown as CouchDBDatabaseInfo[];
  },

  async couchDBCreateDatabase(connectionId: string, database: string): Promise<void> {
    await CouchDBCreateDatabase(connectionId, database);
  },

  async couchDBDeleteDatabase(connectionId: string, database: string): Promise<void> {
    await CouchDBDeleteDatabase(connectionId, database);
  },

  async couchDBListDocs(
    connectionId: string,
    database: string,
    prefix = '',
    skip = 0,
    limit = 20
  ): Promise<CouchDBDocsResponse> {
    const result = await CouchDBListDocs({
      connection_id: connectionId,
      database,
      prefix,
      skip,
      limit,
    } as unknown as Parameters<typeof CouchDBListDocs>[0]);
    return (result ?? { documents: [], columns: [], total: 0, execution_time_ms: 0 }) as unknown as CouchDBDocsResponse;
  },

  async couchDBFind(
    connectionId: string,
    database: string,
    queryJSON: string
  ): Promise<CouchDBDocsResponse> {
    const result = await CouchDBFind(connectionId, database, queryJSON);
    return (result ?? { documents: [], columns: [], total: 0, execution_time_ms: 0 }) as unknown as CouchDBDocsResponse;
  },

  async couchDBPutDoc(
    connectionId: string,
    database: string,
    docId: string,
    bodyJSON: string
  ): Promise<CouchDBPutDocResponse> {
    const result = await CouchDBPutDoc(connectionId, database, docId, bodyJSON);
    return (result ?? { id: '', rev: '' }) as unknown as CouchDBPutDocResponse;
  },

  async couchDBDeleteDoc(
    connectionId: string,
    database: string,
    docId: string,
    rev: string
  ): Promise<void> {
    await CouchDBDeleteDoc(connectionId, database, docId, rev);
  },

  async couchDBRequest(
    connectionId: string,
    method: string,
    path: string,
    body = ''
  ): Promise<CouchDBRequestResponse> {
    const result = await CouchDBRequest(connectionId, method, path, body);
    return (result ?? { status_code: 0, body: '', execution_time_ms: 0 }) as unknown as CouchDBRequestResponse;
  },

  // ── Meilisearch 原生操作 ──

  async meiliListIndices(connectionId: string): Promise<MeiliIndexInfo[]> {
    const result = await MeiliListIndices(connectionId);
    return (result ?? []) as unknown as MeiliIndexInfo[];
  },

  async meiliCreateIndex(connectionId: string, uid: string, primaryKey = ''): Promise<void> {
    await MeiliCreateIndex(connectionId, uid, primaryKey);
  },

  async meiliDeleteIndex(connectionId: string, uid: string): Promise<void> {
    await MeiliDeleteIndex(connectionId, uid);
  },

  async meiliSearch(req: MeiliSearchRequest): Promise<MeiliSearchResponse> {
    const result = await MeiliSearch(req as unknown as Parameters<typeof MeiliSearch>[0]);
    return (result ?? {
      hits: [],
      columns: [],
      estimated_total_hits: 0,
      processing_time_ms: 0,
      execution_time_ms: 0,
    }) as unknown as MeiliSearchResponse;
  },

  async meiliPutDocuments(
    connectionId: string,
    index: string,
    documentsJSON: string,
    primaryKey = ''
  ): Promise<void> {
    await MeiliPutDocuments(connectionId, index, documentsJSON, primaryKey);
  },

  async meiliDeleteDocument(connectionId: string, index: string, docId: string): Promise<void> {
    await MeiliDeleteDocument(connectionId, index, docId);
  },

  async meiliGetSettings(connectionId: string, index: string): Promise<string> {
    return (await MeiliGetSettings(connectionId, index)) ?? '{}';
  },

  async meiliUpdateSettings(
    connectionId: string,
    index: string,
    settingsJSON: string
  ): Promise<void> {
    await MeiliUpdateSettings(connectionId, index, settingsJSON);
  },

  async meiliRequest(
    connectionId: string,
    method: string,
    path: string,
    body = ''
  ): Promise<MeiliRequestResponse> {
    const result = await MeiliRequest(connectionId, method, path, body);
    return (result ?? {
      status_code: 0,
      body: '',
      execution_time_ms: 0,
    }) as unknown as MeiliRequestResponse;
  },

  // ── 数据迁移 ──

  async getMigrationPreview(
    sourceConnId: string,
    targetConnId: string,
    database: string,
    targetDatabase: string,
    tables: string[]
  ): Promise<{
    tables: {
      table_name: string;
      row_count: number;
      columns: { column_name: string; data_type: string; is_nullable: string }[];
      compatible: boolean;
      warnings: string[];
    }[];
    warnings: string[];
  }> {
    const { GetMigrationPreview } = await import('../../bindings/idblink/backend/app');
    const result = await GetMigrationPreview(
      sourceConnId,
      targetConnId,
      database,
      targetDatabase,
      tables
    );
    return result as unknown as {
      tables: {
        table_name: string;
        row_count: number;
        columns: { column_name: string; data_type: string; is_nullable: string }[];
        compatible: boolean;
        warnings: string[];
      }[];
      warnings: string[];
    };
  },

  async executeMigration(
    sourceConnId: string,
    targetConnId: string,
    database: string,
    targetDatabase: string,
    tables: string[],
    options: {
      create_table: boolean;
      drop_existing: boolean;
      truncate_target: boolean;
      batch_size: number;
    }
  ): Promise<{
    tables: {
      table_name: string;
      row_count: number;
      time_ms: number;
      success: boolean;
      error: string;
      warnings?: string[];
    }[];
    total_rows: number;
    total_time_ms: number;
    success: boolean;
    error: string;
  }> {
    const { ExecuteMigration } = await import('../../bindings/idblink/backend/app');
    const result = await ExecuteMigration(
      sourceConnId,
      targetConnId,
      database,
      targetDatabase,
      tables,
      options
    );
    return result as unknown as {
      tables: {
        table_name: string;
        row_count: number;
        time_ms: number;
        success: boolean;
        error: string;
        warnings?: string[];
      }[];
      total_rows: number;
      total_time_ms: number;
      success: boolean;
      error: string;
    };
  },

  // ── AI ──

  async getAIPresetProviders(): Promise<AIPresetProvider[]> {
    const { GetAIPresetProviders } = await import('../../bindings/idblink/backend/app');
    const result = await GetAIPresetProviders();
    return (result as unknown as { providers: AIPresetProvider[] }).providers;
  },

  async getAIModels(req: AIModelsRequest): Promise<AIModel[]> {
    const { GetAIModels } = await import('../../bindings/idblink/backend/app');
    const result = await GetAIModels(req);
    return (result as unknown as { models: AIModel[] }).models;
  },

  async getAICloudConfig(): Promise<AICloudConfig> {
    const { GetAICloudConfig } = await import('../../bindings/idblink/backend/app');
    const result = await GetAICloudConfig();
    return result as unknown as AICloudConfig;
  },

  async saveAICloudConfig(config: AICloudConfigInput): Promise<void> {
    const { SaveAICloudConfig } = await import('../../bindings/idblink/backend/app');
    await SaveAICloudConfig(config);
  },

  async testAIConnection(config: AICloudConfigInput): Promise<AIConnTestResult> {
    const { TestAIConnection } = await import('../../bindings/idblink/backend/app');
    const result = await TestAIConnection(config);
    return result as unknown as AIConnTestResult;
  },

  async executeAITask(req: AITaskRequest): Promise<AITaskResult> {
    const { ExecuteAITask } = await import('../../bindings/idblink/backend/app');
    const result = await ExecuteAITask(req);
    return result as unknown as AITaskResult;
  },

  async getAIStatus(): Promise<AIStatus> {
    const { GetAIStatus } = await import('../../bindings/idblink/backend/app');
    const result = await GetAIStatus();
    return result as unknown as AIStatus;
  },

  /** 结果导出：服务端全量导出（不受查询行数限制），返回实际导出行数 */
  async exportQueryResultToFile(
    connectionId: string,
    sql: string,
    database: string,
    format: string,
    path: string
  ): Promise<{ rows: number; total: number; elapsedMs: number }> {
    const { ExportQueryResultToFile } = await import('../../bindings/idblink/backend/app');
    const result = await ExportQueryResultToFile(connectionId, sql, database, format, path);
    return result as unknown as { rows: number; total: number; elapsedMs: number };
  },

  /** 导出完成后：在系统文件管理器中定位该文件 */
  async openInFolder(path: string): Promise<void> {
    const { OpenInFolder } = await import('../../bindings/idblink/backend/app');
    await OpenInFolder(path);
  },

  /** 结果导出：原生保存对话框（返回空串表示取消） */
  async saveExportFileDialog(defaultName: string, format: string): Promise<string> {
    const { SaveExportFileDialog } = await import('../../bindings/idblink/backend/app');
    return (await SaveExportFileDialog(defaultName, format)) ?? '';
  },

  /** 结果导出：把内容（base64）写入用户选择的路径 */
  async writeExportFile(path: string, contentBase64: string): Promise<void> {
    const { WriteExportFile } = await import('../../bindings/idblink/backend/app');
    await WriteExportFile(path, contentBase64);
  },

  /** SQL 优化上下文（后端收集的执行计划 + 涉及表 DDL） */
  async prepareSqlOptimize(
    connectionId: string,
    sql: string,
    database: string
  ): Promise<SQLOptimizeContext> {
    const { PrepareSQLOptimize } = await import('../../bindings/idblink/backend/app');
    const result = await PrepareSQLOptimize(connectionId, sql, database);
    return result as unknown as SQLOptimizeContext;
  },

  /** SQL 报错诊断的上下文：涉及表 DDL + 找不到的表的相近名字。只读，不执行用户的语句、不跑 EXPLAIN */
  async prepareSqlDiagnose(
    connectionId: string,
    sql: string,
    database: string
  ): Promise<SQLDiagnoseContext> {
    const { PrepareSQLDiagnose } = await import('../../bindings/idblink/backend/app');
    const result = await PrepareSQLDiagnose(connectionId, sql, database);
    return result as unknown as SQLDiagnoseContext;
  },

  // ── 诊断日志 ──
  // 前端异常的上报不在这里：utils/diagnostics.ts 直接调绑定（它装在 api 之前，不能依赖本模块）

  /** 诊断日志目录路径（设置页展示） */
  async getLogFolderPath(): Promise<string> {
    const { GetLogFolderPath } = await import('../../bindings/idblink/backend/app');
    return (await GetLogFolderPath()) ?? '';
  },

  async openLogFolder(): Promise<void> {
    const { OpenLogFolder } = await import('../../bindings/idblink/backend/app');
    await OpenLogFolder();
  },

  async getLogLevel(): Promise<'info' | 'debug'> {
    const lv = (await GetLogLevel()) ?? 'info';
    return lv === 'debug' ? 'debug' : 'info';
  },

  async setLogLevel(level: 'info' | 'debug'): Promise<void> {
    await SetLogLevel(level);
  },

  async listLogFiles(): Promise<import('../types/api').LogFileInfo[]> {
    return ((await ListLogFiles()) ?? []) as unknown as import('../types/api').LogFileInfo[];
  },

  async readLogFile(
    req: import('../types/api').ReadLogFileRequest
  ): Promise<import('../types/api').ReadLogFileResult> {
    return (await ReadLogFile(
      req as unknown as Parameters<typeof ReadLogFile>[0]
    )) as unknown as import('../types/api').ReadLogFileResult;
  },

  async clearOldLogFiles(): Promise<number> {
    return (await ClearOldLogFiles()) ?? 0;
  },

  /**
   * 表数据对比：按主键比对源表与目标表，并生成把目标表同步成源表的 SQL。
   * 只比对和生成，不执行任何写操作。
   */
  async compareTableData(req: DataCompareRequest): Promise<DataCompareResult> {
    const { CompareTableData } = await import('../../bindings/idblink/backend/app');
    return (await CompareTableData(req)) as unknown as DataCompareResult;
  },

  /** ER 图：一次取齐表、列（带主键标记）与外键 */
  async getERDiagram(connectionId: string, database?: string): Promise<ERDiagram> {
    const { GetERDiagram } = await import('../../bindings/idblink/backend/app');
    return (await GetERDiagram(connectionId, database ?? null)) as unknown as ERDiagram;
  },

  // ── AI 对话历史 ──

  async listAIChatSessions(): Promise<AIChatSession[]> {
    const { AIChatListSessions } = await import('../../bindings/idblink/backend/app');
    return ((await AIChatListSessions()) ?? []) as unknown as AIChatSession[];
  },

  async createAIChatSession(
    title: string,
    connectionId: string | null,
    contextJson: string
  ): Promise<AIChatSession> {
    const { AIChatCreateSession } = await import('../../bindings/idblink/backend/app');
    return (await AIChatCreateSession(
      title,
      connectionId,
      contextJson
    )) as unknown as AIChatSession;
  },

  /** 重命名（不改变「最近更新」排序） */
  async renameAIChatSession(id: string, title: string): Promise<void> {
    const { AIChatRenameSession } = await import('../../bindings/idblink/backend/app');
    await AIChatRenameSession(id, title);
  },

  /** 更新会话的表结构上下文（恢复会话时带回） */
  async updateAIChatSessionContext(
    id: string,
    connectionId: string | null,
    contextJson: string
  ): Promise<void> {
    const { AIChatUpdateSessionContext } = await import('../../bindings/idblink/backend/app');
    await AIChatUpdateSessionContext(id, connectionId, contextJson);
  },

  async deleteAIChatSession(id: string): Promise<void> {
    const { AIChatDeleteSession } = await import('../../bindings/idblink/backend/app');
    await AIChatDeleteSession(id);
  },

  async deleteAllAIChatSessions(): Promise<void> {
    const { AIChatDeleteAllSessions } = await import('../../bindings/idblink/backend/app');
    await AIChatDeleteAllSessions();
  },

  async getAIChatMessages(sessionId: string): Promise<StoredChatMessage[]> {
    const { AIChatGetMessages } = await import('../../bindings/idblink/backend/app');
    return ((await AIChatGetMessages(sessionId)) ?? []) as unknown as StoredChatMessage[];
  },

  async saveAIChatMessages(sessionId: string, batch: AIChatMessageBatch): Promise<void> {
    const { AIChatSaveMessages } = await import('../../bindings/idblink/backend/app');
    await AIChatSaveMessages(sessionId, batch);
  },

  // ── MCP ──

  async getMCPConfig(): Promise<MCPConfigInfo> {
    const { GetMCPConfig } = await import('../../bindings/idblink/backend/app');
    const result = await GetMCPConfig();
    return result as unknown as MCPConfigInfo;
  },
};
