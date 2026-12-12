//go:build windows

package backend

import (
	"fmt"
	"os/exec"
	"strings"
)

func detectInstallCapability(assetName string) (string, bool) {
	lower := strings.ToLower(strings.TrimSpace(assetName))
	if strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".msi") {
		return installModeRunInstaller, true
	}
	return installModeManual, false
}

func installDownloadedUpdate(filePath string, _ string) (InstallUpdateResult, bool, error) {
	lower := strings.ToLower(filePath)
	if strings.HasSuffix(lower, ".exe") {
		if err := exec.Command(filePath).Start(); err != nil {
			return InstallUpdateResult{}, false, fmt.Errorf("启动安装程序失败: %w", err)
		}
		return InstallUpdateResult{
			Action:  "launching_installer",
			Message: "正在启动安装程序并退出当前版本...",
		}, true, nil
	}
	if strings.HasSuffix(lower, ".msi") {
		if err := exec.Command("msiexec", "/i", filePath).Start(); err != nil {
			return InstallUpdateResult{}, false, fmt.Errorf("启动 MSI 安装程序失败: %w", err)
		}
		return InstallUpdateResult{
			Action:  "launching_installer",
			Message: "正在启动安装程序并退出当前版本...",
		}, true, nil
	}

	if err := exec.Command("explorer.exe", "/select,"+filePath).Start(); err != nil {
		return InstallUpdateResult{}, false, fmt.Errorf("打开安装包位置失败: %w", err)
	}
	return InstallUpdateResult{
		Action:  "revealed",
		Message: "已在资源管理器中定位安装包",
	}, false, nil
}
