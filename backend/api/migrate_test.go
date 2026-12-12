package api

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"idblink/backend/db"
	"idblink/backend/models"
)

func TestBuildCreateTableSQL_QualifiedRef(t *testing.T) {
	ref := buildTableRef("users", "shop_b", "mysql")
	if ref != "`shop_b`.`users`" {
		t.Fatalf("unexpected mysql table ref: %s", ref)
	}
	ddl := buildCreateTableSQL(ref, []models.ColumnInfo{
		{ColumnName: "id", DataType: "bigint", IsNullable: "NO"},
		{ColumnName: "name", DataType: "varchar(64)", IsNullable: "YES"},
	}, "mysql")
	if !strings.HasPrefix(ddl, "CREATE TABLE `shop_b`.`users` (") {
		t.Fatalf("expected qualified CREATE TABLE, got:\n%s", ddl)
	}
}

func TestExecuteMigration_CrossSQLiteConnections(t *testing.T) {
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "src.sqlite")
	tgtPath := filepath.Join(dir, "tgt.sqlite")

	srcRaw, err := sql.Open("sqlite", srcPath)
	if err != nil {
		t.Fatalf("open src: %v", err)
	}
	defer srcRaw.Close()
	if _, err := srcRaw.Exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL); INSERT INTO items VALUES (1, 'A'), (2, 'B');`); err != nil {
		t.Fatalf("seed src: %v", err)
	}
	tgtRaw, err := sql.Open("sqlite", tgtPath)
	if err != nil {
		t.Fatalf("open tgt: %v", err)
	}
	defer tgtRaw.Close()

	mgr := db.NewManager()
	if err := mgr.Connect("src", db.ConnectArgs{DbType: "sqlite", Database: srcPath}); err != nil {
		t.Fatalf("connect src: %v", err)
	}
	defer mgr.Disconnect("src")
	if err := mgr.Connect("tgt", db.ConnectArgs{DbType: "sqlite", Database: tgtPath}); err != nil {
		t.Fatalf("connect tgt: %v", err)
	}
	defer mgr.Disconnect("tgt")

	h := NewHandler(mgr, nil)

	// 1. Preview
	prevBody, _ := json.Marshal(GetMigrationPreviewRequest{
		SourceConnID:   "src",
		TargetConnID:   "tgt",
		Database:       "main",
		TargetDatabase: "main",
		Tables:         []string{"items"},
	})
	rec := httptest.NewRecorder()
	h.GetMigrationPreview(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(prevBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("preview status %d: %s", rec.Code, rec.Body.String())
	}
	var prev MigrationPreview
	if err := json.Unmarshal(rec.Body.Bytes(), &prev); err != nil {
		t.Fatalf("decode preview: %v", err)
	}
	if len(prev.Tables) != 1 || prev.Tables[0].RowCount != 2 {
		t.Fatalf("unexpected preview: %+v", prev)
	}

	// 2. Execute
	execBody, _ := json.Marshal(ExecuteMigrationRequest{
		SourceConnID:   "src",
		TargetConnID:   "tgt",
		Database:       "main",
		TargetDatabase: "main",
		Tables:         []string{"items"},
		Options: MigrationOptions{
			CreateTable:  true,
			DropExisting: true,
			BatchSize:    100,
		},
	})
	rec2 := httptest.NewRecorder()
	h.ExecuteMigration(rec2, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(execBody)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("migrate status %d: %s", rec2.Code, rec2.Body.String())
	}
	var res MigrationResult
	if err := json.Unmarshal(rec2.Body.Bytes(), &res); err != nil {
		t.Fatalf("decode result: %v", err)
	}
	if !res.Success || res.TotalRows != 2 {
		t.Fatalf("unexpected migration result: %+v", res)
	}

	var gotCount int
	if err := tgtRaw.QueryRow("SELECT COUNT(*) FROM items").Scan(&gotCount); err != nil || gotCount != 2 {
		t.Fatalf("target row count = %d, err = %v", gotCount, err)
	}
}
