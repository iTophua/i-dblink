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

func TestMongoPipelineReadOnlyGuard(t *testing.T) {
	readOnly, err := ParseMongoPipeline(`[{"$match":{"status":"active"}},{"$group":{"_id":"$role","cnt":{"$sum":1}}}]`)
	if err != nil {
		t.Fatalf("ParseMongoPipeline read-only: %v", err)
	}
	if !IsReadOnlyMongoPipeline(readOnly) {
		t.Errorf("expected $match+$group pipeline to be read-only")
	}

	for _, bad := range []string{
		`[{"$match":{}},{"$out":"target_coll"}]`,
		`[{"$match":{}},{"$merge":{"into":"target_coll"}}]`,
	} {
		stages, err := ParseMongoPipeline(bad)
		if err != nil {
			t.Fatalf("ParseMongoPipeline(%s): %v", bad, err)
		}
		if IsReadOnlyMongoPipeline(stages) {
			t.Errorf("expected %s to be rejected as non-read-only", bad)
		}
	}
}

func TestSplitTopLevelArgs(t *testing.T) {
	got := splitTopLevelArgs(`{"a":1,"b":[2,3]}, {"$set":{"name":"a,b"}}`)
	if len(got) != 2 {
		t.Fatalf("expected 2 args, got %d: %#v", len(got), got)
	}
	if got[0] != `{"a":1,"b":[2,3]}` || got[1] != `{"$set":{"name":"a,b"}}` {
		t.Fatalf("unexpected args: %#v", got)
	}
}

// TestRealMongoDBEndToEnd 针对真实 MongoDB 7 容器验证全链路：
// 鉴权连接、数据库/集合浏览、列类型推断、索引、文档增删改查（ObjectId 无损替换）、聚合、mongosh & JSON 命令、服务信息。
// 运行方式：IDBLINK_SMOKE_MONGO=1 go test ./backend/api -run TestRealMongoDBEndToEnd -count=1 -v
func TestRealMongoDBEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_MONGO") != "1" {
		t.Skip("set IDBLINK_SMOKE_MONGO=1 with a running MongoDB container")
	}

	host := envOrDefault("IDBLINK_MONGO_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_MONGO_PORT", "27018"))
	user := os.Getenv("IDBLINK_MONGO_USER")
	pass := os.Getenv("IDBLINK_MONGO_PASS")
	dbName := envOrDefault("IDBLINK_MONGO_DB", "smoke_mongo")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "mongo-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "mongodb",
		Host:         host,
		Port:         port,
		Username:     user,
		Password:     pass,
		Database:     dbName,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect mongodb failed: err=%v resp=%+v", err, connResp)
	}

	// 清理旧集合
	_ = postJSON(t, mux, "/drop-table", models.TableOperationRequest{
		ConnectionID: connID,
		Database:     dbName,
		TableName:    "users",
	})

	// 2. CreateCollection + InsertMany + InsertOne
	rec = postJSON(t, mux, "/mongo/create-collection", map[string]any{
		"connection_id": connID,
		"database":      dbName,
		"collection":    "users",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("CreateCollection failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/mongo/insert", MongoInsertRequest{
		ConnectionID: connID,
		Database:     dbName,
		Collection:   "users",
		Document:     `[{"name":"Alice","age":30,"role":"admin","tags":["go","db"]},{"name":"Bob","age":22,"role":"dev"}]`,
	})
	var insResp MongoInsertResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &insResp); err != nil || insResp.Error != "" || insResp.InsertedCount != 2 {
		t.Fatalf("MongoInsertDocument batch failed: err=%v resp=%+v", err, insResp)
	}

	// 3. GetDatabases + GetTablesCategorized + GetColumns + GetIndexes + GetTableStructure
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), dbName) {
		t.Fatalf("expected db %q in /databases: %s", dbName, rec.Body.String())
	}
	rec = postJSON(t, mux, "/tables-categorized", MetadataRequest{ConnectionID: connID, Database: &dbName})
	var cat models.TablesResult
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil || len(cat.Tables) != 1 || cat.Tables[0].TableName != "users" {
		t.Fatalf("MongoDB GetTablesCategorized unexpected: err=%v cat=%+v", err, cat)
	}

	collName := "users"
	rec = postJSON(t, mux, "/table-structure", MetadataRequest{ConnectionID: connID, Database: &dbName, TableName: &collName})
	var st models.TableStructure
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || st.Error != "" || len(st.Columns) < 4 || len(st.Indexes) < 1 {
		t.Fatalf("MongoDB GetTableStructure unexpected: err=%v st=%+v", err, st)
	}

	// 4. FindDocuments（带 filter & sort）+ UpdateDocument（验证 ObjectId 无损匹配）
	rec = postJSON(t, mux, "/mongo/find", MongoFindRequest{
		ConnectionID: connID,
		Database:     dbName,
		Collection:   "users",
		Filter:       `{"age":{"$gte":20}}`,
		Sort:         `{"age":-1}`,
		Limit:        10,
	})
	var findResp MongoFindResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &findResp); err != nil || findResp.Error != "" || len(findResp.Documents) != 2 {
		t.Fatalf("MongoFindDocuments failed: err=%v resp=%+v", err, findResp)
	}
	alice := findResp.Documents[0]
	if alice.Doc["name"] != "Alice" || !strings.Contains(alice.IDJSON, "$oid") {
		t.Fatalf("expected Alice with canonical $oid, got %+v", alice)
	}

	rec = postJSON(t, mux, "/mongo/update", MongoUpdateRequest{
		ConnectionID: connID,
		Database:     dbName,
		Collection:   "users",
		IDJSON:       alice.IDJSON,
		Document:     `{"name":"Alice Updated","age":31,"role":"owner"}`,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("MongoUpdateDocument failed: %s", rec.Body.String())
	}

	// 5. Aggregate + MongoRunCommand（raw JSON + mongosh 语法）
	rec = postJSON(t, mux, "/mongo/aggregate", MongoAggregateRequest{
		ConnectionID: connID,
		Database:     dbName,
		Collection:   "users",
		Pipeline:     `[{"$match":{"age":{"$gt":25}}},{"$project":{"name":1,"age":1}}]`,
	})
	var aggResp MongoFindResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &aggResp); err != nil || aggResp.Error != "" || len(aggResp.Documents) != 1 {
		t.Fatalf("MongoAggregate failed: err=%v resp=%+v", err, aggResp)
	}
	if aggResp.Documents[0].Doc["name"] != "Alice Updated" {
		t.Fatalf("expected updated name in aggregate, got %+v", aggResp.Documents[0].Doc)
	}

	rec = postJSON(t, mux, "/mongo/command", MongoCommandRequest{
		ConnectionID: connID,
		Database:     dbName,
		Command:      `db.users.countDocuments({"role":"dev"})`,
	})
	var cmdResp MongoCommandResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &cmdResp); err != nil || cmdResp.Error != "" || strings.TrimSpace(cmdResp.Output) != "1" {
		t.Fatalf("MongoRunCommand mongosh unexpected: err=%v resp=%+v", err, cmdResp)
	}

	rec = postJSON(t, mux, "/mongo/command", MongoCommandRequest{
		ConnectionID: connID,
		Database:     dbName,
		Command:      `{"ping": 1}`,
	})
	cmdResp = MongoCommandResponse{}
	if err := json.Unmarshal(rec.Body.Bytes(), &cmdResp); err != nil || cmdResp.Error != "" || !strings.Contains(cmdResp.Output, `"ok"`) {
		t.Fatalf("MongoRunCommand raw JSON unexpected: err=%v resp=%+v", err, cmdResp)
	}

	// 6. DeleteDocuments + ServerInfo + ServerStatus
	rec = postJSON(t, mux, "/mongo/delete", MongoDeleteRequest{
		ConnectionID: connID,
		Database:     dbName,
		Collection:   "users",
		IDJSONs:      []string{alice.IDJSON},
	})
	if !strings.Contains(rec.Body.String(), `"deleted_count":1`) {
		t.Fatalf("MongoDeleteDocuments unexpected: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Error != "" || sinfo.Version == "" {
		t.Fatalf("Mongo GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}
	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	var sstat ServerStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &sstat); err != nil || sstat.Error != "" || sstat.Version == "" {
		t.Fatalf("Mongo GetServerStatus unexpected: err=%v resp=%+v", err, sstat)
	}
}
