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

func TestIsReadOnlyCouchDBRequest(t *testing.T) {
	allowed := [][2]string{
		{"GET", "/_all_dbs"},
		{"get", "db/doc1"},
		{"HEAD", "/"},
		{"POST", "db/_find"},
		{"POST", "/db/_find"},
		{"POST", "db/_explain"},
		{"POST", "/_dbs_info"},
		{"POST", "db/_all_docs?include_docs=true"},
		{"POST", "db/_design/ddoc/_view/by-name"},
	}
	for _, c := range allowed {
		if !IsReadOnlyCouchDBRequest(c[0], c[1]) {
			t.Errorf("expected %s %s to be read-only", c[0], c[1])
		}
	}

	rejected := [][2]string{
		{"PUT", "db/doc1"},
		{"POST", "db"},
		{"DELETE", "db/doc1"},
		{"POST", "db/_bulk_docs"},
		{"POST", "/_session"},
		{"COPY", "db/doc1"},
		{"POST", ""},
	}
	for _, c := range rejected {
		if IsReadOnlyCouchDBRequest(c[0], c[1]) {
			t.Errorf("expected %s %s to be rejected", c[0], c[1])
		}
	}
}

// TestRealCouchDBEndToEnd 针对真实 CouchDB 容器验证全链路。
// 运行方式：IDBLINK_SMOKE_COUCHDB=1 go test ./backend/api -run TestRealCouchDBEndToEnd -count=1 -v
func TestRealCouchDBEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_COUCHDB") != "1" {
		t.Skip("set IDBLINK_SMOKE_COUCHDB=1 with a running CouchDB container")
	}

	host := envOrDefault("IDBLINK_COUCHDB_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_COUCHDB_PORT", "15984"))
	user := envOrDefault("IDBLINK_COUCHDB_USER", "admin")
	pass := envOrDefault("IDBLINK_COUCHDB_PASS", "couchpw")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "couchdb-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "couchdb",
		Host:         host,
		Port:         port,
		Username:     user,
		Password:     pass,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect couchdb failed: err=%v resp=%+v", err, connResp)
	}

	// 清理上次残留后建库
	rec = postJSON(t, mux, "/couchdb/database/delete", CouchDBDatabaseOpRequest{ConnectionID: connID, Database: "idblink_smoke"})
	rec = postJSON(t, mux, "/couchdb/database/create", CouchDBDatabaseOpRequest{ConnectionID: connID, Database: "idblink_smoke"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("CreateDatabase failed: %s", rec.Body.String())
	}

	// /databases 含新建的库
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), "idblink_smoke") {
		t.Fatalf("expected idblink_smoke in /databases: %s", rec.Body.String())
	}

	// 写文档：指定 ID 与自动生成 ID
	rec = postJSON(t, mux, "/couchdb/doc/put", CouchDBPutDocRequest{
		ConnectionID: connID,
		Database:     "idblink_smoke",
		DocID:        "user:alice",
		BodyJSON:     `{"_id":"user:alice","type":"user","name":"Alice","age":30}`,
	})
	var putResp CouchDBPutDocResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &putResp); err != nil || putResp.Error != "" || putResp.ID != "user:alice" || putResp.Rev == "" {
		t.Fatalf("PutDoc failed: err=%v resp=%+v", err, putResp)
	}
	aliceRev := putResp.Rev
	rec = postJSON(t, mux, "/couchdb/doc/put", CouchDBPutDocRequest{
		ConnectionID: connID,
		Database:     "idblink_smoke",
		BodyJSON:     `{"type":"user","name":"Bob","age":25}`,
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &putResp); err != nil || putResp.ID == "" {
		t.Fatalf("PutDoc (auto id) failed: err=%v resp=%+v", err, putResp)
	}

	// 列表 + 前缀过滤
	rec = postJSON(t, mux, "/couchdb/docs", CouchDBListDocsRequest{
		ConnectionID: connID, Database: "idblink_smoke", Prefix: "user:", Limit: 10,
	})
	var docsResp CouchDBDocsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &docsResp); err != nil || docsResp.Error != "" {
		t.Fatalf("ListDocs failed: err=%v resp=%+v", err, docsResp)
	}
	if len(docsResp.Documents) != 1 || docsResp.Documents[0].ID != "user:alice" {
		t.Fatalf("unexpected ListDocs result: %+v", docsResp.Documents)
	}

	// Mango 查询（标准写法）
	rec = postJSON(t, mux, "/couchdb/find", CouchDBFindRequest{
		ConnectionID: connID, Database: "idblink_smoke",
		QueryJSON: `{"selector":{"type":"user","age":{"$gte":28}},"limit":10}`,
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &docsResp); err != nil || docsResp.Error != "" {
		t.Fatalf("Find failed: err=%v resp=%+v", err, docsResp)
	}
	if len(docsResp.Documents) != 1 || docsResp.Documents[0].ID != "user:alice" {
		t.Fatalf("unexpected Find result: %+v", docsResp.Documents)
	}

	// 删除文档需要 rev：过期 / 错误的 rev 必须被拒（409），正确的 rev 才删得掉
	staleRev := "1-00000000000000000000000000000000"
	rec = postJSON(t, mux, "/couchdb/doc/delete", CouchDBDeleteDocRequest{
		ConnectionID: connID, Database: "idblink_smoke", DocID: "user:alice", Rev: staleRev,
	})
	if !strings.Contains(rec.Body.String(), `"error"`) || !strings.Contains(rec.Body.String(), "409") {
		t.Fatalf("DeleteDoc with a stale rev should fail with 409, got: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/couchdb/doc/delete", CouchDBDeleteDocRequest{
		ConnectionID: connID, Database: "idblink_smoke", DocID: "user:alice", Rev: aliceRev,
	})
	if !strings.Contains(rec.Body.String(), `"status":"ok"`) {
		t.Fatalf("DeleteDoc failed: %s", rec.Body.String())
	}
	// 删掉后 Mango 查询里不应再有 alice
	rec = postJSON(t, mux, "/couchdb/find", CouchDBFindRequest{
		ConnectionID: connID, Database: "idblink_smoke",
		QueryJSON: `{"selector":{"name":"Alice"}}`,
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &docsResp); err != nil || docsResp.Error != "" || len(docsResp.Documents) != 0 {
		t.Fatalf("alice should be gone: err=%v docs=%+v", err, docsResp.Documents)
	}

	// 任意请求：取根信息 + ServerInfo + ServerStatus
	rec = postJSON(t, mux, "/couchdb/request", CouchDBRequestPayload{ConnectionID: connID, Method: "GET", Path: "/"})
	var reqResp CouchDBRequestResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &reqResp); err != nil || reqResp.Error != "" || reqResp.StatusCode != 200 {
		t.Fatalf("CouchDBRequest failed: err=%v resp=%+v", err, reqResp)
	}

	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var infoResp ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &infoResp); err != nil || infoResp.Version == "" {
		t.Fatalf("ServerInfo failed: err=%v resp=%+v", err, infoResp)
	}

	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	var statusResp ServerStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &statusResp); err != nil || statusResp.Version == "" {
		t.Fatalf("ServerStatus failed: err=%v resp=%+v", err, statusResp)
	}

	// 清理
	rec = postJSON(t, mux, "/couchdb/database/delete", CouchDBDatabaseOpRequest{ConnectionID: connID, Database: "idblink_smoke"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("DeleteDatabase failed: %s", rec.Body.String())
	}
}
