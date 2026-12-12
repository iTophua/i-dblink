package backend

import (
	"fmt"
	"log/slog"
	"strings"
)

// startupLanguageKey app_config 里存界面语言的键（供下次启动早期初始化系统菜单栏与托盘语言）
const startupLanguageKey = "startup_language"

// defaultStartupLanguage 没存过或非法值时的默认语言
const defaultStartupLanguage = "zh-CN"

// NormalizeAppLanguage 将前端语言标识归一化为受支持的 zh-CN 或 en-US。
func NormalizeAppLanguage(lang string) string {
	trimmed := strings.TrimSpace(lang)
	if trimmed == "" {
		return defaultStartupLanguage
	}
	lower := strings.ToLower(trimmed)
	if lower == "en" || strings.HasPrefix(lower, "en-") || strings.HasPrefix(lower, "en_") {
		return "en-US"
	}
	if lower == "zh" || strings.HasPrefix(lower, "zh-") || strings.HasPrefix(lower, "zh_") {
		return "zh-CN"
	}
	return defaultStartupLanguage
}

// StartupLanguage 读取上次保存的界面语言；缺失或读取失败时回退默认值。
func (s *Storage) StartupLanguage() string {
	if s == nil {
		return defaultStartupLanguage
	}
	raw, found, err := s.GetAppConfig(startupLanguageKey)
	if err != nil {
		slog.Warn("Failed to read startup language", "error", err)
		return defaultStartupLanguage
	}
	if !found {
		return defaultStartupLanguage
	}
	return NormalizeAppLanguage(raw)
}

// SetMenuLanguage 持久化界面语言，并触发主进程实时刷新系统菜单栏与托盘菜单语言。
func (a *App) SetMenuLanguage(lang string) error {
	normalized := NormalizeAppLanguage(lang)
	if a.storage != nil {
		if err := a.storage.SetAppConfig(startupLanguageKey, normalized); err != nil {
			return fmt.Errorf("failed to save startup language: %w", err)
		}
	}
	a.fireLanguageChanged(normalized)
	return nil
}
