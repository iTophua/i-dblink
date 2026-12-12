package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

func TestParseRedisCommandArgs(t *testing.T) {
	cases := []struct {
		in      string
		want    []string
		wantErr bool
	}{
		{in: `GET user:1`, want: []string{"GET", "user:1"}},
		{in: `SET msg "hello world" EX 60`, want: []string{"SET", "msg", "hello world", "EX", "60"}},
		{in: `HSET k 'field 1' "line1\nline2"`, want: []string{"HSET", "k", "field 1", "line1\nline2"}},
		{in: `SET empty ""`, want: []string{"SET", "empty", ""}},
		{in: `SET bad "unclosed`, wantErr: true},
		{in: `   `, want: nil},
	}
	for _, tc := range cases {
		got, err := ParseRedisCommandArgs(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("ParseRedisCommandArgs(%q) expected error, got %v", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("ParseRedisCommandArgs(%q) unexpected error: %v", tc.in, err)
			continue
		}
		if len(got) != len(tc.want) {
			t.Errorf("ParseRedisCommandArgs(%q) = %#v, want %#v", tc.in, got, tc.want)
			continue
		}
		for i := range got {
			if got[i] != tc.want[i] {
				t.Errorf("ParseRedisCommandArgs(%q)[%d] = %q, want %q", tc.in, i, got[i], tc.want[i])
			}
		}
	}
}

func TestIsReadOnlyRedisCommand(t *testing.T) {
	allowed := [][]string{
		{"GET", "a"},
		{"hgetall", "user:1"},
		{"SCAN", "0", "MATCH", "app:*"},
		{"CONFIG", "GET", "databases"},
		{"CLIENT", "LIST"},
		{"MEMORY", "USAGE", "k"},
		{"OBJECT", "ENCODING", "k"},
		{"INFO", "server"},
		{"DBSIZE"},
	}
	for _, cmd := range allowed {
		if !IsReadOnlyRedisCommand(cmd) {
			t.Errorf("IsReadOnlyRedisCommand(%v) = false, want true", cmd)
		}
	}

	rejected := [][]string{
		{"SET", "a", "1"},
		{"DEL", "a"},
		{"FLUSHDB"},
		{"FLUSHALL"},
		{"CONFIG", "SET", "maxmemory", "100mb"},
		{"CLIENT", "KILL", "ID", "1"},
		{"EVAL", "return 1", "0"},
		{"RENAME", "a", "b"},
		{"EXPIRE", "a", "10"},
	}
	for _, cmd := range rejected {
		if IsReadOnlyRedisCommand(cmd) {
			t.Errorf("IsReadOnlyRedisCommand(%v) = true, want false", cmd)
		}
	}
}

// TestRealRedisEndToEnd 针对真实 Redis 7 容器验证全部 6 种数据结构 + 扫描/TTL/重命名/删除/CLI/服务信息。
// 运行方式：IDBLINK_SMOKE_REDIS=1 go test ./backend/api -run TestRealRedisEndToEnd -count=1 -v
func TestRealRedisEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_REDIS") != "1" {
		t.Skip("set IDBLINK_SMOKE_REDIS=1 with a running Redis container")
	}

	dbType := envOrDefault("IDBLINK_REDIS_TYPE", "redis")
	host := envOrDefault("IDBLINK_REDIS_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_REDIS_PORT", "16379"))
	pass := os.Getenv("IDBLINK_REDIS_PASS")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := dbType + "-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       dbType,
		Host:         host,
		Port:         port,
		Password:     pass,
		Database:     "0",
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect redis failed: err=%v resp=%+v", err, connResp)
	}

	// 先清空 db 2 避免干扰
	rec = postJSON(t, mux, "/redis/db/flush", map[string]any{"connection_id": connID, "db": 2})
	var g models.GenericResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil || g.Error != "" {
		t.Fatalf("FlushDB failed: err=%v resp=%+v", err, g)
	}

	// 2. 创建 6 种数据结构 Key
	setReqs := []RedisSetKeyRequest{
		{ConnectionID: connID, DB: 2, Key: "app:config:json", Type: "string", TTL: 300, StringValue: `{"env":"prod","debug":false}`},
		{ConnectionID: connID, DB: 2, Key: "app:user:1001", Type: "hash", HashEntries: []RedisHashEntry{{Field: "name", Value: "Alice"}, {Field: "role", Value: "admin"}}},
		{ConnectionID: connID, DB: 2, Key: "app:queue:jobs", Type: "list", ListItems: []string{"job-1", "job-2"}},
		{ConnectionID: connID, DB: 2, Key: "app:tags:hot", Type: "set", SetMembers: []string{"go", "redis"}},
		{ConnectionID: connID, DB: 2, Key: "app:rank:daily", Type: "zset", ZSetMembers: []RedisZSetMember{{Member: "alice", Score: 99.5}, {Member: "bob", Score: 88}}},
		{ConnectionID: connID, DB: 2, Key: "app:events:log", Type: "stream", StreamFields: map[string]string{"event": "login", "uid": "1001"}},
	}
	for _, sr := range setReqs {
		rec = postJSON(t, mux, "/redis/key/set", sr)
		g = models.GenericResponse{}
		if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil || g.Error != "" {
			t.Fatalf("RedisSetKey(%s %s) failed: err=%v resp=%+v", sr.Type, sr.Key, err, g)
		}
	}

	// 3. ListDatabases（包含 db2 且 keys == 6）
	rec = postJSON(t, mux, "/redis/databases", map[string]any{"connection_id": connID})
	var dbs []RedisDatabaseInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &dbs); err != nil || len(dbs) < 3 {
		t.Fatalf("RedisListDatabases failed: err=%v body=%s", err, rec.Body.String())
	}
	if dbs[2].Keys != 6 {
		t.Fatalf("expected db2 keys=6, got %+v", dbs[2])
	}

	// 4. ScanKeys（按模式 & 类型过滤）
	rec = postJSON(t, mux, "/redis/scan", RedisScanRequest{
		ConnectionID: connID,
		DB:           2,
		Pattern:      "app:*",
		Count:        50,
	})
	var scanResp RedisScanResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &scanResp); err != nil || scanResp.Error != "" || len(scanResp.Keys) != 6 {
		t.Fatalf("RedisScanKeys failed: err=%v resp=%+v", err, scanResp)
	}

	rec = postJSON(t, mux, "/redis/scan", RedisScanRequest{
		ConnectionID: connID,
		DB:           2,
		Pattern:      "app:*",
		KeyType:      "hash",
		Count:        50,
	})
	scanResp = RedisScanResponse{}
	if err := json.Unmarshal(rec.Body.Bytes(), &scanResp); err != nil || len(scanResp.Keys) != 1 || scanResp.Keys[0].Key != "app:user:1001" {
		t.Fatalf("RedisScanKeys(type=hash) unexpected: err=%v resp=%+v", err, scanResp)
	}

	// 5. GetKey + MutateKey（逐类验证读写）
	for _, tc := range []struct {
		key      string
		wantType string
	}{
		{"app:config:json", "string"},
		{"app:user:1001", "hash"},
		{"app:queue:jobs", "list"},
		{"app:tags:hot", "set"},
		{"app:rank:daily", "zset"},
		{"app:events:log", "stream"},
	} {
		rec = postJSON(t, mux, "/redis/key/get", map[string]any{
			"connection_id": connID,
			"db":            2,
			"key":           tc.key,
		})
		var kv RedisKeyValue
		if err := json.Unmarshal(rec.Body.Bytes(), &kv); err != nil || kv.Error != "" || kv.Type != tc.wantType {
			t.Fatalf("RedisGetKey(%s) failed: err=%v kv=%+v", tc.key, err, kv)
		}
	}

	// 细粒度变更：Hash 新增字段 + ZSet 更新分值
	rec = postJSON(t, mux, "/redis/key/mutate", RedisMutateKeyRequest{
		ConnectionID: connID, DB: 2, Key: "app:user:1001", Action: "hset", Field: "city", Value: "Shanghai",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("mutate hset failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/redis/key/mutate", RedisMutateKeyRequest{
		ConnectionID: connID, DB: 2, Key: "app:rank:daily", Action: "zadd", Value: "charlie", Score: 120,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("mutate zadd failed: %s", rec.Body.String())
	}

	// 6. TTL + Rename + Command + Delete
	rec = postJSON(t, mux, "/redis/key/ttl", map[string]any{
		"connection_id": connID, "db": 2, "key": "app:config:json", "ttl": -1,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("persist TTL failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/redis/key/rename", map[string]any{
		"connection_id": connID, "db": 2, "old_key": "app:config:json", "new_key": "app:config:renamed",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("rename failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/redis/command", RedisCommandRequest{
		ConnectionID: connID, DB: 2, Command: `HGET app:user:1001 city`,
	})
	var cmdResp RedisCommandResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &cmdResp); err != nil || cmdResp.Error != "" || cmdResp.Output != "Shanghai" {
		t.Fatalf("RedisExecuteCommand unexpected: err=%v resp=%+v", err, cmdResp)
	}

	// 7. ServerInfo & ServerStatus & /databases & /tables-categorized
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Error != "" || sinfo.Version == "" {
		t.Fatalf("Redis GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}
	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	var sstat ServerStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &sstat); err != nil || sstat.Error != "" || sstat.Version == "" {
		t.Fatalf("Redis GetServerStatus unexpected: err=%v resp=%+v", err, sstat)
	}
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), `"db0"`) {
		t.Fatalf("Redis /databases unexpected: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/redis/key/delete", map[string]any{
		"connection_id": connID, "db": 2, "keys": []string{"app:config:renamed"},
	})
	if !strings.Contains(rec.Body.String(), `"deleted":1`) {
		t.Fatalf("RedisDeleteKeys unexpected: %s", rec.Body.String())
	}
	_ = httptest.NewRecorder()
}
