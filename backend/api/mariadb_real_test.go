package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

func envOrDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func postJSON(t *testing.T, mux *http.ServeMux, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal %s: %v", path, err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

// TestRealMariaDBEndToEnd 针对真实 MariaDB 11 容器验证完整链路：
// 连接（db_type="mariadb"）、SHOW TABLE STATUS（MariaDB 19 列）、表结构/DDL/查询/事务/服务器信息/转储。
// 运行方式：IDBLINK_SMOKE_MARIADB=1 go test ./backend/api -run TestRealMariaDBEndToEnd -count=1 -v
func TestRealMariaDBEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_MARIADB") != "1" {
		t.Skip("set IDBLINK_SMOKE_MARIADB=1 with a running MariaDB container")
	}

	host := envOrDefault("IDBLINK_MARIADB_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_MARIADB_PORT", "13307"))
	user := envOrDefault("IDBLINK_MARIADB_USER", "root")
	pass := envOrDefault("IDBLINK_MARIADB_PASS", "testpass")
	dbName := envOrDefault("IDBLINK_MARIADB_DB", "testdb")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "mariadb-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect（此前 backend/db openDB 缺少 mariadb 会直接报 unsupported database type）
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "mariadb",
		Host:         host,
		Port:         port,
		Username:     user,
		Password:     pass,
		Database:     dbName,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect mariadb failed: err=%v resp=%+v", err, connResp)
	}

	// 2. GetDatabases
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	var dbs []string
	if err := json.Unmarshal(rec.Body.Bytes(), &dbs); err != nil {
		t.Fatalf("GetDatabases decode: %v body=%s", err, rec.Body.String())
	}
	foundDB := false
	for _, d := range dbs {
		if d == dbName {
			foundDB = true
			break
		}
	}
	if !foundDB {
		t.Fatalf("expected database %q in %v", dbName, dbs)
	}

	// 3. 建测试表 + 索引 + 视图 + 插数
	stmts := []string{
		"DROP VIEW IF EXISTS v_smoke_items",
		"DROP TABLE IF EXISTS smoke_items",
		"CREATE TABLE smoke_items (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(64) NOT NULL, price DECIMAL(10,2) DEFAULT 0.00, INDEX idx_name (name)) ENGINE=InnoDB COMMENT='MariaDB smoke table'",
		"INSERT INTO smoke_items (name, price) VALUES ('alpha', 12.50), ('beta', 99.95)",
		"CREATE VIEW v_smoke_items AS SELECT id, name FROM smoke_items",
	}
	for _, s := range stmts {
		rec = postJSON(t, mux, "/execute-ddl", models.ExecuteDDLRequest{
			ConnectionID: connID,
			Database:     dbName,
			SQL:          s,
		})
		var g models.GenericResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil || g.Error != "" {
			t.Fatalf("DDL %q failed: err=%v resp=%+v", s, err, g)
		}
	}

	// 4. GetTablesCategorized（验证 MariaDB 19 列 SHOW TABLE STATUS 映射正常）
	rec = postJSON(t, mux, "/tables-categorized", MetadataRequest{
		ConnectionID: connID,
		Database:     &dbName,
	})
	var cat models.TablesResult
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil {
		t.Fatalf("GetTablesCategorized decode: %v body=%s", err, rec.Body.String())
	}
	if len(cat.Tables) == 0 || len(cat.Views) == 0 {
		t.Fatalf("expected both tables and views from MariaDB SHOW TABLE STATUS, got tables=%+v views=%+v", cat.Tables, cat.Views)
	}

	// 5. GetTableStructure & GetTableDDL & GetDatabaseDDL
	tableName := "smoke_items"
	rec = postJSON(t, mux, "/table-structure", MetadataRequest{
		ConnectionID: connID,
		Database:     &dbName,
		TableName:    &tableName,
	})
	var st models.TableStructure
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Error != "" {
		t.Fatalf("GetTableStructure failed: err=%v st=%+v", err, st)
	}
	if len(st.Columns) != 3 || len(st.Indexes) < 2 {
		t.Fatalf("unexpected MariaDB table structure: cols=%d idxs=%d", len(st.Columns), len(st.Indexes))
	}

	rec = postJSON(t, mux, "/table-ddl", GetTableDDLRequest{
		ConnectionID: connID,
		Database:     dbName,
		TableName:    tableName,
	})
	if !strings.Contains(rec.Body.String(), "CREATE TABLE") {
		t.Fatalf("expected CREATE TABLE DDL, got: %s", rec.Body.String())
	}

	// 6. GetServerInfo & GetServerStatus & GetProcessList
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Error != "" || !strings.Contains(strings.ToLower(sinfo.Version), "mariadb") {
		t.Fatalf("GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}

	rec = postJSON(t, mux, "/process-list", ProcessListRequest{ConnectionID: connID})
	var procs []ProcessInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &procs); err != nil || len(procs) == 0 {
		t.Fatalf("GetProcessList unexpected: err=%v body=%s", err, rec.Body.String())
	}

	// 7. Query + Transaction rollback
	sessionID := "mariadb-tx-sess"
	if err := mgr.BeginTransaction(connID, sessionID, dbName); err != nil {
		t.Fatalf("BeginTransaction: %v", err)
	}
	useTx := true
	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID:   connID,
		Database:       dbName,
		SQL:            "INSERT INTO smoke_items (name, price) VALUES ('rolled_back', 1.00)",
		SessionID:      sessionID,
		UseTransaction: &useTx,
	})
	var qRes models.QueryResult
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" || qRes.RowsAffected == nil || *qRes.RowsAffected != 1 {
		t.Fatalf("tx INSERT failed: err=%v res=%+v", err, qRes)
	}
	if committed, err := mgr.RollbackTransaction(connID, sessionID); err != nil || !committed {
		t.Fatalf("RollbackTransaction failed: committed=%v err=%v", committed, err)
	}

	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID: connID,
		Database:     dbName,
		SQL:          "SELECT COUNT(*) AS cnt FROM smoke_items",
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" || len(qRes.Rows) != 1 {
		t.Fatalf("SELECT COUNT failed: err=%v res=%+v", err, qRes)
	}
	if got := qRes.Rows[0][0]; got != "2" && got != float64(2) {
		t.Fatalf("expected 2 rows after rollback, got %#v", got)
	}

	// 8. DumpDatabaseToFile
	dumpPath := filepath.Join(t.TempDir(), "mariadb_dump.sql")
	dumpRes, err := DumpDatabaseToFile(context.Background(), mgr, DumpSQLOptions{
		ConnectionID:  connID,
		Database:      dbName,
		Tables:        []string{"smoke_items"},
		IncludeDrop:   true,
		IncludeCreate: true,
		IncludeData:   true,
		Path:          dumpPath,
	}, nil)
	if err != nil || dumpRes.TablesDumped != 1 || dumpRes.RowsWritten != 2 {
		t.Fatalf("DumpDatabaseToFile failed: err=%v res=%+v", err, dumpRes)
	}
}
