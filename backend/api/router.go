package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"runtime/debug"

	"idblink/backend/db"
	"idblink/backend/models"
)

// recoverMiddleware 包装 handler，捕获 panic 防止 sidecar 进程崩溃
func recoverMiddleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				stack := debug.Stack()
				fmt.Fprintf(
					os.Stderr,
					"[PANIC] %s %s: %v\n%s\n",
					r.Method, r.URL.Path, rec, stack,
				)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(models.GenericResponse{
					Error: fmt.Sprintf("internal server error: %v", rec),
				})
			}
		}()
		next(w, r)
	}
}

// RegisterRoutes 注册所有 API 路由
func RegisterRoutes(mux *http.ServeMux, manager *db.Manager) {
	h := &Handler{
		mgr:    manager,
		tunnel: NewTunnelManager(),
	}

	mux.HandleFunc("GET /health", recoverMiddleware(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	}))

	mux.HandleFunc("POST /connect", recoverMiddleware(h.Connect))
	mux.HandleFunc("POST /disconnect", recoverMiddleware(h.Disconnect))
	mux.HandleFunc("POST /test", recoverMiddleware(h.Test))
	mux.HandleFunc("POST /query", recoverMiddleware(h.Query))
	mux.HandleFunc("POST /databases", recoverMiddleware(h.GetDatabases))
	mux.HandleFunc("POST /tables", recoverMiddleware(h.GetTables))
	mux.HandleFunc("POST /tables-categorized", recoverMiddleware(h.GetTablesCategorized))
	mux.HandleFunc("POST /columns", recoverMiddleware(h.GetColumns))
	mux.HandleFunc("POST /all-columns", recoverMiddleware(h.GetAllColumns))
	mux.HandleFunc("POST /indexes", recoverMiddleware(h.GetIndexes))
	mux.HandleFunc("POST /foreign-keys", recoverMiddleware(h.GetForeignKeys))
	mux.HandleFunc("POST /table-structure", recoverMiddleware(h.GetTableStructure))
	mux.HandleFunc("POST /routines", recoverMiddleware(h.GetRoutines))
	mux.HandleFunc("POST /procedures", recoverMiddleware(h.GetProcedures))
	mux.HandleFunc("POST /functions", recoverMiddleware(h.GetFunctions))
	mux.HandleFunc("POST /procedure-body", recoverMiddleware(h.GetProcedureBody))
	mux.HandleFunc("POST /function-body", recoverMiddleware(h.GetFunctionBody))

	// DDL 操作
	mux.HandleFunc("POST /table-ddl", recoverMiddleware(h.GetTableDDL))
	mux.HandleFunc("POST /database-ddl", recoverMiddleware(h.GetDatabaseDDL))
	mux.HandleFunc("POST /execute-ddl", recoverMiddleware(h.ExecuteDDL))
	mux.HandleFunc("POST /truncate-table", recoverMiddleware(h.TruncateTable))
	mux.HandleFunc("POST /drop-table", recoverMiddleware(h.DropTable))
	mux.HandleFunc("POST /drop-database", recoverMiddleware(h.DropDatabase))
	mux.HandleFunc("POST /drop-view", recoverMiddleware(h.DropView))
	mux.HandleFunc("POST /rename-table", recoverMiddleware(h.RenameTable))
	mux.HandleFunc("POST /table-maintenance", recoverMiddleware(h.MaintainTable))

	// 事务控制
	mux.HandleFunc("POST /begin-transaction", recoverMiddleware(h.BeginTransaction))
	mux.HandleFunc("POST /commit-transaction", recoverMiddleware(h.CommitTransaction))
	mux.HandleFunc("POST /rollback-transaction", recoverMiddleware(h.RollbackTransaction))
	mux.HandleFunc("POST /transaction-status", recoverMiddleware(h.GetTransactionStatus))

	// 服务器信息
	mux.HandleFunc("POST /server-info", recoverMiddleware(h.GetServerInfo))
	mux.HandleFunc("POST /server-status", recoverMiddleware(h.GetServerStatus))

	// 实时监控与运行中操作
	mux.HandleFunc("POST /monitor/sample", recoverMiddleware(h.GetMonitorSample))
	mux.HandleFunc("POST /monitor/activity", recoverMiddleware(h.GetMonitorActivity))
	mux.HandleFunc("POST /monitor/cancel-operation", recoverMiddleware(h.CancelMonitorOperation))

	// 触发器/事件
	mux.HandleFunc("POST /triggers", recoverMiddleware(h.GetTriggers))
	mux.HandleFunc("POST /events", recoverMiddleware(h.GetEvents))

	// 流式导出
	mux.HandleFunc("POST /stream-export", recoverMiddleware(h.StreamExport))

	// 备份恢复
	mux.HandleFunc("POST /check-backup-tool", recoverMiddleware(h.CheckBackupTool))
	mux.HandleFunc("POST /backup", recoverMiddleware(h.Backup))
	mux.HandleFunc("POST /restore", recoverMiddleware(h.Restore))

	// 用户权限管理
	mux.HandleFunc("POST /users", recoverMiddleware(h.GetUsers))
	mux.HandleFunc("POST /privileges", recoverMiddleware(h.GetPrivileges))
	mux.HandleFunc("POST /table-privileges", recoverMiddleware(h.GetTablePrivileges))
	mux.HandleFunc("POST /create-user", recoverMiddleware(h.CreateUser))
	mux.HandleFunc("POST /drop-user", recoverMiddleware(h.DropUser))
	mux.HandleFunc("POST /grant", recoverMiddleware(h.GrantPrivilege))
	mux.HandleFunc("POST /revoke", recoverMiddleware(h.RevokePrivilege))

	// 结构比较
	mux.HandleFunc("POST /compare-schema", recoverMiddleware(h.CompareSchema))

	// 批量导入
	mux.HandleFunc("POST /batch-import", recoverMiddleware(h.BatchImport))

	// 进程管理
	mux.HandleFunc("POST /process-list", recoverMiddleware(h.GetProcessList))
	mux.HandleFunc("POST /kill-process", recoverMiddleware(h.KillProcess))

	// 序列管理
	mux.HandleFunc("POST /sequences", recoverMiddleware(h.GetSequences))
	mux.HandleFunc("POST /reset-sequence", recoverMiddleware(h.ResetSequence))

	// Schema 管理
	mux.HandleFunc("POST /schemas", recoverMiddleware(h.GetSchemas))
	mux.HandleFunc("POST /create-schema", recoverMiddleware(h.CreateSchema))
	mux.HandleFunc("POST /drop-schema", recoverMiddleware(h.DropSchema))

	// CHECK 约束
	mux.HandleFunc("POST /check-constraints", recoverMiddleware(h.GetCheckConstraints))

	// 文档生成
	mux.HandleFunc("POST /generate-doc", recoverMiddleware(h.GenerateDoc))

	// 数据迁移
	mux.HandleFunc("POST /migration-preview", recoverMiddleware(h.GetMigrationPreview))
	mux.HandleFunc("POST /execute-migration", recoverMiddleware(h.ExecuteMigration))

	// Redis 原生接口
	mux.HandleFunc("POST /redis/databases", recoverMiddleware(h.RedisListDatabases))
	mux.HandleFunc("POST /redis/scan", recoverMiddleware(h.RedisScanKeys))
	mux.HandleFunc("POST /redis/key/get", recoverMiddleware(h.RedisGetKey))
	mux.HandleFunc("POST /redis/key/set", recoverMiddleware(h.RedisSetKey))
	mux.HandleFunc("POST /redis/key/mutate", recoverMiddleware(h.RedisMutateKey))
	mux.HandleFunc("POST /redis/key/ttl", recoverMiddleware(h.RedisSetTTL))
	mux.HandleFunc("POST /redis/key/rename", recoverMiddleware(h.RedisRenameKey))
	mux.HandleFunc("POST /redis/key/delete", recoverMiddleware(h.RedisDeleteKeys))
	mux.HandleFunc("POST /redis/db/flush", recoverMiddleware(h.RedisFlushDB))
	mux.HandleFunc("POST /redis/command", recoverMiddleware(h.RedisExecuteCommand))
	mux.HandleFunc("POST /redis/export-file", recoverMiddleware(h.RedisExportKeysToFile))
	mux.HandleFunc("POST /redis/import-file", recoverMiddleware(h.RedisImportFile))
	mux.HandleFunc("POST /redis/analyze-bigkeys", recoverMiddleware(h.RedisAnalyzeBigKeys))
	mux.HandleFunc("POST /redis/slowlog", recoverMiddleware(h.GetRedisSlowLog))

	// MongoDB 原生接口
	mux.HandleFunc("POST /mongo/find", recoverMiddleware(h.MongoFindDocuments))
	mux.HandleFunc("POST /mongo/insert", recoverMiddleware(h.MongoInsertDocument))
	mux.HandleFunc("POST /mongo/update", recoverMiddleware(h.MongoUpdateDocument))
	mux.HandleFunc("POST /mongo/delete", recoverMiddleware(h.MongoDeleteDocuments))
	mux.HandleFunc("POST /mongo/aggregate", recoverMiddleware(h.MongoAggregate))
	mux.HandleFunc("POST /mongo/create-collection", recoverMiddleware(h.MongoCreateCollection))
	mux.HandleFunc("POST /mongo/command", recoverMiddleware(h.MongoRunCommand))
	mux.HandleFunc("POST /mongo/export-file", recoverMiddleware(h.MongoExportCollectionToFile))
	mux.HandleFunc("POST /mongo/import-file", recoverMiddleware(h.MongoImportFile))

	// Elasticsearch 原生接口
	mux.HandleFunc("POST /es/indices", recoverMiddleware(h.ESListIndices))
	mux.HandleFunc("POST /es/search", recoverMiddleware(h.ESSearch))
	mux.HandleFunc("POST /es/mapping", recoverMiddleware(h.ESGetMapping))
	mux.HandleFunc("POST /es/doc/put", recoverMiddleware(h.ESPutDocument))
	mux.HandleFunc("POST /es/doc/delete", recoverMiddleware(h.ESDeleteDocument))
	mux.HandleFunc("POST /es/index/create", recoverMiddleware(h.ESCreateIndex))
	mux.HandleFunc("POST /es/index/delete", recoverMiddleware(h.ESDeleteIndex))
	mux.HandleFunc("POST /es/request", recoverMiddleware(h.ESRequest))
	mux.HandleFunc("POST /es/export-file", recoverMiddleware(h.ESExportIndexToFile))
	mux.HandleFunc("POST /es/reindex", recoverMiddleware(h.ESReindex))
	mux.HandleFunc("POST /es/task/status", recoverMiddleware(h.ESGetTaskStatus))
	mux.HandleFunc("POST /es/task/cancel", recoverMiddleware(h.ESCancelTask))

	// InfluxDB v2 原生接口
	mux.HandleFunc("POST /influx/buckets", recoverMiddleware(h.InfluxListBuckets))
	mux.HandleFunc("POST /influx/measurements", recoverMiddleware(h.InfluxListMeasurements))
	mux.HandleFunc("POST /influx/query", recoverMiddleware(h.InfluxQuery))
	mux.HandleFunc("POST /influx/write", recoverMiddleware(h.InfluxWrite))

	// Memcached 原生接口
	mux.HandleFunc("POST /memcached/keys", recoverMiddleware(h.MemcachedListKeys))
	mux.HandleFunc("POST /memcached/key/get", recoverMiddleware(h.MemcachedGetKey))
	mux.HandleFunc("POST /memcached/key/set", recoverMiddleware(h.MemcachedSetKey))
	mux.HandleFunc("POST /memcached/key/delete", recoverMiddleware(h.MemcachedDeleteKey))
	mux.HandleFunc("POST /memcached/stats", recoverMiddleware(h.MemcachedStats))
	mux.HandleFunc("POST /memcached/flush", recoverMiddleware(h.MemcachedFlushAll))
	mux.HandleFunc("POST /memcached/command", recoverMiddleware(h.MemcachedExecuteCommand))

	// CouchDB 原生接口
	mux.HandleFunc("POST /couchdb/databases", recoverMiddleware(h.CouchDBListDatabases))
	mux.HandleFunc("POST /couchdb/database/create", recoverMiddleware(h.CouchDBCreateDatabase))
	mux.HandleFunc("POST /couchdb/database/delete", recoverMiddleware(h.CouchDBDeleteDatabase))
	mux.HandleFunc("POST /couchdb/docs", recoverMiddleware(h.CouchDBListDocs))
	mux.HandleFunc("POST /couchdb/find", recoverMiddleware(h.CouchDBFind))
	mux.HandleFunc("POST /couchdb/doc/put", recoverMiddleware(h.CouchDBPutDoc))
	mux.HandleFunc("POST /couchdb/doc/delete", recoverMiddleware(h.CouchDBDeleteDoc))
	mux.HandleFunc("POST /couchdb/request", recoverMiddleware(h.CouchDBRequest))

	// Meilisearch 原生接口
	mux.HandleFunc("POST /meili/indices", recoverMiddleware(h.MeiliListIndices))
	mux.HandleFunc("POST /meili/index/create", recoverMiddleware(h.MeiliCreateIndex))
	mux.HandleFunc("POST /meili/index/delete", recoverMiddleware(h.MeiliDeleteIndex))
	mux.HandleFunc("POST /meili/search", recoverMiddleware(h.MeiliSearch))
	mux.HandleFunc("POST /meili/docs/put", recoverMiddleware(h.MeiliPutDocuments))
	mux.HandleFunc("POST /meili/doc/delete", recoverMiddleware(h.MeiliDeleteDocument))
	mux.HandleFunc("POST /meili/settings/get", recoverMiddleware(h.MeiliGetSettings))
	mux.HandleFunc("POST /meili/settings/update", recoverMiddleware(h.MeiliUpdateSettings))
	mux.HandleFunc("POST /meili/request", recoverMiddleware(h.MeiliRequest))
}

// Handler HTTP 处理器
type Handler struct {
	mgr    *db.Manager
	tunnel *TunnelManager
}

// GetDBTypeFor 返回连接的数据库类型（App 层 SQL 优化上下文收集用）。
func (h *Handler) GetDBTypeFor(connectionID string) (string, error) {
	return h.mgr.GetDBType(connectionID)
}

// getConnAndType 获取连接执行器和数据库类型
func (h *Handler) getConnAndType(connectionID string) (db.Executor, string, error) {
	exec, err := h.mgr.GetExecutor(connectionID, "")
	if err != nil {
		return nil, "", err
	}
	dbType, err := h.mgr.GetDBType(connectionID)
	if err != nil {
		return nil, "", err
	}
	return exec, dbType, nil
}

// getExecAndType 取连接在指定库上的执行器和库类型。PG 不能在连接上切库，带 database 时
// 换成按库开的连接池——删表 / 清空 / 导出这类带库的表操作若还拿默认库的执行器，语句会
// 落到默认库去：删中的可能是另一个库里的同名表，或者 IF EXISTS 什么都没删却报成功。
// 其余库照旧用连接自己的连接池（MySQL 靠表引用里的库名定位，不值得按库再开连接）
func (h *Handler) getExecAndType(connectionID, database string) (db.Executor, string, error) {
	exec, dbType, err := h.getConnAndType(connectionID)
	if err != nil {
		return nil, "", err
	}
	exec, err = h.resolvePGExec(exec, connectionID, dbType, strPtr(database))
	if err != nil {
		return nil, "", err
	}
	return exec, dbType, nil
}

func writeJSONError(w http.ResponseWriter, err string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	resp := models.GenericResponse{Error: err}
	_ = json.NewEncoder(w).Encode(resp)
}
