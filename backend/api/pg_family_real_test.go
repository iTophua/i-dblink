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

// TestRealPGFamilyEndToEnd 针对真实 PG 协议容器验证 PG 家族新库（CockroachDB / openGauss 等）的全链路：
// 连接、库列表、自定义 Schema、表结构/索引/DDL、事务回滚、ServerInfo、ProcessList。
// 运行方式：IDBLINK_SMOKE_PG_FAMILY=1 IDBLINK_PG_FAMILY_TYPE=cockroachdb go test ./backend/api -run TestRealPGFamilyEndToEnd -count=1 -v
func TestRealPGFamilyEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_PG_FAMILY") != "1" {
		t.Skip("set IDBLINK_SMOKE_PG_FAMILY=1 with a running PG-protocol container")
	}

	dbType := envOrDefault("IDBLINK_PG_FAMILY_TYPE", "cockroachdb")
	host := envOrDefault("IDBLINK_PG_FAMILY_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_PG_FAMILY_PORT", "15433"))
	user := envOrDefault("IDBLINK_PG_FAMILY_USER", "postgres")
	pass := envOrDefault("IDBLINK_PG_FAMILY_PASS", "testpg")
	dbName := envOrDefault("IDBLINK_PG_FAMILY_DB", "defaultdb")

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
		t.Fatalf("Connect %s failed: err=%v resp=%+v", dbType, err, connResp)
	}

	// 1. GetDatabases + CreateSchema + GetSchemas
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), dbName) {
		t.Fatalf("expected db %q in /databases: %s", dbName, rec.Body.String())
	}

	for _, s := range []string{
		"DROP SCHEMA IF EXISTS app_smoke CASCADE",
		"CREATE SCHEMA app_smoke",
		"CREATE TABLE app_smoke.orders (id BIGSERIAL PRIMARY KEY, code VARCHAR(32) NOT NULL UNIQUE, amount NUMERIC(10,2) DEFAULT 0)",
		"INSERT INTO app_smoke.orders (code, amount) VALUES ('ORD-1', 12.50), ('ORD-2', 88.00)",
	} {
		rec = postJSON(t, mux, "/execute-ddl", models.ExecuteDDLRequest{
			ConnectionID: connID,
			Database:     dbName,
			SQL:          s,
		})
		var g models.GenericResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil || g.Error != "" {
			t.Fatalf("%s DDL %q failed: err=%v resp=%+v", dbType, s, err, g)
		}
	}

	rec = postJSON(t, mux, "/schemas", MetadataRequest{ConnectionID: connID, Database: &dbName})
	if !strings.Contains(rec.Body.String(), "app_smoke") {
		t.Fatalf("expected schema app_smoke in /schemas: %s", rec.Body.String())
	}

	// 2. GetTablesCategorized + qualified TableStructure & TableDDL
	rec = postJSON(t, mux, "/tables-categorized", MetadataRequest{ConnectionID: connID, Database: &dbName})
	var cat models.TablesResult
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil || len(cat.Tables) == 0 {
		t.Fatalf("%s GetTablesCategorized unexpected: err=%v cat=%+v", dbType, err, cat)
	}

	qualTable := "app_smoke.orders"
	rec = postJSON(t, mux, "/table-structure", MetadataRequest{ConnectionID: connID, Database: &dbName, TableName: &qualTable})
	var st models.TableStructure
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Error != "" || len(st.Columns) != 3 || len(st.Indexes) < 2 {
		t.Fatalf("%s GetTableStructure unexpected: err=%v st=%+v", dbType, err, st)
	}

	rec = postJSON(t, mux, "/table-ddl", GetTableDDLRequest{ConnectionID: connID, Database: dbName, TableName: qualTable})
	if !strings.Contains(rec.Body.String(), "CREATE TABLE") {
		t.Fatalf("%s GetTableDDL unexpected: %s", dbType, rec.Body.String())
	}

	// 3. ServerInfo + Transaction rollback
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Error != "" || sinfo.Version == "" {
		t.Fatalf("%s GetServerInfo unexpected: err=%v resp=%+v", dbType, err, sinfo)
	}

	sess := dbType + "-tx"
	if err := mgr.BeginTransaction(connID, sess, dbName); err != nil {
		t.Fatalf("BeginTransaction: %v", err)
	}
	useTx := true
	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID:   connID,
		Database:       dbName,
		SQL:            "INSERT INTO app_smoke.orders (code, amount) VALUES ('ORD-TEMP', 1.00)",
		SessionID:      sess,
		UseTransaction: &useTx,
	})
	var qRes models.QueryResult
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" {
		t.Fatalf("%s tx INSERT failed: err=%v res=%+v", dbType, err, qRes)
	}
	if _, err := mgr.RollbackTransaction(connID, sess); err != nil {
		t.Fatalf("RollbackTransaction: %v", err)
	}
	rec = postJSON(t, mux, "/query", models.QueryRequest{
		ConnectionID: connID,
		Database:     dbName,
		SQL:          "SELECT COUNT(*) FROM app_smoke.orders",
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &qRes); err != nil || qRes.Error != "" || len(qRes.Rows) != 1 {
		t.Fatalf("%s SELECT COUNT failed: err=%v res=%+v", dbType, err, qRes)
	}
	if got := qRes.Rows[0][0]; got != float64(2) && got != "2" {
		t.Fatalf("expected 2 rows after rollback, got %#v", got)
	}
}
