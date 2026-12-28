package backend

import (
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"idblink/backend/db"
	"idblink/backend/localdb"
)

// ==================== 连接管理 ====================

// TestConnection 测试数据库连接
func (a *App) TestConnection(input ConnectionInput) error {
	connectArgs := db.ConnectArgs{
		DbType:   input.DbType,
		Host:     input.Host,
		Port:     input.Port,
		Username: input.Username,
		Password: "",
		Database: "",
		SSL: db.SSLArgs{
			Enabled:    input.SSLEnabled,
			CAPath:     strVal(input.SSLCAPath),
			CertPath:   strVal(input.SSLCertPath),
			KeyPath:    strVal(input.SSLKeyPath),
			SkipVerify: input.SSLSkipVerify,
		},
	}

	if input.Password != nil {
		connectArgs.Password = *input.Password
	}
	if input.Database != nil {
		connectArgs.Database = *input.Database
	}

	// SSH 隧道
	if input.SSHEnabled && input.SSHHost != nil && *input.SSHHost != "" {
		sshPort := 22
		if input.SSHPort != nil {
			sshPort = *input.SSHPort
		}
		tunnel, err := a.tunnel.StartTunnel(
			"test-"+input.Name,
			*input.SSHHost,
			sshPort,
			strVal(input.SSHUsername),
			strVal(input.SSHAuthMethod),
			strVal(input.SSHPassword),
			strVal(input.SSHPrivateKeyPath),
			strVal(input.SSHPassphrase),
			input.Host,
			input.Port,
		)
		if err != nil {
			return fmt.Errorf("SSH tunnel failed: %w", err)
		}
		defer a.tunnel.StopTunnel("test-" + input.Name)
		connectArgs.Host = "127.0.0.1"
		connectArgs.Port = tunnel.LocalPort()
	}

	tmpMgr := db.NewManager()
	defer tmpMgr.Disconnect("test-" + input.Name)

	err := tmpMgr.Connect("test-"+input.Name, connectArgs)
	if err != nil {
		return err
	}
	return nil
}

// connectArgsOf 把已存连接拼成直连参数（库密码由调用方解密后传入，nil = 不带密码）
func connectArgsOf(conn *localdb.DbConnection, password *string) db.ConnectArgs {
	connectArgs := db.ConnectArgs{
		DbType:   conn.DbType,
		Host:     conn.Host,
		Port:     conn.Port,
		Username: conn.Username,
		SSL: db.SSLArgs{
			Enabled:    conn.SSLEnabled != nil && *conn.SSLEnabled == "true",
			CAPath:     strVal(conn.SSLCAPath),
			CertPath:   strVal(conn.SSLCertPath),
			KeyPath:    strVal(conn.SSLKeyPath),
			SkipVerify: conn.SSLSkipVerify != nil && *conn.SSLSkipVerify == "true",
		},
	}
	if password != nil {
		connectArgs.Password = *password
	}
	if conn.Database != nil {
		connectArgs.Database = *conn.Database
	}
	return connectArgs
}

// viaSSHTunnel 连接启用了 SSH 隧道时，以 key 开一条隧道并把参数改写成走本地端口；
// 返回的 stop 用来关隧道（没启用隧道时为 nil，参数原样返回）
func (a *App) viaSSHTunnel(key string, conn *localdb.DbConnection, connectArgs db.ConnectArgs) (db.ConnectArgs, func(), error) {
	// 只认开关：关掉开关时 SSH 配置还留着（关掉不清空），不能拿「有没有 SSH 主机」当成要走隧道
	if !conn.SSHEnabled || conn.SSHHost == nil || *conn.SSHHost == "" {
		return connectArgs, nil, nil
	}
	sshPort := 22
	if conn.SSHPort != nil {
		if p, err := strconv.Atoi(*conn.SSHPort); err == nil {
			sshPort = p
		}
	}
	// SSH 凭据：从 connection_ssh_credentials 表获取（与 DB 密码分开加密存储）
	sshPassword, sshPassphrase, sshErr := a.storage.GetSSHCredentials(conn.ID)
	if sshErr != nil {
		slog.Warn(fmt.Sprintf("failed to load ssh credentials for %s: %v", conn.ID, sshErr))
	}
	tunnel, err := a.tunnel.StartTunnel(
		key,
		*conn.SSHHost,
		sshPort,
		strVal(conn.SSHUsername),
		strVal(conn.SSHAuthMethod),
		sshPassword,
		strVal(conn.SSHPrivateKeyPath),
		sshPassphrase,
		conn.Host,
		conn.Port,
	)
	if err != nil {
		return connectArgs, nil, err
	}
	connectArgs.Host = "127.0.0.1"
	connectArgs.Port = tunnel.LocalPort()
	return connectArgs, func() { _ = a.tunnel.StopTunnel(key) }, nil
}

// CheckSavedConnectionPassword 把 password 当库密码、其余沿用已存连接的配置（SSL、SSH 凭据）
// 试连一次：不保存，也不碰这个连接现有的连接池。MCP 的 create_connection 复用已有连接时，
// 先用它确认新密码能连上再替换——模型把密码抄错一位，不该把桌面端能用的连接改坏
func (a *App) CheckSavedConnectionPassword(connectionID string, password string) error {
	conn, _, err := a.storage.GetConnectionWithPassword(connectionID)
	if err != nil {
		return fmt.Errorf("failed to get connection: %w", err)
	}
	if conn == nil {
		return fmt.Errorf("connection not found")
	}
	key := "test-password-" + connectionID
	connectArgs, stopTunnel, err := a.viaSSHTunnel(key, conn, connectArgsOf(conn, &password))
	if err != nil {
		return fmt.Errorf("SSH tunnel failed: %w", err)
	}
	if stopTunnel != nil {
		defer stopTunnel()
	}
	tmpMgr := db.NewManager()
	defer tmpMgr.Disconnect(key)
	return tmpMgr.Connect(key, connectArgs)
}

// ConnectDatabase 连接到数据库（建立并保持连接）。
// 单飞（single-flight）：树展开/双击、查询 Tab 自动连接等可能并发触发同一连接，
// 后续调用等待首次尝试的结果复用，避免撞上 Manager.Connect 的 already exists 报错
// （此前表现为：第一次连接报错，重试立刻成功）。
func (a *App) ConnectDatabase(connectionID string) error {
	// 已持写锁，直接读 map（isActiveConn 会再抢 RLock，形成自死锁）
	a.connMu.Lock()
	if a.activeConns[connectionID] {
		a.connMu.Unlock()
		return nil
	}
	if flight, ok := a.connectFlights[connectionID]; ok {
		a.connMu.Unlock()
		<-flight.done
		// 首次尝试已把连接置为活跃则视为成功；否则返回首次的错误
		if flight.err == nil && a.isActiveConn(connectionID) {
			return nil
		}
		return flight.err
	}
	flight := &connectFlight{done: make(chan struct{})}
	a.connectFlights[connectionID] = flight
	a.connMu.Unlock()

	err := a.doConnectDatabase(connectionID)
	flight.err = err
	close(flight.done)

	a.connMu.Lock()
	if a.connectFlights[connectionID] == flight {
		delete(a.connectFlights, connectionID)
	}
	a.connMu.Unlock()
	return err
}

// doConnectDatabase 执行真正的连接流程（调用方保证同一连接只有一条在途）
func (a *App) doConnectDatabase(connectionID string) error {
	start := time.Now()
	conn, password, err := a.storage.GetConnectionWithPassword(connectionID)
	if err != nil {
		return fmt.Errorf("failed to get connection: %w", err)
	}
	if conn == nil {
		return fmt.Errorf("connection not found")
	}
	// 诊断日志用：不含用户名/密码
	logConn := []any{"connection_id", connectionID, "db_type", conn.DbType, "host", conn.Host, "port", conn.Port}

	connectArgs := connectArgsOf(conn, password)

	// SSH 隧道
	connectArgs, stopTunnel, err := a.viaSSHTunnel(connectionID, conn, connectArgs)
	sshTunnelStarted := stopTunnel != nil
	if err != nil {
		slog.Warn("ssh tunnel failed", append(logConn, "ssh_host", *conn.SSHHost, "error", err)...)
		return fmt.Errorf("SSH tunnel failed: %w", err)
	}

	err = a.dbManager.Connect(connectionID, connectArgs)
	if err != nil {
		// DB 连接失败后清理已建立的 SSH 隧道，避免泄漏
		if stopTunnel != nil {
			stopTunnel()
		}
		slog.Warn("database connect failed", append(logConn, "ssh", sshTunnelStarted,
			"duration_ms", time.Since(start).Milliseconds(), "error", err)...)
		// 记录失败原因到操作日志（含错误信息与耗时），便于排查"首次连接失败"类问题
		a.recordOpHistory(connectionID, strVal(conn.Database), "connect", fmt.Sprintf("%s:%d", conn.Host, conn.Port), time.Since(start).Milliseconds(), 0, false, err.Error())
		// 检测密码错误
		errStr := err.Error()
		if strings.Contains(strings.ToLower(errStr), "password") ||
			strings.Contains(strings.ToLower(errStr), "auth") ||
			strings.Contains(errStr, "1045") ||
			strings.Contains(errStr, "28000") {
			return fmt.Errorf("PASSWORD_REQUIRED")
		}
		return err
	}

	a.setActiveConn(connectionID, true)
	a.recordOpHistory(connectionID, strVal(conn.Database), "connect", fmt.Sprintf("%s:%d", conn.Host, conn.Port), time.Since(start).Milliseconds(), 0, true, "")
	slog.Info("database connected", append(logConn, "ssh", sshTunnelStarted,
		"duration_ms", time.Since(start).Milliseconds())...)
	return nil
}

// DisconnectDatabase 断开数据库连接
func (a *App) DisconnectDatabase(connectionID string) error {
	start := time.Now()
	_ = a.tunnel.StopTunnel(connectionID)
	err := a.dbManager.Disconnect(connectionID)
	a.setActiveConn(connectionID, false)
	defer a.fireConnectionsChanged()
	errMsg := ""
	if err != nil {
		errMsg = err.Error()
	}
	a.recordOpHistory(connectionID, "", "disconnect", "", time.Since(start).Milliseconds(), 0, err == nil, errMsg)
	if err != nil {
		return fmt.Errorf("connection %s not found or already disconnected", connectionID)
	}
	return nil
}

// CancelDatabaseConnect 取消进行中的连接（或断开刚完成的连接）。
// 网络不通时拨号会长时间等待，前端提供取消入口调用此方法立即中止。
func (a *App) CancelDatabaseConnect(connectionID string) error {
	_ = a.tunnel.StopTunnel(connectionID)
	a.setActiveConn(connectionID, false)
	return a.dbManager.CancelConnect(connectionID)
}

// GetConnectionPassword 获取连接的已存密码明文（供编辑时回显）。
// 仅在用户主动编辑某个连接时调用，列表接口 GetConnections 仍不返回密码。
// 密码以加密形式存储，此处解密后返回明文。
func (a *App) GetConnectionPassword(connectionID string) (string, error) {
	_, password, err := a.storage.GetConnectionWithPassword(connectionID)
	if err != nil {
		return "", fmt.Errorf("failed to get connection password: %w", err)
	}
	if password == nil {
		return "", nil
	}
	return *password, nil
}

// SSHCredentialsOutput 连接的已存 SSH 凭据（供编辑时回显）
type SSHCredentialsOutput struct {
	Password   string `json:"password"`
	Passphrase string `json:"passphrase"`
}

// GetConnectionSSHCredentials 获取连接的已存 SSH 密码与口令明文（供编辑时回显）。
// 与 DB 密码同一安全级别：加密存储、仅用户主动编辑该连接时按需解密返回。
func (a *App) GetConnectionSSHCredentials(connectionID string) (SSHCredentialsOutput, error) {
	sshPassword, sshPassphrase, err := a.storage.GetSSHCredentials(connectionID)
	if err != nil {
		return SSHCredentialsOutput{}, fmt.Errorf("failed to get ssh credentials: %w", err)
	}
	return SSHCredentialsOutput{Password: sshPassword, Passphrase: sshPassphrase}, nil
}

// GetConnections 获取所有连接
func (a *App) GetConnections() ([]ConnectionOutput, error) {
	conns, err := a.storage.GetConnections()
	if err != nil {
		return nil, fmt.Errorf("failed to get connections: %w", err)
	}

	result := make([]ConnectionOutput, len(conns))
	for i, conn := range conns {
		result[i] = ConnectionOutput{
			ID:                conn.ID,
			Name:              conn.Name,
			DbType:            conn.DbType,
			Host:              conn.Host,
			Port:              conn.Port,
			Username:          conn.Username,
			Database:          conn.Database,
			GroupID:           conn.GroupID,
			Color:             conn.Color,
			Status:            "disconnected",
			SSHEnabled:        conn.SSHEnabled,
			SSHHost:           conn.SSHHost,
			SSHUsername:       conn.SSHUsername,
			SSHAuthMethod:     conn.SSHAuthMethod,
			SSHPrivateKeyPath: conn.SSHPrivateKeyPath,
			SSLEnabled:        conn.SSLEnabled != nil && *conn.SSLEnabled == "true",
			SSLCaPath:         conn.SSLCAPath,
			SSLCertPath:       conn.SSLCertPath,
			SSLKeyPath:        conn.SSLKeyPath,
			SSLSkipVerify:     conn.SSLSkipVerify != nil && *conn.SSLSkipVerify == "true",
			Environment:       conn.Environment,
			ReadOnly:          conn.ReadOnly,
		}
		if conn.SSHPort != nil {
			if p, err := strconv.Atoi(*conn.SSHPort); err == nil {
				result[i].SSHPort = &p
			}
		}
		if a.isActiveConn(conn.ID) {
			result[i].Status = "connected"
		}
	}

	// 运行时去重：按 db_type+host+port+username 分组，合并 MCP 旧版 create_connection
	// 不做去重留下的历史脏数据（同一服务器一条"全量"、一条"固定"）。
	// 保留策略：优先保留 database 非空的"固定库"连接（信息更具体），
	// 同组内若多条都有 database 或都无 database，取第一条（按原顺序）。
	result = dedupeConnections(result)

	return result, nil
}

// dedupeConnections 按 db_type+host+port+username+environment+read_only 去重连接列表。
// 保留优先级：database 非空 > database 空；同优先级取第一条（保持原顺序）。
// 环境和只读标记也算进分组：同一台服务器存成「只读」「可写」两条是有意为之，不能被合并；
// MCP 旧版留下的重复连接这两个字段相同，照常合并。
func dedupeConnections(conns []ConnectionOutput) []ConnectionOutput {
	type groupKey struct {
		DbType      string
		Host        string
		Port        int
		Username    string
		Environment string
		ReadOnly    bool
	}
	// firstIdx: 该组第一个出现的位置（保持原顺序）；hasDBSeen: 该组是否已有带 database 的
	firstIdx := make(map[groupKey]int)
	hasDBSeen := make(map[groupKey]bool)
	out := make([]ConnectionOutput, 0, len(conns))

	for _, c := range conns {
		key := groupKey{DbType: c.DbType, Host: c.Host, Port: c.Port, Username: c.Username,
			Environment: c.Environment, ReadOnly: c.ReadOnly}
		hasDB := c.Database != nil && *c.Database != ""
		idx, seen := firstIdx[key]
		if !seen {
			// 首次出现：加入结果
			firstIdx[key] = len(out)
			hasDBSeen[key] = hasDB
			out = append(out, c)
			continue
		}
		// 已有同组：若新条目有 database 而旧条目无，替换旧条目（优先固定库）
		if hasDB && !hasDBSeen[key] {
			out[idx] = c
			hasDBSeen[key] = true
		}
	}
	return out
}

// SaveConnection 保存连接
func (a *App) SaveConnection(input ConnectionInput) (ConnectionOutput, error) {
	conn := &localdb.DbConnection{
		Name:        input.Name,
		DbType:      input.DbType,
		Host:        input.Host,
		Port:        input.Port,
		Username:    input.Username,
		Database:    input.Database,
		GroupID:     input.GroupID,
		Color:       input.Color,
		Environment: normalizeEnvironment(input.Environment),
		ReadOnly:    input.ReadOnly,
	}

	// SSH 开关只决定连接时走不走隧道，配置本身不随开关清空：关着开关也照样存，
	// 以后打开开关就能直接用（2026-12-28 用户要求）
	conn.SSHEnabled = input.SSHEnabled
	conn.SSHHost = input.SSHHost
	if input.SSHPort != nil {
		p := fmt.Sprintf("%d", *input.SSHPort)
		conn.SSHPort = &p
	}
	conn.SSHUsername = input.SSHUsername
	conn.SSHAuthMethod = input.SSHAuthMethod
	conn.SSHPrivateKeyPath = input.SSHPrivateKeyPath

	sslEnabled := fmt.Sprintf("%t", input.SSLEnabled)
	conn.SSLEnabled = &sslEnabled
	conn.SSLCAPath = input.SSLCAPath
	conn.SSLCertPath = input.SSLCertPath
	conn.SSLKeyPath = input.SSLKeyPath
	sslSkipVerify := fmt.Sprintf("%t", input.SSLSkipVerify)
	conn.SSLSkipVerify = &sslSkipVerify

	var output ConnectionOutput
	// 编辑前的那份配置，用来判断这次修改有没有动到「连到哪里、怎么连」
	var previous *localdb.DbConnection
	var previousPassword *string
	if input.ID != "" {
		conn.ID = input.ID
		previous, previousPassword, _ = a.storage.GetConnectionWithPassword(input.ID)
		err := a.storage.UpdateConnection(input.ID, conn, input.Password)
		if err != nil {
			return output, fmt.Errorf("failed to update connection: %w", err)
		}
	} else {
		err := a.storage.SaveConnection(conn, input.Password)
		if err != nil {
			return output, fmt.Errorf("failed to save connection: %w", err)
		}
	}

	// 持久化 SSH 凭据（与 DB 密码分开加密存储）。
	// 编辑时未重新输入（两个字段均空 = 对话框不回显机密）则保留已存凭据，避免误清空；
	// SSH 开关关着时也照样存，理由同上。新建且没配 SSH 的连接不建这条凭据记录
	sshPass, sshPhrase := "", ""
	if input.SSHPassword != nil {
		sshPass = *input.SSHPassword
	}
	if input.SSHPassphrase != nil {
		sshPhrase = *input.SSHPassphrase
	}
	if (input.ID == "" && strVal(conn.SSHHost) != "") || sshPass != "" || sshPhrase != "" {
		if err := a.storage.SaveSSHCredentials(conn.ID, sshPass, sshPhrase); err != nil {
			return output, fmt.Errorf("failed to save ssh credentials: %w", err)
		}
	}

	// 连到哪里、怎么连变了：按旧配置建好的连接池和 SSH 隧道不能再留。留着的话「活跃」
	// 标记还在，下次展开直接复用旧连接池——改了地址、关掉隧道之后仍连着旧的，直到手动
	// 断开或重启应用（2026-12-28 西南铝 TDengine 关隧道后仍报旧隧道的错）。只改名字、
	// 颜色这类不影响连接的字段时连接保持不动
	if previous != nil &&
		(!sameConnectionTarget(previous, conn) || passwordChanged(input.Password, previousPassword)) {
		a.dropLiveConnection(input.ID)
	}

	output = ConnectionOutput{
		ID:                conn.ID,
		Name:              conn.Name,
		DbType:            conn.DbType,
		Host:              conn.Host,
		Port:              conn.Port,
		Username:          conn.Username,
		Database:          conn.Database,
		GroupID:           conn.GroupID,
		Color:             conn.Color,
		Status:            "disconnected",
		SSHEnabled:        conn.SSHEnabled,
		SSHHost:           conn.SSHHost,
		SSHUsername:       conn.SSHUsername,
		SSHAuthMethod:     conn.SSHAuthMethod,
		SSHPrivateKeyPath: conn.SSHPrivateKeyPath,
		SSLEnabled:        conn.SSLEnabled != nil && *conn.SSLEnabled == "true",
		SSLCaPath:         conn.SSLCAPath,
		SSLCertPath:       conn.SSLCertPath,
		SSLKeyPath:        conn.SSLKeyPath,
		SSLSkipVerify:     conn.SSLSkipVerify != nil && *conn.SSLSkipVerify == "true",
		Environment:       conn.Environment,
		ReadOnly:          conn.ReadOnly,
	}
	if conn.SSHPort != nil {
		if p, err := strconv.Atoi(*conn.SSHPort); err == nil {
			output.SSHPort = &p
		}
	}
	a.fireConnectionsChanged()
	return output, nil
}

// sameConnectionTarget 比较两份配置连的是不是同一个地方：只看会影响连接怎么建立的字段，
// 名字、分组、颜色、环境标签、只读标记不在其内
func sameConnectionTarget(a, b *localdb.DbConnection) bool {
	eq := func(x, y *string) bool { return strVal(x) == strVal(y) }
	return a.DbType == b.DbType && a.Host == b.Host && a.Port == b.Port &&
		a.Username == b.Username && eq(a.Database, b.Database) &&
		a.SSHEnabled == b.SSHEnabled &&
		eq(a.SSLEnabled, b.SSLEnabled) && eq(a.SSLCAPath, b.SSLCAPath) &&
		eq(a.SSLCertPath, b.SSLCertPath) && eq(a.SSLKeyPath, b.SSLKeyPath) &&
		eq(a.SSLSkipVerify, b.SSLSkipVerify) &&
		eq(a.SSHHost, b.SSHHost) && eq(a.SSHPort, b.SSHPort) &&
		eq(a.SSHUsername, b.SSHUsername) && eq(a.SSHAuthMethod, b.SSHAuthMethod) &&
		eq(a.SSHPrivateKeyPath, b.SSHPrivateKeyPath)
}

// passwordChanged 表单里带了密码、而且和已存的不一样。编辑对话框会把已存密码原样带回，
// 没改过的密码到这里是相等的
func passwordChanged(input, stored *string) bool {
	return input != nil && *input != "" && (stored == nil || *input != *stored)
}

// dropLiveConnection 断开某个连接现有的连接池、SSH 隧道和「活跃」标记（不记操作日志）。
// 连接配置被修改、连接被删除之后调用：这些都是按旧配置建的，留着的话下次使用直接复用
func (a *App) dropLiveConnection(connectionID string) {
	// 正在连接的先取消并等它收尾，否则它可能在下面清理完之后，又把按旧配置建的连接池登记回来
	_ = a.dbManager.CancelConnect(connectionID)
	a.connMu.Lock()
	flight, connecting := a.connectFlights[connectionID]
	a.connMu.Unlock()
	if connecting {
		<-flight.done
	}
	_ = a.tunnel.StopTunnel(connectionID)
	_ = a.dbManager.Disconnect(connectionID)
	_ = a.dbManager.CancelConnect(connectionID)
	a.setActiveConn(connectionID, false)
}

// DisconnectAllConnections 断开全部连接（托盘菜单入口）。
func (a *App) DisconnectAllConnections() error {
	a.disconnectAll()
	a.fireConnectionsChanged()
	return nil
}

// SetConnectionOptions 更新连接的环境标签与只读开关。只读保护读的是存储里的标记，
// 所以改完立即生效，不需要重连（连接树右键菜单的快捷开关用它）。
func (a *App) SetConnectionOptions(connectionID string, environment string, readOnly bool) error {
	if connectionID == "" {
		return fmt.Errorf("connection id is required")
	}
	env := normalizeEnvironment(environment)
	if err := a.storage.SetConnectionOptions(connectionID, env, readOnly); err != nil {
		return fmt.Errorf("failed to update connection options: %w", err)
	}
	slog.Info("connection options changed", "connection_id", connectionID, "environment", env, "read_only", readOnly)
	a.fireConnectionsChanged()
	return nil
}

// disconnectAll 关闭所有连接与 SSH 隧道（退出清理与托盘「断开全部」共用）。
func (a *App) disconnectAll() {
	if a.tunnel != nil {
		a.tunnel.CloseAll()
	}
	if a.dbManager != nil {
		for _, connID := range a.snapshotActiveConns() {
			_ = a.dbManager.Disconnect(connID)
			a.setActiveConn(connID, false)
		}
	}
}

// DeleteConnection 删除连接
func (a *App) DeleteConnection(id string) error {
	err := a.storage.DeleteConnection(id)
	if err == nil {
		// 连接删了，它占着的连接池和 SSH 隧道也要一起放掉
		a.dropLiveConnection(id)
		a.fireConnectionsChanged()
	}
	return err
}

// BatchDeleteConnections 批量删除连接
func (a *App) BatchDeleteConnections(ids []string) error {
	var deleted []string
	for _, id := range ids {
		if err := a.storage.DeleteConnection(id); err != nil {
			// 前面已经删掉的那些不能留着旧连接
			for _, done := range deleted {
				a.dropLiveConnection(done)
			}
			return fmt.Errorf("failed to delete connection %s: %w", id, err)
		}
		deleted = append(deleted, id)
	}
	for _, id := range deleted {
		a.dropLiveConnection(id)
	}
	a.fireConnectionsChanged()
	return nil
}

// ReorderConnections 重新排列连接顺序
func (a *App) ReorderConnections(orders map[string]int) error {
	return a.storage.UpdateSortOrders(orders)
}

// UpdateConnectionPassword 更新连接密码
func (a *App) UpdateConnectionPassword(connectionID string, password string) error {
	return a.storage.UpdateConnectionPassword(connectionID, password)
}

// GetGroups 获取所有分组
func (a *App) GetGroups() ([]GroupOutput, error) {
	groups, err := a.storage.GetGroups()
	if err != nil {
		return nil, fmt.Errorf("failed to get groups: %w", err)
	}

	result := make([]GroupOutput, len(groups))
	for i, g := range groups {
		result[i] = GroupOutput{
			ID:       g.ID,
			Name:     g.Name,
			Icon:     g.Icon,
			Color:    g.Color,
			ParentID: g.ParentID,
		}
	}
	return result, nil
}

// SaveGroup 保存分组
func (a *App) SaveGroup(input GroupInput) (GroupOutput, error) {
	group := &localdb.ConnectionGroup{
		ID:       input.ID,
		Name:     input.Name,
		Icon:     input.Icon,
		Color:    input.Color,
		ParentID: input.ParentID,
	}

	if group.ID == "" {
		group.ID = uuid.New().String()
	}

	err := a.storage.SaveGroup(group)
	if err != nil {
		return GroupOutput{}, fmt.Errorf("failed to save group: %w", err)
	}

	a.fireConnectionsChanged() // 分组影响托盘级联菜单结构
	return GroupOutput{
		ID:       group.ID,
		Name:     group.Name,
		Icon:     group.Icon,
		Color:    group.Color,
		ParentID: group.ParentID,
	}, nil
}

// DeleteGroup 删除分组
func (a *App) DeleteGroup(id string) error {
	if id == "default" {
		return fmt.Errorf("cannot delete default group")
	}
	err := a.storage.DeleteGroup(id)
	if err == nil {
		a.fireConnectionsChanged()
	}
	return err
}

// ensureConnected 确保指定连接已建立（含自动 ping + 重连）。
// TTL 内刚确认过连通（Ping 成功或查询成功）则跳过 Ping——远端库每个 Ping
// 都是一次完整网络往返，逐查询 Ping 会让小查询固定开销翻倍。
func (a *App) ensureConnected(connectionID string) error {
	if a.isActiveConn(connectionID) {
		if a.connRecentlyAlive(connectionID) {
			return nil
		}
		// 连接标记为活跃，但需验证实际连通性
		pingErr := a.dbManager.Ping(connectionID)
		if pingErr == nil {
			a.markConnAlive(connectionID)
			return nil
		}
		// Ping 失败，尝试断开后重连
		slog.Warn(fmt.Sprintf("connection %s ping failed, attempting reconnect: %v", connectionID, pingErr))
		_ = a.dbManager.Disconnect(connectionID)
		a.setActiveConn(connectionID, false)
	}
	return a.ConnectDatabase(connectionID)
}
