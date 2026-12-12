//go:build !darwin && !windows

package backend

import (
	"fmt"
	"os/exec"
	"path/filepath"
)

func detectInstallCapability(_ string) (string, bool) {
	return installModeManual, false
}

func installDownloadedUpdate(filePath string, _ string) (InstallUpdateResult, bool, error) {
	dir := filepath.Dir(filePath)
	if err := exec.Command("xdg-open", dir).Start(); err != nil {
		return InstallUpdateResult{}, false, fmt.Errorf("打开下载目录失败: %w", err)
	}
	return InstallUpdateResult{
		Action:  "revealed",
		Message: "已在文件管理器中打开安装包所在目录",
	}, false, nil
}
