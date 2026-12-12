package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"

	"idblink/backend"
)

func TestCreateMenu_DarwinChineseAndEnglish(t *testing.T) {
	app := backend.NewApp()

	zhMenu := createMenuForOS(app, nil, "darwin", "zh-CN")
	// 确认不再包含「窗口」顶层菜单，也不再包含顶栏「备份/恢复」
	for _, removed := range []string{"窗口", "Window", "备份数据库...", "恢复数据库...", "Edit", "Speech"} {
		if zhMenu.FindByLabel(removed) != nil {
			t.Errorf("zh-CN darwin menu should not contain %q", removed)
		}
	}
	// 确认中文顶栏与核心项存在
	for _, want := range []string{
		"iDBLink", "关于 iDBLink", "设置...", "退出 iDBLink",
		"文件", "打开 SQL 文件...", "导入 / 导出连接...",
		"编辑", "撤销", "重做", "剪切", "复制", "粘贴", "全选",
		"查看", "切换侧边栏",
		"连接", "新建查询", "断开全部连接",
		"工具", "数据迁移...", "数据对比与同步...", "结构对比与同步...", "命令面板...",
		"帮助", "项目主页 / 文档", "反馈问题", "检查更新...",
	} {
		if zhMenu.FindByLabel(want) == nil {
			t.Errorf("zh-CN darwin menu missing %q", want)
		}
	}

	// 新建查询不能与 Cmd+Q 退出冲突
	newQuery := zhMenu.FindByLabel("新建查询")
	if newQuery == nil {
		t.Fatal("missing 新建查询")
	}
	if acc := newQuery.GetAccelerator(); acc == "CmdOrCtrl+q" || acc == "Command+q" || acc == "Meta+q" {
		t.Errorf("新建查询 accelerator %q collides with Quit", acc)
	}

	// 编辑菜单必须保留原生 Role，确保 macOS WKWebView 剪贴板响应链正常
	for _, role := range []application.Role{
		application.Undo, application.Redo, application.Cut,
		application.Copy, application.Paste, application.SelectAll,
	} {
		if zhMenu.FindByRole(role) == nil {
			t.Errorf("darwin menu missing native role %v", role)
		}
	}

	// macOS 帮助菜单不再重复放「检查更新...」和「关于 iDBLink」（已在 iDBLink 应用菜单中）
	helpMenu := createHelpMenu(app, "darwin", getMenuLabels("zh-CN"))
	if helpMenu.FindByLabel("检查更新...") != nil {
		t.Error("darwin Help menu should not duplicate 检查更新...")
	}
	if helpMenu.FindByLabel("关于 iDBLink") != nil {
		t.Error("darwin Help menu should not duplicate 关于 iDBLink")
	}

	// 英文切换校验
	enMenu := createMenuForOS(app, nil, "darwin", "en-US")
	for _, want := range []string{
		"About iDBLink", "Settings...", "Quit iDBLink",
		"File", "Open SQL File...",
		"Edit", "Undo", "Copy", "Paste", "Select All",
		"View", "Toggle Sidebar",
		"Connection", "New Query", "Disconnect All",
		"Tools", "Data Migration...", "Data Compare & Sync...", "Schema Compare & Sync...",
		"Help", "Project Homepage / Docs", "Report an Issue",
	} {
		if enMenu.FindByLabel(want) == nil {
			t.Errorf("en-US darwin menu missing %q", want)
		}
	}
	if enMenu.FindByLabel("Window") != nil {
		t.Error("en-US darwin menu should not contain Window")
	}
}

func TestCreateMenu_NonDarwinContainsSettingsInToolsAndAboutInHelp(t *testing.T) {
	app := backend.NewApp()
	winMenu := createMenuForOS(app, nil, "windows", "zh-CN")

	if winMenu.FindByLabel("iDBLink") != nil {
		t.Error("non-darwin menu should not have macOS AppMenu")
	}
	for _, want := range []string{"退出", "设置...", "检查更新...", "关于 iDBLink", "编辑", "复制", "结构对比与同步..."} {
		if winMenu.FindByLabel(want) == nil {
			t.Errorf("windows zh-CN menu missing %q", want)
		}
	}
	if winMenu.FindByLabel("窗口") != nil {
		t.Error("windows menu should not contain 窗口")
	}
}
