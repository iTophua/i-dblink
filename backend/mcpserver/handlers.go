package mcpserver

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/mark3labs/mcp-go/mcp"

	"idblink/backend"
	"idblink/backend/api"
	"idblink/backend/db"
	"idblink/backend/models"
)

// ==================== 辅助函数 ====================

// MCP 返回体的 token 预算约束：超长字符串截断、行数默认上限。
const (
	mcpCellMaxChars   = 300 // 单元格字符串最大字符数，超出截断并标注原始长度
	mcpDefaultMaxRows = 100 // execute_query 默认返回行数
	mcpHardMaxRows    = 1000
)

// truncateCellStrings 就地截断行数据中的超长字符串。
// TEXT/JSON 列动辄数千字符，agent 通常只需开头预览；截断后附加原始长度提示。
func truncateCellStrings(rows [][]interface{}, maxChars int) {
	for _, row := range rows {
		for i, v := range row {
			s, ok := v.(string)
			if !ok {
				continue
			}
			r := []rune(s)
			if len(r) > maxChars {
				row[i] = string(r[:maxChars]) + fmt.Sprintf("…(truncated, %d chars total)", len(r))
			}
		}
	}
}

// argStr 从参数 map 中提取字符串，不存在返回空字符串。
func argStr(args map[string]any, key string) string {
	if v, ok := args[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

// argStrPtr 提取字符串指针，空值返回 nil。
func argStrPtr(args map[string]any, key string) *string {
	s := argStr(args, key)
	if s == "" {
		return nil
	}
	return &s
}

// argIntPtr 提取 *int（MCP 传来的 number 是 float64）。
func argIntPtr(args map[string]any, key string) *int {
	if v, ok := args[key]; ok {
		switch n := v.(type) {
		case float64:
			i := int(n)
			return &i
		case int:
			return &n
		case string:
			if parsed, err := strconv.Atoi(n); err == nil {
				return &parsed
			}
		}
	}
	return nil
}

// argInt 提取 int，不存在返回 default 值。
func argInt(args map[string]any, key string, def int) int {
	if p := argIntPtr(args, key); p != nil {
		return *p
	}
	return def
}

// argBool 提取布尔参数，不存在返回 default 值。
func argBool(args map[string]any, key string, def bool) bool {
	if v, ok := args[key]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
	}
	return def
}

// jsonResult 构造 JSON 结果（处理 error）。
func jsonResult(data any, err error, errMsg string) (*mcp.CallToolResult, error) {
	if err != nil {
		return mcp.NewToolResultErrorFromErr(errMsg, err), nil
	}
	return mcp.NewToolResultJSON(data)
}

// queryResultJSON 把查询结果作为工具结果返回。SQL 报错在 result.Error 里（err 只表示没执行到
// 数据库那一层），对调用方来说同样是失败：必须标成 isError，否则客户端按成功结果处理，
// 模型会把「主键冲突」读成「更新成功、影响 0 行」。结果体照常返回（里面有执行耗时等）
func queryResultJSON(result models.QueryResult, err error, errMsg string) (*mcp.CallToolResult, error) {
	res, resErr := jsonResult(result, err, errMsg)
	if resErr != nil {
		return nil, resErr
	}
	if err == nil && result.Error != "" {
		res.IsError = true
	}
	return res, nil
}

// timeoutCapSeconds 与后端的长操作上限一致：timeout_seconds 最多调到这么多，再长也由后端兜底
const timeoutCapSeconds = int(api.LongOpTimeout / time.Second)

// callContext 给本次调用的数据库操作定截止时间：不传 timeout_seconds 就沿用后端的长操作上限，
// 传了就按它提前取消（在执行的语句会被打断）。ctx 随客户端的取消通知一起取消，
// 用户在客户端点停止，数据库上的查询也跟着停
func callContext(ctx context.Context, args map[string]any) (context.Context, context.CancelFunc) {
	seconds := argInt(args, "timeout_seconds", 0)
	if seconds <= 0 {
		return context.WithCancel(ctx)
	}
	if seconds > timeoutCapSeconds {
		seconds = timeoutCapSeconds
	}
	return context.WithTimeout(ctx, time.Duration(seconds)*time.Second)
}

// jsonListResult 构造列表结果：数组包裹为 {"<key>": [...]}。
// MCP 规范要求 structuredContent 必须是 JSON object（record），
// 顶层数组会被严格客户端直接拒绝（"expected record, received array"），导致工具完全不可用。
func jsonListResult(key string, data any, err error, errMsg string) (*mcp.CallToolResult, error) {
	if err != nil {
		return mcp.NewToolResultErrorFromErr(errMsg, err), nil
	}
	return mcp.NewToolResultJSON(map[string]any{key: data})
}

// ==================== 连接管理 handlers ====================

// connectionSummary list_connections 的瘦身投影：agent 只需要定位连接的字段。
// 全量 ConnectionOutput（含 SSH/SSL 路径、颜色等）对调用方是纯 token 开销，
// 曾导致响应被客户端截断；需要完整字段时传 include_details=true。
type connectionSummary struct {
	ConnectionID string  `json:"connection_id"`
	Name         string  `json:"name"`
	DbType       string  `json:"db_type"`
	Host         string  `json:"host"`
	Port         int     `json:"port"`
	Username     string  `json:"username"`
	Database     *string `json:"database,omitempty"`
	Status       string  `json:"status"`
}

func connectionSummaries(conns []backend.ConnectionOutput) []connectionSummary {
	out := make([]connectionSummary, 0, len(conns))
	for _, c := range conns {
		out = append(out, connectionSummary{
			ConnectionID: c.ID,
			Name:         c.Name,
			DbType:       c.DbType,
			Host:         c.Host,
			Port:         c.Port,
			Username:     c.Username,
			Database:     c.Database,
			Status:       c.Status,
		})
	}
	return out
}

func (s *Server) handleListConnections(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	conns, err := s.app.GetConnections()
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to list connections", err), nil
	}

	// 内存过滤：按 name/host/db_type/username/database 模糊匹配
	search := strings.ToLower(strings.TrimSpace(argStr(req.GetArguments(), "search")))
	if search != "" {
		filtered := make([]backend.ConnectionOutput, 0, len(conns))
		for _, c := range conns {
			db := ""
			if c.Database != nil {
				db = *c.Database
			}
			if strings.Contains(strings.ToLower(c.Name), search) ||
				strings.Contains(strings.ToLower(c.Host), search) ||
				strings.Contains(strings.ToLower(c.DbType), search) ||
				strings.Contains(strings.ToLower(c.Username), search) ||
				strings.Contains(strings.ToLower(db), search) {
				filtered = append(filtered, c)
			}
		}
		conns = filtered
	}

	if v, ok := req.GetArguments()["include_details"].(bool); ok && v {
		return mcp.NewToolResultJSON(map[string]any{"connections": conns, "count": len(conns)})
	}
	return mcp.NewToolResultJSON(map[string]any{"connections": connectionSummaries(conns), "count": len(conns)})
}

// ==================== SSH 隧道参数 ====================

// sshArgKeys create/update/test_connection 的 SSH 参数名。
var sshArgKeys = []string{
	"ssh_enabled", "ssh_host", "ssh_port", "ssh_username",
	"ssh_auth_method", "ssh_password", "ssh_private_key_path", "ssh_passphrase",
}

// hasAnySSHArg 调用方是否显式传了任一 ssh_* 参数。
// update_connection 用它区分「不修改 SSH」（全部缺省）与「修改/关闭 SSH」。
func hasAnySSHArg(args map[string]any) bool {
	for _, key := range sshArgKeys {
		if _, ok := args[key]; ok {
			return true
		}
	}
	return false
}

// sshExplicitlyDisabled 是否显式传了 ssh_enabled=false。
func sshExplicitlyDisabled(args map[string]any) bool {
	v, ok := args["ssh_enabled"].(bool)
	return ok && !v
}

// sshInput SSH 参数的解析结果（空值 = 未提供）。
type sshInput struct {
	host       string
	port       *int
	username   *string
	authMethod string
	password   *string
	keyPath    *string
	passphrase *string
}

func parseSSHInput(args map[string]any) sshInput {
	in := sshInput{
		host:       argStr(args, "ssh_host"),
		port:       argIntPtr(args, "ssh_port"),
		authMethod: strings.ToLower(argStr(args, "ssh_auth_method")),
	}
	if v := argStr(args, "ssh_username"); v != "" {
		in.username = &v
	}
	if v := argStr(args, "ssh_password"); v != "" {
		in.password = &v
	}
	if v := argStr(args, "ssh_private_key_path"); v != "" {
		in.keyPath = &v
	}
	if v := argStr(args, "ssh_passphrase"); v != "" {
		in.passphrase = &v
	}
	return in
}

// resolveAuthMethod 决定认证方式：显式参数 > 本次提供了私钥路径/密码 > 已存配置 > 密码。
func resolveAuthMethod(in sshInput, existing *string) string {
	if in.authMethod != "" {
		return in.authMethod
	}
	switch {
	case in.keyPath != nil:
		return "key"
	case in.password != nil:
		return "password"
	case existing != nil && *existing != "":
		return *existing
	default:
		return "password"
	}
}

// validateSSHAuth 校验认证方式与必需字段，返回规范化后的认证方式。
func validateSSHAuth(authMethod string, keyPath *string) (string, error) {
	switch authMethod {
	case "password", "key":
	default:
		return "", fmt.Errorf("ssh_auth_method must be \"password\" or \"key\"")
	}
	if authMethod == "key" && (keyPath == nil || *keyPath == "") {
		return "", fmt.Errorf("ssh_private_key_path is required when ssh_auth_method is \"key\"")
	}
	return authMethod, nil
}

// applyNewSSH 写入新建连接（create/test）的 SSH 配置。
func applyNewSSH(in sshInput, input *backend.ConnectionInput) error {
	if in.host == "" {
		return fmt.Errorf("ssh_host is required to enable the SSH tunnel")
	}
	authMethod, err := validateSSHAuth(resolveAuthMethod(in, nil), in.keyPath)
	if err != nil {
		return err
	}
	input.SSHEnabled = true
	input.SSHHost = &in.host
	if in.port != nil && *in.port > 0 {
		input.SSHPort = in.port
	}
	input.SSHUsername = in.username
	input.SSHAuthMethod = &authMethod
	input.SSHPrivateKeyPath = in.keyPath
	input.SSHPassword = in.password
	input.SSHPassphrase = in.passphrase
	return nil
}

// applySSHUpdate 把 ssh_* 参数合并到已有连接。
// 语义：未传任何 ssh_* → 原样保留；ssh_enabled=false → 关闭隧道；
// 其余情况 → 启用隧道，未提供的字段沿用已存配置。
func applySSHUpdate(args map[string]any, input *backend.ConnectionInput, existing *backend.ConnectionOutput) error {
	if !hasAnySSHArg(args) {
		input.SSHEnabled = existing.SSHEnabled
		input.SSHHost = existing.SSHHost
		input.SSHPort = existing.SSHPort
		input.SSHUsername = existing.SSHUsername
		input.SSHAuthMethod = existing.SSHAuthMethod
		input.SSHPrivateKeyPath = existing.SSHPrivateKeyPath
		return nil
	}
	if sshExplicitlyDisabled(args) {
		// 只关开关，SSH 配置原样保留：以后只传 ssh_enabled=true 就能恢复隧道
		// （SaveConnection 收到哪些字段就存哪些，这里不带上的话会被存成空）
		input.SSHEnabled = false
		input.SSHHost = existing.SSHHost
		input.SSHPort = existing.SSHPort
		input.SSHUsername = existing.SSHUsername
		input.SSHAuthMethod = existing.SSHAuthMethod
		input.SSHPrivateKeyPath = existing.SSHPrivateKeyPath
		return nil
	}

	in := parseSSHInput(args)
	host := in.host
	if host == "" && existing.SSHHost != nil {
		host = *existing.SSHHost
	}
	if host == "" {
		return fmt.Errorf("ssh_host is required to enable the SSH tunnel")
	}

	keyPath := in.keyPath
	if keyPath == nil {
		keyPath = existing.SSHPrivateKeyPath
	}
	authMethod, err := validateSSHAuth(resolveAuthMethod(in, existing.SSHAuthMethod), keyPath)
	if err != nil {
		return err
	}

	input.SSHEnabled = true
	input.SSHHost = &host
	input.SSHPort = nil
	if in.port != nil && *in.port > 0 {
		input.SSHPort = in.port
	}
	if input.SSHPort == nil {
		input.SSHPort = existing.SSHPort
	}
	input.SSHUsername = in.username
	if input.SSHUsername == nil {
		input.SSHUsername = existing.SSHUsername
	}
	input.SSHAuthMethod = &authMethod
	input.SSHPrivateKeyPath = keyPath
	input.SSHPassword = in.password
	input.SSHPassphrase = in.passphrase
	return nil
}

// connectionInputFromExisting 用已存连接构造完整 ConnectionInput。
// SaveConnection 会整行覆盖连接配置，MCP 的局部更新必须带上未修改字段
// （分组、颜色、SSL/SSH 等），否则会被零值清空。
func connectionInputFromExisting(c backend.ConnectionOutput) backend.ConnectionInput {
	return backend.ConnectionInput{
		ID:                c.ID,
		Name:              c.Name,
		DbType:            c.DbType,
		Host:              c.Host,
		Port:              c.Port,
		Username:          c.Username,
		Database:          c.Database,
		GroupID:           c.GroupID,
		Color:             c.Color,
		SSHEnabled:        c.SSHEnabled,
		SSHHost:           c.SSHHost,
		SSHPort:           c.SSHPort,
		SSHUsername:       c.SSHUsername,
		SSHAuthMethod:     c.SSHAuthMethod,
		SSHPrivateKeyPath: c.SSHPrivateKeyPath,
		SSLEnabled:        c.SSLEnabled,
		SSLCAPath:         c.SSLCaPath,
		SSLCertPath:       c.SSLCertPath,
		SSLKeyPath:        c.SSLKeyPath,
		SSLSkipVerify:     c.SSLSkipVerify,
	}
}

// ==================== SSL 参数 ====================

var sslArgKeys = []string{
	"ssl_enabled", "ssl_ca_path", "ssl_cert_path", "ssl_key_path", "ssl_skip_verify",
}

// hasAnySSLArg 调用方是否显式传了任一 ssl_* 参数。
func hasAnySSLArg(args map[string]any) bool {
	for _, key := range sslArgKeys {
		if _, ok := args[key]; ok {
			return true
		}
	}
	return false
}

// sslRequested create 语义下是否要求启用 SSL（显式 true、证书路径或跳过校验）。
func sslRequested(args map[string]any) bool {
	if v, ok := args["ssl_enabled"].(bool); ok {
		return v
	}
	return argStr(args, "ssl_ca_path") != "" ||
		argStr(args, "ssl_cert_path") != "" ||
		argStr(args, "ssl_key_path") != "" ||
		argBool(args, "ssl_skip_verify", false)
}

// applyNewSSL 写入新建连接（create/test）的 SSL 配置。
// 传了任一 ssl_* 或 ssl_enabled=true 即启用。
func applyNewSSL(args map[string]any, input *backend.ConnectionInput) {
	enabled := argBool(args, "ssl_enabled", false)
	if !enabled {
		enabled = argStr(args, "ssl_ca_path") != "" ||
			argStr(args, "ssl_cert_path") != "" ||
			argStr(args, "ssl_key_path") != "" ||
			argBool(args, "ssl_skip_verify", false)
	}
	if !enabled {
		return
	}
	input.SSLEnabled = true
	if v := argStr(args, "ssl_ca_path"); v != "" {
		input.SSLCAPath = &v
	}
	if v := argStr(args, "ssl_cert_path"); v != "" {
		input.SSLCertPath = &v
	}
	if v := argStr(args, "ssl_key_path"); v != "" {
		input.SSLKeyPath = &v
	}
	input.SSLSkipVerify = argBool(args, "ssl_skip_verify", false)
}

// applySSLUpdate 合并 SSL 配置：未传任何 ssl_* → 原样保留；
// ssl_enabled=false → 关闭；其余情况启用并覆盖显式提供的字段。
func applySSLUpdate(args map[string]any, input *backend.ConnectionInput, existing *backend.ConnectionOutput) {
	if !hasAnySSLArg(args) {
		input.SSLEnabled = existing.SSLEnabled
		input.SSLCAPath = existing.SSLCaPath
		input.SSLCertPath = existing.SSLCertPath
		input.SSLKeyPath = existing.SSLKeyPath
		input.SSLSkipVerify = existing.SSLSkipVerify
		return
	}
	if v, ok := args["ssl_enabled"].(bool); ok && !v {
		input.SSLEnabled = false
		input.SSLCAPath = nil
		input.SSLCertPath = nil
		input.SSLKeyPath = nil
		input.SSLSkipVerify = false
		return
	}
	input.SSLEnabled = true
	if v := argStr(args, "ssl_ca_path"); v != "" {
		input.SSLCAPath = &v
	} else {
		input.SSLCAPath = existing.SSLCaPath
	}
	if v := argStr(args, "ssl_cert_path"); v != "" {
		input.SSLCertPath = &v
	} else {
		input.SSLCertPath = existing.SSLCertPath
	}
	if v := argStr(args, "ssl_key_path"); v != "" {
		input.SSLKeyPath = &v
	} else {
		input.SSLKeyPath = existing.SSLKeyPath
	}
	input.SSLSkipVerify = existing.SSLSkipVerify
	if v, ok := args["ssl_skip_verify"].(bool); ok {
		input.SSLSkipVerify = v
	}
}

func (s *Server) handleCreateConnection(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()

	name := argStr(args, "name")
	dbType := argStr(args, "db_type")
	host := argStr(args, "host")
	if name == "" || dbType == "" || host == "" {
		return mcp.NewToolResultError("name, db_type, and host are required"), nil
	}
	port := argInt(args, "port", 0)
	username := argStr(args, "username")
	database := argStrPtr(args, "database")
	password := argStr(args, "password")

	// SSH 隧道：ssh_host 非空或 ssh_enabled=true 即启用；ssh_enabled=false 显式走直连。
	sshRequested := argStr(args, "ssh_host") != "" || argBool(args, "ssh_enabled", false)
	if sshRequested && sshExplicitlyDisabled(args) {
		sshRequested = false
	}

	// 优先复用：同一服务器+账号（db_type+host+port+username）的连接已存在则复用，
	// database 仅作优先级参考，不参与身份判定（execute_query 可指定任意库）。
	existing, err := s.app.GetConnections()
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to check existing connections", err), nil
	}

	// port 未提供（0）时：优先继承同服务器+账号已有连接的端口，其次用库类型默认端口。
	// 避免因省略端口而复用失败、建出连不上的废连接（AI 客户端经常不知道端口）
	if port == 0 && dbType != "sqlite" {
		if hit := findConnectionByServerAccount(existing, dbType, host, username); hit != nil {
			port = hit.Port
		} else {
			port = defaultPortForDBType(dbType)
		}
	}

	if hit := findReusableConnection(existing, dbType, host, port, username, database); hit != nil {
		// 命中：传了新密码，先确认它连得上再换（用专用方法，避免覆盖现有 SSL/SSH/Name 等字段）。
		// 复用是悄悄发生的：模型把密码抄错一位，不能把桌面端能用的连接改坏
		if password != "" {
			if err := s.verifyPassword(hit.ID, password); err != nil {
				return mcp.NewToolResultError(fmt.Sprintf(
					"a connection to this server already exists (%s, id=%s) and the supplied password could not be verified: %v. "+
						"The saved password was kept. Omit password to reuse the connection as it is.",
					hit.Name, hit.ID, err)), nil
			}
			if err := s.app.UpdateConnectionPassword(hit.ID, password); err != nil {
				return mcp.NewToolResultErrorFromErr("failed to update connection password", err), nil
			}
		}
		// 本次要求走 SSH 或传了 SSL 配置：合并到已有连接，避免建出被去重逻辑隐藏的重复连接
		if sshRequested || sslRequested(args) {
			input := connectionInputFromExisting(*hit)
			if err := applySSHUpdate(args, &input, hit); err != nil {
				return mcp.NewToolResultError(err.Error()), nil
			}
			applySSLUpdate(args, &input, hit)
			conn, err := s.app.SaveConnection(input)
			if err != nil {
				return mcp.NewToolResultErrorFromErr("failed to update connection settings", err), nil
			}
			return s.connectionResult(conn.ID, conn)
		}
		return s.connectionResult(hit.ID, *hit)
	}

	// 无匹配：正常新建
	input := backend.ConnectionInput{
		Name:     name,
		DbType:   dbType,
		Host:     host,
		Port:     port,
		Username: username,
		Database: database,
	}
	if password != "" {
		input.Password = &password
	}
	if sshRequested {
		if err := applyNewSSH(parseSSHInput(args), &input); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
	}
	applyNewSSL(args, &input)

	conn, err := s.app.SaveConnection(input)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to create connection", err), nil
	}
	return s.connectionResult(conn.ID, conn)
}

// connectionResult 返回连接信息，附带其真实可用状态。
// MCP 调用查询时会自动建连（ensureConnected），所以"未连接"不代表不可用；
// 这里立即建立连接（幂等）让 status 字段反映真实状态，避免 AI 误判连接失败。
// 建连失败不阻塞创建——首次查询时会再次尝试并报出具体的凭证/网络错误。
func (s *Server) connectionResult(connID string, conn backend.ConnectionOutput) (*mcp.CallToolResult, error) {
	if s.app.ConnectDatabase(connID) == nil {
		conn.Status = "connected"
	}
	return mcp.NewToolResultJSON(conn)
}

// findConnectionByServerAccount 按 db_type+host+username 查找已有连接（端口不限）。
// 用于 port 未提供时继承同服务器已有连接的实际端口。
func findConnectionByServerAccount(
	conns []backend.ConnectionOutput,
	dbType, host, username string,
) *backend.ConnectionOutput {
	for i := range conns {
		c := &conns[i]
		if c.DbType == dbType && c.Host == host && c.Username == username {
			return c
		}
	}
	return nil
}

// defaultPortForDBType 各数据库类型的默认端口（port 未提供且无同服务器连接可继承时）
func defaultPortForDBType(dbType string) int {
	return db.DefaultPort(dbType)
}

// findReusableConnection 查找可复用的已存在连接（同一服务器+账号）。
// 身份匹配 = db_type + host + port + username（database 不参与身份判定，仅作优先级参考）。
// 多个匹配时按优先级挑一个：精确库（请求 X 且现有 X）> 通用连接（database=nil）> 其他指定库（兜底）。
// 返回 nil 表示无任何匹配，调用方应新建。
func findReusableConnection(
	conns []backend.ConnectionOutput,
	dbType, host string,
	port int,
	username string,
	database *string,
) *backend.ConnectionOutput {
	var general, anyMatch *backend.ConnectionOutput
	for i := range conns {
		c := &conns[i]
		if c.DbType != dbType || c.Host != host || c.Port != port || c.Username != username {
			continue
		}
		// 精确库命中：立即返回（最高优先级）
		if database != nil && c.Database != nil && *c.Database == *database {
			return c
		}
		// 通用连接（database=nil）：记为次优
		if c.Database == nil && general == nil {
			general = c
		}
		// 兜底：任意同服务器+账号匹配即可访问请求的库
		if anyMatch == nil {
			anyMatch = c
		}
	}
	// 优先通用连接（最灵活），其次任意兜底
	if general != nil {
		return general
	}
	return anyMatch
}

func (s *Server) handleUpdateConnection(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	// 先从存储取现有连接：SaveConnection 整行覆盖，必须以现有配置为底再叠参数，
	// 否则分组、颜色、SSL/SSH 等未传字段会被零值清空。
	existing, err := s.app.GetConnections()
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to get existing connections", err), nil
	}
	var current *backend.ConnectionOutput
	for i := range existing {
		if existing[i].ID == connID {
			current = &existing[i]
			break
		}
	}
	if current == nil {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s not found", connID)), nil
	}

	input := connectionInputFromExisting(*current)
	// 只覆盖用户显式提供的字段（空值 = 不修改）
	if v := argStr(args, "name"); v != "" {
		input.Name = v
	}
	if v := argStr(args, "db_type"); v != "" {
		input.DbType = v
	}
	if v := argStr(args, "host"); v != "" {
		input.Host = v
	}
	if p := argIntPtr(args, "port"); p != nil {
		input.Port = *p
	}
	if v := argStr(args, "username"); v != "" {
		input.Username = v
	}
	if v := argStr(args, "password"); v != "" {
		input.Password = &v
	}
	// 全量连接（未指定默认库）不允许收窄为单库连接：全量连接本可访问
	// 任意库（查询时带 database 参数即可），收窄只会降低能力且无法
	// 通过 MCP 恢复（update 无清空 database 的语义）
	if v := argStr(args, "database"); v != "" {
		if current.Database == nil {
			return mcp.NewToolResultError(
				"connection has no default database (full-server connection) and cannot be narrowed to a specific database. " +
					"Reuse it and pass the database parameter in query tools, or create a separate fixed-database connection."), nil
		}
		input.Database = &v
	}
	if err := applySSHUpdate(args, &input, current); err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	applySSLUpdate(args, &input, current)

	conn, err := s.app.SaveConnection(input)
	return jsonResult(conn, err, "failed to update connection")
}

func (s *Server) handleDeleteConnection(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	if err := s.app.DeleteConnection(connID); err != nil {
		return mcp.NewToolResultErrorFromErr("failed to delete connection", err), nil
	}
	return mcp.NewToolResultText(fmt.Sprintf("Connection %s deleted successfully", connID)), nil
}

func (s *Server) handleTestConnection(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()

	input := backend.ConnectionInput{
		DbType:   argStr(args, "db_type"),
		Host:     argStr(args, "host"),
		Port:     argInt(args, "port", 0),
		Username: argStr(args, "username"),
		Database: argStrPtr(args, "database"),
	}
	if pwd := argStr(args, "password"); pwd != "" {
		input.Password = &pwd
	}

	if input.DbType == "" || input.Host == "" {
		return mcp.NewToolResultError("db_type and host are required"), nil
	}

	// SSH 隧道：给了 ssh_host 或 ssh_enabled=true 时先建隧道再测试
	if argStr(args, "ssh_host") != "" || argBool(args, "ssh_enabled", false) {
		if err := applyNewSSH(parseSSHInput(args), &input); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
	}
	applyNewSSL(args, &input)

	if err := s.app.TestConnection(input); err != nil {
		return mcp.NewToolResultErrorFromErr("connection test failed", err), nil
	}
	return mcp.NewToolResultText("Connection test successful"), nil
}

// ==================== 查询 handlers ====================

func (s *Server) handleListDatabases(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	dbs, err := s.app.GetDatabases(connID)
	return jsonListResult("databases", dbs, err, "failed to list databases")
}

// tableSummary list_tables 的瘦身投影：agent 关心名称/类型/行数/注释。
// engine/尺寸/时间戳/排序规则对 MCP 调用方是 token 噪音（445 张表时差 3 倍体积），
// 需要完整定义时用 describe_table / get_table_ddl。
type tableSummary struct {
	TableName string  `json:"table_name"`
	TableType string  `json:"table_type"`
	Schema    string  `json:"schema,omitempty"`
	RowCount  *uint64 `json:"row_count,omitempty"`
	Comment   *string `json:"comment,omitempty"`
}

func tableSummaries(tables []models.TableInfo) []tableSummary {
	out := make([]tableSummary, 0, len(tables))
	for _, t := range tables {
		out = append(out, tableSummary{
			TableName: t.TableName,
			TableType: t.TableType,
			Schema:    t.Schema,
			RowCount:  t.RowCount,
			Comment:   t.Comment,
		})
	}
	return out
}

func (s *Server) handleListTables(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	result, err := s.app.GetTablesCategorized(connID, database, argStrPtr(args, "search"))
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to list tables", err), nil
	}
	schema := argStr(args, "schema")
	return mcp.NewToolResultJSON(map[string]any{
		"tables": tableSummaries(filterTablesBySchema(result.Tables, schema)),
		"views":  tableSummaries(filterTablesBySchema(result.Views, schema)),
	})
}

func (s *Server) handleDescribeTable(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	table := argStr(args, "table_name")
	if connID == "" || table == "" {
		return mcp.NewToolResultError("connection_id and table_name are required"), nil
	}

	database, schema, err := s.resolveScope(args)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}

	structure, err := s.app.GetTableStructureWithSchema(connID, table, database, schema)
	if err != nil {
		return jsonResult(nil, err, "failed to describe table")
	}

	// check constraints 尽力附加（驱动不支持时返回空，不阻塞整体结构）
	out := struct {
		models.TableStructure
		CheckConstraints []models.CheckConstraintInfo `json:"check_constraints"`
	}{
		TableStructure:   structure,
		CheckConstraints: []models.CheckConstraintInfo{},
	}
	if cc, cerr := s.app.GetCheckConstraintsWithSchema(connID, table, database, schema); cerr == nil {
		out.CheckConstraints = cc
	}
	return mcp.NewToolResultJSON(out)
}

func (s *Server) handleGetTableDDL(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	table := argStr(args, "table_name")
	if connID == "" || table == "" {
		return mcp.NewToolResultError("connection_id and table_name are required"), nil
	}

	database, schema, err := s.resolveScope(args)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}

	ddls, err := s.app.GetTableDDLWithSchema(connID, table, database, schema)
	return jsonListResult("ddls", ddls, err, "failed to get table DDL")
}

func (s *Server) handleExecuteQuery(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	sqlText := argStr(args, "sql")
	if connID == "" || sqlText == "" {
		return mcp.NewToolResultError("connection_id and sql are required"), nil
	}

	if db.IsRedisFamily(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is a Redis connection; use redis_read (read-only) or redis_execute instead of execute_query"), nil
	}
	if db.IsMongoDB(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is a MongoDB connection; use mongodb_find (read-only) or mongodb_execute instead of execute_query"), nil
	}
	if db.IsElasticsearch(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is an Elasticsearch connection; use es_search (read-only) or es_request instead of execute_query"), nil
	}
	if db.IsInfluxDB(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is an InfluxDB connection; use influx_query (read-only) or influx_write instead of execute_query"), nil
	}
	if db.IsMemcached(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is a Memcached connection; use memcached_read (read-only) or memcached_execute instead of execute_query"), nil
	}
	if db.IsCouchDB(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is a CouchDB connection; use couchdb_read (read-only) or couchdb_execute instead of execute_query"), nil
	}
	if db.IsMeilisearch(s.dbTypeOf(connID)) {
		return mcp.NewToolResultError("this is a Meilisearch connection; use meilisearch_search (read-only) or meilisearch_request instead of execute_query"), nil
	}

	// 安全检查：强制只读。按连接的方言判（字符串怎么转义、认不认 $tag$ 各库不同）
	if !IsReadOnlyQuery(s.dbTypeOf(connID), sqlText) {
		return mcp.NewToolResultError(
			"execute_query only allows a single read-only statement (SELECT, WITH ... SELECT, SHOW, DESCRIBE, TABLE, " +
				"EXPLAIN without ANALYZE). SELECT ... INTO, data-modifying CTEs, ANALYZE and USE are rejected. " +
				"For INSERT/UPDATE/DELETE/REPLACE, use execute_update; to switch database pass the database parameter."), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	// 行数上限：默认 100、硬上限 1000。防止 agent 无意中 SELECT 大表
	// 把调用方上下文撑爆；截断时结果带 truncated=true，调用方可用 LIMIT 细化。
	maxRows := argInt(args, "max_rows", mcpDefaultMaxRows)
	if maxRows <= 0 {
		maxRows = mcpDefaultMaxRows
	}
	if maxRows > mcpHardMaxRows {
		maxRows = mcpHardMaxRows
	}

	ctx, cancel := callContext(ctx, args)
	defer cancel()
	result, err := s.app.ExecuteQueryLimitedCtx(ctx, connID, sqlText, database, nil, maxRows, mcpTxSession)
	if err == nil {
		truncateCellStrings(result.Rows, mcpCellMaxChars)
	}
	return queryResultJSON(result, err, "query failed")
}

// ==================== 写操作 handlers ====================

func (s *Server) handleExecuteUpdate(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	sqlText := argStr(args, "sql")
	if connID == "" || sqlText == "" {
		return mcp.NewToolResultError("connection_id and sql are required"), nil
	}

	// 安全检查：仅允许 DML
	if !IsDMLStatement(s.dbTypeOf(connID), sqlText) {
		return mcp.NewToolResultError(
			"execute_update only allows a single INSERT, UPDATE, DELETE, REPLACE, or MERGE statement " +
				"(optionally starting with a WITH clause). " +
				"DDL (CREATE, DROP, ALTER, TRUNCATE) is not allowed."), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	ctx, cancel := callContext(ctx, args)
	defer cancel()
	result, err := s.app.ExecuteQueryCtx(ctx, connID, sqlText, database, nil, mcpTxSession)
	return queryResultJSON(result, err, "update failed")
}

// ==================== 元数据/DDL handlers ====================

func (s *Server) handleExecuteDDL(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	sqlText := argStr(args, "sql")
	if connID == "" || sqlText == "" {
		return mcp.NewToolResultError("connection_id and sql are required"), nil
	}

	// 安全检查：仅允许 DDL
	if !IsDDLStatement(s.dbTypeOf(connID), sqlText) {
		return mcp.NewToolResultError(
			"execute_ddl only allows a single schema statement (CREATE, DROP, ALTER, TRUNCATE, RENAME, GRANT, REVOKE, COMMENT). " +
				"For INSERT/UPDATE/DELETE/REPLACE, use execute_update; to call a stored procedure, use execute_procedure."), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	ctx, cancel := callContext(ctx, args)
	defer cancel()
	if err := s.app.ExecuteDDLCtx(ctx, connID, sqlText, database, mcpTxSession); err != nil {
		return mcp.NewToolResultErrorFromErr("DDL execution failed", err), nil
	}
	return mcp.NewToolResultJSON(map[string]any{"success": true, "message": "DDL executed successfully"})
}

// handleExecuteProcedure 调用存储过程。过程能返回结果集（PG 的 INOUT 参数、MySQL 的 SELECT），
// 所以走查询路径并限制行数；过程体里做了什么由数据库决定，这个工具只保证发出去的是一条
// CALL / EXEC / DO
func (s *Server) handleExecuteProcedure(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	sqlText := argStr(args, "sql")
	if connID == "" || sqlText == "" {
		return mcp.NewToolResultError("connection_id and sql are required"), nil
	}

	// 安全检查：只收过程调用
	if !IsProcedureCall(s.dbTypeOf(connID), sqlText) {
		return mcp.NewToolResultError(
			"execute_procedure only allows a single stored-procedure call: CALL name(args) (MySQL, PostgreSQL, Dameng, " +
				"Kingbase, Oracle), EXEC / EXECUTE name args (SQL Server), or DO $$ ... $$ (PostgreSQL anonymous block). " +
				"Anonymous blocks with semicolons in the body (BEGIN ... END;) and multiple statements are rejected — " +
				"run those from the SQL editor. For DML use execute_update, for DDL use execute_ddl."), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	ctx, cancel := callContext(ctx, args)
	defer cancel()
	result, err := s.app.ExecuteQueryLimitedCtx(ctx, connID, sqlText, database, nil, mcpHardMaxRows, mcpTxSession)
	if err == nil {
		truncateCellStrings(result.Rows, mcpCellMaxChars)
	}
	return queryResultJSON(result, err, "procedure call failed")
}

func (s *Server) handleListViews(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	// 复用 GetTablesCategorized，只返回 views 部分
	result, err := s.app.GetTablesCategorized(connID, database, nil)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to list views", err), nil
	}
	return mcp.NewToolResultJSON(viewsPayload(result.Views, argStr(args, "schema")))
}

// viewsPayload list_views 的返回体。和 list_tables 一样用瘦身投影：
// 引擎、尺寸、时间戳对调用方是 token 噪音，要看就 get_table_info
func viewsPayload(views []models.TableInfo, schema string) map[string]any {
	list := tableSummaries(filterTablesBySchema(views, schema))
	return map[string]any{"views": list, "count": len(list)}
}

func (s *Server) handleListProcedures(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	procs, err := s.app.GetProcedures(connID, database)
	return jsonListResult("procedures", procs, err, "failed to list procedures")
}

func (s *Server) handleGetProcedureBody(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	procName := argStr(args, "procedure_name")
	if connID == "" || procName == "" {
		return mcp.NewToolResultError("connection_id and procedure_name are required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	dbType := s.dbTypeOf(connID)
	body, err := s.app.GetProcedureBody(connID, qualifiedRoutineName(dbType, argStr(args, "schema"), procName), database)
	return routineBodyResult("procedure", procName, dbType, body, err)
}

func (s *Server) handleListFunctions(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	funcs, err := s.app.GetFunctions(connID, database)
	return jsonListResult("functions", funcs, err, "failed to list functions")
}

func (s *Server) handleGetFunctionBody(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	funcName := argStr(args, "function_name")
	if connID == "" || funcName == "" {
		return mcp.NewToolResultError("connection_id and function_name are required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	dbType := s.dbTypeOf(connID)
	body, err := s.app.GetFunctionBody(connID, qualifiedRoutineName(dbType, argStr(args, "schema"), funcName), database)
	return routineBodyResult("function", funcName, dbType, body, err)
}

// pgFamily PG 系的几种库：词法、限定名这些规则都一样
func pgFamily(dbType string) bool {
	return db.IsPostgresFamily(dbType)
}

// qualifiedRoutineName 把 schema 参数并进例程名字（schema.name）。只有 PG 系的例程定义查询认
// 带 schema 的名字；别的库照旧只按名字找，带了点反而找不到
func qualifiedRoutineName(dbType, schema, name string) string {
	if schema == "" || !pgFamily(dbType) || strings.Contains(name, ".") {
		return name
	}
	return schema + "." + name
}

// routineBodyResult 例程定义的结果。后端找不到时返回空串而不报错——对调用方来说这和
// 「这个例程没有定义」分不清，所以空串按找不到处理，并告诉它下一步怎么找
func routineBodyResult(kind, name, dbType, body string, err error) (*mcp.CallToolResult, error) {
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to get "+kind+" body", err), nil
	}
	if body == "" {
		hint := fmt.Sprintf(" Call list_%ss to see the available names.", kind+"s")
		if pgFamily(dbType) {
			hint += " On PostgreSQL the name can be given as schema.name (or pass the schema parameter)."
		}
		return mcp.NewToolResultError(fmt.Sprintf("no %s named %q was found.%s", kind, name, hint)), nil
	}
	return mcp.NewToolResultJSON(map[string]any{"body": body})
}

func (s *Server) handleListTriggers(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	triggers, err := s.app.GetTriggers(connID, database)
	return jsonListResult("triggers", triggers, err, "failed to list triggers")
}

func (s *Server) handleListSequences(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}

	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	seqs, err := s.app.GetSequences(connID, database)
	return jsonListResult("sequences", seqs, err, "failed to list sequences")
}

func (s *Server) handleGetDatabaseDDL(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	dbName := argStr(args, "database")
	if connID == "" || dbName == "" {
		return mcp.NewToolResultError("connection_id and database are required"), nil
	}

	ddl, err := s.app.GetDatabaseDDL(connID, dbName)
	return jsonResult(map[string]any{"ddl": ddl}, err, "failed to get database DDL")
}

// ==================== 进程管理 handlers ====================
//
// kill 是不可逆的高危操作，门禁分两层：
//  1. 默认走 MCP elicitation（协议级人工确认）：server 反向请求 MCP 客户端
//     弹原生确认框，人在框上点确认/拒绝——模型无法代替应答（请求/响应通道
//     与工具调用隔离），没有人点确认 kill 就不会执行。
//  2. force=true 跳过弹窗直接执行：留给不支持 elicitation 的客户端或用户
//     已在对话中明确同意的场景。注意 force 是模型可自行传递的参数，
//     它是"对话级"门禁而非"协议级"人工确认。

// handleListProcesses 列出数据库服务器的活动进程/会话（只读，无门禁）。
func (s *Server) handleListProcesses(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}
	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	processes, err := s.app.GetProcessList(connID, database)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to list processes", err), nil
	}
	if processes == nil {
		processes = []api.ProcessInfo{}
	}
	return mcp.NewToolResultJSON(map[string]any{"processes": processes})
}

// handleKillProcess 终止数据库进程/会话（高危，默认 elicitation 人工确认）。
func (s *Server) handleKillProcess(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	processID := argStr(args, "process_id")
	serial := argStr(args, "serial")
	force := argBool(args, "force", false)
	if connID == "" || processID == "" {
		return mcp.NewToolResultError("connection_id and process_id are required"), nil
	}
	var database *string
	if d := argStr(args, "database"); d != "" {
		database = &d
	}

	// 与 GUI 同规则：ID/serial 必须为数字（防注入）
	if _, err := strconv.Atoi(processID); err != nil {
		return mcp.NewToolResultError("invalid process_id: must be numeric"), nil
	}
	if serial != "" {
		if _, err := strconv.Atoi(serial); err != nil {
			return mcp.NewToolResultError("invalid serial: must be numeric"), nil
		}
	}

	// 先查目标进程：给人看清楚要杀什么，也顺带确认进程仍存在
	processes, err := s.app.GetProcessList(connID, database)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("failed to fetch process list before kill", err), nil
	}
	var target *api.ProcessInfo
	for i := range processes {
		if processes[i].ID == processID {
			target = &processes[i]
			break
		}
	}
	if target == nil {
		return mcp.NewToolResultError(
			fmt.Sprintf("process %s not found (it may have already ended). Use list_processes to re-check.", processID)), nil
	}

	// 自杀保护：不允许 kill 掉本 sidecar 用来执行操作的连接本身
	if own := s.ownConnectionID(ctx, connID, database); own != "" && own == processID {
		return mcp.NewToolResultError(
			"refusing to kill process " + processID + ": it is the connection this tool is using"), nil
	}

	killSummary := fmt.Sprintf("id=%s user=%s host=%s db=%s command=%s state=%s time=%ss",
		target.ID, target.User, strOr(target.Host, "-"), strOr(target.Database, "-"),
		strOr(target.Command, "-"), strOr(target.State, "-"), strOr(target.Time, "?"))
	if target.Info != nil && *target.Info != "" {
		info := *target.Info
		if r := []rune(info); len(r) > 200 {
			info = string(r[:200]) + "…"
		}
		killSummary += "\nSQL: " + info
	}

	// 门禁：非 force 走 elicitation 协议级人工确认
	if !force {
		result, err := s.mcp.RequestElicitation(ctx, mcp.ElicitationRequest{
			Request: mcp.Request{Method: string(mcp.MethodElicitationCreate)},
			Params: mcp.ElicitationParams{
				Message: "Confirm killing this database process?\n" + killSummary,
				RequestedSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"confirm": map[string]any{
							"type":        "boolean",
							"description": "true = terminate this process immediately",
						},
					},
					"required": []string{"confirm"},
				},
			},
		})
		if err != nil {
			return killConfirmationFailed(err), nil
		}
		switch result.Action {
		case mcp.ElicitationResponseActionDecline, mcp.ElicitationResponseActionCancel:
			return mcp.NewToolResultJSON(map[string]any{"killed": false, "reason": "declined by user"})
		}
		// fail-safe：只有显式 confirm==true 才放行。accept 但 content 缺失/
		// 类型异常一律视为未确认（宁可漏杀不可误杀）
		confirmed := false
		if content, ok := result.Content.(map[string]any); ok {
			confirmed, _ = content["confirm"].(bool)
		}
		if !confirmed {
			return mcp.NewToolResultJSON(map[string]any{"killed": false, "reason": "not confirmed by user"})
		}
	}

	if _, err := s.app.KillProcess(connID, strOr(database, ""), processID, serial); err != nil {
		return mcp.NewToolResultErrorFromErr("failed to kill process "+processID, err), nil
	}
	return mcp.NewToolResultJSON(map[string]any{"killed": true, "process_id": processID, "detail": killSummary})
}

// killConfirmationFailed 拿不到人工确认时的结果：发不出去和对端不应答都按同一种失败处理，
// 并给出同样的出路。不支持 elicitation 的客户端是以 JSON-RPC 错误回应的——stdio 会话永远实现了
// SessionWithElicitation，ErrElicitationNotSupported 在这里走不到，不能只靠那个分支给指引
func killConfirmationFailed(cause error) *mcp.CallToolResult {
	return mcp.NewToolResultError(fmt.Sprintf(
		"could not get human confirmation for killing the process: %v. "+
			"Either ask the user to kill it via the iDBLink GUI process list, or — only after the user has "+
			"explicitly approved in the conversation — retry with force=true.", cause))
}

// ownConnectionID 返回本 sidecar 当前连接自身的进程/会话 ID（用于自杀保护）。
// 查询失败或方言不支持时返回空串（跳过保护，保持可用性优先）。
func (s *Server) ownConnectionID(ctx context.Context, connID string, database *string) string {
	dbType := s.dbTypeOf(connID)
	var q string
	switch db.SQLFamily(dbType) {
	case "mysql":
		q = "SELECT CONNECTION_ID()"
	case "postgresql":
		q = "SELECT pg_backend_pid()"
	case "sqlserver":
		q = "SELECT @@SPID"
	default:
		// Oracle/DM 需查 v$session（权限复杂）、SQLite 无进程概念：跳过
		return ""
	}
	res, err := s.app.ExecuteQueryLimitedCtx(ctx, connID, q, database, nil, 1, mcpTxSession)
	if err != nil || res.Error != "" || len(res.Rows) == 0 || len(res.Rows[0]) == 0 {
		return ""
	}
	switch v := res.Rows[0][0].(type) {
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return strconv.FormatInt(int64(v), 10)
	default:
		return fmt.Sprintf("%v", v)
	}
}

// dbTypeOf 查连接的数据库类型（自杀保护选查询用）。
func (s *Server) dbTypeOf(connID string) string {
	conns, err := s.app.GetConnections()
	if err != nil {
		return ""
	}
	for _, c := range conns {
		if c.ID == connID {
			return c.DbType
		}
	}
	return ""
}

// strOr 字符串指针解引用，nil 返回默认值。
func strOr(p *string, def string) string {
	if p == nil {
		return def
	}
	return *p
}
