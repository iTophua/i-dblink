import { expect, vi } from 'vitest';
import * as matchers from '@testing-library/jest-dom/matchers';
expect.extend(matchers);

export const mockTestConnection = vi.fn().mockResolvedValue(undefined);
export const mockConnectDatabase = vi.fn().mockResolvedValue(undefined);
export const mockDisconnectDatabase = vi.fn().mockResolvedValue(undefined);
export const mockDisconnectAllConnections = vi.fn().mockResolvedValue(undefined);
export const mockGetConnections = vi.fn().mockResolvedValue([]);
export const mockSaveConnection = vi.fn().mockResolvedValue(undefined);
export const mockSetConnectionOptions = vi.fn().mockResolvedValue(undefined);
export const mockUpdateConnectionPassword = vi.fn().mockResolvedValue(undefined);
export const mockDeleteConnection = vi.fn().mockResolvedValue(undefined);
export const mockGetGroups = vi.fn().mockResolvedValue([]);
export const mockSaveGroup = vi.fn().mockResolvedValue(undefined);
export const mockDeleteGroup = vi.fn().mockResolvedValue(undefined);
export const mockGetDatabases = vi.fn().mockResolvedValue([]);
export const mockGetTables = vi.fn().mockResolvedValue([]);
export const mockGetTablesCategorized = vi.fn().mockResolvedValue({ tables: [], views: [] });
export const mockGetTableStructure = vi.fn().mockResolvedValue({ columns: [], indexes: [], foreign_keys: [] });
export const mockGetColumns = vi.fn().mockResolvedValue([]);
export const mockGetAllColumns = vi.fn().mockResolvedValue({ tables: {} });
export const mockGetIndexes = vi.fn().mockResolvedValue([]);
export const mockGetForeignKeys = vi.fn().mockResolvedValue([]);
export const mockGetProcedures = vi.fn().mockResolvedValue([]);
export const mockGetFunctions = vi.fn().mockResolvedValue([]);
export const mockGetProcedureBody = vi.fn().mockResolvedValue('');
export const mockGetFunctionBody = vi.fn().mockResolvedValue('');
export const mockExecuteQuery = vi.fn().mockResolvedValue({ columns: [], rows: [] });
export const mockExecuteQueryLimited = vi.fn().mockResolvedValue({ columns: [], rows: [] });
export const mockExecuteScriptBatch = vi.fn().mockResolvedValue({ results: [] });
export const mockCancelScriptBatch = vi.fn().mockResolvedValue(undefined);
export const mockExecuteDDL = vi.fn().mockResolvedValue(undefined);
export const mockTruncateTable = vi.fn().mockResolvedValue(undefined);
export const mockDropTable = vi.fn().mockResolvedValue(undefined);
export const mockDropDatabase = vi.fn().mockResolvedValue(undefined);
export const mockDropView = vi.fn().mockResolvedValue(undefined);
export const mockRenameTable = vi.fn().mockResolvedValue(undefined);
export const mockMaintainTable = vi.fn().mockResolvedValue(undefined);
export const mockBeginTransaction = vi.fn().mockResolvedValue(undefined);
export const mockCommitTransaction = vi.fn().mockResolvedValue(true);
export const mockRollbackTransaction = vi.fn().mockResolvedValue(true);
export const mockGetTransactionStatus = vi.fn().mockResolvedValue(false);
export const mockGetServerInfo = vi.fn().mockResolvedValue({});
export const mockGetTableDDL = vi.fn().mockResolvedValue([]);
export const mockGetTriggers = vi.fn().mockResolvedValue([]);
export const mockGetSequences = vi.fn().mockResolvedValue([]);
export const mockGetEvents = vi.fn().mockResolvedValue([]);
export const mockSaveSnippet = vi.fn().mockResolvedValue('test-id');
export const mockGetSnippets = vi.fn().mockResolvedValue([]);
export const mockDeleteSnippet = vi.fn().mockResolvedValue(undefined);
export const mockStreamExportTable = vi.fn().mockResolvedValue({});
export const mockDumpDatabaseToFile = vi.fn().mockResolvedValue({
  path: '/tmp/dump.sql',
  tables_dumped: 1,
  views_dumped: 0,
  rows_written: 0,
  bytes_written: 128,
  elapsed_ms: 10,
});
export const mockCancelDumpSQL = vi.fn().mockResolvedValue(undefined);
export const mockCheckBackupTool = vi.fn().mockResolvedValue({
  available: true,
  builtin_supported: true,
  cli_available: false,
  default_ext: '.sql',
});
export const mockBackupDatabase = vi.fn().mockResolvedValue({});
export const mockBackupDatabaseWithOptions = vi.fn().mockResolvedValue({
  file_path: '/tmp/backup.sql',
  engine_used: 'builtin',
  tables_backed_up: 2,
  rows_written: 10,
  bytes_written: 1024,
  elapsed_ms: 50,
  compressed: false,
});
export const mockRestoreDatabase = vi.fn().mockResolvedValue({});
export const mockRestoreDatabaseWithOptions = vi.fn().mockResolvedValue({
  engine_used: 'builtin',
  statements_executed: 5,
  statements_failed: 0,
  elapsed_ms: 40,
});
export const mockCancelBackupRestore = vi.fn().mockResolvedValue(undefined);
export const mockSaveBackupFileDialog = vi.fn().mockResolvedValue('/tmp/backup.sql');
export const mockOpenBackupFileDialog = vi.fn().mockResolvedValue('/tmp/backup.sql');
export const mockGetUsers = vi.fn().mockResolvedValue({});
export const mockGetUserPrivileges = vi.fn().mockResolvedValue({});
export const mockGetTablePrivileges = vi.fn().mockResolvedValue([]);
export const mockCreateUser = vi.fn().mockResolvedValue(undefined);
export const mockDropUser = vi.fn().mockResolvedValue(undefined);
export const mockGrantPrivilege = vi.fn().mockResolvedValue(undefined);
export const mockRevokePrivilege = vi.fn().mockResolvedValue(undefined);
export const mockCompareSchema = vi.fn().mockResolvedValue({});
export const mockBatchImport = vi.fn().mockResolvedValue({ success_count: 0, failed_count: 0, total_count: 0 });
export const mockQuitApp = vi.fn().mockResolvedValue(undefined);
export const mockGreet = vi.fn().mockResolvedValue('');
export const mockGetAppVersion = vi.fn().mockResolvedValue('0.1.0');
export const mockCheckForUpdate = vi.fn().mockResolvedValue({
  current_version: '0.1.0',
  latest_version: '0.1.0',
  has_update: false,
  release_notes: '',
  download_url: '',
  can_auto_install: false,
  install_mode: 'manual',
  published_at: '',
});
export const mockDownloadUpdate = vi.fn().mockResolvedValue({
  file_path: '/tmp/iDBLink-macos.zip',
  asset_name: 'iDBLink-macos.zip',
  verified: true,
  can_auto_install: true,
  install_mode: 'replace_restart',
});
export const mockCancelUpdateDownload = vi.fn().mockResolvedValue(undefined);
export const mockInstallUpdate = vi.fn().mockResolvedValue({
  action: 'restarting',
  message: '',
});
export const mockStageUpdate = vi.fn().mockResolvedValue({
  version: 'v0.2.0',
  asset_name: 'iDBLink-macos-arm64.zip',
  file_path: '/tmp/pending-update/iDBLink-macos-arm64.zip',
  verified: true,
  can_auto_install: true,
  install_mode: 'replace_restart',
  ready_at: '2026-12-12T12:00:00Z',
});
export const mockGetPendingUpdate = vi.fn().mockResolvedValue(null);
export const mockInstallPendingUpdate = vi.fn().mockResolvedValue({
  action: 'restarting',
  message: '',
});
export const mockGetReleaseHistory = vi.fn().mockResolvedValue([]);
export const mockRedisListDatabases = vi.fn().mockResolvedValue([]);
export const mockRedisScanKeys = vi.fn().mockResolvedValue({
  keys: [],
  cursor: 0,
  has_more: false,
  db_size: 0,
});
export const mockRedisGetKey = vi.fn().mockResolvedValue({
  key: '',
  type: 'string',
  ttl: -1,
  length: 0,
  string_value: '',
});
export const mockRedisSetKey = vi.fn().mockResolvedValue(undefined);
export const mockRedisMutateKey = vi.fn().mockResolvedValue(undefined);
export const mockRedisSetTTL = vi.fn().mockResolvedValue(undefined);
export const mockRedisRenameKey = vi.fn().mockResolvedValue(undefined);
export const mockRedisDeleteKeys = vi.fn().mockResolvedValue(0);
export const mockRedisFlushDB = vi.fn().mockResolvedValue(undefined);
export const mockRedisExecuteCommand = vi.fn().mockResolvedValue({
  output: 'PONG',
  execution_time_ms: 1,
});
export const mockMongoFindDocuments = vi.fn().mockResolvedValue({
  documents: [],
  columns: [],
  total: 0,
  execution_time_ms: 1,
});
export const mockMongoInsertDocument = vi.fn().mockResolvedValue({
  inserted_count: 1,
  inserted_ids: ['1'],
});
export const mockMongoUpdateDocument = vi.fn().mockResolvedValue(undefined);
export const mockMongoDeleteDocuments = vi.fn().mockResolvedValue(1);
export const mockMongoAggregate = vi.fn().mockResolvedValue({
  documents: [],
  columns: [],
  total: 0,
  execution_time_ms: 1,
});
export const mockMongoCreateCollection = vi.fn().mockResolvedValue(undefined);
export const mockMongoRunCommand = vi.fn().mockResolvedValue({
  output: '{ "ok": 1 }',
  execution_time_ms: 1,
});
export const mockESListIndices = vi.fn().mockResolvedValue([]);
export const mockESSearch = vi.fn().mockResolvedValue({
  hits: [],
  columns: [],
  total: 0,
  took_ms: 1,
  execution_time_ms: 1,
});
export const mockESGetMapping = vi.fn().mockResolvedValue({
  index: '',
  mapping_json: '{}',
  settings_json: '{}',
  fields: [],
});
export const mockESPutDocument = vi.fn().mockResolvedValue('1');
export const mockESDeleteDocument = vi.fn().mockResolvedValue(undefined);
export const mockESCreateIndex = vi.fn().mockResolvedValue(undefined);
export const mockESDeleteIndex = vi.fn().mockResolvedValue(undefined);
export const mockESRequest = vi.fn().mockResolvedValue({
  status_code: 200,
  body: '{ "status": "green" }',
  execution_time_ms: 1,
});
export const mockInfluxListBuckets = vi.fn().mockResolvedValue([]);
export const mockInfluxListMeasurements = vi.fn().mockResolvedValue([]);
export const mockInfluxQuery = vi.fn().mockResolvedValue({
  columns: [],
  rows: [],
  raw_csv: '',
  execution_time_ms: 1,
});
export const mockInfluxWrite = vi.fn().mockResolvedValue(undefined);
export const mockMemcachedListKeys = vi.fn().mockResolvedValue({ keys: [], total_items: 0 });
export const mockMemcachedGetKey = vi.fn().mockResolvedValue({
  key: '',
  value: '',
  flags: 0,
  bytes: 0,
  found: false,
});
export const mockMemcachedSetKey = vi.fn().mockResolvedValue(undefined);
export const mockMemcachedDeleteKey = vi.fn().mockResolvedValue(true);
export const mockMemcachedStats = vi.fn().mockResolvedValue({});
export const mockMemcachedFlushAll = vi.fn().mockResolvedValue(undefined);
export const mockMemcachedExecuteCommand = vi.fn().mockResolvedValue({
  output: 'VERSION 1.6.29',
  execution_time_ms: 1,
});
export const mockCouchDBListDatabases = vi.fn().mockResolvedValue([]);
export const mockCouchDBCreateDatabase = vi.fn().mockResolvedValue(undefined);
export const mockCouchDBDeleteDatabase = vi.fn().mockResolvedValue(undefined);
export const mockCouchDBListDocs = vi.fn().mockResolvedValue({
  documents: [],
  columns: [],
  total: 0,
  execution_time_ms: 1,
});
export const mockCouchDBFind = vi.fn().mockResolvedValue({
  documents: [],
  columns: [],
  total: 0,
  execution_time_ms: 1,
});
export const mockCouchDBPutDoc = vi.fn().mockResolvedValue({ id: 'doc1', rev: '1-abc' });
export const mockCouchDBDeleteDoc = vi.fn().mockResolvedValue(undefined);
export const mockCouchDBRequest = vi.fn().mockResolvedValue({
  status_code: 200,
  body: '{ "couchdb": "Welcome" }',
  execution_time_ms: 1,
});
export const mockMeiliListIndices = vi.fn().mockResolvedValue([]);
export const mockMeiliCreateIndex = vi.fn().mockResolvedValue(undefined);
export const mockMeiliDeleteIndex = vi.fn().mockResolvedValue(undefined);
export const mockMeiliSearch = vi.fn().mockResolvedValue({
  hits: [],
  columns: [],
  estimated_total_hits: 0,
  processing_time_ms: 1,
  execution_time_ms: 1,
});
export const mockMeiliPutDocuments = vi.fn().mockResolvedValue(undefined);
export const mockMeiliDeleteDocument = vi.fn().mockResolvedValue(undefined);
export const mockMeiliGetSettings = vi.fn().mockResolvedValue('{}');
export const mockMeiliUpdateSettings = vi.fn().mockResolvedValue(undefined);
export const mockMeiliRequest = vi.fn().mockResolvedValue({
  status_code: 200,
  body: '{ "status": "available" }',
  execution_time_ms: 1,
});
export const mockSetShortcutRecording = vi.fn().mockResolvedValue(undefined);
export const mockSetMenuLanguage = vi.fn().mockResolvedValue(undefined);
export const mockGetConnectionSSHCredentials = vi.fn().mockResolvedValue({ password: '', passphrase: '' });
export const mockGetConnectionPassword = vi.fn().mockResolvedValue('');
export const mockWriteAppLog = vi.fn().mockResolvedValue(undefined);
export const mockGetLogFolderPath = vi.fn().mockResolvedValue('/tmp/idblink-logs');
export const mockOpenLogFolder = vi.fn().mockResolvedValue(undefined);
export const mockGetLogLevel = vi.fn().mockResolvedValue('info');
export const mockSetLogLevel = vi.fn().mockResolvedValue(undefined);
export const mockListLogFiles = vi.fn().mockResolvedValue([]);
export const mockReadLogFile = vi.fn().mockResolvedValue({
  filename: '',
  file_size: 0,
  total_lines: 0,
  matched_lines: 0,
  truncated: false,
  entries: [],
});
export const mockClearOldLogFiles = vi.fn().mockResolvedValue(0);
export const mockGetConnectionHistory = vi.fn().mockResolvedValue([]);
export const mockClearConnectionHistory = vi.fn().mockResolvedValue(undefined);
export const mockAIChatListSessions = vi.fn().mockResolvedValue([]);
export const mockAIChatCreateSession = vi.fn().mockResolvedValue({
  id: 'session-1',
  title: '',
  connection_id: null,
  context_json: '',
  created_at: '2026-01-01T00:00:00.000000000Z',
  updated_at: '2026-01-01T00:00:00.000000000Z',
});
export const mockAIChatRenameSession = vi.fn().mockResolvedValue(undefined);
export const mockAIChatUpdateSessionContext = vi.fn().mockResolvedValue(undefined);
export const mockAIChatDeleteSession = vi.fn().mockResolvedValue(undefined);
export const mockAIChatDeleteAllSessions = vi.fn().mockResolvedValue(undefined);
export const mockAIChatGetMessages = vi.fn().mockResolvedValue([]);
export const mockAIChatSaveMessages = vi.fn().mockResolvedValue(undefined);
export const mockGetERDiagram = vi.fn().mockResolvedValue({ tables: [], edges: [] });
export const mockCompareTableData = vi.fn().mockResolvedValue({
  key_columns: [],
  compare_columns: [],
  source_only_columns: [],
  target_only_columns: [],
  source_rows: 0,
  target_rows: 0,
  same_count: 0,
  modified_count: 0,
  source_only_count: 0,
  target_only_count: 0,
  truncated: false,
  warnings: [],
  modified: [],
  source_only: [],
  target_only: [],
  sql: '',
  sql_counts: { update: 0, insert: 0, delete: 0 },
  sql_truncated: false,
});

vi.mock('../../bindings/idblink/backend/app', () => ({
  WriteAppLog: mockWriteAppLog,
  GetLogFolderPath: mockGetLogFolderPath,
  OpenLogFolder: mockOpenLogFolder,
  GetLogLevel: mockGetLogLevel,
  SetLogLevel: mockSetLogLevel,
  ListLogFiles: mockListLogFiles,
  ReadLogFile: mockReadLogFile,
  ClearOldLogFiles: mockClearOldLogFiles,
  GetConnectionHistory: mockGetConnectionHistory,
  ClearConnectionHistory: mockClearConnectionHistory,
  AIChatListSessions: mockAIChatListSessions,
  AIChatCreateSession: mockAIChatCreateSession,
  AIChatRenameSession: mockAIChatRenameSession,
  AIChatUpdateSessionContext: mockAIChatUpdateSessionContext,
  AIChatDeleteSession: mockAIChatDeleteSession,
  AIChatDeleteAllSessions: mockAIChatDeleteAllSessions,
  AIChatGetMessages: mockAIChatGetMessages,
  AIChatSaveMessages: mockAIChatSaveMessages,
  GetERDiagram: mockGetERDiagram,
  CompareTableData: mockCompareTableData,
  TestConnection: mockTestConnection,
  ConnectDatabase: mockConnectDatabase,
  DisconnectDatabase: mockDisconnectDatabase,
  DisconnectAllConnections: mockDisconnectAllConnections,
  GetConnections: mockGetConnections,
  GetConnectionPassword: mockGetConnectionPassword,
  GetConnectionSSHCredentials: mockGetConnectionSSHCredentials,
  SaveConnection: mockSaveConnection,
  SetConnectionOptions: mockSetConnectionOptions,
  UpdateConnectionPassword: mockUpdateConnectionPassword,
  DeleteConnection: mockDeleteConnection,
  GetGroups: mockGetGroups,
  SaveGroup: mockSaveGroup,
  DeleteGroup: mockDeleteGroup,
  GetDatabases: mockGetDatabases,
  GetTables: mockGetTables,
  GetTablesCategorized: mockGetTablesCategorized,
  GetTableStructure: mockGetTableStructure,
  GetColumns: mockGetColumns,
  GetAllColumns: mockGetAllColumns,
  GetIndexes: mockGetIndexes,
  GetForeignKeys: mockGetForeignKeys,
  GetProcedures: mockGetProcedures,
  GetFunctions: mockGetFunctions,
  GetProcedureBody: mockGetProcedureBody,
  GetFunctionBody: mockGetFunctionBody,
  ExecuteQuery: mockExecuteQuery,
  ExecuteQueryLimited: mockExecuteQueryLimited,
  ExecuteScriptBatch: mockExecuteScriptBatch,
  CancelScriptBatch: mockCancelScriptBatch,
  ExecuteDDL: mockExecuteDDL,
  TruncateTable: mockTruncateTable,
  DropTable: mockDropTable,
  DropDatabase: mockDropDatabase,
  DropView: mockDropView,
  RenameTable: mockRenameTable,
  MaintainTable: mockMaintainTable,
  BeginTransaction: mockBeginTransaction,
  CommitTransaction: mockCommitTransaction,
  RollbackTransaction: mockRollbackTransaction,
  GetTransactionStatus: mockGetTransactionStatus,
  GetServerInfo: mockGetServerInfo,
  GetTableDDL: mockGetTableDDL,
  GetTriggers: mockGetTriggers,
  GetSequences: mockGetSequences,
  GetEvents: mockGetEvents,
  SaveSnippet: mockSaveSnippet,
  GetSnippets: mockGetSnippets,
  DeleteSnippet: mockDeleteSnippet,
  StreamExportTable: mockStreamExportTable,
  DumpDatabaseToFile: mockDumpDatabaseToFile,
  CancelDumpSQL: mockCancelDumpSQL,
  CheckBackupTool: mockCheckBackupTool,
  BackupDatabase: mockBackupDatabase,
  BackupDatabaseWithOptions: mockBackupDatabaseWithOptions,
  RestoreDatabase: mockRestoreDatabase,
  RestoreDatabaseWithOptions: mockRestoreDatabaseWithOptions,
  CancelBackupRestore: mockCancelBackupRestore,
  SaveBackupFileDialog: mockSaveBackupFileDialog,
  OpenBackupFileDialog: mockOpenBackupFileDialog,
  GetUsers: mockGetUsers,
  GetUserPrivileges: mockGetUserPrivileges,
  GetTablePrivileges: mockGetTablePrivileges,
  CreateUser: mockCreateUser,
  DropUser: mockDropUser,
  GrantPrivilege: mockGrantPrivilege,
  RevokePrivilege: mockRevokePrivilege,
  CompareSchema: mockCompareSchema,
  BatchImport: mockBatchImport,
  QuitApp: mockQuitApp,
  Greet: mockGreet,
  GetAppVersion: mockGetAppVersion,
  CheckForUpdate: mockCheckForUpdate,
  DownloadUpdate: mockDownloadUpdate,
  CancelUpdateDownload: mockCancelUpdateDownload,
  InstallUpdate: mockInstallUpdate,
  StageUpdate: mockStageUpdate,
  GetPendingUpdate: mockGetPendingUpdate,
  InstallPendingUpdate: mockInstallPendingUpdate,
  GetReleaseHistory: mockGetReleaseHistory,
  SetNativeWindowAppearance: vi.fn(() => Promise.resolve()),
  ReadSqlFile: vi.fn().mockResolvedValue(''),
  TakePendingOpenFile: vi.fn().mockResolvedValue(''),
  SetCloseGuardState: vi.fn().mockResolvedValue(undefined),
  SetMenuLanguage: mockSetMenuLanguage,
  SetShortcutRecording: mockSetShortcutRecording,
  OpenResultPopup: vi.fn().mockResolvedValue('result-1'),
  SaveSqlFileDialog: vi.fn().mockResolvedValue(''),
  SaveStartupTheme: vi.fn().mockResolvedValue(undefined),
  WriteSqlFile: vi.fn().mockResolvedValue(undefined),
  ReadImportFile: vi.fn().mockResolvedValue({ name: '', data: '' }),
  RedisListDatabases: mockRedisListDatabases,
  RedisScanKeys: mockRedisScanKeys,
  RedisGetKey: mockRedisGetKey,
  RedisSetKey: mockRedisSetKey,
  RedisMutateKey: mockRedisMutateKey,
  RedisSetTTL: mockRedisSetTTL,
  RedisRenameKey: mockRedisRenameKey,
  RedisDeleteKeys: mockRedisDeleteKeys,
  RedisFlushDB: mockRedisFlushDB,
  RedisExecuteCommand: mockRedisExecuteCommand,
  MongoFindDocuments: mockMongoFindDocuments,
  MongoInsertDocument: mockMongoInsertDocument,
  MongoUpdateDocument: mockMongoUpdateDocument,
  MongoDeleteDocuments: mockMongoDeleteDocuments,
  MongoAggregate: mockMongoAggregate,
  MongoCreateCollection: mockMongoCreateCollection,
  MongoRunCommand: mockMongoRunCommand,
  ESListIndices: mockESListIndices,
  ESSearch: mockESSearch,
  ESGetMapping: mockESGetMapping,
  ESPutDocument: mockESPutDocument,
  ESDeleteDocument: mockESDeleteDocument,
  ESCreateIndex: mockESCreateIndex,
  ESDeleteIndex: mockESDeleteIndex,
  ESRequest: mockESRequest,
  InfluxListBuckets: mockInfluxListBuckets,
  InfluxListMeasurements: mockInfluxListMeasurements,
  InfluxQuery: mockInfluxQuery,
  InfluxWrite: mockInfluxWrite,
  MemcachedListKeys: mockMemcachedListKeys,
  MemcachedGetKey: mockMemcachedGetKey,
  MemcachedSetKey: mockMemcachedSetKey,
  MemcachedDeleteKey: mockMemcachedDeleteKey,
  MemcachedStats: mockMemcachedStats,
  MemcachedFlushAll: mockMemcachedFlushAll,
  MemcachedExecuteCommand: mockMemcachedExecuteCommand,
  CouchDBListDatabases: mockCouchDBListDatabases,
  CouchDBCreateDatabase: mockCouchDBCreateDatabase,
  CouchDBDeleteDatabase: mockCouchDBDeleteDatabase,
  CouchDBListDocs: mockCouchDBListDocs,
  CouchDBFind: mockCouchDBFind,
  CouchDBPutDoc: mockCouchDBPutDoc,
  CouchDBDeleteDoc: mockCouchDBDeleteDoc,
  CouchDBRequest: mockCouchDBRequest,
  MeiliListIndices: mockMeiliListIndices,
  MeiliCreateIndex: mockMeiliCreateIndex,
  MeiliDeleteIndex: mockMeiliDeleteIndex,
  MeiliSearch: mockMeiliSearch,
  MeiliPutDocuments: mockMeiliPutDocuments,
  MeiliDeleteDocument: mockMeiliDeleteDocument,
  MeiliGetSettings: mockMeiliGetSettings,
  MeiliUpdateSettings: mockMeiliUpdateSettings,
  MeiliRequest: mockMeiliRequest,
}));

vi.mock('@wailsio/runtime', () => ({
  JSONStream: vi.fn(() => ({
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: vi.fn(),
    close: vi.fn(),
    bufferedAmount: 0,
  })),
  Events: {
    On: vi.fn(() => vi.fn()),
    Once: vi.fn(() => vi.fn()),
    Off: vi.fn(),
    OffAll: vi.fn(),
    Emit: vi.fn(() => Promise.resolve(true)),
  },
  Window: {
    SetTitle: vi.fn(() => Promise.resolve()),
    Minimise: vi.fn(() => Promise.resolve()),
    Hide: vi.fn(() => Promise.resolve()),
    SetBackgroundColour: vi.fn(() => Promise.resolve()),
  },
  Dialogs: {
    OpenFile: vi.fn(() => Promise.resolve('')),
    SaveFile: vi.fn(() => Promise.resolve('')),
  },
  Browser: {
    OpenURL: vi.fn(() => Promise.resolve()),
  },
}));

