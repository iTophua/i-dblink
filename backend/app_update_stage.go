package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	pendingUpdateDirName      = "pending-update"
	pendingUpdateManifestName = "manifest.json"
	updateStagedEvent         = "update-staged"
	maxPendingApplyAttempts   = 2
)

// PendingUpdateInfo 返回给前端的「已后台暂存、待下次启动或立即重启更新」状态。
type PendingUpdateInfo struct {
	Version        string `json:"version"`
	AssetName      string `json:"asset_name"`
	FilePath       string `json:"file_path"`
	Verified       bool   `json:"verified"`
	CanAutoInstall bool   `json:"can_auto_install"`
	InstallMode    string `json:"install_mode"`
	ReadyAt        string `json:"ready_at"`
}

// pendingUpdateManifest 持久化在 <DataDir>/pending-update/manifest.json 中的待安装元数据。
type pendingUpdateManifest struct {
	Version     string `json:"version"`
	AssetName   string `json:"asset_name"`
	FilePath    string `json:"file_path"`
	SHA256      string `json:"sha256"`
	Verified    bool   `json:"verified"`
	InstallMode string `json:"install_mode"`
	ReadyAt     string `json:"ready_at"`
	Attempts    int    `json:"attempts"`
}

// 测试可覆盖钩子：允许单测覆盖启动自动应用时调用的安装动作。
var updateApplyPendingFunc = installDownloadedUpdate

func pendingUpdateDir(dataDir string) string {
	return filepath.Join(dataDir, pendingUpdateDirName)
}

func pendingUpdateManifestPath(dataDir string) string {
	return filepath.Join(pendingUpdateDir(dataDir), pendingUpdateManifestName)
}

func isPathWithinDir(dir string, target string) bool {
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return false
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(absDir, absTarget)
	if err != nil {
		return false
	}
	return rel != "" && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func computeFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func writePendingManifest(dataDir string, m pendingUpdateManifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	manifestPath := pendingUpdateManifestPath(dataDir)
	tmpPath := manifestPath + ".tmp"
	if err := os.WriteFile(tmpPath, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmpPath, manifestPath)
}

func loadValidPendingManifest(dataDir string, verifyHash bool) (*pendingUpdateManifest, error) {
	pDir := pendingUpdateDir(dataDir)
	manifestPath := pendingUpdateManifestPath(dataDir)
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}

	var m pendingUpdateManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		_ = os.RemoveAll(pDir)
		return nil, nil
	}

	// 当前版本已不低于暂存版本（说明更新已生效或用户已手动升级），清理残留并放行启动
	if m.Version == "" || compareVersions(normalizeVersion(m.Version), normalizeVersion(AppVersion)) <= 0 {
		_ = os.RemoveAll(pDir)
		return nil, nil
	}

	// 校验文件路径必须位于 pending-update 目录内部，阻止篡改路径指向任意文件
	if m.FilePath == "" || !isPathWithinDir(pDir, m.FilePath) {
		_ = os.RemoveAll(pDir)
		return nil, nil
	}
	fi, err := os.Stat(m.FilePath)
	if err != nil || fi.IsDir() || fi.Size() <= 0 || fi.Size() > maxUpdateAssetBytes {
		_ = os.RemoveAll(pDir)
		return nil, nil
	}
	if len(m.SHA256) != 64 || !isHexString(m.SHA256) {
		_ = os.RemoveAll(pDir)
		return nil, nil
	}

	if verifyHash {
		actualSHA, err := computeFileSHA256(m.FilePath)
		if err != nil || !strings.EqualFold(actualSHA, m.SHA256) {
			_ = os.RemoveAll(pDir)
			return nil, nil
		}
	}

	return &m, nil
}

func manifestToPendingInfo(m *pendingUpdateManifest) *PendingUpdateInfo {
	if m == nil {
		return nil
	}
	mode, canAuto := detectInstallCapability(m.AssetName)
	return &PendingUpdateInfo{
		Version:        m.Version,
		AssetName:      m.AssetName,
		FilePath:       m.FilePath,
		Verified:       m.Verified,
		CanAutoInstall: canAuto,
		InstallMode:    mode,
		ReadyAt:        m.ReadyAt,
	}
}

// GetPendingUpdate 返回当前已后台下载就绪、尚未安装的更新信息（无或已过期时返回 nil）。
func (a *App) GetPendingUpdate() (*PendingUpdateInfo, error) {
	m, err := loadValidPendingManifest(a.DataDir(), false)
	if err != nil || m == nil {
		return nil, err
	}
	return manifestToPendingInfo(m), nil
}

// StageUpdate 在后台静默下载并校验更新包到持久化目录，留待下次启动自动应用（或由用户随时点击立即更新）。
func (a *App) StageUpdate(version string, assetURL string, assetName string, checksumURL string) (PendingUpdateInfo, error) {
	var res PendingUpdateInfo
	cleanVer := strings.TrimSpace(version)
	if cleanVer == "" || compareVersions(normalizeVersion(cleanVer), normalizeVersion(AppVersion)) <= 0 {
		return res, errors.New("目标版本无需更新")
	}
	if err := validateUpdateURL(assetURL); err != nil {
		return res, err
	}
	if checksumURL != "" {
		if err := validateUpdateURL(checksumURL); err != nil {
			return res, err
		}
	}
	safeName := sanitizeAssetName(assetName, assetURL)
	if safeName == "" {
		return res, errors.New("无法确定安装包文件名")
	}

	// 同版本已经暂存且有效，直接复用，不重复下载
	if existing, err := loadValidPendingManifest(a.DataDir(), true); err == nil && existing != nil {
		if compareVersions(normalizeVersion(existing.Version), normalizeVersion(cleanVer)) == 0 {
			return *manifestToPendingInfo(existing), nil
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	doneCh := make(chan struct{})
	a.updater.mu.Lock()
	if a.updater.downloading {
		a.updater.mu.Unlock()
		cancel()
		close(doneCh)
		return res, errors.New("已有更新正在下载中")
	}
	a.updater.downloading = true
	a.updater.downloadingBackground = true
	a.updater.cancel = cancel
	a.updater.downloadDone = doneCh
	a.updater.mu.Unlock()

	defer func() {
		cancel()
		a.updater.mu.Lock()
		a.updater.downloading = false
		a.updater.downloadingBackground = false
		a.updater.cancel = nil
		a.updater.downloadDone = nil
		a.updater.mu.Unlock()
		close(doneCh)
	}()

	pDir := pendingUpdateDir(a.DataDir())
	if err := os.MkdirAll(pDir, 0o700); err != nil {
		return res, fmt.Errorf("创建暂存目录失败: %w", err)
	}
	stageDir, err := os.MkdirTemp(pDir, ".staging-*")
	if err != nil {
		return res, fmt.Errorf("创建临时暂存目录失败: %w", err)
	}
	defer func() {
		_ = os.RemoveAll(stageDir)
	}()

	downloadedPath, actualSHA, verified, err := downloadAndVerifyAsset(ctx, stageDir, safeName, assetURL, checksumURL, false)
	if err != nil {
		return res, err
	}

	// 清理旧的待安装产物，但保留本次的临时目录直到原子移动完成
	if entries, readErr := os.ReadDir(pDir); readErr == nil {
		stageBase := filepath.Base(stageDir)
		for _, entry := range entries {
			if entry.Name() == stageBase {
				continue
			}
			_ = os.RemoveAll(filepath.Join(pDir, entry.Name()))
		}
	}

	finalPath := filepath.Join(pDir, safeName)
	if err := os.Rename(downloadedPath, finalPath); err != nil {
		return res, fmt.Errorf("保存暂存安装包失败: %w", err)
	}

	mode, canAuto := detectInstallCapability(safeName)
	manifest := pendingUpdateManifest{
		Version:     cleanVer,
		AssetName:   safeName,
		FilePath:    finalPath,
		SHA256:      actualSHA,
		Verified:    verified,
		InstallMode: mode,
		ReadyAt:     time.Now().UTC().Format(time.RFC3339),
	}
	if err := writePendingManifest(a.DataDir(), manifest); err != nil {
		_ = os.Remove(finalPath)
		return res, fmt.Errorf("写入暂存清单失败: %w", err)
	}

	info := PendingUpdateInfo{
		Version:        manifest.Version,
		AssetName:      manifest.AssetName,
		FilePath:       manifest.FilePath,
		Verified:       manifest.Verified,
		CanAutoInstall: canAuto,
		InstallMode:    mode,
		ReadyAt:        manifest.ReadyAt,
	}
	updateEmitEvent(updateStagedEvent, info)
	return info, nil
}

// InstallPendingUpdate 立即安装已后台暂存的更新包（跳过重新下载）。
func (a *App) InstallPendingUpdate() (InstallUpdateResult, error) {
	m, err := loadValidPendingManifest(a.DataDir(), true)
	if err != nil {
		return InstallUpdateResult{}, fmt.Errorf("读取已暂存更新失败: %w", err)
	}
	if m == nil {
		return InstallUpdateResult{}, errors.New("未找到已就绪的更新包，请重新下载")
	}

	pDir := pendingUpdateDir(a.DataDir())
	mode, _ := detectInstallCapability(m.AssetName)
	if mode == installModeRunInstaller {
		// Windows 安装器由用户交互控制，先移除 manifest 防止取消安装后下次启动循环弹窗
		_ = os.Remove(pendingUpdateManifestPath(a.DataDir()))
	}

	res, shouldQuit, err := updateApplyPendingFunc(m.FilePath, pDir)
	if err != nil {
		return res, err
	}
	if shouldQuit {
		a.updateRestarting.Store(true)
		updateScheduleQuitApp()
	}
	return res, nil
}

// TryApplyPendingUpdate 在 GUI 启动创建窗口前检查是否存在已下载就绪的更新包；
// 若校验通过且支持自动安装，则直接触发替换/安装并返回 true，调用方应立即退出让新版本拉起。
func TryApplyPendingUpdate(dataDir string) bool {
	if strings.TrimSpace(dataDir) == "" {
		return false
	}
	m, err := loadValidPendingManifest(dataDir, true)
	if err != nil || m == nil {
		return false
	}

	pDir := pendingUpdateDir(dataDir)
	if m.Attempts >= maxPendingApplyAttempts {
		slog.Warn("pending update exceeded max apply attempts, cleaning up",
			"version", m.Version, "attempts", m.Attempts)
		_ = os.RemoveAll(pDir)
		return false
	}

	mode, canAuto := detectInstallCapability(m.AssetName)
	if !canAuto || (mode != installModeReplace && mode != installModeRunInstaller) {
		return false
	}

	if mode == installModeRunInstaller {
		// Windows 启动安装器后立即移除清单，避免用户取消安装后反复弹窗
		_ = os.Remove(pendingUpdateManifestPath(dataDir))
	} else {
		m.Attempts++
		if err := writePendingManifest(dataDir, *m); err != nil {
			slog.Warn("failed to update pending manifest attempt count", "error", err)
			return false
		}
	}

	slog.Info("applying staged update on startup", "version", m.Version, "mode", mode)
	_, shouldQuit, err := updateApplyPendingFunc(m.FilePath, pDir)
	if err != nil {
		slog.Warn("failed to apply staged update on startup", "version", m.Version, "error", err)
		return false
	}
	return shouldQuit
}
