package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"

	"idblink/backend/db"
	"idblink/backend/models"

	"go.mongodb.org/mongo-driver/v2/bson"
)

func quoteIdent(name string, dbType string) string {
	switch db.SQLFamily(dbType) {
	case "postgresql", "oracle", "dameng":
		return fmt.Sprintf("\"%s\"", strings.ReplaceAll(name, "\"", "\"\""))
	case "sqlserver":
		return fmt.Sprintf("[%s]", strings.ReplaceAll(name, "]", "]]"))
	default:
		return fmt.Sprintf("`%s`", strings.ReplaceAll(name, "`", "``"))
	}
}

// buildTableRef 拼表引用。限定部分：PG 系 / SQL Server 是 schema（取自「schema.表」），
// MySQL 系及其余库是库名
func buildTableRef(tableName, database, dbType string) string {
	table, qualifier := tableQualifier(dbType, tableName, nil)
	if qualifier == "" {
		qualifier = databaseAsQualifier(dbType, database)
	}
	if qualifier != "" {
		return fmt.Sprintf("%s.%s", quoteIdent(qualifier, dbType), quoteIdent(table, dbType))
	}
	return quoteIdent(table, dbType)
}

// escapeStringLiteral 把字符串转义为 SQL 字符串字面量（含首尾单引号）。
// 用于 DDL/DCL 中无法用参数化占位符的场景（如 CREATE USER ... IDENTIFIED BY '...'）。
func escapeStringLiteral(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// validateIdentifier 校验标识符只含安全字符，防止 quoteIdent 之后仍可能被滥用的场景。
// 允许：字母、数字、下划线、点（schema.table）、短横线、中文等 Unicode 字母。
func validateIdentifier(name string) error {
	if name == "" {
		return fmt.Errorf("identifier is empty")
	}
	for _, r := range name {
		if r == '.' || r == '_' || r == '-' {
			continue
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			continue
		}
		return fmt.Errorf("identifier %q contains illegal character %q", name, r)
	}
	return nil
}

// validatePrivileges 校验权限列表只含合法关键字字符（防注入）。
// 权限名不允许含引号、分号、括号、点等可能破坏 SQL 结构的字符。
func validatePrivileges(privs []string) error {
	for _, p := range privs {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		// 只允许字母、数字、下划线、空格、逗号（用于 ALL PRIVILEGES 等）
		for _, r := range p {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == ' ' || r == ',' {
				continue
			}
			return fmt.Errorf("privilege %q contains illegal character", p)
		}
	}
	return nil
}

// ExecuteDDL 执行任意 DDL SQL 语句(CREATE/ALTER/DROP/TRUNCATE 等)
func (h *Handler) ExecuteDDL(w http.ResponseWriter, r *http.Request) {
	var req models.ExecuteDDLRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, err := h.mgr.GetExecutorForSession(req.ConnectionID, req.Database, req.SessionID, false)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	// DDL（大 ALTER 等）可能远超 1 分钟，与查询共用 30 分钟上限。
	// 从请求的 ctx 派生：调用方挂在请求上的取消 / 超时（MCP 的 timeout_seconds）同样生效
	ctx, cancel := context.WithTimeout(r.Context(), LongOpTimeout)
	defer cancel()

	_, err = exec.ExecContext(ctx, req.SQL)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}

// TruncateTable 清空表
func (h *Handler) TruncateTable(w http.ResponseWriter, r *http.Request) {
	var req models.TableOperationRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		client, err := h.mgr.GetMongo(req.ConnectionID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if _, err := client.Database(req.Database).Collection(req.TableName).DeleteMany(ctx, bson.D{}); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(models.GenericResponse{})
		return
	}

	exec, dbType, err := h.getExecAndType(req.ConnectionID, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	tableRef := buildTableRef(req.TableName, req.Database, dbType)

	var sql string
	switch dbType {
	case "sqlite":
		sql = fmt.Sprintf("DELETE FROM %s", tableRef)
	default:
		sql = fmt.Sprintf("TRUNCATE TABLE %s", tableRef)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	_, err = exec.ExecContext(ctx, sql)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}

// DropTable 删除表
func (h *Handler) DropTable(w http.ResponseWriter, r *http.Request) {
	var req models.TableOperationRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		client, err := h.mgr.GetMongo(req.ConnectionID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if err := client.Database(req.Database).Collection(req.TableName).Drop(ctx); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(models.GenericResponse{})
		return
	}

	exec, dbType, err := h.getExecAndType(req.ConnectionID, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	tableRef := buildTableRef(req.TableName, req.Database, dbType)

	sql := fmt.Sprintf("DROP TABLE IF EXISTS %s", tableRef)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	_, err = exec.ExecContext(ctx, sql)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}

// DropView 删除视图
func (h *Handler) DropView(w http.ResponseWriter, r *http.Request) {
	var req models.TableOperationRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getExecAndType(req.ConnectionID, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	tableRef := buildTableRef(req.ViewName, req.Database, dbType)

	sql := fmt.Sprintf("DROP VIEW IF EXISTS %s", tableRef)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	_, err = exec.ExecContext(ctx, sql)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}

// RenameTable 重命名表
func (h *Handler) RenameTable(w http.ResponseWriter, r *http.Request) {
	var req models.RenameTableRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		client, err := h.mgr.GetMongo(req.ConnectionID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		cmd := bson.D{
			{Key: "renameCollection", Value: req.Database + "." + req.OldName},
			{Key: "to", Value: req.Database + "." + req.NewName},
		}
		if err := client.Database("admin").RunCommand(ctx, cmd).Err(); err != nil {
			writeJSONError(w, err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(models.GenericResponse{})
		return
	}

	exec, dbType, err := h.getExecAndType(req.ConnectionID, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	oldRef := buildTableRef(req.OldName, req.Database, dbType)
	newRef := quoteIdent(req.NewName, dbType)

	var sql string
	switch dbType {
	case "mysql", "sqlite":
		sql = fmt.Sprintf("ALTER TABLE %s RENAME TO %s", oldRef, newRef)
	default:
		// PostgreSQL, Kingbase, Highgo, VastBase, Dameng, etc
		sql = fmt.Sprintf("ALTER TABLE %s RENAME TO %s", oldRef, newRef)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	_, err = exec.ExecContext(ctx, sql)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}

// MaintainTable 表维护操作(OPTIMIZE/ANALYZE/REPAIR)
func (h *Handler) MaintainTable(w http.ResponseWriter, r *http.Request) {
	var req models.TableMaintenanceRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getExecAndType(req.ConnectionID, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	tableRef := buildTableRef(req.TableName, req.Database, dbType)

	var sql string
	opLower := strings.ToLower(req.Operation)

	switch opLower {
	case "optimize":
		switch db.SQLFamily(dbType) {
		case "mysql":
			sql = fmt.Sprintf("OPTIMIZE TABLE %s", tableRef)
		case "postgresql":
			sql = fmt.Sprintf("VACUUM ANALYZE %s", tableRef)
		default:
			writeJSONError(w, fmt.Sprintf("OPTIMIZE 操作不支持 %s 数据库", dbType))
			return
		}
	case "analyze":
		switch db.SQLFamily(dbType) {
		case "mysql":
			sql = fmt.Sprintf("ANALYZE TABLE %s", tableRef)
		case "postgresql":
			sql = fmt.Sprintf("ANALYZE %s", tableRef)
		case "sqlite":
			sql = fmt.Sprintf("ANALYZE %s", tableRef)
		case "dameng":
			sql = fmt.Sprintf("ANALYZE TABLE %s", tableRef)
		default:
			writeJSONError(w, fmt.Sprintf("ANALYZE 操作不支持 %s 数据库", dbType))
			return
		}
	case "repair":
		switch db.SQLFamily(dbType) {
		case "mysql":
			sql = fmt.Sprintf("REPAIR TABLE %s", tableRef)
		default:
			writeJSONError(w, fmt.Sprintf("REPAIR 操作不支持 %s 数据库", dbType))
			return
		}
	default:
		writeJSONError(w, fmt.Sprintf("不支持的操作: %s", req.Operation))
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	_, err = exec.ExecContext(ctx, sql)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(models.GenericResponse{})
}
