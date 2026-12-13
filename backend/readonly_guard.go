package backend

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"idblink/backend/api"
	"idblink/backend/localdb"
)

// ==================== 只读连接保护 ====================
//
// 连接可以勾选「只读」：之后所有会改动数据的操作在后端被拒绝——界面照常可点，点了报错。
// 界面和 MCP 工具走的是同一批 App 方法，所以一处拦截两边都生效。
//
// 拦截点只有三个，覆盖全部执行路径：
//   - callHandler / callHandlerRaw：handler 调用的唯一入口，按 handler 名查表；
//   - executeQueryCore：编辑器、脚本、数据编辑走的直通查询路径；
//   - 不经 handler 的恢复入口（RestoreDatabaseWithOptions）与导出查询。
//
// 这是防误操作的兜底，不是安全边界：SELECT 里带副作用的函数（pg_terminate_backend、
// Oracle 的 seq.NEXTVAL）拦不住，生产库仍应使用数据库账号自身的只读权限。

// readOnlyErrCode 只读拦截的错误标识，也是错误文本的前缀（前端据此给出专门提示）。
const readOnlyErrCode = "READ_ONLY_CONNECTION"

// errReadOnly 所有只读拦截错误的根因，调用方用 errors.Is 识别。
var errReadOnly = errors.New(readOnlyErrCode)

type readOnlyError struct {
	conn *localdb.DbConnection
	op   string
}

func (e *readOnlyError) Error() string {
	return fmt.Sprintf("%s: connection %q is in read-only mode, %s was blocked",
		readOnlyErrCode, e.conn.Name, e.op)
}

func (e *readOnlyError) Unwrap() error { return errReadOnly }

// sqlReadOnlyGate 判定一条 SQL 在该方言下是否只读。判定逻辑在 MCP 的只读门禁里
// （mcpserver 引用 backend，反向引用不了），由 main 注入 mcpserver.IsReadOnlyQuery；
// 没注入时只读连接上的 SQL 一律拒绝。
var sqlReadOnlyGate func(dbType, sql string) bool

// SetSQLReadOnlyGate 注册 SQL 只读判定。必须在服务对外可用之前调用。
func (a *App) SetSQLReadOnlyGate(f func(dbType, sql string) bool) { sqlReadOnlyGate = f }

// readOnlyHandlers 纯读的 handler：只读连接上原样放行。
// 不在这张表里、也不在 contentGuardedHandlers 里的 handler，在只读连接上一律拒绝——
// 新增的写入口默认就是被拦的，不需要记得来加。
var readOnlyHandlers = map[string]bool{
	// 连接本身：建立、断开、测试连通都不动数据
	"Connect": true, "Disconnect": true, "Test": true,
	// 不经 callHandler 的直通查询：只读检查在 executeQueryCore 里逐条做，这里归档只为全量对照
	"ExecuteQueryDirect": true,
	// 元数据与服务器信息
	"GetDBTypeFor": true, "GetDatabases": true, "GetTables": true, "GetTablesCategorized": true,
	"GetColumns": true, "GetAllColumns": true, "GetIndexes": true, "GetForeignKeys": true,
	"GetTableStructure": true, "GetRoutines": true, "GetProcedures": true, "GetFunctions": true,
	"GetProcedureBody": true, "GetFunctionBody": true, "GetTableDDL": true, "GetDatabaseDDL": true,
	"GetTriggers": true, "GetEvents": true, "GetSequences": true, "GetSchemas": true,
	"GetCheckConstraints": true, "GetERDiagram": true, "GetTransactionStatus": true,
	"GetServerInfo": true, "GetServerStatus": true, "GetProcessList": true,
	"GetMonitorSample": true, "GetMonitorActivity": true,
	// 用户与权限的查看
	"GetUsers": true, "GetPrivileges": true, "GetTablePrivileges": true,
	// 只读出的导出、备份、比对与预览
	"StreamExport": true, "GenerateDoc": true, "CheckBackupTool": true, "Backup": true,
	"CompareSchema": true, "CompareTableData": true, "GetMigrationPreview": true,
	// 回滚总是安全的：改成只读之前开的事务还能收尾
	"RollbackTransaction": true,
	// Redis
	"RedisListDatabases": true, "RedisScanKeys": true, "RedisGetKey": true,
	"RedisExportKeysToFile": true, "RedisAnalyzeBigKeys": true, "GetRedisSlowLog": true,
	// MongoDB
	"MongoFindDocuments": true, "MongoExportCollectionToFile": true,
	// Elasticsearch
	"ESListIndices": true, "ESSearch": true, "ESGetMapping": true,
	"ESExportIndexToFile": true, "ESGetTaskStatus": true,
	// Meilisearch
	"MeiliListIndices": true, "MeiliSearch": true, "MeiliGetSettings": true,
	// CouchDB
	"CouchDBListDatabases": true, "CouchDBListDocs": true, "CouchDBFind": true,
	// Memcached
	"MemcachedListKeys": true, "MemcachedGetKey": true, "MemcachedStats": true,
	// InfluxDB
	"InfluxListBuckets": true, "InfluxListMeasurements": true,
}

// guardedRequest 只读守卫关心的请求字段（各 handler 的请求体都是 JSON 对象）。
type guardedRequest struct {
	ConnectionID    string `json:"connection_id"`
	TargetConnID    string `json:"target_connection_id"`
	TargetConnIDAlt string `json:"target_conn_id"`
	SQL             string `json:"sql"`
	Command         string `json:"command"`
	Pipeline        string `json:"pipeline"`
	Query           string `json:"query"`
	Method          string `json:"method"`
	Path            string `json:"path"`
}

// contentGuardedHandlers 输入是自由内容的 handler：只读连接上按内容判定，
// 判定函数复用各家执行器旁边已有的 IsReadOnly* / Parse*，和执行器用同一套解析。
// 返回非 nil 表示这次输入会写数据。
var contentGuardedHandlers = map[string]func(conn *localdb.DbConnection, req guardedRequest) error{
	"Query": func(conn *localdb.DbConnection, req guardedRequest) error {
		return guardSQLText(conn, req.SQL)
	},
	"RedisExecuteCommand": func(_ *localdb.DbConnection, req guardedRequest) error {
		args, err := api.ParseRedisCommandArgs(req.Command)
		if err != nil || !api.IsReadOnlyRedisCommand(args) {
			return fmt.Errorf("non-read-only Redis command")
		}
		return nil
	},
	"MongoRunCommand": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyMongoCommand(req.Command) {
			return fmt.Errorf("non-read-only MongoDB command")
		}
		return nil
	},
	"MongoAggregate": func(_ *localdb.DbConnection, req guardedRequest) error {
		stages, err := api.ParseMongoPipeline(req.Pipeline)
		if err != nil || !api.IsReadOnlyMongoPipeline(stages) {
			return fmt.Errorf("aggregation pipeline writes a collection")
		}
		return nil
	},
	"MemcachedExecuteCommand": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyMemcachedCommand(req.Command) {
			return fmt.Errorf("non-read-only Memcached command")
		}
		return nil
	},
	"ESRequest": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyESRequest(req.Method, req.Path) {
			return fmt.Errorf("non-read-only Elasticsearch request")
		}
		return nil
	},
	"CouchDBRequest": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyCouchDBRequest(req.Method, req.Path) {
			return fmt.Errorf("non-read-only CouchDB request")
		}
		return nil
	},
	"MeiliRequest": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyMeiliRequest(req.Method, req.Path) {
			return fmt.Errorf("non-read-only Meilisearch request")
		}
		return nil
	},
	"InfluxQuery": func(_ *localdb.DbConnection, req guardedRequest) error {
		if !api.IsReadOnlyFluxQuery(req.Query) {
			return fmt.Errorf("Flux script contains a write sink")
		}
		return nil
	},
}

// guardHandlerCall 在 handler 调用前检查只读连接。name 是 handler 方法名，body 是已序列化的请求体。
// 不在只读连接上，或者请求体里没有连接标识时什么都不做。
func (a *App) guardHandlerCall(name string, body []byte) error {
	if a.storage == nil || readOnlyHandlers[name] {
		return nil
	}
	if !bytes.Contains(body, []byte("connection_id")) && !bytes.Contains(body, []byte("conn_id")) {
		return nil
	}
	var req guardedRequest
	if json.Unmarshal(body, &req) != nil {
		return nil
	}

	content := contentGuardedHandlers[name]
	ids := []string{req.ConnectionID}
	if content == nil {
		// 迁移这类两端连接的操作只看写入的那一端：源端是只读连接不影响
		ids = append(ids, req.TargetConnID, req.TargetConnIDAlt)
	}
	for _, id := range ids {
		if id == "" {
			continue
		}
		conn, err := a.storage.GetConnection(id)
		if err != nil || conn == nil || !conn.ReadOnly {
			continue
		}
		if content != nil {
			if reason := content(conn, req); reason != nil {
				return a.blockReadOnly(conn, name, reason.Error())
			}
			continue
		}
		return a.blockReadOnly(conn, name, "")
	}
	return nil
}

// guardSQLText 用注入的只读门禁判定一条 SQL；没注入门禁时一律拒绝。
func guardSQLText(conn *localdb.DbConnection, sqlText string) error {
	if sqlReadOnlyGate == nil || !sqlReadOnlyGate(conn.DbType, sqlText) {
		return fmt.Errorf("non-read-only SQL")
	}
	return nil
}

// guardReadOnlySQL 只读连接上执行 SQL 前的检查（编辑器、脚本、数据编辑、导入走的直通路径）。
func (a *App) guardReadOnlySQL(connectionID, sqlText string) error {
	conn := a.readOnlyConn(connectionID)
	if conn == nil {
		return nil
	}
	if reason := guardSQLText(conn, sqlText); reason != nil {
		return a.blockReadOnly(conn, "SQL", reason.Error())
	}
	return nil
}

// guardReadOnlyWrite 只读连接上的显式写操作（不经 handler 的入口用）。
func (a *App) guardReadOnlyWrite(connectionID, operation string) error {
	conn := a.readOnlyConn(connectionID)
	if conn == nil {
		return nil
	}
	return a.blockReadOnly(conn, operation, "")
}

// readOnlyConn 返回处于只读模式的连接，不是只读（或找不到）时为 nil。
func (a *App) readOnlyConn(connectionID string) *localdb.DbConnection {
	if a.storage == nil || connectionID == "" {
		return nil
	}
	conn, err := a.storage.GetConnection(connectionID)
	if err != nil || conn == nil || !conn.ReadOnly {
		return nil
	}
	return conn
}

// blockReadOnly 记下这次拦截（诊断日志 + 操作审计）并返回错误。
func (a *App) blockReadOnly(conn *localdb.DbConnection, operation, reason string) error {
	slog.Warn("read-only guard blocked operation",
		"connection_id", conn.ID, "operation", operation, "reason", reason)
	a.recordOpHistory(conn.ID, "", "blocked", strings.TrimSpace(operation+" "+reason), 0, 0, false, "")
	return &readOnlyError{conn: conn, op: operation}
}

// normalizeEnvironment 归一化环境标签，只保留约定值（prod / staging / test / dev），其余视为未设置。
func normalizeEnvironment(env string) string {
	switch strings.ToLower(strings.TrimSpace(env)) {
	case "prod", "production", "生产", "生产环境":
		return "prod"
	case "staging", "stage", "pre", "预发", "预发布", "预发布环境":
		return "staging"
	case "test", "testing", "qa", "测试", "测试环境":
		return "test"
	case "dev", "development", "local", "开发", "开发环境":
		return "dev"
	default:
		return ""
	}
}
