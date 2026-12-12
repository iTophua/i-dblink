package api

import (
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

// TestRealTiDBEndToEnd 针对真实 TiDB 单机容器验证完整链路：
// 连接（db_type="tidb"）、建库建表/索引/视图、SHOW TABLE STATUS、SHOW FULL PROCESSLIST、DDL、事务回滚、ServerInfo。
// 运行方式：IDBLINK_SMOKE_TIDB=1 go test ./backend/api -run TestRealTiDBEndToEnd -count=1 -v
func TestRealTiDBEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_TIDB") != "1" {
		t.Skip("set IDBLINK_SMOKE_TIDB=1 with a running TiDB container")
	}

	dbType := envOrDefault("IDBLINK_TIDB_TYPE", "tidb")
	host := envOrDefault("IDBLINK_TIDB_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_TIDB_PORT", "14000"))
	user := envOrDefault("IDBLINK_TIDB_USER", "root")
	pass := os.Getenv("IDBLINK_TIDB_PASS")
	dbName := envOrDefault("IDBLINK_TIDB_DB", "test")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := dbType + "-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       dbType,
		Host:         host,
		Port:         port,
		Username:     user,
		Password:     pass,
		Database:     dbName,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect tidb failed: err=%v resp=%+v", err, connResp)
	}

	// 1. GetDatabases
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), dbName) {
		t.Fatalf("expected db %q in /databases: %s", dbName, rec.Body.String())
	}

	// 2. DDL + Insert + View
	for _, s := range []string{
		"DROP VIEW IF EXISTS v_tidb_smoke",
		"DROP TABLE IF EXISTS tidb_smoke",
		"CREATE TABLE tidb_smoke (id BIGINT PRIMARY KEY AUTO_INCREMENT, title VARCHAR(64) NOT NULL, score INT DEFAULT 0, INDEX idx_title (title))",
		"INSERT INTO tidb_smoke (title, score) VALUES ('a', 10), ('b', 20)",
		"CREATE VIEW v_tidb_smoke AS SELECT id, title FROM tidb_smoke",
	} {
		rec = postJSON(t, mux, "/execute-ddl", models.ExecuteDDLRequest{
			ConnectionID: connID,
			Database:     dbName,
			SQL:          s,
		})
		var g models.GenericResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil || g.Error != "" {
			t.Fatalf("TiDB DDL %q failed: err=%v resp=%+v", s, err, g)
		}
	}

	// 3. GetTablesCategorized + GetTableStructure + GetTableDDL
	rec = postJSON(t, mux, "/tables-categorized", MetadataRequest{ConnectionID: connID, Database: &dbName})
	var cat models.TablesResult
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil || len(cat.Tables) == 0 || len(cat.Views) == 0 {
		t.Fatalf("TiDB GetTablesCategorized unexpected: err=%v cat=%+v", err, cat)
	}

	tbl := "tidb_smoke"
	rec = postJSON(t, mux, "/table-structure", MetadataRequest{ConnectionID: connID, Database: &dbName, TableName: &tbl})
	var st models.TableStructure
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Error != "" || len(st.Columns) != 3 || len(st.Indexes) < 2 {
		t.Fatalf("TiDB GetTableStructure unexpected: err=%v st=%+v", err, st)
	}

	rec = postJSON(t, mux, "/table-ddl", GetTableDDLRequest{ConnectionID: connID, Database: dbName, TableName: tbl})
	if !strings.Contains(rec.Body.String(), "CREATE TABLE") {
		t.Fatalf("TiDB GetTableDDL unexpected: %s", rec.Body.String())
	}

	// 4. GetServerInfo + GetProcessList（验证 TiDB 扩展列 SHOW FULL PROCESSLIST 兼容）
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Error != "" || sinfo.Version == "" {
		t.Fatalf("TiDB GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}
	if os.Getenv("IDBLINK_TIDB_WIRE_COMPAT") != "1" && !strings.Contains(strings.ToLower(sinfo.Version), "tidb") {
		t.Fatalf("expected TiDB version string, got %+v", sinfo)
	}

	rec = postJSON(t, mux, "/process-list", ProcessListRequest{ConnectionID: connID})
	var procs []ProcessInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &procs); err != nil || len(procs) == 0 {
		t.Fatalf("TiDB GetProcessList unexpected: err=%v body=%s", err, rec.Body.String())
	}

	// 5. Transaction rollback（不支持交互式事务的 OLAP 如 doris/starrocks 应明确拒绝 BeginTransaction）
	sess := dbType + "-tx"
	if !db.SupportsTx(dbType) {
		if err := mgr.BeginTransaction(connID, sess, dbName); err == nil {
			t.Fatalf("expected BeginTransaction to fail for non-tx db %s", dbType)
		}
		return
	}
	if err := mgr.BeginTransaction(connID, sess, dbName); err != nil {
		t.Fatalf("BeginTransaction: %v", err)
	}
	useTx := true
	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID:   connID,
		Database:       dbName,
		SQL:            "INSERT INTO tidb_smoke (title, score) VALUES ('temp', 99)",
		SessionID:      sess,
		UseTransaction: &useTx,
	})
	var qRes models.QueryResult
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" {
		t.Fatalf("TiDB tx INSERT failed: err=%v res=%+v", err, qRes)
	}
	if _, err := mgr.RollbackTransaction(connID, sess); err != nil {
		t.Fatalf("RollbackTransaction: %v", err)
	}
	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID: connID,
		Database:     dbName,
		SQL:          "SELECT COUNT(*) FROM tidb_smoke",
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" || len(qRes.Rows) != 1 {
		t.Fatalf("TiDB SELECT COUNT failed: err=%v res=%+v", err, qRes)
	}
	if got := qRes.Rows[0][0]; got != "2" && got != float64(2) {
		t.Fatalf("expected 2 rows after rollback, got %#v", got)
	}
}
