package api

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"idblink/backend/db"
)

func TestStreamSQLStatementsDialects(t *testing.T) {
	t.Run("mysql delimiter, comments, escaped quotes and conditional comments", func(t *testing.T) {
		script := strings.Join([]string{
			"-- leading comment",
			"# hash comment",
			"/*!40101 SET NAMES utf8mb4 */;",
			"INSERT INTO t VALUES (1, 'hello\\'; world');",
			"DELIMITER //",
			"CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//",
			"DELIMITER ;",
			"SELECT 3;",
		}, "\n")
		var got []string
		err := streamSQLStatements(strings.NewReader(script), "mysql", func(stmt string, _ int64) error {
			got = append(got, stmt)
			return nil
		})
		if err != nil {
			t.Fatalf("streamSQLStatements(mysql): %v", err)
		}
		if len(got) != 4 {
			t.Fatalf("got %d statements, want 4: %#v", len(got), got)
		}
		if !strings.Contains(got[0], "/*!40101 SET NAMES utf8mb4 */") {
			t.Errorf("stmt[0] = %q", got[0])
		}
		if !strings.Contains(got[1], `hello\'; world`) {
			t.Errorf("stmt[1] = %q", got[1])
		}
		if !strings.Contains(got[2], "SELECT 1; SELECT 2;") {
			t.Errorf("stmt[2] = %q", got[2])
		}
		if got[3] != "SELECT 3" {
			t.Errorf("stmt[3] = %q", got[3])
		}
	})

	t.Run("postgresql dollar-quoted function body and E-string", func(t *testing.T) {
		script := `
CREATE FUNCTION add_one(x int) RETURNS int AS $fn$
BEGIN
  RETURN x + 1;
END;
$fn$ LANGUAGE plpgsql;
INSERT INTO notes VALUES (E'line1\'; still string');
`
		var got []string
		err := streamSQLStatements(strings.NewReader(script), "postgresql", func(stmt string, _ int64) error {
			got = append(got, stmt)
			return nil
		})
		if err != nil {
			t.Fatalf("streamSQLStatements(pg): %v", err)
		}
		if len(got) != 2 {
			t.Fatalf("got %d statements, want 2: %#v", len(got), got)
		}
		if !strings.Contains(got[0], "RETURN x + 1;") {
			t.Errorf("function body split prematurely: %q", got[0])
		}
		if !strings.Contains(got[1], `still string`) {
			t.Errorf("E-string split prematurely: %q", got[1])
		}
	})
}

func TestInspectBackupCapability(t *testing.T) {
	for _, dt := range []string{"mysql", "tidb", "oceanbase", "postgresql", "cockroachdb", "greenplum", "timescaledb", "sqlite", "mongodb"} {
		cap := inspectBackupCapability(dt)
		if !cap.Available || !cap.BuiltinSupported {
			t.Errorf("expected %s to support builtin backup/restore: %+v", dt, cap)
		}
	}
	for _, dt := range []string{"redis", "valkey", "memcached", "elasticsearch", "meilisearch", "influxdb"} {
		cap := inspectBackupCapability(dt)
		if cap.Available {
			t.Errorf("expected %s not to support SQL/Mongo backup: %+v", dt, cap)
		}
	}
}

func TestBackupAndRestoreSQLiteGzipRoundTrip(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "app.db")
	backupPath := filepath.Join(dir, "app-backup.sql.gz")

	mgr := db.NewManager()
	connID := "sqlite-backup-test"
	if err := mgr.Connect(connID, db.ConnectArgs{DbType: "sqlite", Database: dbPath}); err != nil {
		t.Fatalf("connect sqlite: %v", err)
	}
	defer func() { _ = mgr.Disconnect(connID) }()

	pool, err := mgr.GetPool(connID)
	if err != nil {
		t.Fatalf("get pool: %v", err)
	}
	for _, q := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT)`,
		`INSERT INTO users VALUES (1, 'Alice', 'hello; world'), (2, 'Bob', 'it''s ok')`,
	} {
		if _, err := pool.DB().Exec(q); err != nil {
			t.Fatalf("seed %q: %v", q, err)
		}
	}

	// 1. 备份为 .sql.gz
	var progressEvents int
	res, err := BackupToFile(context.Background(), mgr, BackupOptions{
		ConnectionID:     connID,
		Database:         "main",
		IncludeStructure: true,
		IncludeData:      true,
		IncludeDrop:      true,
		IncludeViews:     true,
		Compress:         true,
		Engine:           "builtin",
		FilePath:         backupPath,
	}, func(BackupProgress) { progressEvents++ })
	if err != nil {
		t.Fatalf("BackupToFile failed: %v", err)
	}
	if !res.Compressed || res.TablesBackedUp != 1 || res.RowsWritten != 2 || res.BytesWritten == 0 {
		t.Fatalf("unexpected backup result: %+v", res)
	}
	if !isGzipFile(backupPath) {
		t.Fatalf("expected gzip magic bytes on %s", backupPath)
	}
	if progressEvents == 0 {
		t.Errorf("expected progress callbacks")
	}

	// 2. 清空表验证确实空了
	if _, err := pool.DB().Exec(`DROP TABLE users`); err != nil {
		t.Fatalf("drop table: %v", err)
	}

	// 3. 从 .sql.gz 恢复并核对数据完全一致
	rRes, err := RestoreFromFile(context.Background(), mgr, RestoreOptions{
		ConnectionID: connID,
		Database:     "main",
		FilePath:     backupPath,
		Engine:       "builtin",
		StopOnError:  true,
	}, nil)
	if err != nil {
		t.Fatalf("RestoreFromFile failed: %v", err)
	}
	if rRes.StatementsExecuted < 2 || rRes.StatementsFailed != 0 {
		t.Fatalf("unexpected restore result: %+v", rRes)
	}

	var count int
	var note string
	if err := pool.DB().QueryRow(`SELECT COUNT(*) FROM users`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("restored row count = %d (err=%v), want 2", count, err)
	}
	if err := pool.DB().QueryRow(`SELECT note FROM users WHERE id = 1`).Scan(&note); err != nil || note != "hello; world" {
		t.Fatalf("restored note = %q (err=%v), want 'hello; world'", note, err)
	}
}

func TestBackupAndRestoreSQLiteBinaryHotCopy(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "live.db")
	snapPath := filepath.Join(dir, "live-snap.db")

	mgr := db.NewManager()
	connID := "sqlite-bin-test"
	if err := mgr.Connect(connID, db.ConnectArgs{DbType: "sqlite", Database: dbPath}); err != nil {
		t.Fatalf("connect sqlite: %v", err)
	}
	defer func() { _ = mgr.Disconnect(connID) }()

	pool, _ := mgr.GetPool(connID)
	_, _ = pool.DB().Exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)`)
	_, _ = pool.DB().Exec(`INSERT INTO items VALUES (1, 'v1')`)

	bRes, err := BackupToFile(context.Background(), mgr, BackupOptions{
		ConnectionID:     connID,
		Database:         "main",
		IncludeStructure: true,
		IncludeData:      true,
		FilePath:         snapPath,
	}, nil)
	if err != nil {
		t.Fatalf("sqlite binary backup failed: %v", err)
	}
	if !isSQLiteBinaryFile(snapPath) || bRes.BytesWritten == 0 {
		t.Fatalf("expected valid sqlite binary snapshot, res=%+v", bRes)
	}

	// 修改原库，然后用热备快照恢复
	_, _ = pool.DB().Exec(`UPDATE items SET label = 'corrupted' WHERE id = 1`)

	if _, err := RestoreFromFile(context.Background(), mgr, RestoreOptions{
		ConnectionID: connID,
		Database:     "main",
		FilePath:     snapPath,
	}, nil); err != nil {
		t.Fatalf("sqlite binary restore failed: %v", err)
	}

	poolAfter, err := mgr.GetPool(connID)
	if err != nil {
		t.Fatalf("pool after restore: %v", err)
	}
	var label string
	if err := poolAfter.DB().QueryRow(`SELECT label FROM items WHERE id = 1`).Scan(&label); err != nil || label != "v1" {
		t.Fatalf("restored label = %q (err=%v), want v1", label, err)
	}
}

func TestRestoreSQLContinueOnError(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "err.db")
	sqlPath := filepath.Join(dir, "mixed.sql")

	script := "CREATE TABLE k (id INTEGER PRIMARY KEY);\nINVALID SQL SYNTAX;\nINSERT INTO k VALUES (42);\n"
	if err := os.WriteFile(sqlPath, []byte(script), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr := db.NewManager()
	connID := "sqlite-err-test"
	if err := mgr.Connect(connID, db.ConnectArgs{DbType: "sqlite", Database: dbPath}); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = mgr.Disconnect(connID) }()

	res, err := RestoreFromFile(context.Background(), mgr, RestoreOptions{
		ConnectionID: connID,
		Database:     "main",
		FilePath:     sqlPath,
		StopOnError:  false,
	}, nil)
	if err != nil {
		t.Fatalf("expected nil fatal error when StopOnError=false, got: %v", err)
	}
	if res.StatementsExecuted != 2 || res.StatementsFailed != 1 || len(res.Errors) != 1 {
		t.Fatalf("unexpected result: %+v", res)
	}
}
