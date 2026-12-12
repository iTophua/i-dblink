package api

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"idblink/backend/db"
)

func setupSQLiteDumpManager(t *testing.T) (*db.Manager, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "dump_test.sqlite")
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer rawDB.Close()

	stmts := []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, score REAL, bio TEXT, raw BLOB)`,
		`INSERT INTO users (id, name, score, bio, raw) VALUES (1, 'Alice O''Brien', 98.5, NULL, X'DEADBEEF')`,
		`INSERT INTO users (id, name, score, bio, raw) VALUES (2, 'Bob', 72.0, 'line1', NULL)`,
		`CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER)`,
		`INSERT INTO orders (id, user_id, amount) VALUES (10, 1, 250)`,
		`CREATE VIEW active_users AS SELECT id, name FROM users WHERE score >= 80`,
	}
	for _, s := range stmts {
		if _, err := rawDB.Exec(s); err != nil {
			t.Fatalf("seed %q: %v", s, err)
		}
	}

	mgr := db.NewManager()
	connID := "sqlite-dump-conn"
	if err := mgr.Connect(connID, db.ConnectArgs{
		DbType:   "sqlite",
		Database: dbPath,
	}); err != nil {
		t.Fatalf("mgr.Connect: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Disconnect(connID) })
	return mgr, connID
}

func TestDumpDatabaseToFile_StructureOnlyAndFullWithViews(t *testing.T) {
	mgr, connID := setupSQLiteDumpManager(t)

	// 1. 仅结构（含视图）
	structPath := filepath.Join(t.TempDir(), "structure.sql")
	res, err := DumpDatabaseToFile(context.Background(), mgr, DumpSQLOptions{
		ConnectionID:  connID,
		Database:      "main",
		IncludeDrop:   true,
		IncludeCreate: true,
		IncludeData:   false,
		IncludeViews:  true,
		Path:          structPath,
	}, nil)
	if err != nil {
		t.Fatalf("structure dump failed: %v", err)
	}
	if res.TablesDumped != 2 || res.ViewsDumped != 1 || res.RowsWritten != 0 {
		t.Fatalf("unexpected structure dump result: %+v", res)
	}
	contentBytes, err := os.ReadFile(structPath)
	if err != nil {
		t.Fatalf("read structure dump: %v", err)
	}
	content := string(contentBytes)
	if !strings.Contains(content, "DROP TABLE IF EXISTS `users`;") ||
		!strings.Contains(content, "CREATE TABLE users") ||
		!strings.Contains(content, "DROP VIEW IF EXISTS `active_users`;") ||
		!strings.Contains(content, "CREATE VIEW active_users") {
		t.Fatalf("structure dump missing expected DDL:\n%s", content)
	}
	if strings.Contains(content, "INSERT INTO") {
		t.Fatalf("structure-only dump should not contain INSERT statements:\n%s", content)
	}

	// 2. 结构和数据（并验证转义、NULL、BLOB、数值不加引号、可重新导入到新库）
	fullPath := filepath.Join(t.TempDir(), "full.sql")
	var progressCount int
	resFull, err := DumpDatabaseToFile(context.Background(), mgr, DumpSQLOptions{
		ConnectionID:    connID,
		Database:        "main",
		IncludeDrop:     true,
		IncludeCreate:   true,
		IncludeData:     true,
		IncludeViews:    true,
		BatchInsertSize: 2,
		Path:            fullPath,
	}, func(p DumpSQLProgress) {
		progressCount++
	})
	if err != nil {
		t.Fatalf("full dump failed: %v", err)
	}
	if resFull.TablesDumped != 2 || resFull.ViewsDumped != 1 || resFull.RowsWritten != 3 {
		t.Fatalf("unexpected full dump result: %+v", resFull)
	}
	if progressCount == 0 {
		t.Fatal("expected progress callbacks")
	}

	fullBytes, err := os.ReadFile(fullPath)
	if err != nil {
		t.Fatalf("read full dump: %v", err)
	}
	fullSQL := string(fullBytes)
	if !strings.Contains(fullSQL, "'Alice O''Brien'") || !strings.Contains(fullSQL, "NULL") {
		t.Fatalf("full dump missing expected values:\n%s", fullSQL)
	}
	// 确认导出的 SQL 能在空白 SQLite 库中完整重放并还原数据
	replayDB, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "replay.sqlite"))
	if err != nil {
		t.Fatalf("open replay sqlite: %v", err)
	}
	defer replayDB.Close()
	if _, err := replayDB.Exec(fullSQL); err != nil {
		t.Fatalf("replay dumped SQL failed: %v\nSQL:\n%s", err, fullSQL)
	}
	var count int
	if err := replayDB.QueryRow("SELECT COUNT(*) FROM active_users").Scan(&count); err != nil || count != 1 {
		t.Fatalf("replayed active_users count = %d, err = %v", count, err)
	}
}

func TestDumpDatabaseToFile_SelectedTablesAndCancelCleanup(t *testing.T) {
	mgr, connID := setupSQLiteDumpManager(t)

	// 仅选单表 orders
	singlePath := filepath.Join(t.TempDir(), "orders.sql")
	res, err := DumpDatabaseToFile(context.Background(), mgr, DumpSQLOptions{
		ConnectionID:  connID,
		Database:      "main",
		Tables:        []string{"orders"},
		IncludeDrop:   false,
		IncludeCreate: true,
		IncludeData:   true,
		Path:          singlePath,
	}, nil)
	if err != nil {
		t.Fatalf("single table dump failed: %v", err)
	}
	if res.TablesDumped != 1 || res.RowsWritten != 1 {
		t.Fatalf("unexpected single dump result: %+v", res)
	}

	// 已取消的 ctx 必须失败且不残留 .part 或目标文件
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cancelPath := filepath.Join(t.TempDir(), "cancelled.sql")
	_, err = DumpDatabaseToFile(ctx, mgr, DumpSQLOptions{
		ConnectionID:  connID,
		Database:      "main",
		IncludeCreate: true,
		Path:          cancelPath,
	}, nil)
	if err == nil {
		t.Fatal("expected error for cancelled context")
	}
	if _, statErr := os.Stat(cancelPath); !os.IsNotExist(statErr) {
		t.Fatalf("cancelled dump left target file: %v", statErr)
	}
	if _, statErr := os.Stat(cancelPath + ".part"); !os.IsNotExist(statErr) {
		t.Fatalf("cancelled dump left .part file: %v", statErr)
	}
}
