package api

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"idblink/backend/db"
)

// recordingExecutor 按顺序返回预设结果，并记下发过的语句
type recordingExecutor struct {
	statements []string
	results    []error // 比 statements 短时，后面的语句一律成功
}

func (e *recordingExecutor) ExecContext(ctx context.Context, query string, args ...interface{}) (sql.Result, error) {
	e.statements = append(e.statements, query)
	idx := len(e.statements) - 1
	if idx < len(e.results) && e.results[idx] != nil {
		return nil, e.results[idx]
	}
	return nil, nil
}

func (e *recordingExecutor) QueryContext(ctx context.Context, query string, args ...interface{}) (*sql.Rows, error) {
	return nil, errors.New("not implemented")
}

func (e *recordingExecutor) QueryRowContext(ctx context.Context, query string, args ...interface{}) *sql.Row {
	return nil
}

var _ db.Executor = (*recordingExecutor)(nil)

func TestDropDatabaseSupported(t *testing.T) {
	supported := []string{
		"mysql", "mariadb", "tidb", "oceanbase", "doris", "starrocks",
		"postgresql", "kingbase", "highgo", "vastbase", "cockroachdb", "opengauss", "gaussdb", "redshift", "greenplum", "timescaledb",
		"mongodb", "sqlserver", "clickhouse", "tdengine",
	}
	for _, dbType := range supported {
		if !dropDatabaseSupported(dbType) {
			t.Errorf("%s should support dropping databases", dbType)
		}
	}
	for _, dbType := range []string{"sqlite", "oracle", "dameng", "redis", "elasticsearch", "influxdb", ""} {
		if dropDatabaseSupported(dbType) {
			t.Errorf("%s should not support dropping databases", dbType)
		}
	}
}

func TestDropPostgresDatabaseQuotesIdentifier(t *testing.T) {
	exec := &recordingExecutor{}
	if err := dropPostgresDatabase(context.Background(), exec, `my"db`); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := `DROP DATABASE "my""db"`
	if len(exec.statements) != 1 || exec.statements[0] != want {
		t.Fatalf("statements = %v, want [%s]", exec.statements, want)
	}
}

func TestDropPostgresDatabaseRetriesAfterTerminatingSessions(t *testing.T) {
	exec := &recordingExecutor{results: []error{
		errors.New(`database "app" is being accessed by other users`),
	}}
	if err := dropPostgresDatabase(context.Background(), exec, "app"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(exec.statements) != 3 {
		t.Fatalf("statements = %v, want terminate + 2 drops", exec.statements)
	}
	if exec.statements[0] != `DROP DATABASE "app"` || exec.statements[2] != `DROP DATABASE "app"` {
		t.Fatalf("unexpected drop statements: %v", exec.statements)
	}
	if want := "pg_terminate_backend"; !contains(exec.statements[1], want) {
		t.Fatalf("second statement %q should terminate other sessions", exec.statements[1])
	}
}

func TestDropPostgresDatabaseKeepsOtherErrors(t *testing.T) {
	// 不是「被占用」的错误不能触发踢会话：那样会把别人的连接无故断掉
	boom := errors.New(`database "app" does not exist`)
	exec := &recordingExecutor{results: []error{boom}}
	if err := dropPostgresDatabase(context.Background(), exec, "app"); !errors.Is(err, boom) {
		t.Fatalf("error = %v, want the original one", err)
	}
	if len(exec.statements) != 1 {
		t.Fatalf("statements = %v, want only the drop", exec.statements)
	}
}

func TestBuildRenameTableSQL(t *testing.T) {
	cases := []struct {
		name     string
		dbType   string
		database string
		oldName  string
		newName  string
		want     string
	}{
		{
			name:     "mysql qualifies target with database",
			dbType:   "mysql",
			database: "shop",
			oldName:  "orders",
			newName:  "orders_v2",
			want:     "RENAME TABLE `shop`.`orders` TO `shop`.`orders_v2`",
		},
		{
			name:     "tidb uses mysql family syntax",
			dbType:   "tidb",
			database: "shop",
			oldName:  "orders",
			newName:  "orders_v2",
			want:     "RENAME TABLE `shop`.`orders` TO `shop`.`orders_v2`",
		},
		{
			name:     "pg keeps new name unqualified inside original schema",
			dbType:   "postgresql",
			database: "app",
			oldName:  "billing.invoices",
			newName:  "invoices_2026",
			want:     `ALTER TABLE "billing"."invoices" RENAME TO "invoices_2026"`,
		},
		{
			name:     "sqlserver uses sp_rename",
			dbType:   "sqlserver",
			database: "app",
			oldName:  "dbo.users",
			newName:  "accounts",
			want:     "EXEC sp_rename '[dbo].[users]', 'accounts'",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := buildRenameTableSQL(tc.dbType, tc.database, tc.oldName, tc.newName); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func contains(s, substr string) bool {
	return len(s) >= len(substr) && (s == substr || indexOf(s, substr) >= 0)
}

func indexOf(s, substr string) int {
	for i := 0; i+len(substr) <= len(s); i++ {
		if s[i:i+len(substr)] == substr {
			return i
		}
	}
	return -1
}
