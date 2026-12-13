package backend

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"idblink/backend/api"
	"idblink/backend/db"
)

// newReadOnlyTestApp 带存储与连接管理器的 App，guardApp 指向它；测试结束恢复全局的守卫实例与 SQL 门禁。
func newReadOnlyTestApp(t *testing.T) *App {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	prevApp := guardApp.Swap(nil)
	prevGate := sqlReadOnlyGate
	t.Cleanup(func() {
		guardApp.Store(prevApp)
		sqlReadOnlyGate = prevGate
	})

	app := NewApp()
	storage, err := NewStorage(app.getDataDir())
	if err != nil {
		t.Fatalf("NewStorage: %v", err)
	}
	app.storage = storage
	app.dbManager = db.NewManager()
	app.tunnel = api.NewTunnelManager()
	app.handler = api.NewHandler(app.dbManager, app.tunnel)
	guardApp.Store(app)
	t.Cleanup(func() {
		for _, id := range app.snapshotActiveConns() {
			_ = app.dbManager.Disconnect(id)
		}
		_ = storage.Close()
	})
	return app
}

// saveTestConnection 存一个 MySQL 连接，setup 可以改类型和库
func saveTestConnection(t *testing.T, app *App, name string, readOnly bool, setup func(in *ConnectionInput)) ConnectionOutput {
	t.Helper()
	in := ConnectionInput{Name: name, DbType: "mysql", Host: "127.0.0.1", Port: 3306, ReadOnly: readOnly}
	if setup != nil {
		setup(&in)
	}
	saved, err := app.SaveConnection(in)
	if err != nil {
		t.Fatalf("SaveConnection(%s): %v", name, err)
	}
	return saved
}

func mustBlock(t *testing.T, err error, what string) {
	t.Helper()
	if !errors.Is(err, errReadOnly) {
		t.Fatalf("%s: expected a read-only block, got %v", what, err)
	}
}

func mustPass(t *testing.T, err error, what string) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: expected to pass, got %v", what, err)
	}
}

func TestNormalizeEnvironment(t *testing.T) {
	cases := []struct{ in, want string }{
		{"prod", "prod"}, {"Production", "prod"}, {"生产", "prod"},
		{"PRE", "staging"}, {"预发布", "staging"},
		{"qa", "test"}, {"测试环境", "test"},
		{"local", "dev"}, {"DEV", "dev"},
		{"", ""}, {"   ", ""}, {"whatever", ""},
	}
	for _, c := range cases {
		if got := normalizeEnvironment(c.in); got != c.want {
			t.Errorf("normalizeEnvironment(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// readOnlyWriteHandlers 会改动数据或服务器状态的 handler：只读连接上一律拒绝。
// 这里列出来是为了和另两张表一起做全量对照（见下），拦截本身靠的是默认拒绝。
var readOnlyWriteHandlers = []string{
	"ExecuteDDL", "TruncateTable", "DropTable", "DropDatabase", "DropView", "RenameTable",
	"MaintainTable", "Restore", "BatchImport", "ExecuteMigration",
	"CreateUser", "DropUser", "GrantPrivilege", "RevokePrivilege", "KillProcess", "CancelMonitorOperation",
	"ResetSequence", "CreateSchema", "DropSchema", "BeginTransaction", "CommitTransaction",
	"RedisSetKey", "RedisMutateKey", "RedisSetTTL", "RedisRenameKey", "RedisDeleteKeys", "RedisFlushDB", "RedisImportFile",
	"MongoInsertDocument", "MongoUpdateDocument", "MongoDeleteDocuments", "MongoCreateCollection", "MongoImportFile",
	"ESPutDocument", "ESDeleteDocument", "ESCreateIndex", "ESDeleteIndex", "ESReindex", "ESCancelTask",
	"MeiliCreateIndex", "MeiliDeleteIndex", "MeiliPutDocuments", "MeiliDeleteDocument", "MeiliUpdateSettings",
	"CouchDBCreateDatabase", "CouchDBDeleteDatabase", "CouchDBPutDoc", "CouchDBDeleteDoc",
	"MemcachedSetKey", "MemcachedDeleteKey", "MemcachedFlushAll", "InfluxWrite",
}

// handler 的每个方法都必须归入三类之一：纯读（放行）、按内容判定、写（拒绝）。
// 没归类的 handler 默认被只读连接拒绝——写入口漏了是安全的，纯读的漏了会让只读连接少一个功能，
// 所以新增 handler 时这个测试会逼着把它归好类；改名后两边对不上也会先红。
func TestEveryHandlerIsClassifiedForReadOnlyGuard(t *testing.T) {
	handlerType := reflect.TypeOf(&api.Handler{})
	classified := map[string]string{}
	for name := range readOnlyHandlers {
		classified[name] = "纯读"
	}
	for name := range contentGuardedHandlers {
		if _, dup := classified[name]; dup {
			t.Errorf("%s 同时在只读名单和按内容判定名单里", name)
		}
		classified[name] = "按内容判定"
	}
	for _, name := range readOnlyWriteHandlers {
		if other, dup := classified[name]; dup {
			t.Errorf("%s 重复归类：写 vs %s", name, other)
		}
		classified[name] = "写"
	}
	for name := range classified {
		if _, ok := handlerType.MethodByName(name); !ok {
			t.Errorf("归类表里的 %s 不是 Handler 的方法（改名了？同步更新）", name)
		}
	}
	for i := 0; i < handlerType.NumMethod(); i++ {
		name := handlerType.Method(i).Name
		if _, ok := classified[name]; !ok {
			t.Errorf("Handler.%s 没有归类：加进 readOnlyHandlers（纯读）、contentGuardedHandlers（内容判定）或测试里的 readOnlyWriteHandlers（写）", name)
		}
	}
	// 写入口绝不能出现在只读名单里
	for _, name := range readOnlyWriteHandlers {
		if readOnlyHandlers[name] {
			t.Errorf("写入口 %s 不该在只读名单里", name)
		}
	}
}

func TestReadOnlyGuardHandlerCalls(t *testing.T) {
	app := newReadOnlyTestApp(t)
	ro := saveTestConnection(t, app, "prod-ro", true, nil)
	rw := saveTestConnection(t, app, "dev", false, nil)
	body := func(v any) []byte {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		return b
	}
	withConn := func(handler, connID string, fields map[string]any) error {
		if fields == nil {
			fields = map[string]any{}
		}
		fields["connection_id"] = connID
		return app.guardHandlerCall(handler, body(fields))
	}

	// 不在只读名单里的 handler 一律拦；只读连接上的纯读 handler 照常放行
	mustBlock(t, withConn("DropTable", ro.ID, map[string]any{"table_name": "orders"}), "DropTable on read-only")
	mustBlock(t, withConn("Restore", ro.ID, nil), "Restore on read-only")
	mustBlock(t, withConn("InfluxWrite", ro.ID, nil), "InfluxWrite on read-only")
	mustBlock(t, withConn("RedisImportFile", ro.ID, nil), "RedisImportFile on read-only")
	mustBlock(t, withConn("CancelMonitorOperation", ro.ID, map[string]any{"operation_id": "42"}), "CancelMonitorOperation on read-only")
	mustPass(t, withConn("CancelMonitorOperation", rw.ID, map[string]any{"operation_id": "42"}), "CancelMonitorOperation on writable")
	mustPass(t, withConn("GetMonitorSample", ro.ID, nil), "GetMonitorSample on read-only")
	mustPass(t, withConn("GetMonitorActivity", ro.ID, nil), "GetMonitorActivity on read-only")
	mustPass(t, withConn("GetRedisSlowLog", ro.ID, nil), "GetRedisSlowLog on read-only")
	mustPass(t, withConn("RedisExportKeysToFile", ro.ID, nil), "RedisExportKeysToFile on read-only")
	mustPass(t, withConn("RedisAnalyzeBigKeys", ro.ID, nil), "RedisAnalyzeBigKeys on read-only")
	mustPass(t, withConn("GetTables", ro.ID, nil), "GetTables on read-only")
	mustPass(t, withConn("Backup", ro.ID, nil), "Backup on read-only")
	// 连接自身的操作不动数据：只读连接也得能断开、能重连、能测连通
	for _, handler := range []string{"Connect", "Disconnect", "Test"} {
		mustPass(t, withConn(handler, ro.ID, nil), handler+" on read-only")
	}
	mustPass(t, withConn("DropTable", rw.ID, map[string]any{"table_name": "orders"}), "DropTable on writable")

	// 迁移两端都有连接：只看写入的目标端
	mustPass(t, withConn("ExecuteMigration", "", map[string]any{
		"source_conn_id": ro.ID, "target_conn_id": rw.ID,
	}), "migrate FROM read-only")
	mustBlock(t, withConn("ExecuteMigration", "", map[string]any{
		"source_conn_id": rw.ID, "target_conn_id": ro.ID,
	}), "migrate TO read-only")

	// 请求体里没有已存连接的标识：无从判断，不拦
	mustPass(t, app.guardHandlerCall("Connect", body(map[string]any{"db_type": "mysql", "host": "h"})), "Connect")

	// 自由内容按内容判定，解析和执行器共用同一套
	content := func(handler string, fields map[string]any) error {
		return withConn(handler, ro.ID, fields)
	}
	for _, cmd := range []string{"GET foo", "SCAN 0 MATCH a* COUNT 10", "HGETALL h"} {
		mustPass(t, content("RedisExecuteCommand", map[string]any{"db": 0, "command": cmd}), "Redis "+cmd)
	}
	for _, cmd := range []string{"SET foo bar", "FLUSHDB", "EVAL \"redis.call('set','k','v')\" 0"} {
		mustBlock(t, content("RedisExecuteCommand", map[string]any{"db": 0, "command": cmd}), "Redis "+cmd)
	}

	mongo := func(cmd string) error {
		return content("MongoRunCommand", map[string]any{"database": "shop", "command": cmd})
	}
	for _, cmd := range []string{`{"find": "users"}`, `{"find": "users", "filter": {"insert": 1}}`, `db.users.find({})`, `db.users.aggregate([{"$match": {"a": 1}}])`} {
		mustPass(t, mongo(cmd), "Mongo "+cmd)
	}
	for _, cmd := range []string{
		`{"insert": "users", "documents": [{"a": 1}]}`,
		// Mongo 只认首个 key 作为命令名：insert 在前才是写命令，find 在前时多出的字段只会报未知字段
		`{"insert": "users", "find": "users"}`,
		`{"aggregate": "users", "pipeline": [{"$out": "copy"}], "cursor": {}}`,
		`db.users.insertOne({})`, `db.users.aggregate([{"$merge": {"into": "copy"}}])`,
		`{"drop": "users"}`,
	} {
		mustBlock(t, mongo(cmd), "Mongo "+cmd)
	}
	mustPass(t, content("MongoAggregate", map[string]any{"pipeline": `[{"$match": {}}]`}), "aggregate read pipeline")
	mustBlock(t, content("MongoAggregate", map[string]any{"pipeline": `[{"$merge": {"into": "x"}}]`}), "aggregate $merge")
	mustBlock(t, content("MongoAggregate", map[string]any{"pipeline": `not json`}), "aggregate unparsable pipeline")

	mustPass(t, content("ESRequest", map[string]any{"method": "GET", "path": "/_cat/indices"}), "ES GET")
	mustPass(t, content("ESRequest", map[string]any{"method": "POST", "path": "/logs/_search"}), "ES search")
	mustBlock(t, content("ESRequest", map[string]any{"method": "DELETE", "path": "/logs"}), "ES DELETE")
	mustBlock(t, content("ESRequest", map[string]any{"method": "POST", "path": "/_reindex"}), "ES reindex")
	for _, handler := range []string{"CouchDBRequest", "MeiliRequest"} {
		mustPass(t, content(handler, map[string]any{"method": "GET", "path": "/"}), handler+" GET")
		mustBlock(t, content(handler, map[string]any{"method": "PUT", "path": "/db"}), handler+" PUT")
	}
	mustPass(t, content("MemcachedExecuteCommand", map[string]any{"command": "get foo"}), "Memcached get")
	mustBlock(t, content("MemcachedExecuteCommand", map[string]any{"command": "set foo 0 0 3"}), "Memcached set")
	mustPass(t, content("InfluxQuery", map[string]any{"query": `from(bucket:"m") |> range(start: -1h)`}), "Flux read")
	mustBlock(t, content("InfluxQuery", map[string]any{"query": `from(bucket:"m") |> to(bucket: "other")`}), "Flux write sink")

	// SQL 这一路只看注入的门禁（真实判定在 mcpserver 包里测）；没注入时一律拒绝
	sqlReadOnlyGate = func(_, sql string) bool { return strings.HasPrefix(strings.ToUpper(strings.TrimSpace(sql)), "SELECT") }
	mustPass(t, content("Query", map[string]any{"sql": "SELECT 1"}), "SELECT without gate")
	mustBlock(t, content("Query", map[string]any{"sql": "DELETE FROM t"}), "DELETE with gate")
	sqlReadOnlyGate = nil
	mustBlock(t, content("Query", map[string]any{"sql": "SELECT 1"}), "SELECT without gate must fail closed")
}

// 守卫接在 callHandler 上：经它调用的 handler 在到达数据库之前就被拦下，
// 并且留一条「blocked」审计记录
func TestReadOnlyGuardWiredIntoCallHandler(t *testing.T) {
	app := newReadOnlyTestApp(t)
	ro := saveTestConnection(t, app, "prod-ro", true, nil)

	_, err := callHandler(app.handler.DropTable, map[string]any{
		"connection_id": ro.ID, "table_name": "orders", "database": "shop",
	})
	mustBlock(t, err, "callHandler(DropTable)")
	if !strings.Contains(err.Error(), `"prod-ro"`) || !strings.HasPrefix(err.Error(), readOnlyErrCode) {
		t.Fatalf("error text should carry the code and the connection name, got %q", err.Error())
	}

	history, err := app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 1 || history[0]["action"] != "blocked" || history[0]["connection_name"] != "prod-ro" || history[0]["success"] != false {
		t.Fatalf("expected a single blocked audit entry for prod-ro, got %+v", history)
	}
}

// 编辑器、脚本、导出走的直通查询路径：逐条过门禁，被拦的语句不落库；
// 关掉只读后立即恢复，不需要重连
func TestReadOnlyGuardOnQueryPath(t *testing.T) {
	app := newReadOnlyTestApp(t)
	dbPath := filepath.Join(t.TempDir(), "guard.db")
	ro := saveTestConnection(t, app, "prod-ro", true, func(in *ConnectionInput) {
		in.DbType = "sqlite"
		in.Host = "localhost"
		in.Port = 0
		in.Database = &dbPath
	})
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase: %v", err)
	}
	if len(ro.Environment) != 0 || !ro.ReadOnly {
		t.Fatalf("unexpected saved metadata: env=%q readOnly=%v", ro.Environment, ro.ReadOnly)
	}

	// 门禁只放行 SELECT
	sqlReadOnlyGate = func(_, sql string) bool { return strings.HasPrefix(strings.ToUpper(strings.TrimSpace(sql)), "SELECT") }
	script, err := app.ExecuteScriptBatch(ro.ID, []string{
		"CREATE TABLE t (id INTEGER)",
		"INSERT INTO t VALUES (1)",
		"SELECT 1",
	}, nil, nil, "", 0, "")
	if err != nil {
		t.Fatalf("ExecuteScriptBatch: %v", err)
	}
	if len(script.Results) != 3 {
		t.Fatalf("expected 3 results, got %d", len(script.Results))
	}
	for i := 0; i < 2; i++ {
		if !strings.HasPrefix(script.Results[i].Error, readOnlyErrCode) {
			t.Fatalf("statement %d should be blocked, got %+v", i, script.Results[i])
		}
	}
	if script.Results[2].Error != "" {
		t.Fatalf("SELECT should run, got %q", script.Results[2].Error)
	}

	// 被拦的语句确实没有落库
	res, err := app.ExecuteQuery(ro.ID, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 't'", nil, nil, "")
	if err != nil {
		t.Fatalf("ExecuteQuery(count): %v", err)
	}
	if got := fmt.Sprint(res.Rows[0][0]); got != "0" {
		t.Fatalf("table t must not exist, sqlite_master count = %s", got)
	}

	// 没注入门禁时 SQL 一律拒绝
	sqlReadOnlyGate = nil
	_, err = app.ExecuteQuery(ro.ID, "SELECT 1", nil, nil, "")
	mustBlock(t, err, "ExecuteQuery without gate")

	// 导出也执行用户的 SQL，同样被拦
	_, err = app.ExportQueryResultToFile(ro.ID, "SELECT 1", "", "csv", filepath.Join(t.TempDir(), "out.csv"))
	mustBlock(t, err, "ExportQueryResultToFile")

	// 关掉只读：立即恢复，存储里的标记同步更新
	sqlReadOnlyGate = func(_, _ string) bool { return true }
	if err := app.SetConnectionOptions(ro.ID, "production", false); err != nil {
		t.Fatalf("SetConnectionOptions: %v", err)
	}
	if _, err := app.ExecuteQuery(ro.ID, "CREATE TABLE t (id INTEGER)", nil, nil, ""); err != nil {
		t.Fatalf("CREATE TABLE after lifting read-only: %v", err)
	}
	conns, err := app.GetConnections()
	if err != nil {
		t.Fatalf("GetConnections: %v", err)
	}
	if len(conns) != 1 || conns[0].Environment != "prod" || conns[0].ReadOnly {
		t.Fatalf("expected env=prod and read_only=false, got %+v", conns)
	}
	if err := app.SetConnectionOptions("missing", "", true); err == nil {
		t.Fatalf("expected an error for an unknown connection")
	}
}

// 同一台服务器可以存成「只读」「可写」两条，不能被运行时去重合并；
// MCP 旧版留下的重复连接（环境、只读都相同）照常合并
func TestDedupeConnectionsKeepsReadOnlyVariant(t *testing.T) {
	base := ConnectionOutput{Name: "prod", DbType: "mysql", Host: "h", Port: 3306, Username: "u"}
	variant := base
	variant.ID = "ro"
	variant.Name = "prod (read-only)"
	variant.ReadOnly = true

	if got := dedupeConnections([]ConnectionOutput{base, variant}); len(got) != 2 {
		t.Fatalf("read-only variant must be kept, got %d entries", len(got))
	}
	legacy := base
	legacy.ID = "legacy"
	if got := dedupeConnections([]ConnectionOutput{base, legacy}); len(got) != 1 {
		t.Fatalf("identical duplicates should merge, got %d entries", len(got))
	}
}

// 审计摘要不留口令；password_hash 这类列名和普通查询不受影响
func TestRedactSecrets(t *testing.T) {
	cases := []struct{ dbType, in, want string }{
		{"mysql", "CREATE USER 'app'@'%' IDENTIFIED BY 'S3cret!'", "CREATE USER 'app'@'%' IDENTIFIED BY '***'"},
		{"postgresql", "ALTER USER app WITH PASSWORD 'pw123'", "ALTER USER app WITH PASSWORD '***'"},
		{"mysql", "SET PASSWORD FOR 'app'@'%' = 'pw123'", "SET PASSWORD FOR 'app'@'%' = '***'"},
		{"mongodb", `{"createUser": "app", "pwd": "pw123", "roles": []}`, `{"createUser": "app", "pwd": "***", "roles": []}`},
		{"mongodb", `db.createUser({user: "app", pwd: "pw123"})`, `db.createUser({user: "app", pwd: "***"})`},
		{"redis", "AUTH default redis-pw", "AUTH ***"},
		{"redis", "CONFIG SET requirepass redis-pw", "CONFIG SET requirepass ***"},
		{"mysql", "SELECT id, password_hash FROM users WHERE name = 'x'", "SELECT id, password_hash FROM users WHERE name = 'x'"},
		{"mysql", "SELECT * FROM auth_tokens", "SELECT * FROM auth_tokens"},
		{"postgresql", "SELECT password FROM credentials", "SELECT password FROM credentials"},
		{"mysql", "SELECT 'Iraq''s' AS note", "SELECT 'Iraq''s' AS note"},
		{"sqlite", "SELECT 1", "SELECT 1"},
	}
	for _, c := range cases {
		if got := redactSecrets(c.dbType, c.in); got != c.want {
			t.Errorf("redactSecrets(%s, %q):\n got %q\nwant %q", c.dbType, c.in, got, c.want)
		}
	}
}
