package backend

import (
	"strings"
	"testing"

	"idblink/backend/api"
)

// 操作审计在只读连接上的两件事：
// 1. 写操作被只读守卫拦下时只记一条 blocked，绑定层不再重复记一条失败
// 2. 错误信息里的口令也要脱敏（驱动的报错会原样带回创建用户语句里的密码）
func TestAudit_ReadOnlyBlockIsNotDoubleCountedAndErrorsAreRedacted(t *testing.T) {
	app := newReadOnlyTestApp(t)
	_, port := startAppFakeRESP(t)
	ro := saveTestConnection(t, app, "valkey-ro-audit", true, func(in *ConnectionInput) {
		in.DbType = "valkey"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	if err := app.ConnectDatabase(ro.ID); err != nil {
		t.Fatalf("ConnectDatabase(ro): %v", err)
	}
	if err := app.ClearConnectionHistory(); err != nil {
		t.Fatalf("ClearConnectionHistory: %v", err)
	}

	_, err := app.RedisImportFile(ro.ID, api.RedisImportOptions{Path: "/tmp/whatever.json", DB: 0})
	mustBlock(t, err, "RedisImportFile on read-only")

	history, err := app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 1 {
		t.Fatalf("read-only block must produce exactly one audit record, got %d: %+v", len(history), history)
	}
	if history[0]["action"] != "blocked" {
		t.Fatalf("expected the blocked record, got %+v", history[0])
	}

	app.recordOpHistory(
		ro.ID, "db0", "nosql", "create user", 1, 0, false,
		`createUser failed: pwd: "hunter2" (password='S3cret!') for app`,
	)
	history, err = app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 2 {
		t.Fatalf("expected 2 audit records, got %d", len(history))
	}
	msg, _ := history[0]["error_message"].(string)
	if strings.Contains(msg, "hunter2") || strings.Contains(msg, "S3cret") {
		t.Fatalf("passwords leaked into the audit error message: %q", msg)
	}
	if !strings.Contains(msg, "***") {
		t.Fatalf("expected the password to be replaced with ***, got %q", msg)
	}
}
