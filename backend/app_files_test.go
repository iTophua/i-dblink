package backend

import "strings"
import "testing"

// 导入导出弹窗的保存对话框按格式名选过滤器：新加的 jsonl / redis 两个格式名要认得，
// 认不出的格式退回「所有文件」（免得保存面板把文件类型锁死成错的）。
// primary 是第一个模式里的扩展名：前端 pickExportPath 给没有扩展名的路径补的就是它
func TestExportFileFilter(t *testing.T) {
	cases := []struct {
		format  string
		name    string
		pattern string
		primary string
	}{
		{"csv", "CSV 文件", "*.csv", "csv"},
		{"xlsx", "Excel 工作簿", "*.xlsx", "xlsx"},
		{"json", "JSON 文件", "*.json", "json"},
		{"jsonl", "JSON Lines", "*.jsonl;*.ndjson;*.json", "jsonl"},
		{"redis", "Redis 命令脚本", "*.redis;*.txt", "redis"},
		{"txt", "文本文件", "*.txt", "txt"},
		{"", "所有文件", "*.*", "*"},
		{"no-such-format", "所有文件", "*.*", "*"},
	}
	for _, tc := range cases {
		name, pattern := exportFileFilter(tc.format)
		if name != tc.name || pattern != tc.pattern {
			t.Errorf("exportFileFilter(%q) = (%q, %q), want (%q, %q)", tc.format, name, pattern, tc.name, tc.pattern)
		}
		if primary := strings.TrimPrefix(strings.SplitN(pattern, ";", 2)[0], "*."); primary != tc.primary {
			t.Errorf("exportFileFilter(%q) primary extension = %q, want %q", tc.format, primary, tc.primary)
		}
	}
}
