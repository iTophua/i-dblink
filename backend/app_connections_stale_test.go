package backend

import (
	"context"
	"database/sql"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"idblink/backend/api"
	"idblink/backend/db"
	"idblink/backend/internal/sshtest"
	"idblink/backend/localdb"

	"golang.org/x/crypto/ssh"
)

// newSQLiteFile 建一个只有一张表的 SQLite 库文件
func newSQLiteFile(t *testing.T, table string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), table+".db")
	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open %s: %v", path, err)
	}
	defer database.Close()
	if _, err := database.Exec("CREATE TABLE " + table + " (id INTEGER PRIMARY KEY)"); err != nil {
		t.Fatalf("create table in %s: %v", path, err)
	}
	return path
}

// sqliteInput 一条指向 file 的 SQLite 连接
func sqliteInput(id, name, file string) ConnectionInput {
	return ConnectionInput{ID: id, Name: name, DbType: "sqlite", Host: "localhost", Database: strPtr(file)}
}

// connectSQLite 存一条连接并连上（SQLite 不需要任何服务）
func connectSQLite(t *testing.T, app *App, input ConnectionInput) ConnectionOutput {
	t.Helper()
	saved, err := app.SaveConnection(input)
	if err != nil {
		t.Fatalf("save connection: %v", err)
	}
	if err := app.ConnectDatabase(saved.ID); err != nil {
		t.Fatalf("connect: %v", err)
	}
	return saved
}

// tablesOf 列出这个连接当前连着的库里的表，用它判断连接池指向哪个库文件
func tablesOf(t *testing.T, app *App, connectionID string) string {
	t.Helper()
	exec, err := app.dbManager.GetExecutor(connectionID, "")
	if err != nil {
		t.Fatalf("get executor: %v", err)
	}
	rows, err := exec.QueryContext(context.Background(),
		"SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
	if err != nil {
		t.Fatalf("query sqlite_master: %v", err)
	}
	defer rows.Close()
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan: %v", err)
		}
		tables = append(tables, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	return strings.Join(tables, ",")
}

func requireDropped(t *testing.T, app *App, connectionID string, what string) {
	t.Helper()
	if app.isActiveConn(connectionID) {
		t.Fatalf("%s: the connection must not stay active", what)
	}
	if _, err := app.dbManager.GetConnectArgs(connectionID); err == nil {
		t.Fatalf("%s: the pool built for the old configuration must be closed", what)
	}
}

// 编辑连接改了目标：旧连接池必须作废，再展开时按新配置重连。
// 2026-12-28 之前「活跃」标记和旧连接池都留着，展开时 ConnectDatabase 直接返回成功，
// 查询一直发往旧地址
func TestSaveConnectionDropsStalePoolWhenTargetChanges(t *testing.T) {
	app := newReadOnlyTestApp(t)
	saved := connectSQLite(t, app, sqliteInput("", "stale", newSQLiteFile(t, "old_table")))
	if got := tablesOf(t, app, saved.ID); got != "old_table" {
		t.Fatalf("before edit: tables = %q, want old_table", got)
	}

	edited := sqliteInput(saved.ID, "stale", newSQLiteFile(t, "new_table"))
	if _, err := app.SaveConnection(edited); err != nil {
		t.Fatalf("save edited connection: %v", err)
	}
	requireDropped(t, app, saved.ID, "after changing the target")

	if err := app.ConnectDatabase(saved.ID); err != nil {
		t.Fatalf("reconnect: %v", err)
	}
	if got := tablesOf(t, app, saved.ID); got != "new_table" {
		t.Fatalf("after edit: tables = %q, want new_table", got)
	}
}

// 只改名字、颜色这类不影响连接的字段：连接保持不动
func TestSaveConnectionKeepsSessionWhenOnlyLabelChanges(t *testing.T) {
	app := newReadOnlyTestApp(t)
	file := newSQLiteFile(t, "kept_table")
	saved := connectSQLite(t, app, sqliteInput("", "before", file))

	renamed := sqliteInput(saved.ID, "after", file)
	renamed.Color = strPtr("#ff0000")
	if _, err := app.SaveConnection(renamed); err != nil {
		t.Fatalf("rename connection: %v", err)
	}
	if !app.isActiveConn(saved.ID) {
		t.Fatal("renaming must not drop the connection")
	}
	if got := tablesOf(t, app, saved.ID); got != "kept_table" {
		t.Fatalf("after rename: tables = %q, want kept_table", got)
	}
}

// startTunnelAsApp 按 viaSSHTunnel 的做法，把一条隧道起在连接 ID 下（SSH 服务器是进程内的替身）
func startTunnelAsApp(t *testing.T, app *App, connectionID, sshAddr, target string) *api.SSHTunnel {
	t.Helper()
	sshHost, sshPortStr, err := net.SplitHostPort(sshAddr)
	if err != nil {
		t.Fatalf("split %q: %v", sshAddr, err)
	}
	sshPort, _ := strconv.Atoi(sshPortStr)
	targetHost, targetPortStr, err := net.SplitHostPort(target)
	if err != nil {
		t.Fatalf("split %q: %v", target, err)
	}
	targetPort, _ := strconv.Atoi(targetPortStr)
	tunnel, err := app.tunnel.StartTunnel(
		connectionID, sshHost, sshPort, "user", "password", "pw", "", "", targetHost, targetPort,
	)
	if err != nil {
		t.Fatalf("start tunnel: %v", err)
	}
	return tunnel
}

// 连着的时候把 SSH 隧道关掉再保存（西南铝 TDengine 的场景）：旧隧道和按旧配置建的连接都要作废。
// 隧道后面的真实数据库用 SQLite 连接池代替，这里只看隧道和连接状态的去留
func TestSaveConnectionClosesTunnelWhenTunnelIsDisabled(t *testing.T) {
	app := newReadOnlyTestApp(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer target.Close()
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		sshtest.Forward(newChan, target.Listener.Addr().String())
	})

	file := newSQLiteFile(t, "via_tunnel")
	sshHost, sshPortStr, _ := net.SplitHostPort(sshAddr)
	sshPort, _ := strconv.Atoi(sshPortStr)
	withTunnel := sqliteInput("", "tunneled", file)
	withTunnel.SSHEnabled = true
	withTunnel.SSHHost = strPtr(sshHost)
	withTunnel.SSHPort = &sshPort
	withTunnel.SSHUsername = strPtr("user")
	withTunnel.SSHAuthMethod = strPtr("password")
	saved, err := app.SaveConnection(withTunnel)
	if err != nil {
		t.Fatalf("save tunneled connection: %v", err)
	}
	tunnel := startTunnelAsApp(t, app, saved.ID, sshAddr, target.Listener.Addr().String())
	localAddr := "127.0.0.1:" + strconv.Itoa(tunnel.LocalPort())
	if err := app.dbManager.Connect(saved.ID, db.ConnectArgs{DbType: "sqlite", Database: file}); err != nil {
		t.Fatalf("connect: %v", err)
	}
	app.setActiveConn(saved.ID, true)

	// 编辑：关掉隧道，其余不变
	if _, err := app.SaveConnection(sqliteInput(saved.ID, "tunneled", file)); err != nil {
		t.Fatalf("save connection without tunnel: %v", err)
	}
	requireDropped(t, app, saved.ID, "after disabling the tunnel")
	if app.tunnel.GetTunnel(saved.ID) != nil {
		t.Fatal("the tunnel must be closed once it is disabled")
	}
	if conn, err := net.DialTimeout("tcp", localAddr, time.Second); err == nil {
		_ = conn.Close()
		t.Fatalf("the old tunnel's local listener %s is still accepting connections", localAddr)
	}
}

// 删除一个连着的连接：它的连接池和隧道一起放掉
func TestDeleteConnectionDropsLivePoolAndTunnel(t *testing.T) {
	app := newReadOnlyTestApp(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer target.Close()
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		sshtest.Forward(newChan, target.Listener.Addr().String())
	})
	file := newSQLiteFile(t, "deleted_table")
	saved, err := app.SaveConnection(sqliteInput("", "doomed", file))
	if err != nil {
		t.Fatalf("save connection: %v", err)
	}
	startTunnelAsApp(t, app, saved.ID, sshAddr, target.Listener.Addr().String())
	if err := app.dbManager.Connect(saved.ID, db.ConnectArgs{DbType: "sqlite", Database: file}); err != nil {
		t.Fatalf("connect: %v", err)
	}
	app.setActiveConn(saved.ID, true)

	if err := app.DeleteConnection(saved.ID); err != nil {
		t.Fatalf("delete connection: %v", err)
	}
	requireDropped(t, app, saved.ID, "after deleting the connection")
	if app.tunnel.GetTunnel(saved.ID) != nil {
		t.Fatal("the deleted connection's tunnel must be closed")
	}
}

func TestSameConnectionTarget(t *testing.T) {
	base := func() *localdb.DbConnection {
		return &localdb.DbConnection{
			DbType: "mysql", Host: "10.0.0.1", Port: 3306, Username: "app", Database: strPtr("shop"),
			SSLEnabled: strPtr("false"), SSLSkipVerify: strPtr("false"),
			SSHHost: strPtr("jump"), SSHPort: strPtr("22"), SSHUsername: strPtr("ops"), SSHAuthMethod: strPtr("password"),
		}
	}
	// 动到这些字段 = 连接方式变了
	targetFields := map[string]func(c *localdb.DbConnection){
		"db_type":     func(c *localdb.DbConnection) { c.DbType = "postgresql" },
		"host":        func(c *localdb.DbConnection) { c.Host = "10.0.0.2" },
		"port":        func(c *localdb.DbConnection) { c.Port = 3307 },
		"username":    func(c *localdb.DbConnection) { c.Username = "dba" },
		"database":    func(c *localdb.DbConnection) { c.Database = strPtr("report") },
		"ssl_enabled": func(c *localdb.DbConnection) { c.SSLEnabled = strPtr("true") },
		"ssl_ca_path": func(c *localdb.DbConnection) { c.SSLCAPath = strPtr("/tmp/ca.pem") },
		"ssl_skip":    func(c *localdb.DbConnection) { c.SSLSkipVerify = strPtr("true") },
		"ssh_host":    func(c *localdb.DbConnection) { c.SSHHost = strPtr("other-jump") },
		"ssh_port":    func(c *localdb.DbConnection) { c.SSHPort = strPtr("2222") },
		"ssh_user":    func(c *localdb.DbConnection) { c.SSHUsername = strPtr("root") },
		"ssh_auth":    func(c *localdb.DbConnection) { c.SSHAuthMethod = strPtr("key") },
		"ssh_disabled": func(c *localdb.DbConnection) {
			c.SSHHost, c.SSHPort, c.SSHUsername, c.SSHAuthMethod = nil, nil, nil, nil
		},
		"ssl_disabled":  func(c *localdb.DbConnection) { c.SSLEnabled, c.SSLSkipVerify = nil, nil },
		"ssh_key_added": func(c *localdb.DbConnection) { c.SSHPrivateKeyPath = strPtr("/tmp/id_ed25519") },
		"ssh_switched":  func(c *localdb.DbConnection) { c.SSHEnabled = true },
	}
	for name, change := range targetFields {
		previous, next := base(), base()
		change(next)
		if sameConnectionTarget(previous, next) {
			t.Errorf("%s: changing it must count as a different target", name)
		}
	}

	// 这些字段不影响连接怎么建立
	labelFields := map[string]func(c *localdb.DbConnection){
		"name":        func(c *localdb.DbConnection) { c.Name = "renamed" },
		"group":       func(c *localdb.DbConnection) { c.GroupID = strPtr("g2") },
		"color":       func(c *localdb.DbConnection) { c.Color = strPtr("#00ff00") },
		"environment": func(c *localdb.DbConnection) { c.Environment = "prod" },
		"read_only":   func(c *localdb.DbConnection) { c.ReadOnly = true },
		"sort_order":  func(c *localdb.DbConnection) { c.SortOrder = 7 },
	}
	for name, change := range labelFields {
		previous, next := base(), base()
		change(next)
		if !sameConnectionTarget(previous, next) {
			t.Errorf("%s: must not count as a different target", name)
		}
	}
}

func TestPasswordChanged(t *testing.T) {
	cases := map[string]struct {
		input  *string
		stored *string
		want   bool
	}{
		"not provided":        {nil, strPtr("secret"), false},
		"left empty":          {strPtr(""), strPtr("secret"), false},
		"sent back unchanged": {strPtr("secret"), strPtr("secret"), false},
		"replaced":            {strPtr("new-secret"), strPtr("secret"), true},
		"nothing stored":      {strPtr("secret"), nil, true},
	}
	for name, c := range cases {
		if got := passwordChanged(c.input, c.stored); got != c.want {
			t.Errorf("%s: passwordChanged = %v, want %v", name, got, c.want)
		}
	}
}

// tunneledInput 一条带完整 SSH 配置的连接（开关按参数），库用 SQLite
func tunneledInput(t *testing.T, id string, enabled bool) ConnectionInput {
	t.Helper()
	sshPort := 2222
	in := sqliteInput(id, "tunneled", newSQLiteFile(t, "tunnel_table"))
	in.SSHEnabled = enabled
	in.SSHHost = strPtr("jump.example.com")
	in.SSHPort = &sshPort
	in.SSHUsername = strPtr("ops")
	in.SSHAuthMethod = strPtr("password")
	in.SSHPassword = strPtr("ssh-secret")
	return in
}

// storedConnection 从连接列表里找出这条连接
func storedConnection(t *testing.T, app *App, id string) ConnectionOutput {
	t.Helper()
	all, err := app.GetConnections()
	if err != nil {
		t.Fatalf("list connections: %v", err)
	}
	for _, c := range all {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("connection %s not found in the list", id)
	return ConnectionOutput{}
}

// 关掉 SSH 开关再保存：SSH 配置和密码都原样留着，只是开关是关的；再打开开关就恢复
func TestSaveConnectionKeepsSSHConfigWhenDisabled(t *testing.T) {
	app := newReadOnlyTestApp(t)

	saved, err := app.SaveConnection(tunneledInput(t, "", false))
	if err != nil {
		t.Fatalf("save disabled tunnel: %v", err)
	}
	checkKept := func(what string, c ConnectionOutput) {
		t.Helper()
		if c.SSHHost == nil || *c.SSHHost != "jump.example.com" {
			t.Fatalf("%s: ssh host = %v, want jump.example.com", what, c.SSHHost)
		}
		if c.SSHPort == nil || *c.SSHPort != 2222 || c.SSHUsername == nil || *c.SSHUsername != "ops" {
			t.Fatalf("%s: ssh port/user = %v / %v, want 2222 / ops", what, c.SSHPort, c.SSHUsername)
		}
	}
	off := storedConnection(t, app, saved.ID)
	if off.SSHEnabled {
		t.Fatal("the switch must be off right after saving with it off")
	}
	checkKept("switched off", off)
	if pass, _, err := app.storage.GetSSHCredentials(saved.ID); err != nil || pass != "ssh-secret" {
		t.Fatalf("the ssh password must be saved while the switch is off, got %q (err %v)", pass, err)
	}

	// 重新打开：只改开关，其余照旧
	if _, err := app.SaveConnection(tunneledInput(t, saved.ID, true)); err != nil {
		t.Fatalf("save enabled tunnel: %v", err)
	}
	on := storedConnection(t, app, saved.ID)
	if !on.SSHEnabled {
		t.Fatal("the switch must be on after saving with it on")
	}
	checkKept("switched on", on)
}

// 开关关着、配置还在：连接时不走隧道（不能拿「有没有 SSH 主机」当成要走隧道）
func TestDisabledTunnelIsNotStartedEvenWhenConfigured(t *testing.T) {
	app := newReadOnlyTestApp(t)
	saved, err := app.SaveConnection(tunneledInput(t, "", false))
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := app.ConnectDatabase(saved.ID); err != nil {
		t.Fatalf("connect: %v", err)
	}
	if app.tunnel.GetTunnel(saved.ID) != nil {
		t.Fatal("no tunnel may be started while the switch is off")
	}
	args, err := app.dbManager.GetConnectArgs(saved.ID)
	if err != nil {
		t.Fatalf("connect args: %v", err)
	}
	if args.Host != "localhost" || args.Port != 0 {
		t.Fatalf("the pool must point at the configured host, got %s:%d", args.Host, args.Port)
	}
}

// 旧版本导出的文件没有 ssh_enabled：那时填了 SSH 主机就是开着隧道；新版本导出的 false 要照认
func TestImportConnectionsReadsLegacySSHSwitch(t *testing.T) {
	app := newReadOnlyTestApp(t)
	const stamp = `"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"`
	legacy := `{"version":"1","groups":[],"connections":[
		{"id":"legacy-1","name":"legacy","db_type":"mysql","host":"10.0.0.1","port":3306,"username":"root","ssh_host":"jump.example.com",` + stamp + `},
		{"id":"current-1","name":"current","db_type":"mysql","host":"10.0.0.2","port":3306,"username":"root","ssh_enabled":false,"ssh_host":"jump.example.com",` + stamp + `}
	]}`
	imported, _, err := app.ImportConnections(legacy, false)
	if err != nil || imported != 2 {
		t.Fatalf("import: %d imported, err %v", imported, err)
	}
	if c := storedConnection(t, app, "legacy-1"); !c.SSHEnabled {
		t.Fatal("a legacy export with an ssh host means the tunnel was on")
	}
	if c := storedConnection(t, app, "current-1"); c.SSHEnabled || c.SSHHost == nil {
		t.Fatalf("an explicit ssh_enabled=false must stay off with its configuration kept: %+v", c)
	}
}
