package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"idblink/backend/db"
	"idblink/backend/models"
)

// dropDatabaseSupported 报告这种库能不能从连接树上直接删库。
// SQLite 的库是本地文件、Oracle / 达梦的删库要走挂载等步骤，都不在这里做
func dropDatabaseSupported(dbType string) bool {
	if db.IsMySQLFamily(dbType) || db.IsPostgresFamily(dbType) || db.IsMongoDB(dbType) {
		return true
	}
	switch dbType {
	case "sqlserver", "clickhouse", "tdengine":
		return true
	}
	return false
}

// dropPostgresDatabase 删 PG 系的库。库不能被任何会话连着（包括自己）：语句发给连接默认库上的
// 执行器；别的会话占着时（PG 报「being accessed by other users」）先逐个断开再试一次。
// 不用 DROP DATABASE … WITH (FORCE)：PG 13 才有，兼容库里不一定有
func dropPostgresDatabase(ctx context.Context, exec db.Executor, name string) error {
	dropSQL := "DROP DATABASE " + quoteIdent(name, "postgresql")
	_, err := exec.ExecContext(ctx, dropSQL)
	if err == nil {
		return nil
	}
	if !strings.Contains(strings.ToLower(err.Error()), "being accessed by other users") {
		return err
	}
	_, _ = exec.ExecContext(ctx,
		"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
		name)
	_, err = exec.ExecContext(ctx, dropSQL)
	return err
}

// DropDatabase 删除数据库。
// PG 不能删自己正连着的库，所以一律拿连接默认库上的执行器（不是按库开的连接池）；
// 删完把按库开的连接池一并关掉——它们连着的库已经没了，留着的话之后的查询会报库不存在
func (h *Handler) DropDatabase(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Database     string `json:"database"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if err := validateIdentifier(req.Database); err != nil {
		writeJSONError(w, err.Error())
		return
	}

	dbType, err := h.mgr.GetDBType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if !dropDatabaseSupported(dbType) {
		writeJSONError(w, fmt.Sprintf("dropping databases is not supported for %s", dbType))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	// MongoDB 是 NoSQL，没有 SQL Executor，必须在 getConnAndType 之前单独处理
	if db.IsMongoDB(dbType) {
		client, err := h.mgr.GetMongo(req.ConnectionID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		if err := client.Database(req.Database).Drop(ctx); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(models.GenericResponse{})
		return
	}

	exec, _, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	switch {
	case db.IsPostgresFamily(dbType):
		if err := dropPostgresDatabase(ctx, exec, req.Database); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		h.mgr.CloseDatabasePools(req.ConnectionID)
	case dbType == "sqlserver":
		// 删库前先把别的会话踢出去，否则报「数据库正在使用」
		quoted := quoteIdent(req.Database, dbType)
		if _, err := exec.ExecContext(ctx,
			fmt.Sprintf("ALTER DATABASE %s SET SINGLE_USER WITH ROLLBACK IMMEDIATE", quoted)); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		if _, err := exec.ExecContext(ctx, "DROP DATABASE "+quoted); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	default:
		if _, err := exec.ExecContext(ctx, "DROP DATABASE "+quoteIdent(req.Database, dbType)); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}
