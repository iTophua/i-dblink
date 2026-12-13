package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"idblink/backend/api"
)

// v0.1.3 的绑定方法在真实数据库上的集成测试（默认跳过，按环境变量逐库开启）：
//
//	IDBLINK_REAL_REDIS_PORT=16379      redis（无密码）
//	IDBLINK_REAL_MONGO_PORT=17017      mongodb（无密码）
//	IDBLINK_REAL_ES_PORT=19200         elasticsearch 8（HTTP，安全模块关闭）
//	IDBLINK_REAL_CH_PORT=18124         clickhouse（default / IDBLINK_REAL_CH_PASSWORD，默认 testpass）
//	IDBLINK_REAL_PG_PORT=15432         postgres（testuser / testpassword / testdb，docker-compose.test.yml）
//	IDBLINK_REAL_MYSQL_PORT=13306      mysql（testuser / testpass / testdb，docker-compose.test.yml）
//
// 写路径（导入、取消操作）只在一次性的本地容器上跑，测试自己造数据、自己清理。

func realDBPort(t *testing.T, env string) int {
	t.Helper()
	raw := strings.TrimSpace(os.Getenv(env))
	if raw == "" {
		t.Skipf("set %s to run this real-database test", env)
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port <= 0 {
		t.Fatalf("invalid %s=%q", env, raw)
	}
	return port
}

func gaugeVal(s api.MonitorSample, key string) (float64, bool) {
	for _, m := range s.Gauges {
		if m.Key == key {
			return m.Value, true
		}
	}
	return 0, false
}

func counterVal(s api.MonitorSample, key string) (float64, bool) {
	for _, m := range s.Counters {
		if m.Key == key {
			return m.Value, true
		}
	}
	return 0, false
}

func infoVal(s api.MonitorSample, key string) (string, bool) {
	for _, r := range s.Info {
		if r.Key == key {
			return r.Value, true
		}
	}
	return "", false
}

func colIndex(cols []string, name string) int {
	for i, c := range cols {
		if c == name {
			return i
		}
	}
	return -1
}

// requireGauges 逐个断言采样里有这些指标，且（除放行 0 的以外）值大于 0
func requireGauges(t *testing.T, s api.MonitorSample, allowZero map[string]bool, keys ...string) {
	t.Helper()
	for _, key := range keys {
		v, ok := gaugeVal(s, key)
		if !ok {
			t.Errorf("missing gauge %q; sample has %v", key, s.Gauges)
			continue
		}
		if v <= 0 && !allowZero[key] {
			t.Errorf("gauge %q expected > 0, got %v", key, v)
		}
	}
}

func requireCounters(t *testing.T, s api.MonitorSample, keys ...string) {
	t.Helper()
	for _, key := range keys {
		if _, ok := counterVal(s, key); !ok {
			t.Errorf("missing counter %q; sample has %v", key, s.Counters)
		}
	}
}

func requireInfo(t *testing.T, s api.MonitorSample, key string) string {
	t.Helper()
	v, ok := infoVal(s, key)
	if !ok || v == "" {
		t.Errorf("missing info %q; sample has %v", key, s.Info)
	}
	return v
}

// ==================== Redis ====================

func TestRealDB_Redis(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_REDIS_PORT")
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	ctx := context.Background()

	// db0 是导出源，db2 是导入目标
	rdb0 := redis.NewClient(&redis.Options{Addr: addr, DB: 0})
	t.Cleanup(func() { _ = rdb0.Close() })
	rdb2 := redis.NewClient(&redis.Options{Addr: addr, DB: 2})
	t.Cleanup(func() { _ = rdb2.Close() })
	for _, db := range []*redis.Client{rdb0, rdb2} {
		if err := db.FlushDB(ctx).Err(); err != nil {
			t.Fatalf("FlushDB: %v", err)
		}
	}

	binaryVal := string([]byte{0x00, 0x01, 0xff, 0xfe, 'h', 'i'})
	bigVal := strings.Repeat("X", 64*1024)
	seed := []func() error{
		func() error { return rdb0.Set(ctx, "str:hello", "world", 600*time.Second).Err() },
		func() error { return rdb0.Set(ctx, "str:binary", binaryVal, 0).Err() },
		func() error { return rdb0.Set(ctx, "str:big", bigVal, 0).Err() },
		func() error {
			return rdb0.HSet(ctx, "hash:user:1", "name", "张三", "role", "admin", "empty", "").Err()
		},
		func() error { return rdb0.Expire(ctx, "hash:user:1", 300*time.Second).Err() },
		func() error { return rdb0.RPush(ctx, "list:queue", "first", "second", "third", "fourth").Err() },
		func() error { return rdb0.SAdd(ctx, "set:tags", "go", "redis", "wails", "db").Err() },
		func() error {
			return rdb0.ZAdd(ctx, "zset:rank",
				redis.Z{Score: -1.5, Member: "alpha"},
				redis.Z{Score: 0, Member: "beta"},
				redis.Z{Score: 42.25, Member: "gamma"},
			).Err()
		},
		func() error {
			return rdb0.XAdd(ctx, &redis.XAddArgs{
				Stream: "stream:events",
				Values: map[string]any{"event": "login", "uid": "42"},
			}).Err()
		},
	}
	for _, fn := range seed {
		if err := fn(); err != nil {
			t.Fatalf("seed redis: %v", err)
		}
	}
	srcStream, err := rdb0.XRange(ctx, "stream:events", "-", "+").Result()
	if err != nil || len(srcStream) != 1 {
		t.Fatalf("seeded stream not readable: %+v err=%v", srcStream, err)
	}

	app := newReadOnlyTestApp(t)
	rw := saveTestConnection(t, app, "real-redis-rw", false, func(in *ConnectionInput) {
		in.DbType = "redis"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	ro := saveTestConnection(t, app, "real-redis-ro", true, func(in *ConnectionInput) {
		in.DbType = "redis"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(rw): %v", err)
	}
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase(ro): %v", err)
	}
	dir := t.TempDir()
	// 8 个键、6 种类型：string ×3、hash、list、set、zset、stream
	const keyCount = 8

	// 1) JSON 格式导出全部 8 个键
	jsonPath := filepath.Join(dir, "redis-export.json")
	expRes, err := app.RedisExportKeysToFile(rw.ID, api.RedisExportOptions{
		DB:      0,
		Pattern: "*",
		Format:  "json",
	}, jsonPath)
	if err != nil {
		t.Fatalf("RedisExportKeysToFile(json): %v", err)
	}
	t.Logf("redis json export: %+v", expRes)
	if expRes.Rows != keyCount || expRes.Bytes <= 0 || expRes.Truncated {
		t.Fatalf("expected %d keys exported, got %+v", keyCount, expRes)
	}

	// 2) commands 格式导出：回放用的命令和 TTL 都要在
	cmdPath := filepath.Join(dir, "redis-export.redis")
	cmdRes, err := app.RedisExportKeysToFile(rw.ID, api.RedisExportOptions{
		DB:      0,
		Pattern: "*",
		Format:  "commands",
	}, cmdPath)
	if err != nil {
		t.Fatalf("RedisExportKeysToFile(commands): %v", err)
	}
	cmdContent, err := os.ReadFile(cmdPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("redis commands export: %+v", cmdRes)
	for _, needle := range []string{"SET", "HSET", "RPUSH", "SADD", "ZADD", "EXPIRE"} {
		if !strings.Contains(string(cmdContent), needle) {
			t.Errorf("commands export missing %q", needle)
		}
	}

	// 3) 导入到 db2：每种类型的值都要原样回来
	impRes, err := app.RedisImportFile(rw.ID, api.RedisImportOptions{Path: jsonPath, DB: 2, Mode: "overwrite", TTLMode: "file"})
	if err != nil {
		t.Fatalf("RedisImportFile(overwrite): %v", impRes)
	}
	t.Logf("redis import overwrite: %+v", impRes)
	if impRes.Failed != 0 || impRes.Inserted != keyCount || impRes.Read != keyCount {
		t.Fatalf("expected %d keys imported, got %+v", keyCount, impRes)
	}
	if got, err := rdb2.Get(ctx, "str:hello").Result(); err != nil || got != "world" {
		t.Errorf("str:hello: got %q err=%v", got, err)
	}
	if ttl, err := rdb2.TTL(ctx, "str:hello").Result(); err != nil || ttl <= 0 || ttl > 600*time.Second {
		t.Errorf("str:hello TTL not restored from file: ttl=%v err=%v", ttl, err)
	}
	if got, err := rdb2.Get(ctx, "str:binary").Result(); err != nil || got != binaryVal {
		t.Errorf("str:binary: got %x want %x err=%v", got, binaryVal, err)
	}
	if got, err := rdb2.Get(ctx, "str:big").Result(); err != nil || got != bigVal {
		t.Errorf("str:big: len=%d want %d err=%v", len(got), len(bigVal), err)
	}
	if h, err := rdb2.HGetAll(ctx, "hash:user:1").Result(); err != nil ||
		!reflect.DeepEqual(h, map[string]string{"name": "张三", "role": "admin", "empty": ""}) {
		t.Errorf("hash:user:1: got %v err=%v", h, err)
	}
	if l, err := rdb2.LRange(ctx, "list:queue", 0, -1).Result(); err != nil ||
		!reflect.DeepEqual(l, []string{"first", "second", "third", "fourth"}) {
		t.Errorf("list:queue: got %v err=%v", l, err)
	}
	if members, err := rdb2.SMembers(ctx, "set:tags").Result(); err != nil || len(members) != 4 {
		t.Errorf("set:tags: got %v err=%v", members, err)
	}
	if zs, err := rdb2.ZRangeWithScores(ctx, "zset:rank", 0, -1).Result(); err != nil || len(zs) != 3 ||
		zs[0].Score != -1.5 || zs[2].Score != 42.25 {
		t.Errorf("zset:rank: got %+v err=%v", zs, err)
	}
	dstStream, err := rdb2.XRange(ctx, "stream:events", "-", "+").Result()
	if err != nil || len(dstStream) != 1 || dstStream[0].Values["event"] != "login" || dstStream[0].Values["uid"] != "42" {
		t.Errorf("stream:events: got %+v err=%v", dstStream, err)
	} else {
		t.Logf("stream id: source=%s imported=%s", srcStream[0].ID, dstStream[0].ID)
	}

	// 4) skip 不覆盖已有键；flushDb 清掉文件里没有的键；ttlMode=none 不带 TTL
	if err := rdb2.Set(ctx, "str:hello", "modified", 0).Err(); err != nil {
		t.Fatal(err)
	}
	if err := rdb2.Set(ctx, "extra:stale", "stale", 0).Err(); err != nil {
		t.Fatal(err)
	}
	skipRes, err := app.RedisImportFile(rw.ID, api.RedisImportOptions{Path: jsonPath, DB: 2, Mode: "skip", TTLMode: "file"})
	if err != nil {
		t.Fatalf("RedisImportFile(skip): %v", err)
	}
	t.Logf("redis import skip: %+v", skipRes)
	if got, _ := rdb2.Get(ctx, "str:hello").Result(); got != "modified" {
		t.Errorf("skip mode overwrote str:hello: got %q", got)
	}
	flushRes, err := app.RedisImportFile(rw.ID, api.RedisImportOptions{
		Path: jsonPath, DB: 2, Mode: "overwrite", FlushDB: true, TTLMode: "none",
	})
	if err != nil {
		t.Fatalf("RedisImportFile(flushDb): %v", err)
	}
	t.Logf("redis import flushDb + ttlMode=none: %+v", flushRes)
	if n, _ := rdb2.Exists(ctx, "extra:stale").Result(); n != 0 {
		t.Errorf("flushDb did not remove extra:stale")
	}
	if got, _ := rdb2.Get(ctx, "str:hello").Result(); got != "world" {
		t.Errorf("overwrite did not restore str:hello: got %q", got)
	}
	if ttl, _ := rdb2.TTL(ctx, "str:hello").Result(); ttl != -1 {
		t.Errorf("ttlMode=none should leave str:hello without TTL, got %v", ttl)
	}

	// 5) BigKey：逐键 MEMORY USAGE 和按元素估算，64KB 的字符串都应排第一
	bkMem, err := app.RedisAnalyzeBigKeys(rw.ID, api.RedisBigKeyOptions{DB: 0, Pattern: "*", TopN: 10})
	if err != nil {
		t.Fatalf("RedisAnalyzeBigKeys(memory): %v", err)
	}
	t.Logf("redis bigkeys (memory): %+v byType=%+v note=%q", bkMem, bkMem.ByType, bkMem.Note)
	if bkMem.Scanned != keyCount || bkMem.Skipped != 0 || bkMem.Truncated {
		t.Errorf("expected all %d keys scanned, got %+v", keyCount, bkMem)
	}
	if len(bkMem.Keys) != keyCount || bkMem.Keys[0].Key != "str:big" || bkMem.Keys[0].Memory < 60000 {
		t.Errorf("str:big should rank first with its real memory, got %+v", bkMem.Keys)
	}
	// 六种类型都要在汇总里，stream 以前被整类跳过
	seenTypes := map[string]bool{}
	for _, st := range bkMem.ByType {
		seenTypes[st.Type] = true
	}
	for _, typ := range []string{"string", "hash", "list", "set", "zset", "stream"} {
		if !seenTypes[typ] {
			t.Errorf("BigKey summary has no %s entry: %+v", typ, bkMem.ByType)
		}
	}
	noMemory := false
	for _, k := range bkMem.Keys {
		if k.Type == "string" && k.Memory == 0 {
			noMemory = true
		}
	}
	if noMemory {
		t.Errorf("MEMORY USAGE returned 0 on a real Redis 7: %+v (note=%q)", bkMem.Keys, bkMem.Note)
	}

	estimateOnly := false
	bkEst, err := app.RedisAnalyzeBigKeys(rw.ID, api.RedisBigKeyOptions{DB: 0, Pattern: "*", TopN: 10, UseMemory: &estimateOnly})
	if err != nil {
		t.Fatalf("RedisAnalyzeBigKeys(estimate): %v", err)
	}
	t.Logf("redis bigkeys (estimate): %+v", bkEst)
	if len(bkEst.Keys) == 0 || bkEst.Keys[0].Key != "str:big" || bkEst.Keys[0].Bytes < 64*1024 {
		t.Errorf("estimated bigkeys wrong: %+v", bkEst.Keys)
	}
	for _, k := range bkEst.Keys {
		if k.Memory != 0 {
			t.Errorf("estimate mode should not report memory: %+v", k)
		}
	}
	// 只扫前 3 个就停
	bkLimited, err := app.RedisAnalyzeBigKeys(rw.ID, api.RedisBigKeyOptions{DB: 0, Pattern: "*", TopN: 10, MaxKeys: 3})
	if err != nil {
		t.Fatalf("RedisAnalyzeBigKeys(maxKeys): %v", err)
	}
	if bkLimited.Scanned != 3 || !bkLimited.Truncated {
		t.Errorf("MaxKeys should stop the scan after 3 keys, got %+v", bkLimited)
	}

	// 6) 慢日志：把阈值调成 0，之后的命令都会进 SLOWLOG GET
	if err := rdb0.ConfigSet(ctx, "slowlog-log-slower-than", "0").Err(); err != nil {
		t.Fatalf("ConfigSet slowlog: %v", err)
	}
	t.Cleanup(func() { _ = rdb0.ConfigSet(ctx, "slowlog-log-slower-than", "10000").Err() })
	_ = rdb0.Get(ctx, "str:hello").Err()
	slowRes, err := app.GetRedisSlowLog(rw.ID, 20)
	if err != nil {
		t.Fatalf("GetRedisSlowLog: %v", err)
	}
	t.Logf("redis slowlog: %+v", slowRes)
	if len(slowRes.Entries) == 0 || slowRes.Disabled || slowRes.Limit <= 0 {
		t.Fatalf("expected slowlog entries, got %+v", slowRes)
	}
	// Redis 在慢日志里记的命令名是小写的
	if e := slowRes.Entries[0]; !strings.EqualFold(e.Command, "get str:hello") || e.ID == 0 || e.DurationMs < 0 {
		t.Errorf("newest slowlog entry should be the GET just run, got %+v", e)
	}

	// 7) 实时监控采样
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(redis): %v", err)
	}
	t.Logf("redis monitor sample: gauges=%+v counters=%+v info=%+v warnings=%v",
		sample.Gauges, sample.Counters, sample.Info, sample.Warnings)
	if !sample.Supported || len(sample.Warnings) != 0 {
		t.Fatalf("expected a clean sample, got supported=%v warnings=%v", sample.Supported, sample.Warnings)
	}
	requireGauges(t, sample, nil,
		"connections.active", "memory.used_bytes", "memory.max_bytes", "memory.ratio", "uptime.seconds")
	// keys.* 是整个实例的（INFO keyspace 汇总所有库）：db0 的 8 个 + 刚导进 db2 的 8 个
	requireGauges(t, sample, map[string]bool{"keys.expiring": true}, "keys.total", "keys.expiring")
	if v, _ := gaugeVal(sample, "keys.total"); v != keyCount*2 {
		t.Errorf("keys.total: got %v want %d", v, keyCount*2)
	}
	if v, _ := gaugeVal(sample, "keys.expiring"); v != 2 {
		t.Errorf("keys.expiring: got %v want 2 (str:hello, hash:user:1 in db0; db2 was imported with ttlMode later)", v)
	}
	if v, _ := gaugeVal(sample, "memory.max_bytes"); v != 128*1024*1024 {
		t.Errorf("memory.max_bytes: got %v want maxmemory=128mb", v)
	}
	requireCounters(t, sample, "total_commands", "total_connections", "net.input_bytes", "net.output_bytes")
	if !strings.HasPrefix(requireInfo(t, sample, "version"), "7.") {
		t.Errorf("unexpected redis version")
	}
	// 角色要归一成前端认得的 primary / replica（INFO 里写的是 master）
	if role := requireInfo(t, sample, "role"); role != "primary" {
		t.Errorf("redis role should be normalized to \"primary\", got %q", role)
	}
	if pol := requireInfo(t, sample, "maxmemory_policy"); pol != "allkeys-lru" {
		t.Errorf("maxmemory_policy: got %q want allkeys-lru", pol)
	}

	// 8) 活动会话 + CLIENT KILL：真的踢掉另一条客户端连接
	victim := redis.NewClient(&redis.Options{Addr: addr, DB: 0, MaxRetries: 0})
	t.Cleanup(func() { _ = victim.Close() })
	victimConn := victim.Conn()
	t.Cleanup(func() { _ = victimConn.Close() })
	if err := victimConn.ClientSetName(ctx, "idblink-victim-client").Err(); err != nil {
		t.Fatalf("victim ClientSetName: %v", err)
	}

	act, err := app.GetMonitorActivity(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorActivity(redis): %v", err)
	}
	wantCols := []string{"id", "addr", "name", "cmd", "age", "idle", "db"}
	if !act.Supported || !reflect.DeepEqual(act.Columns, wantCols) || len(act.Warnings) != 0 {
		t.Fatalf("unexpected redis activity: supported=%v cols=%v warnings=%v", act.Supported, act.Columns, act.Warnings)
	}
	victimID := ""
	for _, row := range act.Rows {
		if row[colIndex(wantCols, "name")] == "idblink-victim-client" {
			victimID = row[colIndex(wantCols, "id")]
			t.Logf("victim client row: %v", row)
		}
	}
	if victimID == "" {
		t.Fatalf("victim client not found in CLIENT LIST, rows=%v", act.Rows)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, victimID); err != nil {
		t.Fatalf("CancelMonitorOperation(redis, id=%s): %v", victimID, err)
	}
	// 先从服务端确认它没了（不去碰被踢的那条连接，驱动可能自动重连）
	list, err := rdb0.ClientList(ctx).Result()
	if err != nil {
		t.Fatalf("CLIENT LIST after kill: %v", err)
	}
	if strings.Contains(list, "name=idblink-victim-client") {
		t.Errorf("client %s is still connected after CLIENT KILL", victimID)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, victimID); err == nil {
		t.Errorf("killing the same client id twice should report that it is gone")
	}
	for _, bad := range []string{"", "abc", "1 OR 1"} {
		if err := app.CancelMonitorOperation(rw.ID, nil, bad); err == nil {
			t.Errorf("invalid client id %q should be rejected", bad)
		}
	}

	// 9) 已取消 ctx：导出应立刻报错且不留下半成品文件
	cancelCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	canceledPath := filepath.Join(dir, "redis-canceled.json")
	if _, err := app.RedisExportKeysToFileCtx(cancelCtx, rw.ID, api.RedisExportOptions{DB: 0, Pattern: "*"}, canceledPath); err == nil {
		t.Errorf("RedisExportKeysToFileCtx with canceled context should fail")
	}
	if _, statErr := os.Stat(canceledPath); !os.IsNotExist(statErr) {
		t.Errorf("canceled redis export should not leave target file behind: statErr=%v", statErr)
	}

	// 10) 只读连接：导出 / 分析 / 慢日志 / 监控可用，导入 / 取消 / 写命令被拦
	roPath := filepath.Join(dir, "redis-ro-export.json")
	roRes, err := app.RedisExportKeysToFile(ro.ID, api.RedisExportOptions{DB: 0, Pattern: "str:*", Format: "json"}, roPath)
	mustPass(t, err, "RedisExportKeysToFile on read-only")
	if roRes.Rows != 3 {
		t.Errorf("read-only export with pattern str:*: got %+v, want 3 keys", roRes)
	}
	_, err = app.RedisAnalyzeBigKeys(ro.ID, api.RedisBigKeyOptions{DB: 0, TopN: 5})
	mustPass(t, err, "RedisAnalyzeBigKeys on read-only")
	_, err = app.GetRedisSlowLog(ro.ID, 5)
	mustPass(t, err, "GetRedisSlowLog on read-only")
	_, err = app.GetMonitorSample(ro.ID, nil)
	mustPass(t, err, "GetMonitorSample on read-only")
	_, err = app.GetMonitorActivity(ro.ID, nil)
	mustPass(t, err, "GetMonitorActivity on read-only")

	_, err = app.RedisImportFile(ro.ID, api.RedisImportOptions{Path: jsonPath, DB: 2})
	mustBlock(t, err, "RedisImportFile on read-only")
	mustBlock(t, app.CancelMonitorOperation(ro.ID, nil, victimID), "CancelMonitorOperation on read-only")
	_, err = app.RedisExecuteCommand(ro.ID, 0, "SET ro:deny 1")
	mustBlock(t, err, "RedisExecuteCommand SET on read-only")
	if n, _ := rdb0.Exists(ctx, "ro:deny").Result(); n != 0 {
		t.Errorf("read-only connection wrote ro:deny")
	}
}

// ==================== MongoDB ====================

func TestRealDB_Mongo(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_MONGO_PORT")
	uri := fmt.Sprintf("mongodb://127.0.0.1:%d", port)
	ctx := context.Background()

	client, err := mongo.Connect(options.Client().ApplyURI(uri))
	if err != nil {
		t.Fatalf("mongo.Connect: %v", err)
	}
	t.Cleanup(func() { _ = client.Disconnect(context.Background()) })

	const dbName = "idblink_real_test"
	mdb := client.Database(dbName)
	if err := mdb.Drop(ctx); err != nil {
		t.Fatalf("drop %s: %v", dbName, err)
	}
	t.Cleanup(func() { _ = mdb.Drop(context.Background()) })

	// 多种 BSON 类型的真实文档：ObjectId、中文、换行、引号逗号、嵌套、数组、日期
	oid1, oid2, oid3 := bson.NewObjectID(), bson.NewObjectID(), bson.NewObjectID()
	createdAt := time.Date(2026, 12, 13, 10, 20, 30, 0, time.UTC)
	docs := []any{
		bson.D{
			{Key: "_id", Value: oid1},
			{Key: "code", Value: "A01"},
			{Key: "name", Value: "第一条\n带换行"},
			{Key: "price", Value: 19.99},
			{Key: "qty", Value: int64(100)},
			{Key: "active", Value: true},
			{Key: "createdAt", Value: createdAt},
			{Key: "meta", Value: bson.D{{Key: "tier", Value: "gold"}, {Key: "score", Value: int32(95)}}},
			{Key: "tags", Value: bson.A{"alpha", "beta"}},
		},
		bson.D{
			{Key: "_id", Value: oid2},
			{Key: "code", Value: "A02"},
			{Key: "name", Value: `引号"与,逗号`},
			{Key: "price", Value: 5.5},
			{Key: "qty", Value: int64(20)},
			{Key: "active", Value: false},
			{Key: "createdAt", Value: createdAt.Add(time.Hour)},
			{Key: "meta", Value: bson.D{{Key: "tier", Value: "silver"}}},
		},
		bson.D{
			{Key: "_id", Value: oid3},
			{Key: "code", Value: "A03"},
			{Key: "name", Value: "第三条"},
			{Key: "price", Value: 88.0},
			{Key: "qty", Value: int64(5)},
			{Key: "active", Value: true},
			{Key: "createdAt", Value: createdAt.Add(2 * time.Hour)},
		},
	}
	if _, err := mdb.Collection("items").InsertMany(ctx, docs); err != nil {
		t.Fatalf("InsertMany: %v", err)
	}

	app := newReadOnlyTestApp(t)
	rw := saveTestConnection(t, app, "real-mongo-rw", false, func(in *ConnectionInput) {
		in.DbType = "mongodb"
		in.Host = "127.0.0.1"
		in.Port = port
		in.Database = strPtr(dbName)
	})
	ro := saveTestConnection(t, app, "real-mongo-ro", true, func(in *ConnectionInput) {
		in.DbType = "mongodb"
		in.Host = "127.0.0.1"
		in.Port = port
		in.Database = strPtr(dbName)
	})
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(rw): %v", err)
	}
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase(ro): %v", err)
	}
	dir := t.TempDir()

	// 1) jsonl / json / csv 三种导出
	jsonlPath := filepath.Join(dir, "items.jsonl")
	resJSONL, err := app.MongoExportCollectionToFile(rw.ID, dbName, "items", api.MongoExportOptions{
		Format: "jsonl",
		Sort:   `{"code": 1}`,
	}, jsonlPath)
	if err != nil {
		t.Fatalf("MongoExport(jsonl): %v", err)
	}
	if resJSONL.Rows != 3 || resJSONL.Truncated {
		t.Errorf("jsonl export: got %+v, want 3 docs", resJSONL)
	}

	jsonPath := filepath.Join(dir, "items.json")
	resJSON, err := app.MongoExportCollectionToFile(rw.ID, dbName, "items", api.MongoExportOptions{
		Format:     "json",
		Filter:     `{"active": true}`,
		Sort:       `{"code": -1}`,
		Limit:      1,
		Projection: `{"code": 1, "price": 1}`,
	}, jsonPath)
	if err != nil {
		t.Fatalf("MongoExport(json): %v", err)
	}
	if resJSON.Rows != 1 || !resJSON.Truncated {
		t.Errorf("json export with limit=1 over 2 matches: got %+v, want rows=1 truncated", resJSON)
	}
	jsonBytes, _ := os.ReadFile(jsonPath)
	if !strings.Contains(string(jsonBytes), `"A03"`) || !strings.Contains(string(jsonBytes), `"price"`) {
		t.Errorf("json export should contain the projected fields of A03: %s", jsonBytes)
	}
	if strings.Contains(string(jsonBytes), `"name"`) {
		t.Errorf("json export should not contain fields outside the projection: %s", jsonBytes)
	}
	var jsonArr []map[string]any
	if err := json.Unmarshal(jsonBytes, &jsonArr); err != nil || len(jsonArr) != 1 {
		t.Errorf("json export should be a JSON array with 1 doc: %v", err)
	}

	csvPath := filepath.Join(dir, "items.csv")
	resCSV, err := app.MongoExportCollectionToFile(rw.ID, dbName, "items", api.MongoExportOptions{
		Format: "csv",
		Sort:   `{"code": 1}`,
	}, csvPath)
	if err != nil {
		t.Fatalf("MongoExport(csv): %v", err)
	}
	if resCSV.Rows != 3 {
		t.Errorf("csv export: got %+v, want 3 docs", resCSV)
	}
	csvBytes, _ := os.ReadFile(csvPath)
	t.Logf("csv export:\n%s", csvBytes)
	if !strings.Contains(string(csvBytes), "meta.tier") || !strings.Contains(string(csvBytes), "\"第一条") {
		t.Errorf("csv export should flatten nested docs and quote values with newlines")
	}

	// 2) jsonl 导入：ObjectId / 日期 / 嵌套 / 数组要还原成真正的 BSON 类型
	//    用源集合自己查回来的文档做基准（JSONL 走 relaxed Extended JSON，小整数统一解成 int32，
	//    但时间必须仍是 bson.DateTime、_id 仍是 ObjectId）
	var srcDoc bson.D
	if err := mdb.Collection("items").FindOne(ctx, bson.M{"_id": oid1}).Decode(&srcDoc); err != nil {
		t.Fatalf("read source doc: %v", err)
	}
	impJSONL, err := app.MongoImportFile(rw.ID, dbName, "items_jsonl", api.MongoImportOptions{Path: jsonlPath, Mode: "insert"})
	if err != nil {
		t.Fatalf("MongoImport(jsonl): %v", err)
	}
	if impJSONL.Inserted != 3 || impJSONL.Failed != 0 || impJSONL.Read != 3 {
		t.Errorf("jsonl import: got %+v, want 3 inserted", impJSONL)
	}
	var got bson.D
	if err := mdb.Collection("items_jsonl").FindOne(ctx, bson.M{"_id": oid1}).Decode(&got); err != nil {
		t.Fatalf("document not found by its original ObjectID (type not preserved?): %v", err)
	}
	if diff := bsonDiff(srcDoc, got); diff != "" {
		t.Errorf("jsonl round trip changed the document:\n%s", diff)
	}

	// 3) json 数组 / csv 导入
	impJSON, err := app.MongoImportFile(rw.ID, dbName, "items_json", api.MongoImportOptions{Path: jsonPath, Mode: "insert"})
	if err != nil || impJSON.Inserted != 1 {
		t.Errorf("json import: res=%+v err=%v", impJSON, err)
	}
	impCSV, err := app.MongoImportFile(rw.ID, dbName, "items_csv", api.MongoImportOptions{Path: csvPath, Mode: "insert"})
	if err != nil || impCSV.Inserted != 3 || impCSV.Failed != 0 {
		t.Errorf("csv import: res=%+v err=%v", impCSV, err)
	}
	// CSV 单元格里的 Extended JSON（_id / createdAt）和数值（小数 float、整数 int）都能还原
	if n, err := mdb.Collection("items_csv").CountDocuments(ctx, bson.M{"price": bson.M{"$type": "number"}}); err != nil || n != 3 {
		t.Errorf("csv import should keep prices numeric, got %d numeric prices err=%v", n, err)
	}
	var csvDoc bson.M
	if err := mdb.Collection("items_csv").FindOne(ctx, bson.M{"_id": oid1}).Decode(&csvDoc); err != nil {
		t.Errorf("csv import should restore ObjectID _id: %v", err)
	} else if _, ok := csvDoc["createdAt"].(bson.DateTime); !ok {
		t.Errorf("csv import should restore bson.DateTime createdAt, got %T", csvDoc["createdAt"])
	}

	// 4) insert 模式撞上重复 _id：默认跳过并计入 failed，其余文档照常导入
	dupPath := filepath.Join(dir, "dup.jsonl")
	if err := os.WriteFile(dupPath, []byte(
		`{"_id":{"$oid":"`+oid2.Hex()+`"},"code":"DUP"}`+"\n"+`{"code":"D2"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	dupRes, err := app.MongoImportFile(rw.ID, dbName, "items_jsonl", api.MongoImportOptions{Path: dupPath, Mode: "insert"})
	if err != nil {
		t.Fatalf("MongoImport(dup): %v", err)
	}
	t.Logf("mongo import duplicate _id: %+v", dupRes)
	if dupRes.Inserted != 1 || dupRes.Failed != 1 || len(dupRes.Errors) == 0 {
		t.Errorf("duplicate _id should fail that one document and import the rest, got %+v", dupRes)
	}

	// 5) upsert 按业务键
	upsertFile := filepath.Join(dir, "upsert.jsonl")
	if err := os.WriteFile(upsertFile, []byte("{\"code\":\"U1\",\"val\":1}\n{\"code\":\"U2\",\"val\":2}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	upsert := func() (api.ImportResult, error) {
		return app.MongoImportFile(rw.ID, dbName, "items_upsert", api.MongoImportOptions{
			Path: upsertFile, Mode: "upsert", UpsertKeys: []string{"code"},
		})
	}
	up1, err := upsert()
	if err != nil || up1.Inserted != 2 || up1.Modified != 0 {
		t.Errorf("upsert round 1: res=%+v err=%v, want 2 inserted", up1, err)
	}
	if err := os.WriteFile(upsertFile, []byte("{\"code\":\"U1\",\"val\":99}\n{\"code\":\"U2\",\"val\":2}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	up2, err := upsert()
	if err != nil || up2.Inserted != 0 || up2.Modified != 1 {
		t.Errorf("upsert round 2: res=%+v err=%v, want 1 modified", up2, err)
	}
	if n, _ := mdb.Collection("items_upsert").CountDocuments(ctx, bson.M{}); n != 2 {
		t.Errorf("upsert must not create duplicates, collection has %d docs", n)
	}
	if n, _ := mdb.Collection("items_upsert").CountDocuments(ctx, bson.M{"code": "U1", "val": 99}); n != 1 {
		t.Errorf("U1 should be updated to val=99, matched %d", n)
	}

	// 6) dropFirst：先导进临时集合，全部成功才替换；有失败时目标集合原封不动
	badPath := filepath.Join(dir, "bad.jsonl")
	if err := os.WriteFile(badPath, []byte("{\"code\":\"OK1\"}\n{broken json\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	before, _ := mdb.Collection("items_jsonl").Find(ctx, bson.M{}, options.Find().SetSort(bson.D{{Key: "_id", Value: 1}}))
	var beforeDocs []bson.D
	if err := before.All(ctx, &beforeDocs); err != nil {
		t.Fatal(err)
	}
	_ = before.Close(ctx)
	badRes, err := app.MongoImportFile(rw.ID, dbName, "items_jsonl", api.MongoImportOptions{
		Path: badPath, Mode: "insert", DropFirst: true,
	})
	t.Logf("mongo dropFirst with a broken file: res=%+v err=%v", badRes, err)
	if err == nil && !badRes.Aborted {
		t.Errorf("a failed dropFirst import must surface an error or aborted=true, got %+v", badRes)
	}
	var afterDocs []bson.D
	cur, err := mdb.Collection("items_jsonl").Find(ctx, bson.M{}, options.Find().SetSort(bson.D{{Key: "_id", Value: 1}}))
	if err != nil {
		t.Fatal(err)
	}
	if err := cur.All(ctx, &afterDocs); err != nil {
		t.Fatal(err)
	}
	_ = cur.Close(ctx)
	if len(beforeDocs) == 0 || !reflect.DeepEqual(normalizeBSONDocs(beforeDocs), normalizeBSONDocs(afterDocs)) {
		t.Errorf("a failed dropFirst import changed the target collection: before=%d docs after=%d docs", len(beforeDocs), len(afterDocs))
	}
	names, err := mdb.ListCollectionNames(ctx, bson.M{"name": bson.M{"$regex": "^items_jsonl__"}})
	if err != nil || len(names) != 0 {
		t.Errorf("temporary collection left behind after a failed dropFirst import: %v err=%v", names, err)
	}

	goodPath := filepath.Join(dir, "replace.jsonl")
	if err := os.WriteFile(goodPath, []byte("{\"code\":\"R1\"}\n{\"code\":\"R2\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	okRes, err := app.MongoImportFile(rw.ID, dbName, "items_jsonl", api.MongoImportOptions{
		Path: goodPath, Mode: "insert", DropFirst: true,
	})
	if err != nil || okRes.Aborted || okRes.Inserted != 2 {
		t.Fatalf("dropFirst replace: res=%+v err=%v", okRes, err)
	}
	if n, _ := mdb.Collection("items_jsonl").CountDocuments(ctx, bson.M{}); n != 2 {
		t.Errorf("after dropFirst the collection should hold exactly the imported docs, got %d", n)
	}

	// 7) 实时监控采样
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(mongo): %v", err)
	}
	t.Logf("mongo monitor sample: gauges=%+v counters=%+v info=%+v warnings=%v",
		sample.Gauges, sample.Counters, sample.Info, sample.Warnings)
	if !sample.Supported || len(sample.Warnings) != 0 {
		t.Fatalf("expected a clean sample, got supported=%v warnings=%v", sample.Supported, sample.Warnings)
	}
	requireGauges(t, sample, nil,
		"connections.active", "memory.used_bytes", "cache.used_bytes", "cache.total_bytes", "cache.hit_ratio", "uptime.seconds")
	requireCounters(t, sample, "queries", "inserts", "updates", "deletes", "write", "total_connections")
	if !strings.HasPrefix(requireInfo(t, sample, "version"), "7.") {
		t.Errorf("unexpected mongo version")
	}
	if se := requireInfo(t, sample, "storage_engine"); se != "wiredTiger" {
		t.Errorf("storage_engine: got %q", se)
	}
	if v, _ := gaugeVal(sample, "cache.hit_ratio"); v <= 0 || v > 1 {
		t.Errorf("cache.hit_ratio must be within (0, 1], got %v", v)
	}

	// 8) currentOp + killOp：真的打断一条正在跑的慢查询
	slowDone := make(chan error, 1)
	slowStart := time.Now()
	go func() {
		cur, err := mdb.Collection("items").Find(ctx, bson.M{"$where": "sleep(8000) || true"})
		if err == nil {
			for cur.Next(ctx) {
			}
			err = cur.Err()
			_ = cur.Close(ctx)
		}
		slowDone <- err
	}()

	wantCols := []string{"opid", "active", "op", "ns", "secs_running", "client", "desc", "command"}
	opidIdx, nsIdx, cmdIdx := colIndex(wantCols, "opid"), colIndex(wantCols, "ns"), colIndex(wantCols, "command")
	targetOpID := ""
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) && targetOpID == "" {
		act, err := app.GetMonitorActivity(rw.ID, nil)
		if err != nil {
			t.Fatalf("GetMonitorActivity(mongo): %v", err)
		}
		if !act.Supported || !reflect.DeepEqual(act.Columns, wantCols) || len(act.Warnings) != 0 {
			t.Fatalf("unexpected mongo activity: supported=%v cols=%v warnings=%v", act.Supported, act.Columns, act.Warnings)
		}
		for _, row := range act.Rows {
			if row[nsIdx] == dbName+".items" && strings.Contains(row[cmdIdx], "sleep(8000)") && row[colIndex(wantCols, "active")] == "true" {
				targetOpID = row[opidIdx]
				t.Logf("slow mongo op row: %v", row)
				break
			}
		}
		if targetOpID == "" {
			time.Sleep(100 * time.Millisecond)
		}
	}
	if targetOpID == "" {
		t.Fatalf("the running $where query never showed up in currentOp")
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, targetOpID); err != nil {
		t.Fatalf("CancelMonitorOperation(mongo, opid=%s): %v", targetOpID, err)
	}
	select {
	case err := <-slowDone:
		elapsed := time.Since(slowStart)
		t.Logf("killed mongo query returned after %v: %v", elapsed, err)
		if err == nil {
			t.Errorf("the killed query finished without an error, killOp did not interrupt it")
		}
		if elapsed > 6*time.Second {
			t.Errorf("the query ran for %v, killOp did not interrupt it", elapsed)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the killed query is still running after 10s")
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, "999999999"); err != nil {
		t.Errorf("killOp on an unknown opid returns ok on a real server, got %v", err)
	}

	// 9) 已取消 ctx：导出应报错且不落目标文件
	cancelCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	canceledPath := filepath.Join(dir, "mongo-canceled.jsonl")
	if _, err := app.MongoExportCollectionToFileCtx(cancelCtx, rw.ID, dbName, "items", api.MongoExportOptions{Format: "jsonl"}, canceledPath); err == nil {
		t.Errorf("MongoExportCollectionToFileCtx with canceled context should fail")
	}
	if _, statErr := os.Stat(canceledPath); !os.IsNotExist(statErr) {
		t.Errorf("canceled mongo export should not leave target file behind: statErr=%v", statErr)
	}

	// 10) 只读连接
	roPath := filepath.Join(dir, "ro.jsonl")
	roRes, err := app.MongoExportCollectionToFile(ro.ID, dbName, "items", api.MongoExportOptions{Format: "jsonl"}, roPath)
	mustPass(t, err, "MongoExport on read-only")
	if roRes.Rows != 3 {
		t.Errorf("read-only export: got %+v, want 3 docs", roRes)
	}
	_, err = app.GetMonitorSample(ro.ID, nil)
	mustPass(t, err, "GetMonitorSample(mongo) on read-only")
	_, err = app.GetMonitorActivity(ro.ID, nil)
	mustPass(t, err, "GetMonitorActivity(mongo) on read-only")

	_, err = app.MongoImportFile(ro.ID, dbName, "items", api.MongoImportOptions{Path: jsonlPath})
	mustBlock(t, err, "MongoImport on read-only")
	mustBlock(t, app.CancelMonitorOperation(ro.ID, nil, targetOpID), "CancelMonitorOperation(mongo) on read-only")
}

// normalizeBSONDocs / bsonDiff：把解码出来的文档拍平成「路径 = 值」再比，不受 bson.D / bson.M 形态影响
func flattenBSON(prefix string, v any, out map[string]string) {
	key := func(name string) string {
		if prefix == "" {
			return name
		}
		return prefix + "." + name
	}
	switch val := v.(type) {
	case bson.D:
		for _, e := range val {
			flattenBSON(key(e.Key), e.Value, out)
		}
	case bson.M:
		for k, item := range val {
			flattenBSON(key(k), item, out)
		}
	case bson.A:
		for i, item := range val {
			flattenBSON(fmt.Sprintf("%s[%d]", prefix, i), item, out)
		}
	case []any:
		for i, item := range val {
			flattenBSON(fmt.Sprintf("%s[%d]", prefix, i), item, out)
		}
	case int32, int64:
		// relaxed Extended JSON 把 int32 范围的整数统一解成 int32，比值不比宽窄
		out[prefix] = fmt.Sprintf("int:%v", val)
	default:
		out[prefix] = fmt.Sprintf("%T:%v", v, v)
	}
}

func normalizeBSONDocs(docs []bson.D) []map[string]string {
	out := make([]map[string]string, 0, len(docs))
	for _, d := range docs {
		m := map[string]string{}
		flattenBSON("", d, m)
		out = append(out, m)
	}
	return out
}

func bsonDiff(want, got bson.D) string {
	w, g := map[string]string{}, map[string]string{}
	flattenBSON("", want, w)
	flattenBSON("", got, g)
	keys := make([]string, 0, len(w))
	for k := range w {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var diff []string
	for _, k := range keys {
		if w[k] != g[k] {
			diff = append(diff, fmt.Sprintf("  %s: want %s, got %s", k, w[k], g[k]))
		}
	}
	for k, v := range g {
		if _, ok := w[k]; !ok {
			diff = append(diff, fmt.Sprintf("  %s: unexpected %s", k, v))
		}
	}
	return strings.Join(diff, "\n")
}

// ==================== Elasticsearch ====================

func TestRealDB_Elasticsearch(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_ES_PORT")
	baseURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	httpClient := &http.Client{Timeout: 30 * time.Second}

	esReq := func(method, path, body string) (int, string) {
		t.Helper()
		var r io.Reader
		if body != "" {
			r = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, baseURL+path, r)
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case body == "":
		case strings.Contains(path, "_bulk"):
			req.Header.Set("Content-Type", "application/x-ndjson")
		default:
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("ES %s %s: %v", method, path, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	indices := []string{"idblink_src", "idblink_dst", "idblink_dst_filtered", "idblink_big", "idblink_big_dst"}
	for _, idx := range indices {
		esReq("DELETE", "/"+idx, "")
	}
	t.Cleanup(func() {
		for _, idx := range indices {
			esReq("DELETE", "/"+idx, "")
		}
	})

	// 25 条：15 条 alpha、10 条 beta
	var bulk strings.Builder
	for i := 1; i <= 25; i++ {
		cat := "alpha"
		if i > 15 {
			cat = "beta"
		}
		fmt.Fprintf(&bulk, `{"index":{"_index":"idblink_src","_id":"doc-%02d"}}`+"\n", i)
		fmt.Fprintf(&bulk, `{"seq":%d,"category":"%s","title":"测试文档 %d","nested":{"k":"v%d"}}`+"\n", i, cat, i, i)
	}
	// 另一个 6000 条的索引：给「运行中取消」用
	for i := 0; i < 6000; i++ {
		fmt.Fprintf(&bulk, `{"index":{"_index":"idblink_big","_id":"big-%05d"}}`+"\n", i)
		fmt.Fprintf(&bulk, `{"seq":%d,"payload":"%s"}`+"\n", i, strings.Repeat("p", 200))
	}
	if code, body := esReq("POST", "/_bulk?refresh=true", bulk.String()); code >= 300 {
		t.Fatalf("bulk insert failed: %d %s", code, body)
	}

	app := newReadOnlyTestApp(t)
	rw := saveTestConnection(t, app, "real-es-rw", false, func(in *ConnectionInput) {
		in.DbType = "elasticsearch"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	ro := saveTestConnection(t, app, "real-es-ro", true, func(in *ConnectionInput) {
		in.DbType = "elasticsearch"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(rw): %v", err)
	}
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase(ro): %v", err)
	}
	dir := t.TempDir()

	// 1) scroll 翻页导出：batchSize=7，25 条要翻 4 批
	allPath := filepath.Join(dir, "es-all.jsonl")
	expAll, err := app.ESExportIndexToFile(rw.ID, "idblink_src", api.ESExportOptions{BatchSize: 7}, allPath)
	if err != nil {
		t.Fatalf("ESExportIndexToFile(all): %v", err)
	}
	if expAll.Rows != 25 || expAll.Truncated || expAll.Bytes <= 0 {
		t.Errorf("full export: got %+v, want 25 docs", expAll)
	}
	f, err := os.Open(allPath)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var row struct {
			Index  string         `json:"_index"`
			ID     string         `json:"_id"`
			Source map[string]any `json:"_source"`
		}
		if err := json.Unmarshal(sc.Bytes(), &row); err != nil {
			t.Fatalf("export line is not valid JSON: %v", err)
		}
		if row.Index != "idblink_src" || row.ID == "" || row.Source["title"] == nil || row.Source["nested"] == nil {
			t.Errorf("unexpected export row: %s", sc.Bytes())
			continue
		}
		ids[row.ID] = true
	}
	_ = f.Close()
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	if len(ids) != 25 {
		t.Errorf("export produced %d distinct docs, want 25", len(ids))
	}

	// 2) query 过滤 + 只要 _source + maxDocs 截断
	fltPath := filepath.Join(dir, "es-filtered.jsonl")
	expFlt, err := app.ESExportIndexToFile(rw.ID, "idblink_src", api.ESExportOptions{
		Query:      `{"term":{"category.keyword":"alpha"}}`,
		SourceOnly: true,
		MaxDocs:    5,
		BatchSize:  3,
	}, fltPath)
	if err != nil {
		t.Fatalf("ESExportIndexToFile(filtered): %v", err)
	}
	if expFlt.Rows != 5 || !expFlt.Truncated {
		t.Errorf("filtered export: got %+v, want 5 docs truncated", expFlt)
	}
	fltBytes, _ := os.ReadFile(fltPath)
	lines := strings.Split(strings.TrimSpace(string(fltBytes)), "\n")
	if len(lines) != 5 {
		t.Fatalf("filtered export has %d lines, want 5", len(lines))
	}
	var srcRow map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &srcRow); err != nil {
		t.Fatal(err)
	}
	if _, hasMeta := srcRow["_id"]; hasMeta || srcRow["category"] != "alpha" || srcRow["nested"] == nil {
		t.Errorf("sourceOnly row should be the bare _source: %s", lines[0])
	}

	// 3) Reindex 提交后轮询到完成
	handle, err := app.ESReindex(rw.ID, "idblink_src", "idblink_dst", api.ESReindexOptions{BatchSize: 10})
	if err != nil {
		t.Fatalf("ESReindex: %v", err)
	}
	if handle.TaskID == "" {
		t.Fatal("ESReindex returned an empty task id")
	}
	waitTask := func(taskID string, within time.Duration) api.ESReindexTaskStatus {
		t.Helper()
		deadline := time.Now().Add(within)
		var last api.ESReindexTaskStatus
		for time.Now().Before(deadline) {
			st, err := app.ESGetTaskStatus(rw.ID, taskID)
			if err != nil {
				t.Fatalf("ESGetTaskStatus(%s): %v", taskID, err)
			}
			last = st
			if st.Completed {
				return st
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("task %s did not complete within %v, last status %+v", taskID, within, last)
		return last
	}
	final := waitTask(handle.TaskID, 30*time.Second)
	t.Logf("es reindex final status: %+v", final)
	if final.Error != "" || final.Created != 25 || final.Total != 25 || final.Failures != 0 || final.TookMs <= 0 {
		t.Errorf("unexpected reindex result: %+v", final)
	}
	// 先刷新目标索引再数文档数（_count 本身不收 refresh 参数）
	esReq("POST", "/idblink_dst/_refresh", "")
	if code, body := esReq("GET", "/idblink_dst/_count", ""); code >= 300 || !strings.Contains(body, `"count":25`) {
		t.Errorf("idblink_dst should hold 25 docs, got %d %s", code, body)
	}
	for _, id := range []string{"doc-01", "doc-25"} {
		if code, body := esReq("GET", "/idblink_dst/_doc/"+id, ""); code >= 300 || !strings.Contains(body, `"found":true`) {
			t.Errorf("doc %s should be in idblink_dst, got %d %s", id, code, body)
		}
	}

	// 4) 带 query 的 Reindex
	h2, err := app.ESReindex(rw.ID, "idblink_src", "idblink_dst_filtered", api.ESReindexOptions{
		Query: `{"term":{"category.keyword":"beta"}}`,
	})
	if err != nil {
		t.Fatalf("ESReindex(filtered): %v", err)
	}
	if st := waitTask(h2.TaskID, 30*time.Second); st.Error != "" || st.Created != 10 {
		t.Errorf("filtered reindex: got %+v, want 10 created", st)
	}

	// 5) 运行中取消：每批 1 条的 6000 条 Reindex，看到进度后取消，目标索引不该是满的
	big, err := app.ESReindex(rw.ID, "idblink_big", "idblink_big_dst", api.ESReindexOptions{BatchSize: 1})
	if err != nil {
		t.Fatalf("ESReindex(big): %v", err)
	}
	sawRunning := false
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		st, err := app.ESGetTaskStatus(rw.ID, big.TaskID)
		if err != nil {
			t.Fatalf("ESGetTaskStatus(big): %v", err)
		}
		if st.Completed {
			break
		}
		if st.Created > 0 {
			sawRunning = true
			t.Logf("es reindex running: %+v", st)
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !sawRunning {
		t.Fatalf("never observed the 6000-doc reindex in a running state with progress")
	}
	if err := app.ESCancelTask(rw.ID, big.TaskID); err != nil {
		t.Fatalf("ESCancelTask(running task): %v", err)
	}
	cancelled := waitTask(big.TaskID, 20*time.Second)
	t.Logf("es reindex status after cancel: %+v", cancelled)
	if !cancelled.Completed || cancelled.Created >= 6000 {
		t.Errorf("cancelled reindex should be completed with partial progress, got %+v", cancelled)
	}
	esReq("POST", "/idblink_big_dst/_refresh", "")
	if code, body := esReq("GET", "/idblink_big_dst/_count", ""); code >= 300 || strings.Contains(body, `"count":6000`) {
		t.Errorf("idblink_big_dst should not be complete after cancel, got %d %s", code, body)
	}
	if err := app.ESCancelTask(rw.ID, "not-a-real-task-id"); err == nil {
		t.Errorf("cancelling an unknown task should fail")
	}
	if _, err := app.ESGetTaskStatus(rw.ID, "not-a-real-task-id"); err == nil {
		t.Errorf("status of an unknown task should fail")
	}

	// 6) ES 不支持实时监控采样：supported=false，不报错
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(es): %v", err)
	}
	if sample.Supported || sample.UnsupportedReason == "" || len(sample.Gauges) != 0 {
		t.Errorf("expected an unsupported sample, got %+v", sample)
	}
	act, err := app.GetMonitorActivity(rw.ID, nil)
	if err != nil || act.Supported {
		t.Errorf("expected unsupported activity for ES, got act=%+v err=%v", act, err)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, "x"); err == nil {
		t.Errorf("CancelMonitorOperation should be rejected for ES")
	}

	// 7) 已取消 ctx：导出应报错且不落目标文件
	cancelCtx, cancelNow := context.WithCancel(context.Background())
	cancelNow()
	canceledPath := filepath.Join(dir, "es-canceled.jsonl")
	if _, err := app.ESExportIndexToFileCtx(cancelCtx, rw.ID, "idblink_src", api.ESExportOptions{}, canceledPath); err == nil {
		t.Errorf("ESExportIndexToFileCtx with canceled context should fail")
	}
	if _, statErr := os.Stat(canceledPath); !os.IsNotExist(statErr) {
		t.Errorf("canceled es export should not leave target file behind: statErr=%v", statErr)
	}

	// 8) 只读连接
	roRes, err := app.ESExportIndexToFile(ro.ID, "idblink_src", api.ESExportOptions{MaxDocs: 3}, filepath.Join(dir, "ro.jsonl"))
	mustPass(t, err, "ESExportIndexToFile on read-only")
	if roRes.Rows != 3 {
		t.Errorf("read-only export: got %+v, want 3 docs", roRes)
	}
	_, err = app.ESGetTaskStatus(ro.ID, handle.TaskID)
	mustPass(t, err, "ESGetTaskStatus on read-only")
	_, err = app.ESReindex(ro.ID, "idblink_src", "idblink_dst_ro", api.ESReindexOptions{})
	mustBlock(t, err, "ESReindex on read-only")
	mustBlock(t, app.ESCancelTask(ro.ID, handle.TaskID), "ESCancelTask on read-only")
	if code, _ := esReq("HEAD", "/idblink_dst_ro", ""); code != 404 {
		t.Errorf("read-only connection must not start a reindex, idblink_dst_ro answers %d", code)
	}
}

// ==================== ClickHouse ====================

func TestRealDB_ClickHouse(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_CH_PORT")
	password := os.Getenv("IDBLINK_REAL_CH_PASSWORD")
	if password == "" {
		password = "testpass"
	}
	httpURL := fmt.Sprintf("http://127.0.0.1:%d/?user=default&password=%s", port, password)

	app := newReadOnlyTestApp(t)
	setup := func(in *ConnectionInput) {
		in.DbType = "clickhouse"
		in.Host = "127.0.0.1"
		in.Port = port
		in.Username = "default"
		in.Password = strPtr(password)
		in.Database = strPtr("default")
	}
	rw := saveTestConnection(t, app, "real-ch-rw", false, setup)
	ro := saveTestConnection(t, app, "real-ch-ro", true, setup)
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(rw): %v", err)
	}
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase(ro): %v", err)
	}

	// 1) 实时监控采样
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(clickhouse): %v", err)
	}
	t.Logf("clickhouse monitor sample: gauges=%+v counters=%+v info=%+v warnings=%v",
		sample.Gauges, sample.Counters, sample.Info, sample.Warnings)
	if !sample.Supported || len(sample.Warnings) != 0 {
		t.Fatalf("expected a clean sample, got supported=%v warnings=%v", sample.Supported, sample.Warnings)
	}
	requireGauges(t, sample, nil,
		"connections.active", "memory.used_bytes", "memory.max_bytes", "memory.ratio", "uptime.seconds")
	requireCounters(t, sample, "queries", "net.input_bytes", "net.output_bytes")
	if !strings.HasPrefix(requireInfo(t, sample, "version"), "24.") {
		t.Errorf("unexpected clickhouse version")
	}
	for _, key := range []string{"memory.ratio", "cache.hit_ratio"} {
		if v, ok := gaugeVal(sample, key); ok && (v < 0 || v > 1) {
			t.Errorf("%s must be within [0, 1], got %v", key, v)
		}
	}
	if v, _ := gaugeVal(sample, "memory.max_bytes"); v <= 0 {
		t.Errorf("memory.max_bytes should come from the host / cgroup limit, got %v", v)
	}

	// 2) system.processes + KILL QUERY：真的打断一条慢查询
	slowDone := make(chan string, 1)
	slowStart := time.Now()
	go func() {
		// sleepEachRow 按块算总时长，单块上限 3 秒；把块大小压到 1 行就能安全睡 10 秒
		resp, err := httpClientPost(httpURL, "SELECT sum(sleepEachRow(1)) FROM numbers(10) SETTINGS max_block_size = 1")
		if err != nil {
			slowDone <- "error: " + err.Error()
			return
		}
		slowDone <- resp
	}()

	wantCols := []string{"query_id", "user", "elapsed", "read_rows", "memory_usage", "query"}
	qidIdx, qIdx := colIndex(wantCols, "query_id"), colIndex(wantCols, "query")
	targetQueryID := ""
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) && targetQueryID == "" {
		act, err := app.GetMonitorActivity(rw.ID, nil)
		if err != nil {
			t.Fatalf("GetMonitorActivity(clickhouse): %v", err)
		}
		if !act.Supported || !reflect.DeepEqual(act.Columns, wantCols) || len(act.Warnings) != 0 {
			t.Fatalf("unexpected clickhouse activity: supported=%v cols=%v warnings=%v", act.Supported, act.Columns, act.Warnings)
		}
		for _, row := range act.Rows {
			if strings.Contains(row[qIdx], "idblink:monitor_activity") {
				t.Fatalf("the sampling query itself must be filtered out: %v", row)
			}
			if strings.Contains(row[qIdx], "sleepEachRow") && targetQueryID == "" {
				targetQueryID = row[qidIdx]
				t.Logf("slow clickhouse query row: %v", row)
			}
		}
		if targetQueryID == "" {
			time.Sleep(150 * time.Millisecond)
		}
	}
	if targetQueryID == "" {
		t.Fatal("the slow query never showed up in system.processes")
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, targetQueryID); err != nil {
		t.Fatalf("CancelMonitorOperation(clickhouse, query_id=%s): %v", targetQueryID, err)
	}
	select {
	case out := <-slowDone:
		elapsed := time.Since(slowStart)
		t.Logf("killed clickhouse query returned after %v: %s", elapsed, out)
		if !strings.Contains(out, "KILLED") && !strings.Contains(out, "Canceled") && !strings.Contains(strings.ToLower(out), "was cancelled") && !strings.Contains(strings.ToLower(out), "error") {
			t.Errorf("the killed query returned normally, KILL QUERY did not interrupt it: %s", out)
		}
		if elapsed > 8*time.Second {
			t.Errorf("the query ran for %v, KILL QUERY did not interrupt it", elapsed)
		}
	case <-time.After(12 * time.Second):
		t.Fatal("the killed query is still running after 12s")
	}
	// ClickHouse 允许客户端自定义含引号的 query_id，后端转义单引号而不是拒绝——这里验证发到真库不报语法错、也不会注入；
	// 真正拒绝的是空串和控制字符
	if err := app.CancelMonitorOperation(rw.ID, nil, "no-such-query-id"); err != nil {
		t.Errorf("KILL QUERY on an unknown query_id returns ok on a real server, got %v", err)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, "a' OR '1'='1"); err != nil {
		t.Errorf("KILL QUERY with a single quote should be escaped cleanly, got %v", err)
	}
	for _, bad := range []string{"", "x\ny", "x\x00y"} {
		if err := app.CancelMonitorOperation(rw.ID, nil, bad); err == nil {
			t.Errorf("invalid query_id %q should be rejected before reaching ClickHouse", bad)
		}
	}

	// 3) 只读连接
	_, err = app.GetMonitorSample(ro.ID, nil)
	mustPass(t, err, "GetMonitorSample(clickhouse) on read-only")
	_, err = app.GetMonitorActivity(ro.ID, nil)
	mustPass(t, err, "GetMonitorActivity(clickhouse) on read-only")
	mustBlock(t, app.CancelMonitorOperation(ro.ID, nil, targetQueryID), "CancelMonitorOperation(clickhouse) on read-only")
}

func httpClientPost(url, body string) (string, error) {
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Post(url, "text/plain", strings.NewReader(body))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return fmt.Sprintf("status=%d body=%s", resp.StatusCode, strings.TrimSpace(string(b))), nil
}

// ==================== PostgreSQL ====================

func TestRealDB_Postgres(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_PG_PORT")
	app := newReadOnlyTestApp(t)

	pgDB := "testdb"
	rw := saveTestConnection(t, app, "real-pg-rw", false, func(in *ConnectionInput) {
		in.DbType = "postgresql"
		in.Host = "127.0.0.1"
		in.Port = port
		in.Username = "testuser"
		in.Password = strPtr("testpassword")
		in.Database = strPtr(pgDB)
	})
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(pg): %v", err)
	}
	if err := app.ExecuteDDL(rw.ID,
		"CREATE TABLE IF NOT EXISTS idblink_v013_users (id SERIAL PRIMARY KEY, email TEXT NOT NULL, age INT)", &pgDB, ""); err != nil {
		t.Fatalf("CREATE TABLE: %v", err)
	}
	t.Cleanup(func() { _ = app.ExecuteDDL(rw.ID, "DROP TABLE IF EXISTS idblink_v013_users", &pgDB, "") })

	// 1) 实时监控采样
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(pg): %v", err)
	}
	t.Logf("pg monitor sample: gauges=%+v counters=%+v info=%+v warnings=%v",
		sample.Gauges, sample.Counters, sample.Info, sample.Warnings)
	if !sample.Supported || len(sample.Warnings) != 0 {
		t.Fatalf("expected a clean sample, got supported=%v warnings=%v", sample.Supported, sample.Warnings)
	}
	requireGauges(t, sample, nil,
		"connections.active", "connections.max", "connections.idle", "ops.active", "cache.hit_ratio", "cache.total_bytes", "uptime.seconds")
	requireCounters(t, sample, "inserts", "updates", "deletes", "hits", "misses")
	if !strings.Contains(requireInfo(t, sample, "version"), "PostgreSQL") {
		t.Errorf("unexpected pg version")
	}
	if role := requireInfo(t, sample, "role"); role != "primary" {
		t.Errorf("pg role: got %q want primary", role)
	}
	if v, _ := gaugeVal(sample, "cache.hit_ratio"); v <= 0 || v > 1 {
		t.Errorf("cache.hit_ratio must be within (0, 1], got %v", v)
	}
	// 选了库：统计只算这个库
	sampleDB, err := app.GetMonitorSample(rw.ID, &pgDB)
	if err != nil || !sampleDB.Supported || len(sampleDB.Warnings) != 0 {
		t.Fatalf("GetMonitorSample(pg, %s): res=%+v err=%v", pgDB, sampleDB, err)
	}
	if v, ok := gaugeVal(sampleDB, "pg.database_size_bytes"); !ok || v <= 0 {
		t.Errorf("per-database sample should report the database size, got %v (ok=%v)", v, ok)
	}
	allDBs, _ := gaugeVal(sample, "pg.database_size_bytes")
	if v, _ := gaugeVal(sampleDB, "pg.database_size_bytes"); allDBs <= v {
		t.Errorf("one database (%v) should be smaller than the whole cluster (%v)", v, allDBs)
	}

	// 2) PG / MySQL 的活动会话走 GetProcessList，这里的返回是不支持
	act, err := app.GetMonitorActivity(rw.ID, nil)
	if err != nil || act.Supported || act.UnsupportedReason == "" {
		t.Errorf("expected unsupported activity for PG, got act=%+v err=%v", act, err)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, "12345"); err == nil || !strings.Contains(err.Error(), "not supported") {
		t.Errorf("CancelMonitorOperation should be rejected as unsupported for PG, got %v", err)
	}

	// 3) 可视化执行计划要的结构化格式
	qRes, err := app.ExecuteQuery(rw.ID,
		"EXPLAIN (FORMAT JSON) SELECT * FROM idblink_v013_users WHERE id = 1", &pgDB, nil, "")
	if err != nil || qRes.Error != "" || len(qRes.Rows) != 1 || len(qRes.Rows[0]) != 1 {
		t.Fatalf("PG EXPLAIN (FORMAT JSON): res=%+v err=%v", qRes, err)
	}
	var plans []map[string]any
	if err := json.Unmarshal([]byte(fmt.Sprint(qRes.Rows[0][0])), &plans); err != nil || len(plans) != 1 || plans[0]["Plan"] == nil {
		t.Fatalf("PG EXPLAIN JSON payload is not a one-element array with a Plan: err=%v", err)
	}

	// 4) SQL 诊断的上下文：表名写错给相近的候选，表名正确给 DDL
	diag, err := app.PrepareSQLDiagnose(rw.ID, "SELECT * FROM idblink_v013_usres WHERE id = 1", pgDB)
	if err != nil {
		t.Fatalf("PrepareSQLDiagnose(missing table): %v", err)
	}
	t.Logf("pg diagnose (missing table): %+v", diag)
	if len(diag.MissingTables) != 1 || diag.MissingTables[0].Table != "idblink_v013_usres" {
		t.Errorf("expected idblink_v013_usres to be reported missing, got %+v", diag.MissingTables)
	}
	found := false
	for _, c := range diag.MissingTables[0].Candidates {
		if c == "public.idblink_v013_users" || c == "idblink_v013_users" {
			found = true
		}
	}
	if !found {
		t.Errorf("idblink_v013_users should be offered for idblink_v013_usres, got %+v", diag.MissingTables[0].Candidates)
	}
	diag, err = app.PrepareSQLDiagnose(rw.ID, "SELECT bad_col FROM idblink_v013_users", pgDB)
	if err != nil {
		t.Fatalf("PrepareSQLDiagnose(existing table): %v", err)
	}
	if !strings.Contains(diag.TableDDL, "email") || !strings.Contains(diag.TableDDL, "idblink_v013_users") {
		t.Errorf("expected the DDL of idblink_v013_users, got %q", diag.TableDDL)
	}
}

// ==================== MySQL ====================

func TestRealDB_MySQL(t *testing.T) {
	port := realDBPort(t, "IDBLINK_REAL_MYSQL_PORT")
	app := newReadOnlyTestApp(t)

	myDB := "testdb"
	rw := saveTestConnection(t, app, "real-mysql-rw", false, func(in *ConnectionInput) {
		in.DbType = "mysql"
		in.Host = "127.0.0.1"
		in.Port = port
		in.Username = "testuser"
		in.Password = strPtr("testpass")
		in.Database = strPtr(myDB)
	})
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(mysql): %v", err)
	}
	if err := app.ExecuteDDL(rw.ID,
		"CREATE TABLE IF NOT EXISTS idblink_v013_orders (id INT PRIMARY KEY AUTO_INCREMENT, sku VARCHAR(64) NOT NULL, amount DECIMAL(10,2))", &myDB, ""); err != nil {
		t.Fatalf("CREATE TABLE: %v", err)
	}
	t.Cleanup(func() { _ = app.ExecuteDDL(rw.ID, "DROP TABLE IF EXISTS idblink_v013_orders", &myDB, "") })

	// 1) 实时监控采样
	sample, err := app.GetMonitorSample(rw.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(mysql): %v", err)
	}
	t.Logf("mysql monitor sample: gauges=%+v counters=%+v info=%+v warnings=%v",
		sample.Gauges, sample.Counters, sample.Info, sample.Warnings)
	if !sample.Supported || len(sample.Warnings) != 0 {
		t.Fatalf("expected a clean sample, got supported=%v warnings=%v", sample.Supported, sample.Warnings)
	}
	requireGauges(t, sample, map[string]bool{"connections.idle": true},
		"connections.active", "connections.max", "connections.idle", "ops.active",
		"cache.used_bytes", "cache.total_bytes", "cache.hit_ratio", "uptime.seconds")
	requireCounters(t, sample, "queries", "slow_queries", "inserts", "updates", "deletes", "scan")
	if !strings.HasPrefix(requireInfo(t, sample, "version"), "8.") {
		t.Errorf("unexpected mysql version")
	}
	if v, _ := gaugeVal(sample, "cache.hit_ratio"); v <= 0 || v > 1 {
		t.Errorf("cache.hit_ratio must be within (0, 1], got %v", v)
	}

	// 2) 活动会话走 GetProcessList
	act, err := app.GetMonitorActivity(rw.ID, nil)
	if err != nil || act.Supported || act.UnsupportedReason == "" {
		t.Errorf("expected unsupported activity for MySQL, got act=%+v err=%v", act, err)
	}
	if err := app.CancelMonitorOperation(rw.ID, nil, "12345"); err == nil || !strings.Contains(err.Error(), "not supported") {
		t.Errorf("CancelMonitorOperation should be rejected as unsupported for MySQL, got %v", err)
	}

	// 3) 可视化执行计划要的结构化格式
	qRes, err := app.ExecuteQuery(rw.ID, "EXPLAIN FORMAT=JSON SELECT * FROM idblink_v013_orders WHERE id = 1", &myDB, nil, "")
	if err != nil || qRes.Error != "" || len(qRes.Rows) != 1 || len(qRes.Rows[0]) != 1 {
		t.Fatalf("MySQL EXPLAIN FORMAT=JSON: res=%+v err=%v", qRes, err)
	}
	var plan map[string]any
	if err := json.Unmarshal([]byte(fmt.Sprint(qRes.Rows[0][0])), &plan); err != nil || plan["query_block"] == nil {
		t.Fatalf("MySQL EXPLAIN JSON payload has no query_block: err=%v", err)
	}

	// 4) SQL 诊断的上下文
	diag, err := app.PrepareSQLDiagnose(rw.ID, "SELECT bad_col FROM idblink_v013_orders", myDB)
	if err != nil {
		t.Fatalf("PrepareSQLDiagnose(mysql): %v", err)
	}
	if !strings.Contains(diag.TableDDL, "sku") || !strings.Contains(diag.TableDDL, "idblink_v013_orders") {
		t.Errorf("expected the DDL of idblink_v013_orders, got %q", diag.TableDDL)
	}
}
