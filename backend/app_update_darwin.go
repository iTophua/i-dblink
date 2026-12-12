//go:build darwin

package backend

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// detectInstallCapability 判断当前 macOS 运行环境对目标安装包支持的安装方式。
func detectInstallCapability(assetName string) (string, bool) {
	lower := strings.ToLower(strings.TrimSpace(assetName))
	if lower == "" {
		return installModeManual, false
	}
	if strings.HasSuffix(lower, ".zip") {
		if exePath, err := updateExecutablePath(); err == nil {
			if _, ok := resolveWritableMacAppBundle(exePath); ok {
				return installModeReplace, true
			}
		}
		return installModeManual, false
	}
	if strings.HasSuffix(lower, ".dmg") {
		return installModeRunInstaller, true
	}
	return installModeManual, false
}

// resolveWritableMacAppBundle 从当前可执行路径解析 .app 路径，并实测目标父目录可写。
// 开发模式、只读 DMG 卷或 macOS AppTranslocation 路径一律返回 false，由上层走安全回退。
func resolveWritableMacAppBundle(exePath string) (string, bool) {
	resolved, err := filepath.EvalSymlinks(exePath)
	if err != nil {
		resolved = exePath
	}
	clean := filepath.Clean(resolved)
	if strings.Contains(clean, "/AppTranslocation/") || strings.HasPrefix(clean, "/Volumes/") {
		return "", false
	}

	// 标准包结构：<parent>/<Name>.app/Contents/MacOS/<binary>
	macosDir := filepath.Dir(clean)
	contentsDir := filepath.Dir(macosDir)
	appDir := filepath.Dir(contentsDir)
	if filepath.Base(macosDir) != "MacOS" ||
		filepath.Base(contentsDir) != "Contents" ||
		!strings.HasSuffix(strings.ToLower(appDir), ".app") ||
		strings.HasSuffix(strings.ToLower(appDir), ".dev.app") {
		return "", false
	}

	parentDir := filepath.Dir(appDir)
	if !isDirWritable(parentDir) {
		return "", false
	}
	return appDir, true
}

func isDirWritable(dir string) bool {
	f, err := os.CreateTemp(dir, ".idblink-update-probe-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

func installDownloadedUpdate(filePath string, workDir string) (InstallUpdateResult, bool, error) {
	lower := strings.ToLower(filePath)

	if strings.HasSuffix(lower, ".dmg") {
		if err := exec.Command("open", filePath).Start(); err != nil {
			return InstallUpdateResult{}, false, fmt.Errorf("打开 DMG 失败: %w", err)
		}
		return InstallUpdateResult{
			Action:  "opened_installer",
			Message: "已打开 DMG 安装镜像，请拖动 iDBLink 到应用程序文件夹完成覆盖安装",
		}, false, nil
	}

	if strings.HasSuffix(lower, ".zip") {
		exePath, err := updateExecutablePath()
		if err == nil {
			if targetApp, ok := resolveWritableMacAppBundle(exePath); ok {
				if err := launchMacZipReplaceAndRestart(filePath, targetApp, workDir); err != nil {
					return InstallUpdateResult{}, false, err
				}
				return InstallUpdateResult{
					Action:  "restarting",
					Message: "正在替换应用并重启到新版本...",
				}, true, nil
			}
		}
	}

	// 开发模式、只读目录或不支持自动替换的格式：安全回退为在 Finder 中定位安装包
	if err := exec.Command("open", "-R", filePath).Start(); err != nil {
		return InstallUpdateResult{}, false, fmt.Errorf("打开安装包位置失败: %w", err)
	}
	return InstallUpdateResult{
		Action:  "revealed",
		Message: "当前运行位置不支持自动覆盖，已在 Finder 中定位安装包",
	}, false, nil
}

func launchMacZipReplaceAndRestart(zipPath string, targetApp string, workDir string) error {
	if workDir == "" {
		workDir = filepath.Dir(zipPath)
	}
	extractDir := filepath.Join(workDir, "extracted")
	if err := os.MkdirAll(extractDir, 0o700); err != nil {
		return fmt.Errorf("创建解压目录失败: %w", err)
	}

	// 使用 macOS 原生 ditto 解压，完整保留 .app 的权限、符号链接和签名结构
	if out, err := exec.Command("ditto", "-x", "-k", zipPath, extractDir).CombinedOutput(); err != nil {
		return fmt.Errorf("解压更新包失败: %w (%s)", err, strings.TrimSpace(string(out)))
	}

	extractedApp, err := findExtractedMacApp(extractDir)
	if err != nil {
		return err
	}

	scriptPath := filepath.Join(workDir, "apply_update.sh")
	script := buildMacReplaceScript(os.Getpid(), extractedApp, targetApp, workDir)
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		return fmt.Errorf("写入更新脚本失败: %w", err)
	}

	cmd := exec.Command("/bin/sh", scriptPath)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动更新脚本失败: %w", err)
	}
	return nil
}

func findExtractedMacApp(extractDir string) (string, error) {
	entries, err := os.ReadDir(extractDir)
	if err != nil {
		return "", fmt.Errorf("读取解压目录失败: %w", err)
	}
	var candidate string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(strings.ToLower(name), ".app") {
			continue
		}
		full := filepath.Join(extractDir, name)
		if strings.EqualFold(name, "iDBLink.app") {
			candidate = full
			break
		}
		if candidate == "" {
			candidate = full
		}
	}
	if candidate == "" {
		return "", errors.New("更新包中未找到有效的 .app 应用包")
	}

	macosDir := filepath.Join(candidate, "Contents", "MacOS")
	binEntries, err := os.ReadDir(macosDir)
	if err != nil || len(binEntries) == 0 {
		return "", errors.New("更新包中的 .app 缺少可执行文件")
	}
	return candidate, nil
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func buildMacReplaceScript(pid int, extractedApp string, targetApp string, workDir string) string {
	backupApp := fmt.Sprintf("%s.bak.%d", targetApp, pid)
	return fmt.Sprintf(`#!/bin/sh
set -u
PID=%d
NEW_APP=%s
TARGET_APP=%s
BACKUP_APP=%s
WORK_DIR=%s

# 等待当前进程退出（最多 15 秒）
i=0
while [ "$i" -lt 150 ]; do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 0.1
  i=$((i + 1))
done

rm -rf "$BACKUP_APP" 2>/dev/null || true

if [ -d "$TARGET_APP" ]; then
  if ! mv "$TARGET_APP" "$BACKUP_APP"; then
    exit 1
  fi
fi

if ! mv "$NEW_APP" "$TARGET_APP"; then
  if [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
  fi
  exit 1
fi

rm -rf "$BACKUP_APP" 2>/dev/null || true
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
open -n "$TARGET_APP" 2>/dev/null || open "$TARGET_APP" 2>/dev/null || true
rm -rf "$WORK_DIR" 2>/dev/null || true
`, pid,
		shellSingleQuote(extractedApp),
		shellSingleQuote(targetApp),
		shellSingleQuote(backupApp),
		shellSingleQuote(workDir),
	)
}
