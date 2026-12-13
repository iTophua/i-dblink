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

func TestIsReadOnlyMemcachedCommand(t *testing.T) {
	allowed := []string{
		"get foo",
		"gets foo bar",
		"version",
		"VERSION",
		"stats",
		"stats slabs",
		"stats items",
		"stats settings",
		"lru_crawler metadump all",
	}
	for _, cmd := range allowed {
		if !IsReadOnlyMemcachedCommand(cmd) {
			t.Errorf("expected read-only command %q to be allowed", cmd)
		}
	}

	rejected := []string{
		"",
		"set foo 0 60 hello",
		"add foo 0 60 hello",
		"delete foo",
		"flush_all",
		"incr counter 1",
		"decr counter 1",
		"touch foo 60",
		"stats reset",
		"get foo\r\nflush_all",
	}
	for _, cmd := range rejected {
		if IsReadOnlyMemcachedCommand(cmd) {
			t.Errorf("expected write/unsafe command %q to be rejected", cmd)
		}
	}
}

// TestRealMemcachedEndToEnd 针对真实 Memcached 容器验证全链路。
// 运行方式：IDBLINK_SMOKE_MEMCACHED=1 go test ./backend/api -run TestRealMemcachedEndToEnd -count=1 -v
func TestRealMemcachedEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_MEMCACHED") != "1" {
		t.Skip("set IDBLINK_SMOKE_MEMCACHED=1 with a running Memcached container")
	}

	host := envOrDefault("IDBLINK_MEMCACHED_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_MEMCACHED_PORT", "11212"))

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "memcached-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "memcached",
		Host:         host,
		Port:         port,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect memcached failed: err=%v resp=%+v", err, connResp)
	}

	// 2. GetDatabases → ["default"]
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), "default") {
		t.Fatalf("expected default in /databases: %s", rec.Body.String())
	}

	// 3. FlushAll clean start
	rec = postJSON(t, mux, "/memcached/flush", map[string]any{"connection_id": connID})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("FlushAll failed: %s", rec.Body.String())
	}

	// 4. Set keys (JSON + plain text + TTL)
	rec = postJSON(t, mux, "/memcached/key/set", MemcachedSetKeyRequest{
		ConnectionID: connID,
		Key:          "user:1001",
		Value:        `{"name":"Alice","role":"admin"}`,
		Flags:        1,
		TTL:          300,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("SetKey user:1001 failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/memcached/key/set", MemcachedSetKeyRequest{
		ConnectionID: connID,
		Key:          "session:abc",
		Value:        "active-token",
		Flags:        0,
		TTL:          0,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("SetKey session:abc failed: %s", rec.Body.String())
	}

	// 5. ListKeys with and without pattern
	rec = postJSON(t, mux, "/memcached/keys", MemcachedListKeysRequest{
		ConnectionID: connID,
		Pattern:      "user:",
		Limit:        50,
	})
	var listResp MemcachedListKeysResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil || listResp.Error != "" {
		t.Fatalf("ListKeys failed: err=%v resp=%+v", err, listResp)
	}
	if len(listResp.Keys) != 1 || listResp.Keys[0].Key != "user:1001" {
		t.Fatalf("unexpected ListKeys result: %+v", listResp.Keys)
	}

	// 6. GetKey
	rec = postJSON(t, mux, "/memcached/key/get", MemcachedKeyRequest{
		ConnectionID: connID,
		Key:          "user:1001",
	})
	var item db.MemcachedItem
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil || !item.Found {
		t.Fatalf("GetKey failed: err=%v item=%+v", err, item)
	}
	if item.Flags != 1 || !strings.Contains(item.Value, "Alice") {
		t.Fatalf("unexpected item payload: %+v", item)
	}

	// 7. ExecuteCommand (single-line set + get + stats)
	rec = postJSON(t, mux, "/memcached/command", MemcachedCommandRequest{
		ConnectionID: connID,
		Command:      "set cli:test 0 60 hello world",
	})
	var cmdResp MemcachedCommandResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &cmdResp); err != nil || cmdResp.Error != "" || cmdResp.Output != "STORED" {
		t.Fatalf("ExecuteCommand set failed: err=%v resp=%+v", err, cmdResp)
	}
	rec = postJSON(t, mux, "/memcached/command", MemcachedCommandRequest{
		ConnectionID: connID,
		Command:      "get cli:test",
	})
	if err := json.Unmarshal(rec.Body.Bytes(), &cmdResp); err != nil || !strings.Contains(cmdResp.Output, "hello world") {
		t.Fatalf("ExecuteCommand get failed: err=%v resp=%+v", err, cmdResp)
	}

	// 8. DeleteKey
	rec = postJSON(t, mux, "/memcached/key/delete", MemcachedKeyRequest{
		ConnectionID: connID,
		Key:          "cli:test",
	})
	if !strings.Contains(rec.Body.String(), `"deleted":true`) {
		t.Fatalf("DeleteKey failed: %s", rec.Body.String())
	}

	// 9. Stats + ServerInfo + ServerStatus
	rec = postJSON(t, mux, "/memcached/stats", MemcachedStatsRequest{ConnectionID: connID})
	var statsResp MemcachedStatsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &statsResp); err != nil || statsResp.Error != "" || statsResp.Stats["version"] == "" {
		t.Fatalf("Stats failed: err=%v resp=%+v", err, statsResp)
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
}
