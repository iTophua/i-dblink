package mcpserver

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"idblink/backend"
)

// 只读连接的 SQL 判定注入的就是这道门禁（main 里同样调用 SetSQLReadOnlyGate(IsReadOnlyQuery)）。
// 这里连一个真的 SQLite：放行的只读语句结果正确，拦下的语句库里的数据确实没变——
// 只看错误文本不够，「门禁放行、语句在库里出错」同样会报错。
func TestReadOnlyConnectionGuardEndToEnd(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	app := backend.NewApp()
	if err := app.InitStandalone(); err != nil {
		t.Fatalf("InitStandalone: %v", err)
	}
	app.SetSQLReadOnlyGate(IsReadOnlyQuery)
	t.Cleanup(func() { app.SetSQLReadOnlyGate(nil) })

	dbPath := filepath.Join(t.TempDir(), "guard.db")
	saved, err := app.SaveConnection(backend.ConnectionInput{
		Name: "prod", DbType: "sqlite", Host: "localhost", Database: &dbPath,
	})
	if err != nil {
		t.Fatalf("SaveConnection: %v", err)
	}
	if err := app.ConnectDatabase(saved.ID); err != nil {
		t.Fatalf("ConnectDatabase: %v", err)
	}
	t.Cleanup(func() { _ = app.DisconnectDatabase(saved.ID) })
	if _, err := app.ExecuteQuery(saved.ID, "CREATE TABLE t (id INTEGER)", nil, nil, ""); err != nil {
		t.Fatalf("CREATE TABLE: %v", err)
	}
	if _, err := app.ExecuteQuery(saved.ID, "INSERT INTO t VALUES (1)", nil, nil, ""); err != nil {
		t.Fatalf("INSERT: %v", err)
	}
	if err := app.SetConnectionOptions(saved.ID, "prod", true); err != nil {
		t.Fatalf("SetConnectionOptions: %v", err)
	}

	count := func() string {
		res, err := app.ExecuteQuery(saved.ID, "SELECT id FROM t", nil, nil, "")
		if err != nil {
			t.Fatalf("SELECT id FROM t: %v", err)
		}
		if len(res.Rows) != 1 {
			t.Fatalf("table t should hold exactly one row, got %d", len(res.Rows))
		}
		return strings.Trim(strings.TrimSpace(fmt.Sprint(res.Rows[0][0])), `"`)
	}
	blocked := func(err error, what string) {
		t.Helper()
		if err == nil || !strings.HasPrefix(err.Error(), "READ_ONLY_CONNECTION") {
			t.Fatalf("%s: expected the read-only guard to reject it, got %v", what, err)
		}
	}

	if got := count(); got != "1" {
		t.Fatalf("read-only SELECT returned %q, want 1", got)
	}
	if _, err := app.ExecuteQuery(saved.ID, "EXPLAIN QUERY PLAN SELECT * FROM t", nil, nil, ""); err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN should pass: %v", err)
	}

	// 字面量里的 DELETE 不是代码：这是一条合法的只读 SELECT
	if _, err := app.ExecuteQuery(saved.ID, `SELECT '; DELETE FROM t; SELECT ' AS note`, nil, nil, ""); err != nil {
		t.Fatalf("SELECT with a DELETE inside a string literal should pass: %v", err)
	}

	for _, stmt := range []string{
		"DELETE FROM t",
		"UPDATE t SET id = 2",
		"INSERT INTO t VALUES (3)",
		"DROP TABLE t",
		"SELECT 1; DELETE FROM t",
		"WITH d AS (SELECT 1) DELETE FROM t",
		"SELECT * INTO backup FROM t",
		"PRAGMA user_version = 7",
		"-- SELECT 1\nDELETE FROM t",
		// SQLite 不把反斜杠当转义：字符串在反斜杠后就闭合了，后面的分号是真代码
		`SELECT '\'; DELETE FROM t; SELECT ''`,
	} {
		_, err := app.ExecuteQuery(saved.ID, stmt, nil, nil, "")
		blocked(err, stmt)
	}
	if got := count(); got != "1" {
		t.Fatalf("blocked statements must not change the table, id = %q", got)
	}

	// 脚本：被拦的那一条不出结果，前后的只读语句照常
	script, err := app.ExecuteScriptBatch(saved.ID, []string{
		"SELECT 1", "UPDATE t SET id = 2", "SELECT id FROM t",
	}, nil, nil, "", 0, "")
	if err != nil {
		t.Fatalf("ExecuteScriptBatch: %v", err)
	}
	if len(script.Results) != 3 || !strings.HasPrefix(script.Results[1].Error, "READ_ONLY_CONNECTION") {
		t.Fatalf("expected the UPDATE in the script to be blocked, got %+v", script.Results)
	}
	if got := count(); got != "1" {
		t.Fatalf("UPDATE inside the script must not land, id = %q", got)
	}

	// handler 这一路：删表在到达数据库之前被拦，库里的表还在
	blocked(app.DropTable(saved.ID, "t", nil), "DropTable")
	if got := count(); got != "1" {
		t.Fatalf("DropTable must not reach the database, id = %q", got)
	}

	// 关掉只读后同一条语句就能执行
	if err := app.SetConnectionOptions(saved.ID, "prod", false); err != nil {
		t.Fatalf("lift read-only: %v", err)
	}
	if err := app.DropTable(saved.ID, "t", nil); err != nil {
		t.Fatalf("DropTable after lifting read-only: %v", err)
	}
}
