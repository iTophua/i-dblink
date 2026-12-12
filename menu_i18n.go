package main

import (
	"fmt"
	gos "runtime"

	"github.com/wailsapp/wails/v3/pkg/application"

	"idblink/backend"
)

// menuLabels 集中维护系统菜单栏、托盘菜单与退出确认弹窗的双语文案。
type menuLabels struct {
	// macOS 应用菜单
	AboutApp    string
	CheckUpdate string
	Settings    string
	Services    string
	HideApp     string
	HideOthers  string
	ShowAll     string
	QuitApp     string

	// 顶层菜单标题
	File       string
	Edit       string
	View       string
	Connection string
	Tools      string
	Help       string

	// 文件菜单
	NewConnection     string
	OpenSQLFile       string
	Save              string
	SaveAs            string
	ImportExportConns string
	Exit              string

	// 编辑菜单
	Undo      string
	Redo      string
	Cut       string
	Copy      string
	Paste     string
	SelectAll string

	// 查看菜单
	Refresh          string
	ToggleSidebar    string
	ZoomIn           string
	ZoomOut          string
	ActualSize       string
	ToggleFullscreen string

	// 连接菜单
	NewQuery        string
	ExecuteQuery    string
	ConnectSelected string
	Disconnect      string
	DisconnectAll   string

	// 工具菜单
	DataMigration  string
	DataSync       string
	SchemaCompare  string
	DumpSQL        string
	ERDiagram      string
	ConnMonitor    string
	OperationLog   string
	CommandPalette string
	GlobalSearch   string

	// 帮助菜单
	Documentation string
	ReportIssue   string
	DevTools      string

	// 托盘菜单
	TrayConnectedFmt string
	TrayShowMain     string
	TrayTheme        string
	TrayThemeLight   string
	TrayThemeDark    string
	TrayThemeSystem  string

	// 退出确认弹窗
	QuitConfirmTitle     string
	QuitConfirmMsgSuffix string
	QuitConfirmDiscard   string
	QuitConfirmCancel    string
}

func getMenuLabels(lang string) menuLabels {
	if backend.NormalizeAppLanguage(lang) == "en-US" {
		return menuLabels{
			AboutApp:    "About iDBLink",
			CheckUpdate: "Check for Updates...",
			Settings:    "Settings...",
			Services:    "Services",
			HideApp:     "Hide iDBLink",
			HideOthers:  "Hide Others",
			ShowAll:     "Show All",
			QuitApp:     "Quit iDBLink",

			File:       "File",
			Edit:       "Edit",
			View:       "View",
			Connection: "Connection",
			Tools:      "Tools",
			Help:       "Help",

			NewConnection:     "New Connection",
			OpenSQLFile:       "Open SQL File...",
			Save:              "Save",
			SaveAs:            "Save As...",
			ImportExportConns: "Import / Export Connections...",
			Exit:              "Exit",

			Undo:      "Undo",
			Redo:      "Redo",
			Cut:       "Cut",
			Copy:      "Copy",
			Paste:     "Paste",
			SelectAll: "Select All",

			Refresh:          "Refresh",
			ToggleSidebar:    "Toggle Sidebar",
			ZoomIn:           "Zoom In",
			ZoomOut:          "Zoom Out",
			ActualSize:       "Actual Size",
			ToggleFullscreen: "Toggle Full Screen",

			NewQuery:        "New Query",
			ExecuteQuery:    "Execute Query",
			ConnectSelected: "Connect Selected",
			Disconnect:      "Disconnect",
			DisconnectAll:   "Disconnect All",

			DataMigration:  "Data Migration...",
			DataSync:       "Data Compare & Sync...",
			SchemaCompare:  "Schema Compare & Sync...",
			DumpSQL:        "Dump SQL File...",
			ERDiagram:      "ER Diagram...",
			ConnMonitor:    "Connection Monitor...",
			OperationLog:   "Operation Log",
			CommandPalette: "Command Palette...",
			GlobalSearch:   "Global Search...",

			Documentation: "Project Homepage / Docs",
			ReportIssue:   "Report an Issue",
			DevTools:      "Developer Tools",

			TrayConnectedFmt: "iDBLink · %d/%d connected",
			TrayShowMain:     "Show Main Window",
			TrayTheme:        "Appearance",
			TrayThemeLight:   "Light",
			TrayThemeDark:    "Dark",
			TrayThemeSystem:  "System",

			QuitConfirmTitle:     "Quit Confirmation",
			QuitConfirmMsgSuffix: ". Unsaved changes will be lost. Quit anyway?",
			QuitConfirmDiscard:   "Discard & Quit",
			QuitConfirmCancel:    "Cancel",
		}
	}

	return menuLabels{
		AboutApp:    "关于 iDBLink",
		CheckUpdate: "检查更新...",
		Settings:    "设置...",
		Services:    "服务",
		HideApp:     "隐藏 iDBLink",
		HideOthers:  "隐藏其他",
		ShowAll:     "全部显示",
		QuitApp:     "退出 iDBLink",

		File:       "文件",
		Edit:       "编辑",
		View:       "查看",
		Connection: "连接",
		Tools:      "工具",
		Help:       "帮助",

		NewConnection:     "新建连接",
		OpenSQLFile:       "打开 SQL 文件...",
		Save:              "保存",
		SaveAs:            "另存为...",
		ImportExportConns: "导入 / 导出连接...",
		Exit:              "退出",

		Undo:      "撤销",
		Redo:      "重做",
		Cut:       "剪切",
		Copy:      "复制",
		Paste:     "粘贴",
		SelectAll: "全选",

		Refresh:          "刷新",
		ToggleSidebar:    "切换侧边栏",
		ZoomIn:           "放大",
		ZoomOut:          "缩小",
		ActualSize:       "实际大小",
		ToggleFullscreen: "全屏切换",

		NewQuery:        "新建查询",
		ExecuteQuery:    "执行查询",
		ConnectSelected: "连接所选",
		Disconnect:      "断开连接",
		DisconnectAll:   "断开全部连接",

		DataMigration:  "数据迁移...",
		DataSync:       "数据对比与同步...",
		SchemaCompare:  "结构对比与同步...",
		DumpSQL:        "转储 SQL 文件...",
		ERDiagram:      "ER 图...",
		ConnMonitor:    "连接监控...",
		OperationLog:   "操作日志",
		CommandPalette: "命令面板...",
		GlobalSearch:   "全局搜索...",

		Documentation: "项目主页 / 文档",
		ReportIssue:   "反馈问题",
		DevTools:      "开发者工具",

		TrayConnectedFmt: "iDBLink · 已连接 %d/%d",
		TrayShowMain:     "显示主窗口",
		TrayTheme:        "外观",
		TrayThemeLight:   "浅色",
		TrayThemeDark:    "深色",
		TrayThemeSystem:  "跟随系统",

		QuitConfirmTitle:     "退出确认",
		QuitConfirmMsgSuffix: "，退出后将丢失。确定要退出吗？",
		QuitConfirmDiscard:   "放弃并退出",
		QuitConfirmCancel:    "取消",
	}
}

func addRoleWithLabel(m *application.Menu, role application.Role, label string) {
	m.AddRole(role)
	if item := m.FindByRole(role); item != nil {
		item.SetLabel(label)
	}
}

func createAppMenu(app *backend.App, L menuLabels) *application.Menu {
	m := application.NewMenu()
	m.Add(L.AboutApp).OnClick(callback(app, "about", ""))
	m.Add(L.CheckUpdate).OnClick(callback(app, "check-update", ""))
	m.AddSeparator()
	m.Add(L.Settings).SetAccelerator("CmdOrCtrl+,").OnClick(callback(app, "options", "mod+,"))
	m.AddSeparator()
	addRoleWithLabel(m, application.ServicesMenu, L.Services)
	m.AddSeparator()
	// 显式指定 Role + 快捷键：保留 macOS 原生响应链（hide:/hideOtherApplications:/unhideAllApplications:/terminate:），
	// 同时支持中英文文案切换，且不依赖 globalApplication 已初始化。
	m.Add(L.HideApp).SetRole(application.Hide).SetAccelerator("CmdOrCtrl+h")
	m.Add(L.HideOthers).SetRole(application.HideOthers).SetAccelerator("CmdOrCtrl+OptionOrAlt+h")
	m.Add(L.ShowAll).SetRole(application.ShowAll)
	m.AddSeparator()
	m.Add(L.QuitApp).SetRole(application.Quit).SetAccelerator("CmdOrCtrl+q")
	return m
}

func createFileMenu(app *backend.App, wailsApp *application.App, goos string, L menuLabels) *application.Menu {
	m := application.NewMenu()
	m.Add(L.NewConnection).SetAccelerator("CmdOrCtrl+n").OnClick(callback(app, "new-connection", "mod+n"))
	m.Add(L.OpenSQLFile).SetAccelerator("CmdOrCtrl+o").OnClick(callback(app, "open-sql-file", "mod+o"))
	m.AddSeparator()
	m.Add(L.Save).SetAccelerator("CmdOrCtrl+s").OnClick(callback(app, "save", "mod+s"))
	m.Add(L.SaveAs).SetAccelerator("Shift+CmdOrCtrl+s").OnClick(callback(app, "save-as", "mod+shift+s"))
	m.AddSeparator()
	m.Add(L.ImportExportConns).SetAccelerator("CmdOrCtrl+i").OnClick(callback(app, "import-connections", "mod+i"))
	if goos != "darwin" {
		m.AddSeparator()
		m.Add(L.Exit).SetAccelerator("CmdOrCtrl+q").OnClick(func(*application.Context) {
			if wailsApp != nil {
				wailsApp.Quit()
			}
		})
	}
	return m
}

func createEditMenu(L menuLabels) *application.Menu {
	m := application.NewMenu()
	// 全平台复用 Wails 原生编辑 Role + 本地化文案：
	// macOS 走 Cocoa responder chain（保留 WKWebView ⌘C/⌘V/⌘X/⌘Z/⌘A），
	// Windows/Linux 走 Wails 内置窗口编辑方法，并去掉无用的朗读/粘贴匹配样式等冗余项。
	addRoleWithLabel(m, application.Undo, L.Undo)
	addRoleWithLabel(m, application.Redo, L.Redo)
	m.AddSeparator()
	addRoleWithLabel(m, application.Cut, L.Cut)
	addRoleWithLabel(m, application.Copy, L.Copy)
	addRoleWithLabel(m, application.Paste, L.Paste)
	addRoleWithLabel(m, application.SelectAll, L.SelectAll)
	return m
}

func createViewMenu(app *backend.App, wailsApp *application.App, goos string, L menuLabels) *application.Menu {
	// 原生窗口操作（v3）：菜单直调窗口方法，不经前端事件转发；录制快捷键时改为上报按键
	withMain := func(combo string, f func(application.Window)) func(*application.Context) {
		return func(*application.Context) {
			if app.IsShortcutRecording() && combo != "" {
				emitNativeShortcut(combo)
				return
			}
			if wailsApp != nil {
				if w, ok := wailsApp.Window.Get("main"); ok {
					f(w)
				}
			}
		}
	}
	// macOS 全屏用系统惯例 ⌃⌘F，其他平台 F11
	fullscreenAccel, fullscreenCombo := "f11", "f11"
	if goos == "darwin" {
		fullscreenAccel, fullscreenCombo = "Ctrl+Cmd+f", "mod+ctrl+f"
	}
	m := application.NewMenu()
	m.Add(L.Refresh).SetAccelerator("f5").OnClick(callback(app, "refresh", "f5"))
	m.Add(L.ToggleSidebar).SetAccelerator("CmdOrCtrl+b").OnClick(callback(app, "toggle-sidebar", "mod+b"))
	m.AddSeparator()
	m.Add(L.ZoomIn).SetAccelerator("CmdOrCtrl+plus").OnClick(withMain("mod+=", func(w application.Window) { w.ZoomIn() }))
	m.Add(L.ZoomOut).SetAccelerator("CmdOrCtrl+-").OnClick(withMain("mod+-", func(w application.Window) { w.ZoomOut() }))
	m.Add(L.ActualSize).SetAccelerator("CmdOrCtrl+0").OnClick(withMain("mod+0", func(w application.Window) { w.ZoomReset() }))
	m.AddSeparator()
	m.Add(L.ToggleFullscreen).SetAccelerator(fullscreenAccel).OnClick(withMain(fullscreenCombo, func(w application.Window) { w.ToggleFullscreen() }))
	return m
}

func createConnectionMenu(app *backend.App, L menuLabels) *application.Menu {
	m := application.NewMenu()
	// 新建查询使用 Shift+CmdOrCtrl+q，避免与 macOS Cmd+Q 退出冲突（与前端 menuShortcuts 一致）
	m.Add(L.NewQuery).SetAccelerator("Shift+CmdOrCtrl+q").OnClick(callback(app, "new-query", "mod+shift+q"))
	m.Add(L.ExecuteQuery).SetAccelerator("CmdOrCtrl+enter").OnClick(callback(app, "execute-query", "mod+enter"))
	m.AddSeparator()
	m.Add(L.ConnectSelected).SetAccelerator("Shift+CmdOrCtrl+c").OnClick(callback(app, "connect-selected", "mod+shift+c"))
	m.Add(L.Disconnect).OnClick(callback(app, "disconnect", ""))
	m.Add(L.DisconnectAll).OnClick(callback(app, "disconnect-all", ""))
	return m
}

func createToolsMenu(app *backend.App, goos string, L menuLabels) *application.Menu {
	m := application.NewMenu()
	m.Add(L.DataMigration).OnClick(callback(app, "data-migration", ""))
	m.Add(L.DataSync).OnClick(callback(app, "data-sync", ""))
	m.Add(L.SchemaCompare).OnClick(callback(app, "schema-compare", ""))
	m.Add(L.DumpSQL).OnClick(callback(app, "dump-sql", ""))
	m.AddSeparator()
	m.Add(L.ERDiagram).OnClick(callback(app, "model-designer", ""))
	m.Add(L.ConnMonitor).OnClick(callback(app, "connection-monitor", ""))
	m.Add(L.OperationLog).OnClick(callback(app, "operation-log", ""))
	m.AddSeparator()
	m.Add(L.CommandPalette).SetAccelerator("CmdOrCtrl+k").OnClick(callback(app, "command-palette", "mod+k"))
	m.Add(L.GlobalSearch).SetAccelerator("Shift+CmdOrCtrl+f").OnClick(callback(app, "search", "mod+shift+f"))
	if goos != "darwin" {
		m.AddSeparator()
		m.Add(L.Settings).SetAccelerator("CmdOrCtrl+,").OnClick(callback(app, "options", "mod+,"))
	}
	return m
}

func createHelpMenu(app *backend.App, goos string, L menuLabels) *application.Menu {
	m := application.NewMenu()
	m.Add(L.Documentation).OnClick(callback(app, "documentation", ""))
	m.Add(L.ReportIssue).OnClick(callback(app, "report-issue", ""))
	if goos != "darwin" {
		// macOS 的「关于」与「检查更新」已放在应用菜单（iDBLink）内，不在帮助菜单重复列出
		m.AddSeparator()
		m.Add(L.CheckUpdate).OnClick(callback(app, "check-update", ""))
		m.Add(L.AboutApp).OnClick(callback(app, "about", ""))
	}
	m.AddSeparator()
	m.Add(L.DevTools).SetAccelerator("f12").OnClick(func(*application.Context) {
		if app.IsShortcutRecording() {
			emitNativeShortcut("f12")
			return
		}
		app.ShowDevTools()
	})
	return m
}

func createMenuForOS(app *backend.App, wailsApp *application.App, goos string, lang string) *application.Menu {
	L := getMenuLabels(lang)
	menu := application.NewMenu()

	if goos == "darwin" {
		menu.AddSubmenu("iDBLink").Append(createAppMenu(app, L))
	}
	menu.AddSubmenu(L.File).Append(createFileMenu(app, wailsApp, goos, L))
	menu.AddSubmenu(L.Edit).Append(createEditMenu(L))
	menu.AddSubmenu(L.View).Append(createViewMenu(app, wailsApp, goos, L))
	menu.AddSubmenu(L.Connection).Append(createConnectionMenu(app, L))
	menu.AddSubmenu(L.Tools).Append(createToolsMenu(app, goos, L))
	menu.AddSubmenu(L.Help).Append(createHelpMenu(app, goos, L))

	return menu
}

func createMenu(app *backend.App, wailsApp *application.App, lang string) *application.Menu {
	return createMenuForOS(app, wailsApp, gos.GOOS, lang)
}

func formatTrayHeader(L menuLabels, connected, total int) string {
	return fmt.Sprintf(L.TrayConnectedFmt, connected, total)
}
