package localdb

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// 旧库（没有 ssh_enabled 列）补上开关列时：填了 SSH 主机的连接按「开着隧道」回填，没填的是关闭。
// 回填只在补列时做一次——之后关掉开关的连接同样留着 SSH 配置，再跑迁移不能被改回开启
func TestRunMigrationsBackfillsSSHEnabledOnce(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "old.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	// 加 ssh_enabled 列之前的表结构
	_, err = db.Exec(`CREATE TABLE connections (
		id TEXT PRIMARY KEY, name TEXT NOT NULL, db_type TEXT NOT NULL, host TEXT NOT NULL,
		port INTEGER NOT NULL, username TEXT NOT NULL, database TEXT, group_id TEXT, color TEXT,
		ssh_host TEXT, ssh_port TEXT, ssh_username TEXT, ssh_auth_method TEXT, ssh_private_key_path TEXT,
		ssl_enabled TEXT, ssl_ca_path TEXT, ssl_cert_path TEXT, ssl_key_path TEXT, ssl_skip_verify TEXT,
		created_at TEXT NOT NULL, updated_at TEXT NOT NULL
	)`)
	if err != nil {
		t.Fatalf("create legacy table: %v", err)
	}
	legacy := map[string]*string{
		"tunneled": strPtr("jump.example.com"), // 老数据里填了 SSH 主机 = 一直走隧道
		"direct":   nil,
		"blank":    strPtr(""), // 空串等于没配
	}
	for id, host := range legacy {
		if _, err := db.Exec(`INSERT INTO connections
			(id, name, db_type, host, port, username, ssh_host, created_at, updated_at)
			VALUES (?, ?, 'mysql', '10.0.0.1', 3306, 'root', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
			id, id, host); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}

	for i := 0; i < 2; i++ {
		if err := RunMigrations(db); err != nil {
			t.Fatalf("migrations run %d: %v", i+1, err)
		}
	}
	repo := NewConnectionRepository(db)
	want := map[string]bool{"tunneled": true, "direct": false, "blank": false}
	for id, enabled := range want {
		conn, err := repo.GetByID(id)
		if err != nil || conn == nil {
			t.Fatalf("get %s: conn=%v err=%v", id, conn, err)
		}
		if conn.SSHEnabled != enabled {
			t.Fatalf("%s: ssh_enabled = %v, want %v", id, conn.SSHEnabled, enabled)
		}
	}

	// 关掉开关、配置留着；再跑迁移必须还是关着的
	tunneled, err := repo.GetByID("tunneled")
	if err != nil || tunneled == nil {
		t.Fatalf("get tunneled: %v", err)
	}
	tunneled.SSHEnabled = false
	if err := repo.Save(tunneled); err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := RunMigrations(db); err != nil {
		t.Fatalf("third migrations run: %v", err)
	}
	reloaded, err := repo.GetByID("tunneled")
	if err != nil || reloaded == nil {
		t.Fatalf("reload tunneled: %v", err)
	}
	if reloaded.SSHEnabled {
		t.Fatal("a tunnel the user switched off must not be switched back on by rerunning migrations")
	}
	if reloaded.SSHHost == nil || *reloaded.SSHHost != "jump.example.com" {
		t.Fatalf("switching the tunnel off must keep its configuration, got %v", reloaded.SSHHost)
	}
}
