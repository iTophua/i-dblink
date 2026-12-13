package api

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"go.mongodb.org/mongo-driver/v2/bson"

	"idblink/backend/db"
	"idblink/backend/models"
)

// ─── 测试辅助函数 ───

func metricMap(list []MonitorMetric) map[string]MonitorMetric {
	m := make(map[string]MonitorMetric, len(list))
	for _, item := range list {
		m[item.Key] = item
	}
	return m
}

func infoMap(list []MonitorInfoRow) map[string]string {
	m := make(map[string]string, len(list))
	for _, item := range list {
		m[item.Key] = item.Value
	}
	return m
}

func assertMetricNear(t *testing.T, m map[string]MonitorMetric, key string, wantVal float64, wantUnit string) {
	t.Helper()
	got, ok := m[key]
	if !ok {
		t.Fatalf("missing metric %q in %v", key, m)
	}
	if got.Unit != wantUnit {
		t.Errorf("metric %q unit = %q, want %q", key, got.Unit, wantUnit)
	}
	if math.Abs(got.Value-wantVal) > 1e-6 {
		t.Errorf("metric %q value = %v, want %v", key, got.Value, wantVal)
	}
}

// ─── 1. Redis INFO / CLIENT LIST / SLOWLOG 纯逻辑测试 ───

func TestParseRedisInfoAndBuildSample(t *testing.T) {
	fullMasterInfo := strings.Join([]string{
		"# Server",
		"redis_version:7.2.4",
		"redis_mode:standalone",
		"os:Linux 6.1.0 aarch64",
		"uptime_in_seconds:90061",
		"",
		"# Clients",
		"connected_clients:18",
		"blocked_clients:2",
		"maxclients:10000",
		"",
		"# Memory",
		"used_memory:52428800",
		"used_memory_rss:67108864",
		"used_memory_peak:83886080",
		"maxmemory:104857600",
		"total_system_memory:8589934592",
		"maxmemory_policy:allkeys-lru",
		"mem_fragmentation_ratio:1.28",
		"",
		"# Stats",
		"total_connections_received:1200",
		"total_commands_processed:987654",
		"total_net_input_bytes:409600",
		"total_net_output_bytes:819200",
		"expired_keys:45",
		"evicted_keys:3",
		"keyspace_hits:800",
		"keyspace_misses:200",
		"rejected_connections:1",
		"",
		"# Replication",
		"role:master",
		"connected_slaves:2",
		"slave0:ip=10.0.0.2,port=6379,state=online,offset=100,lag=1",
		"slave1:ip=10.0.0.3,port=6379,state=online,offset=98,lag=4",
		"",
		"# Cluster",
		"cluster_enabled:0",
		"",
		"# Keyspace",
		"db0:keys=120,expires=30,avg_ttl=60000",
		"db1:keys=80,expires=10,avg_ttl=0",
		"db15:keys=5,expires=0,avg_ttl=0",
	}, "\r\n")

	t.Run("redis master full info", func(t *testing.T) {
		parsed := parseRedisInfoSections(fullMasterInfo)
		s := buildRedisMonitorSample("redis", parsed, true, nil)

		if !s.Supported || s.DbType != "redis" {
			t.Fatalf("unexpected header: supported=%v dbType=%q", s.Supported, s.DbType)
		}
		g := metricMap(s.Gauges)
		c := metricMap(s.Counters)
		info := infoMap(s.Info)

		assertMetricNear(t, g, "connections.active", 18, "")
		assertMetricNear(t, g, "connections.max", 10000, "")
		assertMetricNear(t, g, "redis.blocked_clients", 2, "")
		assertMetricNear(t, g, "memory.used_bytes", 52428800, "bytes")
		assertMetricNear(t, g, "memory.max_bytes", 104857600, "bytes")
		assertMetricNear(t, g, "memory.ratio", 0.5, "ratio")
		assertMetricNear(t, g, "redis.memory_rss_bytes", 67108864, "bytes")
		assertMetricNear(t, g, "redis.memory_peak_bytes", 83886080, "bytes")
		assertMetricNear(t, g, "redis.mem_fragmentation_ratio", 1.28, "")
		assertMetricNear(t, g, "cache.hit_ratio", 0.8, "ratio")
		assertMetricNear(t, g, "keys.total", 205, "")
		assertMetricNear(t, g, "keys.expiring", 40, "")
		assertMetricNear(t, g, "replication.connected_replicas", 2, "")
		assertMetricNear(t, g, "replication.lag_seconds", 4, "seconds")
		assertMetricNear(t, g, "uptime.seconds", 90061, "seconds")

		assertMetricNear(t, c, "total_connections", 1200, "")
		assertMetricNear(t, c, "total_commands", 987654, "")
		assertMetricNear(t, c, "hits", 800, "")
		assertMetricNear(t, c, "misses", 200, "")
		assertMetricNear(t, c, "expired_keys", 45, "")
		assertMetricNear(t, c, "evicted_keys", 3, "")
		assertMetricNear(t, c, "net.input_bytes", 409600, "bytes")
		assertMetricNear(t, c, "net.output_bytes", 819200, "bytes")
		assertMetricNear(t, c, "redis.rejected_connections", 1, "")

		// INFO 里写的是 master，给前端的要是它有词条的 primary
		if info["version"] != "7.2.4" || info["role"] != "primary" || info["mode"] != "standalone" || info["cluster"] != "disabled" || info["maxmemory_policy"] != "allkeys-lru" {
			t.Errorf("unexpected info map: %+v", info)
		}
		if info["uptime"] != "1d 1h 1m" {
			t.Errorf("uptime = %q, want %q", info["uptime"], "1d 1h 1m")
		}
	})

	t.Run("valkey replica prefers valkey_version and master_last_io_seconds_ago", func(t *testing.T) {
		raw := strings.Join([]string{
			"# Server",
			"redis_version:7.2.4",
			"valkey_version:8.0.2",
			"uptime_in_seconds:3665",
			"# Memory",
			"used_memory:1024",
			"maxmemory:0",
			"total_system_memory:4096",
			"# Replication",
			"role:slave",
			"master_last_io_seconds_ago:7",
			"master_link_status:up",
			"# Cluster",
			"cluster_enabled:1",
			"# Keyspace",
		}, "\n")
		parsed := parseRedisInfoSections(raw)
		s := buildRedisMonitorSample("valkey", parsed, true, nil)

		g := metricMap(s.Gauges)
		info := infoMap(s.Info)
		if info["version"] != "8.0.2" {
			t.Errorf("valkey version = %q, want 8.0.2", info["version"])
		}
		if info["cluster"] != "enabled" || info["master_link_status"] != "up" || info["role"] != "replica" {
			t.Errorf("unexpected info: %+v", info)
		}
		assertMetricNear(t, g, "memory.max_bytes", 4096, "bytes")
		assertMetricNear(t, g, "memory.ratio", 0.25, "ratio")
		assertMetricNear(t, g, "replication.lag_seconds", 7, "seconds")
		assertMetricNear(t, g, "keys.total", 0, "")
		assertMetricNear(t, g, "keys.expiring", 0, "")
	})

	t.Run("malformed values and NaN do not panic or break JSON", func(t *testing.T) {
		raw := strings.Join([]string{
			"broken-line-no-colon",
			"used_memory:not_a_number",
			"maxmemory:0",
			"total_system_memory:0",
			"mem_fragmentation_ratio:NaN",
			"connected_clients:+Inf",
			"# Keyspace",
			"db0:keys=oops,expires=5",
			"db1:keys=10,expires=bad",
		}, "\n")
		parsed := parseRedisInfoSections(raw)
		s := buildRedisMonitorSample("redis", parsed, true, nil)
		g := metricMap(s.Gauges)
		if _, ok := g["memory.used_bytes"]; ok {
			t.Errorf("invalid used_memory should be omitted")
		}
		if _, ok := g["memory.max_bytes"]; ok {
			t.Errorf("zero maxmemory and zero total_system_memory should omit memory.max_bytes")
		}
		if _, ok := g["connections.active"]; ok {
			t.Errorf("+Inf connected_clients should be omitted")
		}
		assertMetricNear(t, g, "keys.total", 10, "")
		assertMetricNear(t, g, "keys.expiring", 5, "")
		if _, err := json.Marshal(s); err != nil {
			t.Fatalf("Marshal failed on malformed input: %v", err)
		}
	})
}

func TestParseRedisClientList(t *testing.T) {
	raw := "id=10 addr=127.0.0.1:50001 fd=8 name=worker-1 age=120 idle=3 flags=N db=0 cmd=get user=default\r\n" +
		"id=11 addr=127.0.0.1:50002 fd=9 name= age=10 idle=0 flags=N db=2 cmd=client|list\r\n" +
		"id=12 addr=127.0.0.1:50003 age=5 idle=1 db=0 cmd=set=extra\r\n"

	act := parseRedisClientList(raw, 2)
	if !act.Supported || !act.Truncated {
		t.Fatalf("expected supported=true truncated=true, got %+v", act)
	}
	wantCols := []string{"id", "addr", "name", "cmd", "age", "idle", "db"}
	if strings.Join(act.Columns, ",") != strings.Join(wantCols, ",") {
		t.Fatalf("columns = %v, want %v", act.Columns, wantCols)
	}
	if len(act.Rows) != 2 {
		t.Fatalf("rows len = %d, want 2", len(act.Rows))
	}
	if act.Rows[0][0] != "10" || act.Rows[0][2] != "worker-1" || act.Rows[0][3] != "get" || act.Rows[0][6] != "0" {
		t.Errorf("row[0] = %v", act.Rows[0])
	}
	if act.Rows[1][0] != "11" || act.Rows[1][2] != "" || act.Rows[1][3] != "client|list" || act.Rows[1][6] != "2" {
		t.Errorf("row[1] = %v", act.Rows[1])
	}

	full := parseRedisClientList(raw, 10)
	if full.Truncated || len(full.Rows) != 3 {
		t.Fatalf("expected 3 rows not truncated, got len=%d truncated=%v", len(full.Rows), full.Truncated)
	}
	if full.Rows[2][3] != "set=extra" {
		t.Errorf("value containing '=' should be preserved, got %q", full.Rows[2][3])
	}

	empty := parseRedisClientList("", 10)
	if empty.Rows == nil || len(empty.Rows) != 0 {
		t.Fatalf("empty output should yield non-nil empty rows, got %#v", empty.Rows)
	}
}

func TestRedisSlowLogParsingAndClamping(t *testing.T) {
	clampCases := []struct{ in, want int }{
		{-10, 128},
		{0, 128},
		{1, 1},
		{50, 50},
		{200, 200},
		{201, 200},
		{9999, 200},
	}
	for _, tc := range clampCases {
		if got := clampRedisSlowLogLimit(tc.in); got != tc.want {
			t.Errorf("clampRedisSlowLogLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}

	longUTF8Arg := strings.Repeat("中文参数", 200) // 800 runes
	raw := []any{
		// Redis 4.0+ 6-element entry
		[]any{int64(42), int64(1700000100), int64(1250), []any{"HGETALL", "user:session:1"}, "127.0.0.1:51234", "api-worker"},
		// Redis 3.x 4-element entry with >500 rune UTF-8 command
		[]any{int64(41), int64(1700000050), int64(50000), []any{"SET", "k", longUTF8Arg}},
		// Malformed entries skipped safely
		"not-an-array",
		[]any{int64(40), int64(1700000000)},
		[]any{"bad-id", int64(1), int64(1), []any{"GET", "a"}},
	}

	entries, err := parseRedisSlowLogReply(raw)
	if err != nil {
		t.Fatalf("parseRedisSlowLogReply error: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("got %d entries, want 2: %+v", len(entries), entries)
	}
	if entries[0].ID != 42 || entries[0].Timestamp != 1700000100 || entries[0].DurationMs != 1.25 ||
		entries[0].Command != "HGETALL user:session:1" || entries[0].Client != "127.0.0.1:51234" || entries[0].Name != "api-worker" {
		t.Errorf("entry[0] mismatch: %+v", entries[0])
	}
	if entries[1].ID != 41 || entries[1].DurationMs != 50.0 || entries[1].Client != "" || entries[1].Name != "" {
		t.Errorf("entry[1] header mismatch: %+v", entries[1])
	}
	if !utf8.ValidString(entries[1].Command) || utf8.RuneCountInString(entries[1].Command) != 500 || !strings.HasSuffix(entries[1].Command, "...") {
		t.Errorf("entry[1].Command truncation invalid: runes=%d validUTF8=%v suffix=%q",
			utf8.RuneCountInString(entries[1].Command), utf8.ValidString(entries[1].Command), entries[1].Command[len(entries[1].Command)-10:])
	}

	if _, err := parseRedisSlowLogReply("not-a-slice"); err == nil {
		t.Errorf("expected error for non-slice SLOWLOG reply")
	}

	// Disabled / Limit evaluation table
	cfgCases := []struct {
		name         string
		slowerThan   map[string]string
		maxLen       map[string]string
		wantDisabled bool
		wantLimit    int64
	}{
		{"enabled normal", map[string]string{"slowlog-log-slower-than": "10000"}, map[string]string{"slowlog-max-len": "128"}, false, 128},
		{"disabled by negative threshold", map[string]string{"slowlog-log-slower-than": "-1"}, map[string]string{"slowlog-max-len": "128"}, true, 128},
		{"disabled by zero max-len", map[string]string{"slowlog-log-slower-than": "10000"}, map[string]string{"slowlog-max-len": "0"}, true, 0},
		{"config unavailable", nil, nil, false, 0},
	}
	for _, tc := range cfgCases {
		got := buildRedisSlowLogResult(entries, tc.slowerThan, tc.maxLen)
		if got.Disabled != tc.wantDisabled || got.Limit != tc.wantLimit {
			t.Errorf("%s: got disabled=%v limit=%d, want disabled=%v limit=%d", tc.name, got.Disabled, got.Limit, tc.wantDisabled, tc.wantLimit)
		}
	}
}

// ─── 2. MongoDB serverStatus / replSetGetStatus / currentOp 纯逻辑测试 ───

func TestBuildMongoMonitorSample_BSONv2RoundTrip(t *testing.T) {
	// 经过真实的 bson.Marshal -> bson.Unmarshal(&bson.M)，验证 mongo-driver v2 将嵌套文档解码为 bson.D 时完全兼容
	rawDoc := bson.D{
		{Key: "version", Value: "7.0.11"},
		{Key: "process", Value: "mongod"},
		{Key: "host", Value: "mongo-01:27017"},
		{Key: "uptimeMillis", Value: int64(3661500)},
		{Key: "connections", Value: bson.D{
			{Key: "current", Value: int32(25)},
			{Key: "available", Value: int32(975)},
			{Key: "active", Value: int32(5)},
			{Key: "totalCreated", Value: int64(420)},
		}},
		{Key: "mem", Value: bson.D{
			{Key: "resident", Value: int32(512)},
			{Key: "virtual", Value: int32(2048)},
		}},
		{Key: "wiredTiger", Value: bson.D{
			{Key: "cache", Value: bson.D{
				{Key: "bytes currently in the cache", Value: int64(268435456)},
				{Key: "maximum bytes configured", Value: int64(1073741824)},
				{Key: "tracked dirty bytes in the cache", Value: int64(1048576)},
				{Key: "pages requested from the cache", Value: int64(1000)},
				{Key: "pages read into cache", Value: int64(50)},
			}},
			{Key: "concurrentTransactions", Value: bson.D{
				{Key: "read", Value: bson.D{{Key: "available", Value: int32(126)}, {Key: "out", Value: int32(2)}}},
				{Key: "write", Value: bson.D{{Key: "available", Value: int32(127)}, {Key: "out", Value: int32(1)}}},
			}},
		}},
		{Key: "globalLock", Value: bson.D{
			{Key: "activeClients", Value: bson.D{{Key: "total", Value: int32(4)}}},
			{Key: "currentQueue", Value: bson.D{{Key: "total", Value: int32(1)}}},
		}},
		{Key: "opcounters", Value: bson.D{
			{Key: "query", Value: int64(1000)},
			{Key: "insert", Value: int64(100)},
			{Key: "update", Value: int64(50)},
			{Key: "delete", Value: int64(25)},
			{Key: "getmore", Value: int64(80)},
			{Key: "command", Value: int64(3000)},
		}},
		{Key: "network", Value: bson.D{
			{Key: "bytesIn", Value: int64(500000)},
			{Key: "bytesOut", Value: int64(900000)},
		}},
		{Key: "metrics", Value: bson.D{
			{Key: "queryExecutor", Value: bson.D{{Key: "scannedObjects", Value: int64(4567)}}},
			{Key: "commands", Value: bson.D{
				{Key: "find", Value: bson.D{{Key: "failed", Value: int64(2)}, {Key: "total", Value: int64(500)}}},
				{Key: "insert", Value: bson.D{{Key: "failed", Value: int64(3)}, {Key: "total", Value: int64(100)}}},
			}},
		}},
		{Key: "storageEngine", Value: bson.D{{Key: "name", Value: "wiredTiger"}}},
		{Key: "repl", Value: bson.D{
			{Key: "setName", Value: "rs0"},
			{Key: "isWritablePrimary", Value: true},
		}},
	}
	encoded, err := bson.Marshal(rawDoc)
	if err != nil {
		t.Fatalf("bson.Marshal: %v", err)
	}
	var srvStatus bson.M
	if err := bson.Unmarshal(encoded, &srvStatus); err != nil {
		t.Fatalf("bson.Unmarshal: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	replDoc := bson.M{
		"members": bson.A{
			bson.D{{Key: "state", Value: int32(1)}, {Key: "stateStr", Value: "PRIMARY"}, {Key: "health", Value: float64(1)}, {Key: "optimeDate", Value: bson.NewDateTimeFromTime(now)}, {Key: "self", Value: true}},
			bson.D{{Key: "state", Value: int32(2)}, {Key: "stateStr", Value: "SECONDARY"}, {Key: "health", Value: float64(1)}, {Key: "optimeDate", Value: bson.NewDateTimeFromTime(now.Add(-3 * time.Second))}},
			bson.D{{Key: "state", Value: int32(2)}, {Key: "stateStr", Value: "SECONDARY"}, {Key: "health", Value: float64(1)}, {Key: "optimeDate", Value: bson.NewDateTimeFromTime(now.Add(-5 * time.Second))}},
		},
	}

	s := buildMongoMonitorSample("mongodb", srvStatus, replDoc, nil, nil)
	g := metricMap(s.Gauges)
	c := metricMap(s.Counters)
	info := infoMap(s.Info)

	assertMetricNear(t, g, "connections.active", 25, "")
	assertMetricNear(t, g, "connections.max", 1000, "")
	assertMetricNear(t, g, "connections.idle", 20, "")
	assertMetricNear(t, g, "memory.used_bytes", 512*1024*1024, "bytes")
	assertMetricNear(t, g, "mongo.memory_virtual_bytes", 2048*1024*1024, "bytes")
	assertMetricNear(t, g, "cache.used_bytes", 268435456, "bytes")
	assertMetricNear(t, g, "cache.total_bytes", 1073741824, "bytes")
	assertMetricNear(t, g, "cache.hit_ratio", 0.95, "ratio")
	assertMetricNear(t, g, "mongo.cache_dirty_bytes", 1048576, "bytes")
	assertMetricNear(t, g, "mongo.wt_read_tickets_available", 126, "")
	assertMetricNear(t, g, "mongo.wt_read_tickets_out", 2, "")
	assertMetricNear(t, g, "mongo.wt_write_tickets_available", 127, "")
	assertMetricNear(t, g, "mongo.wt_write_tickets_out", 1, "")
	assertMetricNear(t, g, "ops.active", 4, "")
	assertMetricNear(t, g, "ops.queued", 1, "")
	assertMetricNear(t, g, "uptime.seconds", 3661.5, "seconds")
	assertMetricNear(t, g, "replication.connected_replicas", 2, "")
	assertMetricNear(t, g, "replication.lag_seconds", 5, "seconds")

	assertMetricNear(t, c, "queries", 1000, "")
	assertMetricNear(t, c, "inserts", 100, "")
	assertMetricNear(t, c, "updates", 50, "")
	assertMetricNear(t, c, "deletes", 25, "")
	assertMetricNear(t, c, "gets", 80, "")
	assertMetricNear(t, c, "total_commands", 3000, "")
	assertMetricNear(t, c, "write", 175, "")
	assertMetricNear(t, c, "scan", 4567, "")
	assertMetricNear(t, c, "mongo.commands_failed", 5, "")
	assertMetricNear(t, c, "net.input_bytes", 500000, "bytes")
	assertMetricNear(t, c, "net.output_bytes", 900000, "bytes")
	assertMetricNear(t, c, "total_connections", 420, "")

	if info["version"] != "7.0.11" || info["role"] != "primary" || info["cluster"] != "rs0" || info["storage_engine"] != "wiredTiger" {
		t.Errorf("unexpected mongo info: %+v", info)
	}
}

func TestBuildMongoMonitorSample_MalformedAndFallback(t *testing.T) {
	bad := bson.M{
		"connections": "not-a-doc",
		"mem":         bson.M{"resident": "bad"},
		"wiredTiger":  nil,
		"opcounters":  bson.M{"query": math.NaN()},
	}
	s := buildMongoMonitorSample("mongodb", bad, nil, bson.M{"version": "6.0.0"}, []string{"partial"})
	if len(s.Gauges) != 0 || len(s.Counters) != 0 {
		t.Errorf("expected empty gauges/counters on malformed doc, got g=%v c=%v", s.Gauges, s.Counters)
	}
	if infoMap(s.Info)["version"] != "6.0.0" {
		t.Errorf("expected version fallback from buildInfo, got %+v", s.Info)
	}
	if _, err := json.Marshal(s); err != nil {
		t.Fatalf("json marshal failed: %v", err)
	}
}

func TestParseMongoCurrentOpAndOpID(t *testing.T) {
	// parseMongoOpID
	if v := parseMongoOpID("12345"); v != int64(12345) {
		t.Errorf("parseMongoOpID(12345) = %T(%v), want int64(12345)", v, v)
	}
	if v := parseMongoOpID("shard01:9876"); v != "shard01:9876" {
		t.Errorf("parseMongoOpID(shard01:9876) = %T(%v), want string", v, v)
	}
	if v := parseMongoOpID("00123"); v != "00123" {
		t.Errorf("leading-zero string should stay string, got %T(%v)", v, v)
	}

	doc := bson.M{
		"inprog": bson.A{
			bson.D{
				{Key: "opid", Value: int64(101)},
				{Key: "active", Value: true},
				{Key: "op", Value: "query"},
				{Key: "ns", Value: "shop.orders"},
				{Key: "secs_running", Value: int32(12)},
				{Key: "client", Value: "10.0.0.5:43210"},
				{Key: "desc", Value: "conn12"},
				{Key: "command", Value: bson.D{{Key: "find", Value: "orders"}, {Key: "filter", Value: bson.D{{Key: "status", Value: "open"}}}}},
			},
			bson.D{
				{Key: "opid", Value: "shard02:555"},
				{Key: "active", Value: true},
				{Key: "op", Value: "command"},
				{Key: "ns", Value: "admin.$cmd"},
				{Key: "microsecs_running", Value: int64(250000)},
				{Key: "client_s", Value: "10.0.0.6:9999"},
				{Key: "desc", Value: "conn99"},
				{Key: "query", Value: bson.M{"ping": 1}},
			},
			bson.D{{Key: "opid", Value: int32(999)}},
		},
	}

	act := parseMongoCurrentOp(doc, 2)
	if !act.Supported || !act.Truncated || len(act.Rows) != 2 {
		t.Fatalf("unexpected activity: supported=%v truncated=%v rows=%d", act.Supported, act.Truncated, len(act.Rows))
	}
	if act.Rows[0][0] != "101" || act.Rows[0][1] != "true" || act.Rows[0][2] != "query" || act.Rows[0][3] != "shop.orders" || act.Rows[0][4] != "12" {
		t.Errorf("row[0] mismatch: %v", act.Rows[0])
	}
	if !strings.Contains(act.Rows[0][7], `"find":"orders"`) {
		t.Errorf("row[0] command should be readable JSON, got %q", act.Rows[0][7])
	}
	if act.Rows[1][0] != "shard02:555" || act.Rows[1][4] != "0.250" || act.Rows[1][5] != "10.0.0.6:9999" {
		t.Errorf("row[1] mismatch: %v", act.Rows[1])
	}
}

// ─── 3. ClickHouse / PG / MySQL 纯逻辑测试 ───

func TestBuildClickHouseMonitorSampleAndHelpers(t *testing.T) {
	s := buildClickHouseMonitorSample(
		"clickhouse",
		"24.8.2.3",
		7200,
		true,
		map[string]float64{
			"TCPConnection":          4,
			"HTTPConnection":         6,
			"Query":                  3,
			"QueryPreempted":         1,
			"MemoryTracking":         2147483648,
			"MarkCacheBytes":         1048576,
			"UncompressedCacheBytes": 2097152,
			"Merge":                  2,
			"BackgroundPoolTask":     5,
			"ReplicasMaxQueueSize":   7,
			"ReadonlyReplica":        0,
		},
		map[string]float64{
			"Query":               1000,
			"SelectQuery":         800,
			"InsertQuery":         150,
			"FailedQuery":         4,
			"InsertedRows":        50000,
			"SelectedRows":        900000,
			"InsertedBytes":       123456,
			"SelectedBytes":       654321,
			"MarkCacheHits":       900,
			"MarkCacheMisses":     100,
			"NetworkReceiveBytes": 11111,
			"NetworkSendBytes":    22222,
			"SlowRead":            3,
		},
		map[string]float64{
			"OSMemoryTotal":               17179869184,
			"CGroupMemoryTotal":           8589934592,
			"MemoryResident":              3000000000,
			"MaxPartCountForPartition":    42,
			"TotalBytesOfMergeTreeTables": 99999999,
			"LoadAverage1":                1.75,
		},
		nil,
	)

	g := metricMap(s.Gauges)
	c := metricMap(s.Counters)
	assertMetricNear(t, g, "connections.active", 10, "")
	assertMetricNear(t, g, "ops.active", 3, "")
	assertMetricNear(t, g, "ops.queued", 1, "")
	assertMetricNear(t, g, "memory.used_bytes", 2147483648, "bytes")
	assertMetricNear(t, g, "memory.max_bytes", 8589934592, "bytes") // prefers CGroupMemoryTotal
	assertMetricNear(t, g, "memory.ratio", 0.25, "ratio")
	assertMetricNear(t, g, "cache.used_bytes", 3145728, "bytes")
	assertMetricNear(t, g, "cache.hit_ratio", 0.9, "ratio")
	assertMetricNear(t, g, "clickhouse.active_merges", 2, "")
	assertMetricNear(t, g, "clickhouse.replicas_max_queue_size", 7, "")
	assertMetricNear(t, g, "clickhouse.max_part_count_for_partition", 42, "")
	assertMetricNear(t, g, "uptime.seconds", 7200, "seconds")

	assertMetricNear(t, c, "queries", 1000, "")
	assertMetricNear(t, c, "scan", 800, "")
	assertMetricNear(t, c, "write", 150, "")
	assertMetricNear(t, c, "hits", 900, "")
	assertMetricNear(t, c, "misses", 100, "")
	assertMetricNear(t, c, "slow_queries", 3, "")
	assertMetricNear(t, c, "clickhouse.failed_queries", 4, "")
	assertMetricNear(t, c, "net.input_bytes", 11111, "bytes")
	assertMetricNear(t, c, "net.output_bytes", 22222, "bytes")
	if infoMap(s.Info)["version"] != "24.8.2.3" {
		t.Errorf("unexpected version: %+v", s.Info)
	}

	// Self query filtering & truncation in ClickHouse activity
	act := buildClickHouseActivity([]clickHouseProcessRow{
		{queryID: "self", user: "default", elapsed: "0.001", query: "SELECT /* " + clickhouseActivityMarker + " */ query_id FROM system.processes"},
		{queryID: "q1", user: "analyst", elapsed: "12.3456", readRows: "1000", memoryUsage: "4096", query: "SELECT count() FROM events"},
		{queryID: "q2", user: "etl", elapsed: "5.1", readRows: "500", memoryUsage: "2048", query: "INSERT INTO t VALUES (1)"},
	}, 1)
	if !act.Truncated || len(act.Rows) != 1 {
		t.Fatalf("expected 1 row + truncated, got len=%d truncated=%v", len(act.Rows), act.Truncated)
	}
	if act.Rows[0][0] != "q1" || act.Rows[0][2] != "12.346" {
		t.Errorf("unexpected row[0]: %v", act.Rows[0])
	}

	// Query ID validation & escaping
	if _, err := validateClickHouseQueryID(""); err == nil {
		t.Errorf("empty query_id must fail")
	}
	if _, err := validateClickHouseQueryID("bad\nid"); err == nil {
		t.Errorf("control char query_id must fail")
	}
	if _, err := validateClickHouseQueryID(strings.Repeat("a", 300)); err == nil {
		t.Errorf("overlong query_id must fail")
	}
	if got := escapeClickHouseStringLiteral(`abc'def\ghi`); got != `abc\'def\\ghi` {
		t.Errorf("escapeClickHouseStringLiteral = %q", got)
	}
}

func TestPGSettingToBytesAndBuildSample(t *testing.T) {
	cases := []struct {
		setting string
		unit    string
		want    float64
		wantOK  bool
	}{
		{"16384", "8kB", 16384 * 8 * 1024, true},
		{"4096", "kB", 4096 * 1024, true},
		{"512", "MB", 512 * 1024 * 1024, true},
		{"2", "GB", 2 * 1024 * 1024 * 1024, true},
		{"1", "TB", 1024 * 1024 * 1024 * 1024, true},
		{"100", "16kB", 100 * 16 * 1024, true},
		{"2048", "B", 2048, true},
		{"128MB", "", 128 * 1024 * 1024, true},
		{"4096kB", "", 4096 * 1024, true},
		{"1024", "", 1024, true},
		{"notanumber", "kB", 0, false},
		{"100", "ms", 0, false},
		{"", "kB", 0, false},
	}
	for _, tc := range cases {
		got, ok := pgSettingToBytes(tc.setting, tc.unit)
		if ok != tc.wantOK || (ok && math.Abs(got-tc.want) > 1e-6) {
			t.Errorf("pgSettingToBytes(%q, %q) = (%v, %v), want (%v, %v)", tc.setting, tc.unit, got, ok, tc.want, tc.wantOK)
		}
	}

	s := buildPostgresMonitorSample("timescaledb", pgMonitorRawData{
		version:         "PostgreSQL 16.3",
		hasUptime:       true,
		uptimeSec:       3600,
		hasInRecovery:   true,
		inRecovery:      false,
		hasActivity:     true,
		connsTotal:      20,
		connsActive:     4,
		connsIdle:       14,
		connsIdleInTx:   2,
		settings:        map[string]pgSettingEntry{"max_connections": {"100", ""}, "shared_buffers": {"16384", "8kB"}, "work_mem": {"4096", "kB"}},
		hasStatDB:       true,
		xactCommit:      5000,
		xactRollback:    12,
		blksHit:         9500,
		blksRead:        500,
		tupReturned:     20000,
		tupFetched:      15000,
		tupInserted:     300,
		tupUpdated:      200,
		tupDeleted:      50,
		tempFiles:       3,
		tempBytes:       65536,
		deadlocks:       1,
		hasLocksWaiting: true,
		locksWaiting:    2,
		hasReplicas:     true,
		replicas:        1,
		hasReplLag:      true,
		replLagSec:      0.5,
		hasDBSize:       true,
		dbSizeBytes:     104857600,
	}, nil)

	g := metricMap(s.Gauges)
	c := metricMap(s.Counters)
	assertMetricNear(t, g, "connections.active", 20, "")
	assertMetricNear(t, g, "connections.max", 100, "")
	assertMetricNear(t, g, "connections.idle", 14, "")
	assertMetricNear(t, g, "ops.active", 4, "")
	assertMetricNear(t, g, "pg.connections_idle_in_tx", 2, "")
	assertMetricNear(t, g, "cache.total_bytes", 134217728, "bytes")
	assertMetricNear(t, g, "cache.hit_ratio", 0.95, "ratio")
	assertMetricNear(t, g, "pg.locks_waiting", 2, "")
	assertMetricNear(t, g, "replication.connected_replicas", 1, "")
	assertMetricNear(t, g, "replication.lag_seconds", 0.5, "seconds")
	assertMetricNear(t, g, "pg.database_size_bytes", 104857600, "bytes")

	assertMetricNear(t, c, "hits", 9500, "")
	assertMetricNear(t, c, "misses", 500, "")
	assertMetricNear(t, c, "inserts", 300, "")
	assertMetricNear(t, c, "updates", 200, "")
	assertMetricNear(t, c, "deletes", 50, "")
	assertMetricNear(t, c, "scan", 20000, "")
	assertMetricNear(t, c, "pg.xact_commit", 5000, "")
	assertMetricNear(t, c, "pg.xact_rollback", 12, "")
	assertMetricNear(t, c, "pg.temp_files", 3, "")
	assertMetricNear(t, c, "pg.temp_bytes", 65536, "bytes")
	assertMetricNear(t, c, "pg.deadlocks", 1, "")
	if infoMap(s.Info)["role"] != "primary" {
		t.Errorf("expected primary role, got %+v", s.Info)
	}
}

func TestBuildMySQLMonitorSample(t *testing.T) {
	s := buildMySQLMonitorSample(
		"mysql",
		map[string]string{
			"Threads_connected":                "15",
			"Threads_running":                  "3",
			"Innodb_buffer_pool_pages_data":    "100",
			"Innodb_page_size":                 "16384",
			"Innodb_buffer_pool_read_requests": "1000",
			"Innodb_buffer_pool_reads":         "20",
			"Uptime":                           "1800",
			"Queries":                          "5000",
			"Com_insert":                       "100",
			"Com_update":                       "80",
			"Com_delete":                       "20",
			"Com_select":                       "4000",
			"Slow_queries":                     "5",
			"Bytes_received":                   "10000",
			"Bytes_sent":                       "20000",
			"Connections":                      "250",
		},
		map[string]string{
			"version":                 "8.0.36",
			"max_connections":         "151",
			"innodb_buffer_pool_size": "134217728",
		},
		nil,
	)
	g := metricMap(s.Gauges)
	c := metricMap(s.Counters)
	assertMetricNear(t, g, "connections.active", 15, "")
	assertMetricNear(t, g, "connections.max", 151, "")
	assertMetricNear(t, g, "connections.idle", 12, "")
	assertMetricNear(t, g, "ops.active", 3, "")
	assertMetricNear(t, g, "cache.total_bytes", 134217728, "bytes")
	assertMetricNear(t, g, "cache.used_bytes", 1638400, "bytes")
	assertMetricNear(t, g, "cache.hit_ratio", 0.98, "ratio")
	assertMetricNear(t, c, "queries", 5000, "")
	assertMetricNear(t, c, "slow_queries", 5, "")
	if infoMap(s.Info)["version"] != "8.0.36" {
		t.Errorf("unexpected mysql version: %+v", s.Info)
	}
}

// ─── 4. 内置 RESP2 假服务器：端到端测试 Redis / Valkey 监控与慢日志 ───

type monitorFakeRESPServer struct {
	ln               net.Listener
	mu               sync.Mutex
	commands         [][]string
	infoAllResp      string
	infoAllErr       string
	infoBareResp     string
	configVals       map[string]string
	configErr        string
	configDelay      time.Duration
	clientListResp   string
	clientListErr    string
	killResult       int64
	killErr          string
	slowLogEntries   []fakeSlowLogRow
	slowLogErr       string
	lastSlowLogLimit int
}

type fakeSlowLogRow struct {
	id     int64
	ts     int64
	durUs  int64
	args   []string
	client string
	name   string
}

func startMonitorFakeRESP(t *testing.T) (*monitorFakeRESPServer, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &monitorFakeRESPServer{
		ln:         ln,
		configVals: map[string]string{"maxmemory": "67108864", "maxclients": "5000", "slowlog-log-slower-than": "10000", "slowlog-max-len": "128"},
		killResult: 1,
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.serve(c)
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return srv, ln.Addr().(*net.TCPAddr).Port
}

func (s *monitorFakeRESPServer) resetCommands() {
	s.mu.Lock()
	s.commands = nil
	s.mu.Unlock()
}

func (s *monitorFakeRESPServer) recordedCommands() [][]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([][]string, len(s.commands))
	copy(out, s.commands)
	return out
}

func (s *monitorFakeRESPServer) serve(c net.Conn) {
	defer c.Close()
	rd := bufio.NewReader(c)
	wr := bufio.NewWriter(c)
	for {
		args, err := readRESPCommand(rd)
		if err != nil {
			return
		}
		if len(args) == 0 {
			continue
		}
		cmd := strings.ToUpper(args[0])
		if cmd != "HELLO" && cmd != "PING" && cmd != "SELECT" && !(cmd == "CLIENT" && len(args) >= 2 && strings.EqualFold(args[1], "SETINFO")) && !(cmd == "CLIENT" && len(args) >= 2 && strings.EqualFold(args[1], "MAINT_NOTIFICATIONS")) {
			s.mu.Lock()
			s.commands = append(s.commands, append([]string(nil), args...))
			s.mu.Unlock()
		}

		switch cmd {
		case "HELLO":
			respErr(wr, "ERR unknown command 'HELLO'")
		case "PING":
			respSimple(wr, "PONG")
		case "SELECT":
			respSimple(wr, "OK")
		case "INFO":
			s.mu.Lock()
			infoAll, infoAllErr, infoBare := s.infoAllResp, s.infoAllErr, s.infoBareResp
			s.mu.Unlock()
			if len(args) >= 2 && strings.EqualFold(args[1], "all") {
				if infoAllErr != "" {
					respErr(wr, infoAllErr)
				} else {
					respBulk(wr, infoAll)
				}
			} else {
				respBulk(wr, infoBare)
			}
		case "CONFIG":
			s.mu.Lock()
			delay := s.configDelay
			cfgErr := s.configErr
			vals := make(map[string]string, len(s.configVals))
			for k, v := range s.configVals {
				vals[k] = v
			}
			s.mu.Unlock()
			if delay > 0 {
				time.Sleep(delay)
			}
			if cfgErr != "" {
				respErr(wr, cfgErr)
			} else if len(args) >= 3 && strings.EqualFold(args[1], "GET") {
				param := strings.ToLower(args[2])
				if v, ok := vals[param]; ok {
					_, _ = wr.WriteString("*2\r\n")
					respBulk(wr, param)
					respBulk(wr, v)
				} else {
					_, _ = wr.WriteString("*0\r\n")
				}
			} else {
				respErr(wr, "ERR unsupported CONFIG")
			}
		case "CLIENT":
			if len(args) >= 2 && strings.EqualFold(args[1], "LIST") {
				s.mu.Lock()
				listResp, listErr := s.clientListResp, s.clientListErr
				s.mu.Unlock()
				if listErr != "" {
					respErr(wr, listErr)
				} else {
					respBulk(wr, listResp)
				}
			} else if len(args) >= 2 && strings.EqualFold(args[1], "KILL") {
				s.mu.Lock()
				killRes, killErr := s.killResult, s.killErr
				s.mu.Unlock()
				if killErr != "" {
					respErr(wr, killErr)
				} else {
					respInt(wr, killRes)
				}
			} else {
				respSimple(wr, "OK")
			}
		case "SLOWLOG":
			s.mu.Lock()
			slowErr := s.slowLogErr
			rows := append([]fakeSlowLogRow(nil), s.slowLogEntries...)
			if len(args) >= 3 {
				if n, err := strconv.Atoi(args[2]); err == nil {
					s.lastSlowLogLimit = n
				}
			}
			s.mu.Unlock()
			if slowErr != "" {
				respErr(wr, slowErr)
			} else {
				_, _ = fmt.Fprintf(wr, "*%d\r\n", len(rows))
				for _, r := range rows {
					_, _ = wr.WriteString("*6\r\n")
					respInt(wr, r.id)
					respInt(wr, r.ts)
					respInt(wr, r.durUs)
					_, _ = fmt.Fprintf(wr, "*%d\r\n", len(r.args))
					for _, a := range r.args {
						respBulk(wr, a)
					}
					respBulk(wr, r.client)
					respBulk(wr, r.name)
				}
			}
		default:
			respErr(wr, "ERR unknown command '"+args[0]+"'")
		}
		if err := wr.Flush(); err != nil {
			return
		}
	}
}

func TestRedisMonitorEndToEnd_FakeRESP(t *testing.T) {
	srv, port := startMonitorFakeRESP(t)
	srv.infoAllResp = strings.Join([]string{
		"# Server",
		"redis_version:7.2.5",
		"uptime_in_seconds:600",
		"# Clients",
		"connected_clients:5",
		"# Memory",
		"used_memory:16777216",
		"# Stats",
		"total_commands_processed:100",
		"# Keyspace",
		"db0:keys=12,expires=3",
	}, "\r\n")
	srv.clientListResp = "id=77 addr=127.0.0.1:41000 name=app-1 cmd=get age=30 idle=1 db=0\n"
	srv.slowLogEntries = []fakeSlowLogRow{
		{id: 1, ts: 1700000001, durUs: 15500, args: []string{"KEYS", "*"}, client: "127.0.0.1:41000", name: "app-1"},
	}

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "redis-mon-1"
	if err := mgr.Connect(connID, db.ConnectArgs{DbType: "redis", Host: "127.0.0.1", Port: port}); err != nil {
		t.Fatalf("Connect redis: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Disconnect(connID) })

	// 1. Sample: INFO 缺 maxmemory/maxclients -> CONFIG GET 补充成功，且全程仅只读命令
	srv.resetCommands()
	rec := postJSON(t, mux, "/monitor/sample", MonitorSampleRequest{ConnectionID: connID})
	var sample MonitorSample
	if err := json.Unmarshal(rec.Body.Bytes(), &sample); err != nil {
		t.Fatalf("unmarshal sample: %v (%s)", err, rec.Body.String())
	}
	if !sample.Supported || sample.DbType != "redis" {
		t.Fatalf("unexpected sample: %+v", sample)
	}
	g := metricMap(sample.Gauges)
	assertMetricNear(t, g, "connections.max", 5000, "")
	assertMetricNear(t, g, "memory.max_bytes", 67108864, "bytes")
	assertMetricNear(t, g, "memory.ratio", 0.25, "ratio")
	assertMetricNear(t, g, "keys.total", 12, "")
	for _, cmd := range srv.recordedCommands() {
		if !IsReadOnlyRedisCommand(cmd) {
			t.Errorf("GetMonitorSample sent non-read-only command: %v", cmd)
		}
	}

	// 2. CONFIG GET 被禁用 -> 不报错，记录 warning，其余指标完整
	srv.mu.Lock()
	srv.configErr = "NOPERM this user has no permissions to run the 'config|get' command"
	srv.mu.Unlock()
	rec = postJSON(t, mux, "/monitor/sample", MonitorSampleRequest{ConnectionID: connID})
	var sampleWarn MonitorSample
	if err := json.Unmarshal(rec.Body.Bytes(), &sampleWarn); err != nil {
		t.Fatalf("unmarshal sampleWarn: %v", err)
	}
	if !sampleWarn.Supported || len(sampleWarn.Warnings) < 2 {
		t.Errorf("expected warnings when CONFIG GET is denied, got %+v", sampleWarn.Warnings)
	}
	assertMetricNear(t, metricMap(sampleWarn.Gauges), "memory.used_bytes", 16777216, "bytes")

	// 3. INFO all 失败降级到裸 INFO
	srv.mu.Lock()
	srv.configErr = ""
	srv.infoAllErr = "ERR syntax error"
	srv.infoBareResp = "# Server\r\nredis_version:6.0.9\r\n# Clients\r\nconnected_clients:3\r\nmaxclients:100\r\n# Memory\r\nused_memory:2048\r\nmaxmemory:4096\r\n"
	srv.mu.Unlock()
	rec = postJSON(t, mux, "/monitor/sample", MonitorSampleRequest{ConnectionID: connID})
	var sampleFallback MonitorSample
	if err := json.Unmarshal(rec.Body.Bytes(), &sampleFallback); err != nil {
		t.Fatalf("unmarshal fallback: %v", err)
	}
	if infoMap(sampleFallback.Info)["version"] != "6.0.9" {
		t.Errorf("expected fallback INFO version 6.0.9, got %+v", sampleFallback.Info)
	}

	// 4. 采样超时返回部分结果 + timeout warning
	srv.mu.Lock()
	srv.infoAllErr = ""
	srv.configDelay = 250 * time.Millisecond
	srv.mu.Unlock()
	prevTimeout := monitorSampleTimeout
	monitorSampleTimeout = 80 * time.Millisecond
	rec = postJSON(t, mux, "/monitor/sample", MonitorSampleRequest{ConnectionID: connID})
	monitorSampleTimeout = prevTimeout
	srv.mu.Lock()
	srv.configDelay = 0
	srv.mu.Unlock()
	var samplePartial MonitorSample
	if err := json.Unmarshal(rec.Body.Bytes(), &samplePartial); err != nil {
		t.Fatalf("unmarshal partial: %v", err)
	}
	if !samplePartial.Supported || len(samplePartial.Warnings) == 0 || !strings.Contains(samplePartial.Warnings[0], "timed out") {
		t.Errorf("expected timeout warning on partial sample, got %+v", samplePartial.Warnings)
	}
	assertMetricNear(t, metricMap(samplePartial.Gauges), "connections.active", 5, "")

	// 5. Activity: CLIENT LIST 只读
	srv.resetCommands()
	rec = postJSON(t, mux, "/monitor/activity", MonitorActivityRequest{ConnectionID: connID})
	var act MonitorActivity
	if err := json.Unmarshal(rec.Body.Bytes(), &act); err != nil {
		t.Fatalf("unmarshal activity: %v", err)
	}
	if !act.Supported || len(act.Rows) != 1 || act.Rows[0][0] != "77" || act.Rows[0][2] != "app-1" {
		t.Fatalf("unexpected activity: %+v", act)
	}
	for _, cmd := range srv.recordedCommands() {
		if !IsReadOnlyRedisCommand(cmd) {
			t.Errorf("GetMonitorActivity sent non-read-only command: %v", cmd)
		}
	}

	// 6. SlowLog: 正常 + limit 夹紧 + 仅只读命令
	srv.resetCommands()
	rec = postJSON(t, mux, "/redis/slowlog", RedisSlowLogRequest{ConnectionID: connID, Limit: 999})
	var slowRes RedisSlowLogResult
	if err := json.Unmarshal(rec.Body.Bytes(), &slowRes); err != nil {
		t.Fatalf("unmarshal slowlog: %v", err)
	}
	if slowRes.Disabled || slowRes.Limit != 128 || len(slowRes.Entries) != 1 || slowRes.Entries[0].DurationMs != 15.5 {
		t.Fatalf("unexpected slowlog result: %+v", slowRes)
	}
	srv.mu.Lock()
	gotLimit := srv.lastSlowLogLimit
	srv.mu.Unlock()
	if gotLimit != 200 {
		t.Errorf("SLOWLOG GET limit = %d, want clamped 200", gotLimit)
	}
	for _, cmd := range srv.recordedCommands() {
		if !IsReadOnlyRedisCommand(cmd) {
			t.Errorf("GetRedisSlowLog sent non-read-only command: %v", cmd)
		}
	}

	// SlowLog: CONFIG GET 被禁用时仍返回条目
	srv.mu.Lock()
	srv.configErr = "ERR unknown command 'CONFIG'"
	srv.mu.Unlock()
	rec = postJSON(t, mux, "/redis/slowlog", RedisSlowLogRequest{ConnectionID: connID, Limit: 0})
	var slowNoCfg RedisSlowLogResult
	if err := json.Unmarshal(rec.Body.Bytes(), &slowNoCfg); err != nil {
		t.Fatalf("unmarshal slowNoCfg: %v", err)
	}
	if len(slowNoCfg.Entries) != 1 || slowNoCfg.Disabled || slowNoCfg.Limit != 0 {
		t.Errorf("unexpected slowNoCfg: %+v", slowNoCfg)
	}
	srv.mu.Lock()
	if srv.lastSlowLogLimit != 128 {
		t.Errorf("limit=0 should send default 128, got %d", srv.lastSlowLogLimit)
	}
	// Disabled via slowlog-log-slower-than < 0
	srv.configErr = ""
	srv.configVals["slowlog-log-slower-than"] = "-1"
	srv.mu.Unlock()
	rec = postJSON(t, mux, "/redis/slowlog", RedisSlowLogRequest{ConnectionID: connID, Limit: 10})
	var slowDisabled RedisSlowLogResult
	if err := json.Unmarshal(rec.Body.Bytes(), &slowDisabled); err != nil {
		t.Fatalf("unmarshal slowDisabled: %v", err)
	}
	if !slowDisabled.Disabled {
		t.Errorf("expected Disabled=true when slowlog-log-slower-than=-1")
	}

	// 7. CancelMonitorOperation: CLIENT KILL ID 77
	srv.resetCommands()
	rec = postJSON(t, mux, "/monitor/cancel-operation", CancelMonitorOperationRequest{ConnectionID: connID, OperationID: "77"})
	var cancelResp models.GenericResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &cancelResp); err != nil || cancelResp.Error != "" {
		t.Fatalf("cancel redis op failed: err=%v resp=%+v", err, cancelResp)
	}
	cmds := srv.recordedCommands()
	if len(cmds) != 1 || strings.Join(cmds[0], " ") != "CLIENT KILL ID 77" {
		t.Errorf("expected CLIENT KILL ID 77, got %v", cmds)
	}

	// 非法 ID 被拒且不发给服务器
	srv.resetCommands()
	rec = postJSON(t, mux, "/monitor/cancel-operation", CancelMonitorOperationRequest{ConnectionID: connID, OperationID: "77 FLUSHALL"})
	_ = json.Unmarshal(rec.Body.Bytes(), &cancelResp)
	if !strings.Contains(cancelResp.Error, "invalid Redis client id") {
		t.Errorf("expected invalid id error, got %+v", cancelResp)
	}
	if len(srv.recordedCommands()) != 0 {
		t.Errorf("invalid id must not send command to server, got %v", srv.recordedCommands())
	}

	// 未找到客户端（返回 0）报错
	srv.mu.Lock()
	srv.killResult = 0
	srv.mu.Unlock()
	rec = postJSON(t, mux, "/monitor/cancel-operation", CancelMonitorOperationRequest{ConnectionID: connID, OperationID: "999"})
	cancelResp = models.GenericResponse{}
	_ = json.Unmarshal(rec.Body.Bytes(), &cancelResp)
	if !strings.Contains(cancelResp.Error, "not found") {
		t.Errorf("expected not found error when CLIENT KILL returns 0, got %+v", cancelResp)
	}
}

// ─── 5. Fake MongoDB 源测试 ───

type fakeMongoMonitorSource struct {
	fn   func(ctx context.Context, cmdName string, cmd bson.D) (bson.M, error)
	seen []bson.D
}

func (f *fakeMongoMonitorSource) RunAdminCommand(ctx context.Context, cmd bson.D) (bson.M, error) {
	f.seen = append(f.seen, cmd)
	name := ""
	if len(cmd) > 0 {
		name = cmd[0].Key
	}
	return f.fn(ctx, name, cmd)
}

func TestSampleMongoMonitor_FlowAndTimeout(t *testing.T) {
	t.Run("standalone skips replSetGetStatus", func(t *testing.T) {
		src := &fakeMongoMonitorSource{
			fn: func(ctx context.Context, name string, _ bson.D) (bson.M, error) {
				if name == "serverStatus" {
					return bson.M{"version": "7.0.5", "uptime": int64(100), "connections": bson.M{"current": int32(3), "available": int32(97)}}, nil
				}
				return nil, fmt.Errorf("unexpected command %s", name)
			},
		}
		s := sampleMongoMonitor(context.Background(), "mongodb", src)
		if !s.Supported || len(s.Warnings) != 0 {
			t.Fatalf("unexpected sample: supported=%v warnings=%v", s.Supported, s.Warnings)
		}
		if len(src.seen) != 1 {
			t.Fatalf("standalone should only call serverStatus, got %d commands", len(src.seen))
		}
		assertMetricNear(t, metricMap(s.Gauges), "connections.max", 100, "")
	})

	t.Run("serverStatus permission error falls back to buildInfo", func(t *testing.T) {
		src := &fakeMongoMonitorSource{
			fn: func(ctx context.Context, name string, _ bson.D) (bson.M, error) {
				switch name {
				case "serverStatus":
					return nil, errors.New("not authorized on admin to execute command { serverStatus: 1 }")
				case "buildInfo":
					return bson.M{"version": "7.0.1"}, nil
				}
				return nil, fmt.Errorf("unexpected %s", name)
			},
		}
		s := sampleMongoMonitor(context.Background(), "mongodb", src)
		if !s.Supported || len(s.Warnings) != 1 || !strings.Contains(s.Warnings[0], "serverStatus unavailable") {
			t.Fatalf("expected serverStatus warning, got %+v", s.Warnings)
		}
		if infoMap(s.Info)["version"] != "7.0.1" {
			t.Errorf("expected version 7.0.1 from buildInfo fallback, got %+v", s.Info)
		}
	})

	t.Run("timeout on replSetGetStatus returns partial serverStatus metrics", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()
		src := &fakeMongoMonitorSource{
			fn: func(ctx context.Context, name string, _ bson.D) (bson.M, error) {
				if name == "serverStatus" {
					return bson.M{
						"version":     "7.0.5",
						"connections": bson.M{"current": int32(10), "available": int32(90)},
						"repl":        bson.M{"setName": "rs0", "isWritablePrimary": true},
					}, nil
				}
				<-ctx.Done()
				return nil, ctx.Err()
			},
		}
		s := sampleMongoMonitor(ctx, "mongodb", src)
		if !s.Supported {
			t.Fatalf("expected Supported=true")
		}
		assertMetricNear(t, metricMap(s.Gauges), "connections.active", 10, "")
		if len(s.Warnings) != 1 || !strings.Contains(s.Warnings[0], "timed out") {
			t.Errorf("expected timeout warning, got %+v", s.Warnings)
		}
	})

	t.Run("killOp preserves numeric and shard string opid", func(t *testing.T) {
		var capturedOp any
		src := &fakeMongoMonitorSource{
			fn: func(_ context.Context, name string, cmd bson.D) (bson.M, error) {
				if name != "killOp" {
					return nil, fmt.Errorf("unexpected %s", name)
				}
				for _, e := range cmd {
					if e.Key == "op" {
						capturedOp = e.Value
					}
				}
				return bson.M{"ok": float64(1)}, nil
			},
		}
		if err := mongoCancelOperation(context.Background(), src, "8842"); err != nil {
			t.Fatalf("killOp numeric: %v", err)
		}
		if capturedOp != int64(8842) {
			t.Errorf("numeric opid sent as %T(%v), want int64(8842)", capturedOp, capturedOp)
		}
		if err := mongoCancelOperation(context.Background(), src, "shardA:8842"); err != nil {
			t.Fatalf("killOp shard string: %v", err)
		}
		if capturedOp != "shardA:8842" {
			t.Errorf("shard opid sent as %T(%v), want string", capturedOp, capturedOp)
		}
	})

	t.Run("killOp ok=0 returns error", func(t *testing.T) {
		src := &fakeMongoMonitorSource{
			fn: func(_ context.Context, _ string, _ bson.D) (bson.M, error) {
				return bson.M{"ok": float64(0), "errmsg": "no such op"}, nil
			},
		}
		if err := mongoCancelOperation(context.Background(), src, "1"); err == nil || !strings.Contains(err.Error(), "no such op") {
			t.Errorf("expected ok=0 error, got %v", err)
		}
	})
}

// ─── 6. 轻量假 database/sql/driver：测试 ClickHouse / PostgreSQL / MySQL 采样、活动与取消 ───

type fakeSQLResult struct {
	cols []string
	rows [][]driver.Value
	err  error
}

type fakeSQLHandler func(ctx context.Context, query string, args []driver.NamedValue) fakeSQLResult

type fakeSQLConnector struct {
	handler fakeSQLHandler
}

func (c fakeSQLConnector) Connect(_ context.Context) (driver.Conn, error) {
	return &fakeSQLConn{handler: c.handler}, nil
}

func (c fakeSQLConnector) Driver() driver.Driver { return fakeSQLDriver{} }

type fakeSQLDriver struct{}

func (fakeSQLDriver) Open(string) (driver.Conn, error) { return nil, errors.New("use OpenDB") }

type fakeSQLConn struct {
	handler fakeSQLHandler
}

func (c *fakeSQLConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("not implemented") }
func (c *fakeSQLConn) Close() error                        { return nil }
func (c *fakeSQLConn) Begin() (driver.Tx, error)           { return nil, errors.New("not implemented") }

func (c *fakeSQLConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	res := c.handler(ctx, query, args)
	if res.err != nil {
		return nil, res.err
	}
	return &fakeSQLRows{cols: res.cols, rows: res.rows}, nil
}

func (c *fakeSQLConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	res := c.handler(ctx, query, args)
	if res.err != nil {
		return nil, res.err
	}
	return driver.RowsAffected(1), nil
}

type fakeSQLRows struct {
	cols []string
	rows [][]driver.Value
	idx  int
}

func (r *fakeSQLRows) Columns() []string { return r.cols }
func (r *fakeSQLRows) Close() error      { return nil }
func (r *fakeSQLRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.rows) {
		return io.EOF
	}
	copy(dest, r.rows[r.idx])
	r.idx++
	return nil
}

func openFakeSQLDB(t *testing.T, handler fakeSQLHandler) *sql.DB {
	t.Helper()
	sqlDB := sql.OpenDB(fakeSQLConnector{handler: handler})
	t.Cleanup(func() { _ = sqlDB.Close() })
	return sqlDB
}

func TestClickHouseMonitor_FakeSQL(t *testing.T) {
	t.Run("partial degradation and timeout return partial metrics", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()

		exec := openFakeSQLDB(t, func(ctx context.Context, query string, _ []driver.NamedValue) fakeSQLResult {
			switch {
			case strings.Contains(query, "uptime()"):
				return fakeSQLResult{cols: []string{"v", "u"}, rows: [][]driver.Value{{"24.3.1", "3600"}}}
			case strings.Contains(query, "system.metrics"):
				return fakeSQLResult{cols: []string{"m", "v"}, rows: [][]driver.Value{
					{"TCPConnection", "2"},
					{"HTTPConnection", "3"},
					{"Query", "1"},
					{"MemoryTracking", "1048576"},
				}}
			case strings.Contains(query, "system.events"):
				return fakeSQLResult{err: errors.New("table system.events does not exist")}
			case strings.Contains(query, "system.asynchronous_metrics"):
				<-ctx.Done()
				return fakeSQLResult{err: ctx.Err()}
			default:
				return fakeSQLResult{err: fmt.Errorf("unexpected query: %s", query)}
			}
		})

		s := sampleClickHouseMonitor(ctx, "clickhouse", exec)
		if !s.Supported || s.DbType != "clickhouse" {
			t.Fatalf("unexpected header: %+v", s)
		}
		g := metricMap(s.Gauges)
		assertMetricNear(t, g, "connections.active", 5, "")
		assertMetricNear(t, g, "memory.used_bytes", 1048576, "bytes")
		if len(s.Warnings) != 2 || !strings.Contains(s.Warnings[0], "system.events") || !strings.Contains(s.Warnings[1], "timed out") {
			t.Errorf("expected events warning + timeout warning, got %+v", s.Warnings)
		}
	})

	t.Run("activity and KILL QUERY escaping", func(t *testing.T) {
		var killedStmt string
		exec := openFakeSQLDB(t, func(_ context.Context, query string, _ []driver.NamedValue) fakeSQLResult {
			if strings.Contains(query, "system.processes") {
				return fakeSQLResult{
					cols: []string{"query_id", "user", "elapsed", "read_rows", "memory_usage", "query"},
					rows: [][]driver.Value{
						{"self-id", "default", "0.001", "1", "100", "SELECT /* " + clickhouseActivityMarker + " */ query_id FROM system.processes"},
						{"qid-1", "alice", "3.4567", "9000", "2048", "SELECT * FROM logs"},
						{"qid-2", "bob", "1.2", "100", "512", "SELECT 1"},
					},
				}
			}
			if strings.HasPrefix(query, "KILL QUERY") {
				killedStmt = query
				return fakeSQLResult{}
			}
			return fakeSQLResult{err: fmt.Errorf("unexpected query: %s", query)}
		})

		act := clickHouseMonitorActivity(context.Background(), exec, 1)
		if !act.Supported || !act.Truncated || len(act.Rows) != 1 || act.Rows[0][0] != "qid-1" {
			t.Fatalf("unexpected CH activity: %+v", act)
		}

		if err := clickHouseCancelOperation(context.Background(), exec, `q'id\1`); err != nil {
			t.Fatalf("clickHouseCancelOperation: %v", err)
		}
		if killedStmt != `KILL QUERY WHERE query_id = 'q\'id\\1'` {
			t.Errorf("killedStmt = %q", killedStmt)
		}
	})
}

func TestPostgresMonitor_FakeSQL(t *testing.T) {
	t.Run("scoped to database with replication warning", func(t *testing.T) {
		var statDBArg, sizeArg string
		exec := openFakeSQLDB(t, func(_ context.Context, query string, args []driver.NamedValue) fakeSQLResult {
			switch {
			case strings.Contains(query, "pg_postmaster_start_time"):
				return fakeSQLResult{cols: []string{"v", "u", "r"}, rows: [][]driver.Value{{"PostgreSQL 16.2", float64(7200), false}}}
			case strings.Contains(query, "pg_stat_activity"):
				return fakeSQLResult{cols: []string{"t", "a", "i", "itx"}, rows: [][]driver.Value{{int64(12), int64(3), int64(8), int64(1)}}}
			case strings.Contains(query, "pg_settings"):
				return fakeSQLResult{cols: []string{"n", "s", "u"}, rows: [][]driver.Value{
					{"max_connections", "200", ""},
					{"shared_buffers", "32768", "8kB"},
					{"work_mem", "8192", "kB"},
				}}
			case strings.Contains(query, "pg_stat_database"):
				if len(args) > 0 {
					statDBArg = fmt.Sprint(args[0].Value)
				}
				return fakeSQLResult{cols: []string{"nb", "xc", "xr", "br", "bh", "tr", "tf", "ti", "tu", "td", "tfi", "tb", "dl"},
					rows: [][]driver.Value{{int64(12), int64(1000), int64(5), int64(100), int64(900), int64(5000), int64(4000), int64(50), int64(30), int64(10), int64(2), int64(4096), int64(0)}}}
			case strings.Contains(query, "pg_locks"):
				return fakeSQLResult{cols: []string{"w"}, rows: [][]driver.Value{{int64(4)}}}
			case strings.Contains(query, "pg_stat_replication"):
				return fakeSQLResult{err: errors.New("permission denied for view pg_stat_replication")}
			case strings.Contains(query, "pg_database_size"):
				if len(args) > 0 {
					sizeArg = fmt.Sprint(args[0].Value)
				}
				return fakeSQLResult{cols: []string{"sz"}, rows: [][]driver.Value{{int64(52428800)}}}
			default:
				return fakeSQLResult{err: fmt.Errorf("unexpected query: %s", query)}
			}
		})

		s := samplePostgresMonitor(context.Background(), "postgresql", exec, "orders_db")
		if statDBArg != "orders_db" || sizeArg != "orders_db" {
			t.Errorf("expected database arg orders_db, got statDB=%q size=%q", statDBArg, sizeArg)
		}
		g := metricMap(s.Gauges)
		assertMetricNear(t, g, "connections.active", 12, "")
		assertMetricNear(t, g, "connections.max", 200, "")
		assertMetricNear(t, g, "cache.total_bytes", 32768*8*1024, "bytes")
		assertMetricNear(t, g, "cache.hit_ratio", 0.9, "ratio")
		assertMetricNear(t, g, "pg.locks_waiting", 4, "")
		assertMetricNear(t, g, "pg.database_size_bytes", 52428800, "bytes")
		if len(s.Warnings) != 1 || !strings.Contains(s.Warnings[0], "pg_stat_replication") {
			t.Errorf("expected single pg_stat_replication warning, got %+v", s.Warnings)
		}
	})

	t.Run("timeout mid-sampling stops remaining queries and returns partial metrics", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()
		queriesRun := 0
		exec := openFakeSQLDB(t, func(ctx context.Context, query string, _ []driver.NamedValue) fakeSQLResult {
			queriesRun++
			if strings.Contains(query, "pg_postmaster_start_time") {
				return fakeSQLResult{cols: []string{"v", "u", "r"}, rows: [][]driver.Value{{"PostgreSQL 16", float64(500), false}}}
			}
			<-ctx.Done()
			return fakeSQLResult{err: ctx.Err()}
		})

		s := samplePostgresMonitor(ctx, "postgresql", exec, "")
		if queriesRun != 2 {
			t.Errorf("expected sampling to stop after timeout on step 2, ran %d queries", queriesRun)
		}
		if infoMap(s.Info)["version"] != "PostgreSQL 16" {
			t.Errorf("partial result should keep version from step 1, got %+v", s.Info)
		}
		if len(s.Warnings) != 1 || !strings.Contains(s.Warnings[0], "timed out") {
			t.Errorf("expected single timeout warning, got %+v", s.Warnings)
		}
	})
}

func TestMySQLMonitor_FakeSQL(t *testing.T) {
	exec := openFakeSQLDB(t, func(_ context.Context, query string, _ []driver.NamedValue) fakeSQLResult {
		if query == "SHOW GLOBAL STATUS" {
			return fakeSQLResult{cols: []string{"k", "v"}, rows: [][]driver.Value{
				{"Threads_connected", "8"},
				{"Threads_running", "2"},
				{"Uptime", "300"},
				{"Questions", "900"},
			}}
		}
		return fakeSQLResult{err: errors.New("access denied")}
	})

	s := sampleMySQLMonitor(context.Background(), "mariadb", exec)
	if !s.Supported || s.DbType != "mariadb" {
		t.Fatalf("unexpected header: %+v", s)
	}
	assertMetricNear(t, metricMap(s.Gauges), "connections.active", 8, "")
	assertMetricNear(t, metricMap(s.Counters), "queries", 900, "")
	if len(s.Warnings) != 1 || !strings.Contains(s.Warnings[0], "SHOW GLOBAL VARIABLES") {
		t.Errorf("expected variables warning, got %+v", s.Warnings)
	}
}

// ─── 7. HTTP 路由与参数校验 / 非 nil 切片序列化测试 ───

func TestMonitorRoutesValidationAndUnsupportedTypes(t *testing.T) {
	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	if err := mgr.Connect("sqlite-1", db.ConnectArgs{DbType: "sqlite", Database: ":memory:"}); err != nil {
		t.Fatalf("Connect sqlite: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Disconnect("sqlite-1") })

	// 1. Invalid JSON & missing params on all 4 routes
	for _, path := range []string{"/monitor/sample", "/monitor/activity", "/monitor/cancel-operation", "/redis/slowlog"} {
		req := httptest.NewRequest("POST", path, bytes.NewBufferString("{bad json"))
		rr := httptest.NewRecorder()
		mux.ServeHTTP(rr, req)
		var resp models.GenericResponse
		_ = json.Unmarshal(rr.Body.Bytes(), &resp)
		if !strings.Contains(resp.Error, "invalid request body") {
			t.Errorf("%s bad json: got %q", path, rr.Body.String())
		}

		rec := postJSON(t, mux, path, map[string]any{})
		resp = models.GenericResponse{}
		_ = json.Unmarshal(rec.Body.Bytes(), &resp)
		if !strings.Contains(resp.Error, "connection_id is required") {
			t.Errorf("%s empty conn_id: got %q", path, rec.Body.String())
		}

		rec = postJSON(t, mux, path, map[string]any{"connection_id": "missing", "operation_id": "1"})
		resp = models.GenericResponse{}
		_ = json.Unmarshal(rec.Body.Bytes(), &resp)
		if resp.Error == "" {
			t.Errorf("%s missing conn: expected error, got %q", path, rec.Body.String())
		}
	}

	// Missing operation_id on /monitor/cancel-operation
	rec := postJSON(t, mux, "/monitor/cancel-operation", CancelMonitorOperationRequest{ConnectionID: "sqlite-1", OperationID: "   "})
	var resp models.GenericResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if !strings.Contains(resp.Error, "operation_id is required") {
		t.Errorf("empty operation_id: got %q", rec.Body.String())
	}

	// 2. SQLite -> Supported=false，且所有切片在 JSON 中是 [] 而非 null
	rec = postJSON(t, mux, "/monitor/sample", MonitorSampleRequest{ConnectionID: "sqlite-1"})
	rawJSON := rec.Body.String()
	if strings.Contains(rawJSON, ":null") {
		t.Errorf("/monitor/sample JSON must not contain null slices: %s", rawJSON)
	}
	var sample MonitorSample
	if err := json.Unmarshal(rec.Body.Bytes(), &sample); err != nil {
		t.Fatalf("unmarshal sqlite sample: %v", err)
	}
	if sample.Supported || sample.DbType != "sqlite" || sample.UnsupportedReason == "" || sample.SampledAtMs <= 0 {
		t.Errorf("unexpected sqlite sample: %+v", sample)
	}

	rec = postJSON(t, mux, "/monitor/activity", MonitorActivityRequest{ConnectionID: "sqlite-1"})
	rawJSON = rec.Body.String()
	if strings.Contains(rawJSON, ":null") {
		t.Errorf("/monitor/activity JSON must not contain null slices: %s", rawJSON)
	}
	var act MonitorActivity
	if err := json.Unmarshal(rec.Body.Bytes(), &act); err != nil {
		t.Fatalf("unmarshal sqlite activity: %v", err)
	}
	if act.Supported || act.UnsupportedReason == "" {
		t.Errorf("unexpected sqlite activity: %+v", act)
	}

	// 3. Cancel & RedisSlowLog on SQLite return clear errors
	rec = postJSON(t, mux, "/monitor/cancel-operation", CancelMonitorOperationRequest{ConnectionID: "sqlite-1", OperationID: "1"})
	resp = models.GenericResponse{}
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if !strings.Contains(resp.Error, "not supported") {
		t.Errorf("sqlite cancel expected not supported error, got %q", rec.Body.String())
	}

	rec = postJSON(t, mux, "/redis/slowlog", RedisSlowLogRequest{ConnectionID: "sqlite-1", Limit: 10})
	resp = models.GenericResponse{}
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if !strings.Contains(resp.Error, "Redis/Valkey") {
		t.Errorf("sqlite slowlog expected Redis/Valkey error, got %q", rec.Body.String())
	}
}
