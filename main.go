package main

import (
	"embed"
	"fmt"
	"log"
	"os"
	"path/filepath"
	gos "runtime"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"idblink/backend"
	"idblink/backend/mcpserver"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIconPNG []byte

//go:embed build/trayicon-template.png
var trayTemplateIcon []byte

// sqlFileFromArgs 从命令行参数中找出第一个 .sql 文件路径（双击文件冷启动场景）。
func sqlFileFromArgs(args []string) string {
	for _, arg := range args {
		if strings.HasPrefix(arg, "-") {
			continue
		}
		if strings.EqualFold(filepath.Ext(arg), ".sql") {
			return arg
		}
	}
	return ""
}

func emitMenuEvent(action string) {
	if app := application.Get(); app != nil {
		app.Event.Emit("menu-action", action)
	}
}

func emitNativeShortcut(combo string) {
	if wApp := application.Get(); wApp != nil && combo != "" {
		wApp.Event.Emit("native-shortcut-key", combo)
	}
}

func callback(app *backend.App, action string, combo string) func(*application.Context) {
	return func(*application.Context) {
		if app.IsShortcutRecording() && combo != "" {
			emitNativeShortcut(combo)
			return
		}
		emitMenuEvent(action)
	}
}

func main() {
	// MCP sidecar 模式：iDBLink --mcp [--stdio]
	if len(os.Args) >= 2 && os.Args[1] == "--mcp" {
		runMCP()
		return
	}
	runGUI()
}

// runMCP 以 MCP Server 模式启动（不启动 GUI）。
// 外部 AI 客户端（Claude Desktop / Cursor）以子进程方式拉起此进程，
// 通过 stdin/stdout 进行 MCP 协议通信。
func runMCP() {
	app := backend.NewApp()
	if err := app.InitStandalone(); err != nil {
		fmt.Fprintf(os.Stderr, "[mcp] init failed: %v\n", err)
		os.Exit(1)
	}

	// 只读连接的 SQL 判定复用 MCP 的只读门禁（判定代码在 mcpserver 里，backend 反向引用不了）
	app.SetSQLReadOnlyGate(mcpserver.IsReadOnlyQuery)

	srv := mcpserver.New(app)
	if err := srv.ServeStdio(); err != nil {
		fmt.Fprintf(os.Stderr, "[mcp] server error: %v\n", err)
		os.Exit(1)
	}
}

// runGUI 以 Wails GUI 模式启动（默认）。
func runGUI() {
	app := backend.NewApp()
	// 设置页「可用工具」的清单：跟着 MCP server 的注册走，不在 backend 里另抄一份
	app.SetMCPToolNamesFunc(mcpserver.ToolNames)
	// 只读连接的 SQL 判定复用 MCP 的只读门禁（判定代码在 mcpserver 里，backend 反向引用不了）
	app.SetSQLReadOnlyGate(mcpserver.IsReadOnlyQuery)

	// 诊断日志要抢在 Wails 创建之前接管：框架内部的告警/错误也一并落盘
	appLogger := backend.InitAppLogging(app.DataDir())

	// 若上次后台已静默下载并校验好新版本，在创建 GUI 窗口前直接触发替换并重启到新版本
	if backend.TryApplyPendingUpdate(app.DataDir()) {
		return
	}

	// 双击 .sql 冷启动：记录待打开文件，前端启动后经 TakePendingOpenFile 拉取
	if p := sqlFileFromArgs(os.Args); p != "" {
		backend.SetPendingOpenFile(p)
	}

	var wailsApp *application.App
	var win *application.WebviewWindow
	var quitConfirmed atomic.Bool // 用户已在确认框中选择放弃修改并退出
	var langMu sync.RWMutex
	currentLang := "zh-CN"
	getCurrentLang := func() string {
		langMu.RLock()
		defer langMu.RUnlock()
		return currentLang
	}

	// confirmDiscard 存在未保存修改/执行中查询时弹原生确认框，确认后执行 action
	confirmDiscard := func(action func()) {
		reason := app.CloseGuardReason()
		if reason == "" {
			action()
			return
		}
		L := getMenuLabels(getCurrentLang())
		dlg := wailsApp.Dialog.Question().
			SetTitle(L.QuitConfirmTitle).
			SetMessage(reason + L.QuitConfirmMsgSuffix)
		exitBtn := dlg.AddButton(L.QuitConfirmDiscard)
		exitBtn.OnClick(action).SetAsDefault()
		dlg.AddButton(L.QuitConfirmCancel).SetAsCancel()
		dlg.Show()
	}

	wailsApp = application.New(application.Options{
		Name:        "iDBLink",
		Description: "A cross-platform database management tool",
		// 双击 .sql 文件用 iDBLink 打开（Finder「打开方式」）
		FileAssociations: []string{".sql"},
		// ⌘R：WKWebView 原生当作「页面刷新」（整个前端重载丢全部状态），
		// 这里在 performKeyEquivalent 层拦截并转为「执行查询」——与
		// 前端 menuShortcuts 声明的 macKeys mod+r 语义一致（Navicat 习惯）
		KeyBindings: map[string]func(window application.Window){
			"CmdOrCtrl+r": func(window application.Window) {
				if window == nil {
					return
				}
				if name := window.Name(); name != "" && name != "main" {
					return // 结果弹窗/连接面板等子窗口不触发执行
				}
				if app.IsShortcutRecording() {
					emitNativeShortcut("mod+r")
					return
				}
				wailsApp.Event.Emit("menu-action", "execute-query")
			},
		},
		// ⌘Q / 菜单退出路径的保护：返回 false 拦下本次退出，弹确认后经
		// quitConfirmed 放行二次 Quit()
		ShouldQuit: func() bool {
			if quitConfirmed.Load() || app.CloseGuardReason() == "" {
				return true
			}
			confirmDiscard(func() {
				quitConfirmed.Store(true)
				wailsApp.Quit()
			})
			return false
		},
		// 单实例：重复启动（含双击 .sql）将文件路径转发给已运行实例后自行退出
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "com.idblink.iDBLink",
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				if p := sqlFileFromArgs(data.Args); p != "" {
					wailsApp.Event.Emit("open-sql-file", p)
				}
				// 已有实例运行时聚焦主窗口，符合"重复打开应用"的预期
				if w, ok := wailsApp.Window.Get("main"); ok {
					w.Show()
				}
			},
		},
		Services: []application.Service{
			application.NewService(app),
		},
		Logger: appLogger,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			// 关窗常驻：红绿灯关闭只是隐藏窗口（保留全部前端状态），
			// 退出走托盘菜单/⌘Q；点击 dock 图标由框架 reopen 处理自动恢复窗口
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	wailsApp.Menu.Set(createMenu(app, wailsApp, getCurrentLang()))

	// AI 流式输出专用通道（替代 v2 时代 ai-stream-<requestID> 事件广播）
	wailsApp.HandleStream("ai-chat", app.HandleAIChatStream)

	// ── 系统托盘：快速连接 + 显示/退出 ──
	tray := wailsApp.SystemTray.New()
	// 快速连接面板：左键点托盘弹出（AttachWindow），紧凑可搜索可滚动；
	// HideOnFocusLost 点击别处自动收起，Esc 隐藏；窗口常驻仅隐藏保持热态。
	// 右键托盘仍弹出完整菜单（v3 自动路由）。
	connPickerWin := wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:            "conn-picker",
		Title:           "快速连接",
		URL:             "/#conn-picker",
		Width:           360,
		Height:          460,
		Frameless:       true,
		AlwaysOnTop:     true,
		Hidden:          true,
		DisableResize:   true,
		HideOnEscape:    true,
		HideOnFocusLost: true,
		EnableFileDrop:  false,
		BackgroundType:  application.BackgroundTypeTransparent,
		// 默认 Pro 浅色窗口底（#F2F3F8）；实际颜色由前端按主题回写
		BackgroundColour: application.NewRGB(242, 243, 248),
		Windows:          application.WindowsWindow{HiddenOnTaskbar: true},
	})
	tray.AttachWindow(connPickerWin).WindowOffset(6)
	trayPanelWindow = connPickerWin
	// 面板外点击隐藏的两层兜底：
	// 1) monitor（tray_panel_darwin.go）：全局+本地鼠标按下监听，点击面板外任意位置
	//    即隐藏 —— 覆盖 app 未激活时（wails HideOnFocusLost 只挂 windowDidResignKey，
	//    而 app 未激活时点击别处不会有任何 focus/resign 事件）。
	// 2) resign active：app 激活后切到其他 app 时收起（此时窗口并不 resign key）。
	if gos.GOOS == "darwin" {
		// monitor 安装时机：启动完成即装；若届时窗口尚未创建（pendingRun 异步），
		// 面板首次显示事件（WindowShow）时兜底再装（ObjC 侧自带幂等）。
		ensurePanelMonitor := func() {
			if native := connPickerWin.NativeWindow(); native != nil {
				installTrayPanelOutsideClickMonitor(native)
			}
		}
		wailsApp.Event.OnApplicationEvent(events.Mac.ApplicationDidFinishLaunching, func(*application.ApplicationEvent) {
			ensurePanelMonitor()
		})
		connPickerWin.OnWindowEvent(events.Common.WindowShow, func(*application.WindowEvent) {
			ensurePanelMonitor()
		})
		wailsApp.Event.OnApplicationEvent(events.Mac.ApplicationDidResignActive, func(*application.ApplicationEvent) {
			if connPickerWin.IsVisible() {
				connPickerWin.Hide()
			}
		})
	}
	if gos.GOOS == "darwin" {
		tray.SetTemplateIcon(trayTemplateIcon)
	} else {
		tray.SetIcon(appIconPNG)
	}
	showMain := func() {
		if w, ok := wailsApp.Window.Get("main"); ok {
			w.Show()
		}
	}
	// 托盘菜单（右键）：状态行 + 常用操作 + 外观 + 退出。
	rebuildTrayMenu := func() {
		L := getMenuLabels(getCurrentLang())
		conns, _ := app.GetConnections()
		total, connected := len(conns), 0
		for _, c := range conns {
			if c.Status == "connected" {
				connected++
			}
		}

		m := wailsApp.NewMenu()
		// 状态行（置顶、不可点）
		m.AddSectionHeader(formatTrayHeader(L, connected, total))
		m.Add(L.TrayShowMain).OnClick(func(*application.Context) { showMain() })
		m.Add(L.NewQuery).OnClick(func(*application.Context) {
			showMain()
			wailsApp.Event.Emit("menu-action", "new-query")
		})
		m.Add(L.GlobalSearch).OnClick(func(*application.Context) {
			showMain()
			wailsApp.Event.Emit("menu-action", "search")
		})
		m.Add(L.NewConnection).OnClick(func(*application.Context) {
			showMain()
			wailsApp.Event.Emit("menu-action", "new-connection")
		})
		if connected > 0 {
			m.AddSeparator()
			m.Add(L.DisconnectAll).OnClick(func(*application.Context) {
				_ = app.DisconnectAllConnections()
				wailsApp.Event.Emit("menu-action", "disconnect-all")
			})
		}
		m.AddSeparator()
		themeMenu := m.AddSubmenu(L.TrayTheme)
		for _, mode := range []struct{ label, value string }{
			{L.TrayThemeLight, "light"}, {L.TrayThemeDark, "dark"}, {L.TrayThemeSystem, "system"},
		} {
			mv := mode.value
			themeMenu.Add(mode.label).OnClick(func(*application.Context) {
				showMain()
				wailsApp.Event.Emit("tray-set-theme", mv)
			})
		}
		m.AddSeparator()
		m.Add(L.CheckUpdate).OnClick(func(*application.Context) {
			showMain()
			wailsApp.Event.Emit("menu-action", "check-update")
		})
		m.AddSeparator()
		m.Add(L.QuitApp).SetAccelerator("CmdOrCtrl+q").OnClick(func(*application.Context) {
			wailsApp.Quit()
		})
		tray.SetMenu(m)
	}
	applyMenuLanguage := func(lang string) {
		normalized := backend.NormalizeAppLanguage(lang)
		langMu.Lock()
		changed := currentLang != normalized
		currentLang = normalized
		langMu.Unlock()
		if !changed {
			return
		}
		newMenu := createMenu(app, wailsApp, normalized)
		wailsApp.Menu.Set(newMenu)
		if gos.GOOS != "darwin" && win != nil {
			win.SetMenu(newMenu)
		}
		rebuildTrayMenu()
	}
	app.SetLanguageChangedCallback(applyMenuLanguage)
	app.SetConnectionsChangedCallback(rebuildTrayMenu)
	wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		rebuildTrayMenu()
	})

	win = wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:               "main",
		Title:              "iDBLink",
		Width:              1400,
		Height:             900,
		MinWidth:           1000,
		MinHeight:          700,
		UseApplicationMenu: true,
		// 允许拖放文件到窗口（配合前端 data-file-drop-target 区域）
		EnableFileDrop: true,
		// 初始窗口背景色（webview 透明时作为底色显示）。只是窗口创建前的占位：存储打开后会换成
		// 上次主题的底色（见下面的 SetStorageReadyCallback），之后前端切主题时再同步
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGB(242, 243, 248),
		Mac: application.MacWindow{
			// 隐藏标题栏：内容延伸到窗口顶部，红绿灯按钮保留在左上角。
			// 配合前端 Toolbar 的 -webkit-app-region: drag 实现窗口拖动。
			// Webview 透明（BackgroundTypeTransparent），窗口 BackgroundColour 作为底色
			// （由前端在主题切换时通过 Window.SetBackgroundColour 同步，消除启动白屏）
			TitleBar: application.MacTitleBarHidden,
		},
	})

	// 关窗常驻：红绿灯关闭=隐藏窗口（前端状态全保留，无丢失风险）。
	// 未保存修改/执行中查询的确认只在真正退出时（ShouldQuit）触发。
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if quitConfirmed.Load() {
			return // 退出流程中的窗口关闭不拦截
		}
		e.Cancel()
		if w, ok := wailsApp.Window.Get("main"); ok {
			w.Hide()
		}
	})

	// 拖放文件转发前端（前端按扩展名分发：.sql → 打开为新查询 tab）
	win.OnWindowEvent(events.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		if files := event.Context().DroppedFiles(); len(files) > 0 {
			wailsApp.Event.Emit("files-dropped", files)
		}
	})

	// 窗口一创建、前端还没画出第一帧时露出来的是原生底色，所以底色和原生外观要赶在窗口创建前
	// 按上次的主题定下来（写死浅色的话，深色用户每次启动都先闪一下浅色）。主题设置存在 webview
	// 的 localStorage，Go 读不到：前端每次应用主题都会把结果写给后端（SaveStartupTheme），这里
	// 在存储打开后取出来——服务启动早于窗口创建，这时改窗口选项还来得及
	app.SetStorageReadyCallback(func(st *backend.Storage) {
		theme := st.StartupTheme()
		if r, g, b, ok := theme.BackgroundColor(backend.SystemPrefersDark()); ok {
			win.SetBackgroundColour(application.NewRGB(r, g, b))
		}
		// 显式选了浅色 / 深色才覆盖原生外观；跟随系统的本来就不用管
		if theme.NativeMode != "system" {
			backend.SetWindowAppearance(theme.NativeMode)
		}
		// 按上次保存的语言初始化原生菜单栏与托盘文案
		if savedLang := st.StartupLanguage(); savedLang != getCurrentLang() {
			applyMenuLanguage(savedLang)
		}
	})

	if err := wailsApp.Run(); err != nil {
		log.Fatal(err)
	}
}
