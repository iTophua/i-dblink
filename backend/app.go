package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	goruntime "runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"idblink/backend/ai"
	"idblink/backend/api"
	"idblink/backend/db"
	"idblink/backend/localdb"
)

// ConnectionInput 前端传输的连接对象（包含密码字段）
type ConnectionInput struct {
	ID                string  `json:"id,omitempty"`
	Name              string  `json:"name"`
	DbType            string  `json:"db_type"`
	Host              string  `json:"host"`
	Port              int     `json:"port"`
	Username          string  `json:"username"`
	Password          *string `json:"password,omitempty"`
	Database          *string `json:"database,omitempty"`
	GroupID           *string `json:"group_id,omitempty"`
	Color             *string `json:"color,omitempty"`
	SSHEnabled        bool    `json:"ssh_enabled"`
	SSHHost           *string `json:"ssh_host,omitempty"`
	SSHPort           *int    `json:"ssh_port,omitempty"`
	SSHUsername       *string `json:"ssh_username,omitempty"`
	SSHAuthMethod     *string `json:"ssh_auth_method,omitempty"`
	SSHPassword       *string `json:"ssh_password,omitempty"`
	SSHPrivateKeyPath *string `json:"ssh_private_key_path,omitempty"`
	SSHPassphrase     *string `json:"ssh_passphrase,omitempty"`
	SSLEnabled        bool    `json:"ssl_enabled"`
	SSLCAPath         *string `json:"ssl_ca_path,omitempty"`
	SSLCertPath       *string `json:"ssl_cert_path,omitempty"`
	SSLKeyPath        *string `json:"ssl_key_path,omitempty"`
	SSLSkipVerify     bool    `json:"ssl_skip_verify"`
	Environment       string  `json:"environment,omitempty"`
	ReadOnly          bool    `json:"read_only,omitempty"`
}

// ConnectionOutput 返回给前端的连接对象（不包含密码）。
// SSH/SSL 携带完整非机密配置：编辑对话框回显必需，否则编辑再保存会把配置清空。
// SSH 密码/口令是机密，单独加密存储（connection_ssh_credentials），不在此返回。
type ConnectionOutput struct {
	ID                string  `json:"id"`
	Name              string  `json:"name"`
	DbType            string  `json:"db_type"`
	Host              string  `json:"host"`
	Port              int     `json:"port"`
	Username          string  `json:"username"`
	Database          *string `json:"database,omitempty"`
	GroupID           *string `json:"group_id,omitempty"`
	Color             *string `json:"color,omitempty"`
	Status            string  `json:"status"`
	SSHEnabled        bool    `json:"ssh_enabled"`
	SSHHost           *string `json:"ssh_host,omitempty"`
	SSHPort           *int    `json:"ssh_port,omitempty"`
	SSHUsername       *string `json:"ssh_username,omitempty"`
	SSHAuthMethod     *string `json:"ssh_auth_method,omitempty"`
	SSHPrivateKeyPath *string `json:"ssh_private_key_path,omitempty"`
	SSLEnabled        bool    `json:"ssl_enabled"`
	SSLCaPath         *string `json:"ssl_ca_path,omitempty"`
	SSLCertPath       *string `json:"ssl_cert_path,omitempty"`
	SSLKeyPath        *string `json:"ssl_key_path,omitempty"`
	SSLSkipVerify     bool    `json:"ssl_skip_verify"`
	Environment       string  `json:"environment,omitempty"`
	ReadOnly          bool    `json:"read_only"`
}

// GroupInput 分组输入
type GroupInput struct {
	ID       string  `json:"id,omitempty"`
	Name     string  `json:"name"`
	Icon     string  `json:"icon"`
	Color    string  `json:"color"`
	ParentID *string `json:"parent_id,omitempty"`
}

// GroupOutput 分组输出
type GroupOutput struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Icon     string  `json:"icon"`
	Color    string  `json:"color"`
	ParentID *string `json:"parent_id,omitempty"`
}

// ServerInfo 服务器信息响应
type ServerInfo struct {
	Version        string `json:"version,omitempty"`
	ServerType     string `json:"server_type,omitempty"`
	CharacterSet   string `json:"character_set,omitempty"`
	Collation      string `json:"collation,omitempty"`
	Uptime         string `json:"uptime,omitempty"`
	MaxConnections *int   `json:"max_connections,omitempty"`
	Error          string `json:"error,omitempty"`
}

// connectFlight 一次进行中的连接尝试：并发调用者等待同一次结果
type connectFlight struct {
	done chan struct{}
	err  error
}

// App Wails 应用结构
type App struct {
	ctx         context.Context
	storage     *Storage
	dbManager   *db.Manager
	tunnel      *api.TunnelManager
	handler     *api.Handler
	aiManager   *ai.ProviderManager
	activeConns map[string]bool
	// 进行中的连接尝试（键为 connectionID），防止并发连接撞 already exists
	connectFlights map[string]*connectFlight
	connMu         sync.RWMutex // 保护 activeConns / connectFlights 的并发访问

	// 连接活跃性时间戳（键为 connectionID，值为最近一次确认连通的时间）。
	// ensureConnected 据此跳过 TTL 内的重复 Ping：远端库每次 Ping 都是一个
	// 完整网络往返，逐查询 Ping 会让小查询的固定开销翻倍（Navicat 不做这事）。
	connAlive sync.Map

	// 脚本/单语句执行的取消注册表（键为前端生成的 cancelToken，值为
	// context.CancelFunc）。绑定调用无法真正中断，CancelScriptBatch 调用
	// 对应 CancelFunc：正在执行的语句经驱动 ctx 监视器立即中断（rows.Next
	// 返回 context canceled），未开始的语句在语句间检查跳过。
	scriptCancels sync.Map

	// 关闭保护：前端上报的数据修改脏状态 + 后端统计的执行中查询数 + 更新重启放行标记
	closeGuardDirty   atomic.Bool
	queriesInFlight   atomic.Int32
	updateRestarting  atomic.Bool
	shortcutRecording atomic.Bool

	// 在线更新状态（ETag 缓存、下载取消句柄、已校验安装包路径）
	updater updateState

	// SQL 转储取消句柄（用于前端点击取消时中断流式导出）
	dumpMu     sync.Mutex
	dumpCancel context.CancelFunc

	// 数据库备份/恢复取消句柄
	backupMu     sync.Mutex
	backupCancel context.CancelFunc

	// 连接增删/连接状态变化回调（main 注入：刷新托盘快速连接菜单）
	connectionsChanged func()

	// 界面语言变化回调（main 注入：刷新原生菜单栏与托盘菜单文案）
	languageChanged func(lang string)

	// 存储打开后的回调（main 注入：赶在窗口创建前给主窗口定原生底色、外观和菜单语言）
	storageReady func(*Storage)

	// MCP 工具名单的来源（main 注入 mcpserver.ToolNames：工具定义在那个包里，它引用 backend，
	// backend 反向引用不了）。设置页的「可用工具」靠它，不再手抄一份
	mcpToolNames func() []string
}

// SetMCPToolNamesFunc 注册 MCP 工具名单的来源，GetMCPConfig 用它生成设置页的工具清单。
func (a *App) SetMCPToolNamesFunc(f func() []string) { a.mcpToolNames = f }

// SetConnectionsChangedCallback 注册连接变化回调（托盘菜单刷新）。
func (a *App) SetConnectionsChangedCallback(f func()) { a.connectionsChanged = f }

// SetLanguageChangedCallback 注册语言变化回调（原生菜单栏与托盘菜单实时切换语言）。
func (a *App) SetLanguageChangedCallback(f func(lang string)) { a.languageChanged = f }

// SetStorageReadyCallback 注册存储打开后的回调，在 ServiceStartup 里调用。
// Wails 先启动服务、后创建窗口，这时改窗口选项还来得及；之后存储一直可用，不必再通知。
func (a *App) SetStorageReadyCallback(f func(*Storage)) { a.storageReady = f }

// fireConnectionsChanged 连接列表或连接状态发生变化后通知（连接 CRUD/连接/断开）。
func (a *App) fireConnectionsChanged() {
	if a.connectionsChanged != nil {
		a.connectionsChanged()
	}
}

// fireLanguageChanged 通知主进程切换原生菜单与托盘文案。
func (a *App) fireLanguageChanged(lang string) {
	if a.languageChanged != nil {
		a.languageChanged(lang)
	}
}

// NewApp 创建新应用
func NewApp() *App {
	return &App{
		activeConns:    make(map[string]bool),
		connectFlights: make(map[string]*connectFlight),
	}
}

// isActiveConn / setActiveConn / clearActiveConn 封装对 activeConns 的并发安全访问
func (a *App) isActiveConn(connID string) bool {
	a.connMu.RLock()
	defer a.connMu.RUnlock()
	return a.activeConns[connID]
}

func (a *App) setActiveConn(connID string, active bool) {
	a.connMu.Lock()
	if active {
		a.activeConns[connID] = true
	} else {
		delete(a.activeConns, connID)
	}
	a.connMu.Unlock()
	// 断开时同步清掉存活时间戳，重连后从"未验证"状态重新起步
	if !active {
		a.connAlive.Delete(connID)
	} else {
		a.connAlive.Store(connID, time.Now())
	}
}

// connCheckTTL 连接活跃性检查有效期：期内跳过 Ping。
// Ping 成功或查询成功都算"确认连通"；查询出错则立即失效，保证下一次
// ensureConnected 仍会 Ping → 失败重连的自愈路径不被 TTL 掩盖。
const connCheckTTL = 30 * time.Second

func (a *App) markConnAlive(connID string) {
	a.connAlive.Store(connID, time.Now())
}

func (a *App) markConnSuspect(connID string) {
	a.connAlive.Delete(connID)
}

func (a *App) connRecentlyAlive(connID string) bool {
	v, ok := a.connAlive.Load(connID)
	if !ok {
		return false
	}
	t, ok := v.(time.Time)
	return ok && time.Since(t) < connCheckTTL
}

func (a *App) snapshotActiveConns() []string {
	a.connMu.RLock()
	defer a.connMu.RUnlock()
	ids := make([]string, 0, len(a.activeConns))
	for id := range a.activeConns {
		ids = append(ids, id)
	}
	return ids
}

// ServiceStartup 应用启动时调用（Wails v3 服务生命周期）
func (a *App) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	a.ctx = ctx

	// 初始化存储
	dataDir := a.getDataDir()
	storage, err := NewStorage(dataDir)
	if err != nil {
		slog.Error("Failed to initialize storage", "error", err)
		return err
	}
	a.storage = storage
	applyStoredLogLevel(storage)
	guardApp.Store(a)
	if a.storageReady != nil {
		a.storageReady(storage)
	}

	// 初始化数据库管理器
	a.dbManager = db.NewManager()

	// 初始化 SSH 隧道管理器
	a.tunnel = api.NewTunnelManager()

	// 初始化 API handler
	a.handler = api.NewHandler(a.dbManager, a.tunnel)

	// 初始化 AI Provider 管理器（从存储加载配置，若已配置则创建 Provider）
	a.aiManager = ai.NewProviderManager()
	if err := a.aiManager.ReloadFromConfig(a.storage); err != nil {
		slog.Warn("Failed to init AI manager", "error", err)
	}
	return nil
}

// InitStandalone 在无 Wails 环境下初始化（供 MCP sidecar 等 CLI 场景使用）。
// 与 Startup 逻辑一致，但不依赖 Wails ctx——用 context.Background() 代替。
func (a *App) InitStandalone() error {
	a.ctx = context.Background()

	dataDir := a.getDataDir()
	storage, err := NewStorage(dataDir)
	if err != nil {
		return fmt.Errorf("failed to init storage: %w", err)
	}
	a.storage = storage
	guardApp.Store(a)

	a.dbManager = db.NewManager()
	a.tunnel = api.NewTunnelManager()
	a.handler = api.NewHandler(a.dbManager, a.tunnel)

	a.aiManager = ai.NewProviderManager()
	if err := a.aiManager.ReloadFromConfig(a.storage); err != nil {
		// AI 初始化失败不影响 MCP 核心，仅记录
		fmt.Fprintf(os.Stderr, "[mcp] AI manager init warning: %v\n", err)
	}
	return nil
}

// Context 返回 Wails 上下文（供菜单和事件使用）
func (a *App) Context() context.Context {
	return a.ctx
}

// Shutdown 应用关闭时调用（Wails v3 ServiceShutdown 接口）
func (a *App) ServiceShutdown() error {
	slog.Info("iDBLink shutting down")
	a.disconnectAll()
	if a.storage != nil {
		a.storage.Close()
	}
	CloseAppLogging()
	return nil
}

// ShowDevTools 打开开发者工具。
// dev 构建默认可用；生产包在 Taskfile 中以 `-tags production,devtools` 构建后同样可用。
func (a *App) ShowDevTools() {
	// macOS：先用 WebKit 私有 API 直接 show（仅设置公开 inspectable 时，
	// 部分系统上 _inspector 仍为 nil，菜单点击会毫无反应）
	if openNativeWebInspector() {
		return
	}

	app := application.Get()
	if app == nil {
		return
	}
	// 菜单触发时 Window.Current() 可能为 nil（焦点在其他窗口/菜单栏），
	// 优先取主窗口，再退化到当前窗口和第一个窗口
	if w, ok := app.Window.GetByName("main"); ok && w != nil {
		w.OpenDevTools()
		return
	}
	if w := app.Window.Current(); w != nil {
		w.OpenDevTools()
		return
	}
	if windows := app.Window.GetAll(); len(windows) > 0 {
		windows[0].OpenDevTools()
	}
}

// SetNativeWindowAppearance 设置原生窗口外观（macOS 标题栏/红绿灯按钮/边框）。
//
// mode 取值：
//   - "light"：浅色外观
//   - "dark"：深色外观
//   - "system"：跟随系统偏好
//
// macOS 通过 CGO+ObjC 调 NSWindow.setAppearance:；其他平台为空实现。
// 前端在主题切换时同步调用，使原生窗口跟随前端主题。
func (a *App) SetNativeWindowAppearance(mode string) error {
	SetWindowAppearance(mode)
	return nil
}

// isDevMode 检查是否为开发模式
func isDevMode() bool {
	if os.Getenv("WAILS_DEV") == "1" {
		return true
	}

	// wails dev 编译的可执行文件通常位于 build/bin/ 下
	exe, err := os.Executable()
	if err == nil && strings.Contains(exe, "build/bin") {
		return true
	}

	return false
}

func (a *App) isDevMode() bool { return isDevMode() }

// getDataDir 获取数据目录
func (a *App) getDataDir() string {
	// 统一使用用户主目录下的固定位置，避免工作目录变化导致数据丢失
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}

	if a.isDevMode() {
		// 开发模式使用独立子目录，避免覆盖生产数据
		return filepath.Join(home, ".idblink", "dev-data")
	}

	// 生产模式使用系统应用数据目录
	return filepath.Join(home, ".idblink", "data")
}

// DataDir 对外暴露数据目录路径（main 在创建 Wails 应用前初始化诊断日志时使用）。
func (a *App) DataDir() string { return a.getDataDir() }

// Greet 测试方法
func (a *App) Greet(name string) string {
	return fmt.Sprintf("Hello, %s! Welcome to iDBLink!", name)
}

// ==================== 辅助函数 ====================

func strVal(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// callHandler 通过 httptest 调用 api.Handler 方法
func callHandler(handlerFunc func(http.ResponseWriter, *http.Request), reqBody interface{}) ([]byte, error) {
	return callHandlerCtx(context.Background(), handlerFunc, reqBody)
}

// callHandlerCtx 同 callHandler，ctx 挂在请求上：读 r.Context() 的 handler 会跟着它取消、超时
// （MCP 用它把客户端的取消通知传到正在执行的语句上）
func callHandlerCtx(ctx context.Context, handlerFunc func(http.ResponseWriter, *http.Request), reqBody interface{}) ([]byte, error) {
	body, err := json.Marshal(reqBody)
	if err != nil {
		return nil, fmt.Errorf("marshal request failed: %w", err)
	}

	// 开发模式的调用痕迹走 stderr：MCP sidecar 的协议流就是 stdout（--mcp --stdio 在开发
	// 构建上同样算开发模式），往 stdout 打一行 [API] 就是一条非法的 JSON-RPC 消息
	if isDevMode() {
		name := trimHandlerName(goruntime.FuncForPC(reflect.ValueOf(handlerFunc).Pointer()).Name())
		bodyStr := string(body)
		if len(bodyStr) > 500 {
			bodyStr = bodyStr[:500] + "..."
		}
		fmt.Fprintf(os.Stderr, "[API] %s → %s\n", name, bodyStr)
	}

	req := httptest.NewRequest("POST", "/", bytes.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")

	name := trimHandlerName(goruntime.FuncForPC(reflect.ValueOf(handlerFunc).Pointer()).Name())
	if err := guardHandlerCall(name, body); err != nil {
		return nil, err
	}
	rr := httptest.NewRecorder()
	start := time.Now()
	handlerFunc(rr, req)
	// error 字段只解析一次，日志和返回值共用：查询结果这类大响应整体解析一遍并不便宜
	errMsg := handlerErrorOf(rr.Body.Bytes())
	logAPICall(name, time.Since(start), errMsg)

	respBody := rr.Body.Bytes()

	if isDevMode() {
		respStr := string(respBody)
		if len(respStr) > 500 {
			respStr = respStr[:500] + "..."
		}
		fmt.Fprintf(os.Stderr, "[API] %s ← %s\n", name, respStr)
	}

	// 检查响应中是否包含 error 字段
	if errMsg != "" {
		return nil, fmt.Errorf("%s", errMsg)
	}

	return respBody, nil
}

// handlerErrorOf 取出 handler 响应里的 error 字段（无则空串）。
func handlerErrorOf(respBody []byte) string {
	var genericResp struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(respBody, &genericResp); err != nil {
		return ""
	}
	return genericResp.Error
}

func trimHandlerName(name string) string {
	if idx := strings.LastIndex(name, "."); idx >= 0 {
		name = name[idx+1:]
	}
	return strings.TrimSuffix(name, "-fm")
}

// guardApp 存储已就绪的 App 实例，供包级的 callHandler* 取用做只读连接拦截
// （它们是自由函数，拿不到 App）。ServiceStartup / InitStandalone 里设置。
var guardApp atomic.Pointer[App]

// guardHandlerCall 只读连接拦截：handler 调用的唯一入口处统一检查，见 readonly_guard.go。
func guardHandlerCall(name string, body []byte) error {
	if g := guardApp.Load(); g != nil {
		return g.guardHandlerCall(name, body)
	}
	return nil
}

// callHandlerRaw 调用 handler 并返回原始响应（不检查 error 字段）
func callHandlerRaw(handlerFunc func(http.ResponseWriter, *http.Request), reqBody interface{}) ([]byte, error) {
	body, err := json.Marshal(reqBody)
	if err != nil {
		return nil, fmt.Errorf("marshal request failed: %w", err)
	}

	req := httptest.NewRequest("POST", "/", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")

	name := trimHandlerName(goruntime.FuncForPC(reflect.ValueOf(handlerFunc).Pointer()).Name())
	if err := guardHandlerCall(name, body); err != nil {
		return nil, err
	}
	rr := httptest.NewRecorder()
	start := time.Now()
	handlerFunc(rr, req)
	// 调用方各自解析 error 字段，这里只为诊断日志取一次。失败的响应都很小；
	// 全库列清单这类大响应（都是成功的）不再整体解析一遍
	errMsg := ""
	if body := rr.Body.Bytes(); len(body) <= maxLoggedErrorBody {
		errMsg = handlerErrorOf(body)
	}
	logAPICall(name, time.Since(start), errMsg)

	return rr.Body.Bytes(), nil
}

// ==================== 应用控制 ====================

// SetCloseGuardState 前端上报「存在未保存的数据修改」（数据 tab 编辑态）。
// 关闭/退出时后端结合执行中查询数决定是否弹原生确认框。
func (a *App) SetCloseGuardState(dataDirty bool) {
	a.closeGuardDirty.Store(dataDirty)
}

// SetShortcutRecording 前端上报「正在录制/搜索快捷键」状态。
// 录制期间 macOS 原生菜单加速器与 KeyBindings（如 ⌘R / ⌘N / ⌘Enter）不再触发原功能，
// 而是通过 native-shortcut-key 事件把按键原样转发给前端录制器。
func (a *App) SetShortcutRecording(active bool) {
	a.shortcutRecording.Store(active)
}

// IsShortcutRecording 返回当前是否处于前端快捷键录制态。
func (a *App) IsShortcutRecording() bool {
	return a.shortcutRecording.Load()
}

// queryStarted / queryFinished 维护执行中查询计数并同步 dock 角标。
func (a *App) queryStarted() {
	a.queriesInFlight.Add(1)
	a.updateDockBadge()
}

func (a *App) queryFinished() {
	a.queriesInFlight.Add(-1)
	a.updateDockBadge()
}

// updateDockBadge 按执行中查询数设置 dock 角标（macOS；0 清除）。
// 常驻模式下窗口可能隐藏，角标是长查询进行中的唯一可见信号。
func (a *App) updateDockBadge() {
	if n := a.queriesInFlight.Load(); n > 0 {
		setDockBadgeDarwin(strconv.Itoa(int(n)))
	} else {
		setDockBadgeDarwin("")
	}
}

// CloseGuardReason 返回需要关闭保护的原因；空串表示无需拦截。
func (a *App) CloseGuardReason() string {
	if a.updateRestarting.Load() {
		return ""
	}
	dirty := a.closeGuardDirty.Load()
	running := a.queriesInFlight.Load() > 0
	switch {
	case dirty && running:
		return "存在未保存的数据修改，且有查询正在执行"
	case dirty:
		return "存在未保存的数据修改"
	case running:
		return "有查询正在执行"
	}
	return ""
}

// QuitApp 退出应用
func (a *App) QuitApp() {
	if app := application.Get(); app != nil {
		app.Quit()
	}
}

// GetConnectionHistory 获取操作历史
func (a *App) GetConnectionHistory(limit int) ([]map[string]interface{}, error) {
	if limit <= 0 {
		limit = 200
	}
	return a.storage.GetRecentHistory(limit)
}

// ClearConnectionHistory 清空操作历史
func (a *App) ClearConnectionHistory() error {
	return a.storage.ClearHistory()
}

// 审计摘要里不留口令：建用户 / 改密码这类语句和命令里的凭据字面量替换成 ***。
// 其余 SQL 原文照记——只落在本地审计库里，诊断日志从不记 SQL。
// 只认带分隔符的凭据写法（PASSWORD 'x'、pwd: "x"、IDENTIFIED BY 'x'），
// password_hash 这样的列名不受影响；Redis 的 AUTH <口令> 是裸参数，只在 Redis 系连接上按命令处理。
var (
	secretQuotedRe  = regexp.MustCompile(`(?i)(\b(?:identified\s+(?:with\s+[^\s'"]+\s+)?by|password)\s*=?\s*)(?:'[^']*'|"[^"]*")`)
	secretSetPwdRe  = regexp.MustCompile(`(?i)(\bset\s+password\b.*?=\s*)(?:'[^']*'|"[^"]*")`)
	secretKeyedRe   = regexp.MustCompile(`(?i)((?:"|\b)(?:pwd|password)"?\s*[:=]\s*)(?:"[^"]*"|'[^']*')`)
	redisAuthRe     = regexp.MustCompile(`(?im)^(\s*auth\b\s*).*$`)
	redisRequireRe  = regexp.MustCompile(`(?i)(\brequirepass\s+)(\S+)`)
	secretTextHints = []string{"password", "identified", "pwd", "requirepass"}
	redisAuthHint   = "auth "
)

// redactSecrets 把文本里像凭据的字面量抹掉；没有相关关键字时原样返回。
func redactSecrets(dbType, s string) string {
	lower := strings.ToLower(s)
	hints := secretTextHints
	if db.IsRedisFamily(dbType) {
		hints = append(append([]string(nil), secretTextHints...), redisAuthHint)
	}
	hinted := false
	for _, hint := range hints {
		if strings.Contains(lower, hint) {
			hinted = true
			break
		}
	}
	if !hinted {
		return s
	}
	s = secretQuotedRe.ReplaceAllString(s, "$1'***'")
	s = secretSetPwdRe.ReplaceAllString(s, "$1'***'")
	s = secretKeyedRe.ReplaceAllString(s, `$1"***"`)
	if db.IsRedisFamily(dbType) {
		s = redisAuthRe.ReplaceAllString(s, "$1***")
		s = redisRequireRe.ReplaceAllString(s, "$1***")
	}
	return s
}

// recordOpHistory 记录带连接名称、库名、摘要、耗时与影响行数的操作审计日志。
func (a *App) recordOpHistory(connID, database, action, detail string, durationMs, affectedRows int64, success bool, errMsg string) {
	if a.storage == nil {
		return
	}
	var connName, dbType string
	if connID != "" {
		if conn, err := a.storage.GetConnection(connID); err == nil && conn != nil {
			connName = conn.Name
			dbType = conn.DbType
		}
	}
	_ = a.storage.RecordHistoryDetail(localdb.HistoryEntry{
		ConnectionID:   connID,
		ConnectionName: connName,
		DbType:         dbType,
		DatabaseName:   strings.TrimSpace(database),
		Action:         action,
		Detail:         truncateRunes(redactSecrets(dbType, strings.TrimSpace(detail)), 2000),
		DurationMs:     durationMs,
		AffectedRows:   affectedRows,
		Success:        success,
		ErrorMessage:   truncateRunes(redactSecrets(dbType, strings.TrimSpace(errMsg)), 1000),
	})
}
