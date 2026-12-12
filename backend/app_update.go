package backend

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// AppVersion 应用版本号，正式打包时通过 -ldflags "-X idblink/backend.AppVersion=..." 注入。
var AppVersion = "0.1.0"

// defaultUpdateRepo GitHub Release 仓库（owner/repo）。
const (
	defaultUpdateRepo        = "iTophua/i-dblink"
	maxUpdateAssetBytes      = 512 << 20 // 512 MB 上限，防止异常响应耗尽磁盘
	maxChecksumFileBytes     = 256 << 10 // 256 KB
	updateDownloadEvent      = "update-download-progress"
	installModeReplace       = "replace_restart"
	installModeRunInstaller  = "run_installer"
	installModeManual        = "manual"
	updateProgressIntervalMs = 100
)

// 测试可覆盖钩子：默认指向 GitHub 官方 API 与域名白名单。
var (
	updateAPIBase         = "https://api.github.com"
	updateRepo            = defaultUpdateRepo
	allowLoopbackUpdate   = false
	updateHTTPClient      *http.Client
	updateEmitEvent       = emitUpdateEvent
	updateCurrentGOOS     = func() string { return runtime.GOOS }
	updateCurrentGOARCH   = func() string { return runtime.GOARCH }
	updateExecutablePath  = os.Executable
	updateScheduleQuitApp = scheduleUpdateQuit
)

func emitUpdateEvent(name string, data any) {
	if app := application.Get(); app != nil {
		app.Event.Emit(name, data)
	}
}

func scheduleUpdateQuit() {
	time.AfterFunc(300*time.Millisecond, func() {
		if app := application.Get(); app != nil {
			app.Quit()
		}
	})
}

// updateState 挂载在 App 上的在线更新运行时状态（零值即可用）。
type updateState struct {
	mu                 sync.Mutex
	cachedETag         string
	cachedInfo         *UpdateInfo
	cachedHistoryETag  string
	cachedHistoryLimit int
	cachedHistory      []ReleaseNoteItem
	downloading        bool
	cancel             context.CancelFunc
	readyFile          string
	readyAsset         string
	readyMode          string
	readyVerify        bool
	readyWorkDir       string
}

// ReleaseNoteItem 单条 GitHub Release 版本更新记录。
type ReleaseNoteItem struct {
	TagName     string `json:"tag_name"`
	Name        string `json:"name"`
	Body        string `json:"body"`
	PublishedAt string `json:"published_at"`
	HTMLURL     string `json:"html_url"`
	Prerelease  bool   `json:"prerelease"`
}

// UpdateInfo 检查更新返回的结构化信息。
type UpdateInfo struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version"`
	HasUpdate      bool   `json:"has_update"`
	ReleaseNotes   string `json:"release_notes"`
	DownloadURL    string `json:"download_url"`
	AssetName      string `json:"asset_name,omitempty"`
	AssetURL       string `json:"asset_url,omitempty"`
	AssetSize      int64  `json:"asset_size,omitempty"`
	ChecksumURL    string `json:"checksum_url,omitempty"`
	CanAutoInstall bool   `json:"can_auto_install"`
	InstallMode    string `json:"install_mode"`
	PublishedAt    string `json:"published_at"`
}

// UpdateDownloadProgress 下载与校验阶段的实时进度事件负载。
type UpdateDownloadProgress struct {
	Phase      string  `json:"phase"` // "downloading" | "verifying" | "ready" | "error" | "cancelled"
	Downloaded int64   `json:"downloaded"`
	Total      int64   `json:"total"`
	Percent    float64 `json:"percent"`
	SpeedBytes int64   `json:"speed_bytes"`
	FilePath   string  `json:"file_path,omitempty"`
	Verified   bool    `json:"verified,omitempty"`
	Error      string  `json:"error,omitempty"`
}

// DownloadUpdateResult 下载完成后返回给前端的结果。
type DownloadUpdateResult struct {
	FilePath       string `json:"file_path"`
	AssetName      string `json:"asset_name"`
	Verified       bool   `json:"verified"`
	CanAutoInstall bool   `json:"can_auto_install"`
	InstallMode    string `json:"install_mode"`
}

// InstallUpdateResult 触发安装后的动作反馈。
type InstallUpdateResult struct {
	Action  string `json:"action"` // "restarting" | "launching_installer" | "opened_installer" | "revealed"
	Message string `json:"message,omitempty"`
}

// GitHubReleaseAsset GitHub Release 资产项。
type GitHubReleaseAsset struct {
	Name               string `json:"name"`
	Size               int64  `json:"size"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

// GitHubRelease GitHub Release API 响应。
type GitHubRelease struct {
	TagName     string               `json:"tag_name"`
	Name        string               `json:"name"`
	Body        string               `json:"body"`
	PublishedAt string               `json:"published_at"`
	HTMLURL     string               `json:"html_url"`
	Draft       bool                 `json:"draft"`
	Prerelease  bool                 `json:"prerelease"`
	Assets      []GitHubReleaseAsset `json:"assets"`
}

func getUpdateHTTPClient(timeout time.Duration) *http.Client {
	if updateHTTPClient != nil {
		return updateHTTPClient
	}
	return &http.Client{
		Timeout: timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("重定向次数过多")
			}
			return validateUpdateURL(req.URL.String())
		},
	}
}

// validateUpdateURL 仅放行 GitHub 官方 HTTPS 域名，阻止任意外链下载或协议降级。
func validateUpdateURL(rawURL string) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return fmt.Errorf("无效的下载地址: %w", err)
	}
	host := strings.ToLower(parsed.Hostname())
	if allowLoopbackUpdate && (host == "127.0.0.1" || host == "localhost" || host == "::1") &&
		(parsed.Scheme == "http" || parsed.Scheme == "https") {
		return nil
	}
	if parsed.Scheme != "https" {
		return fmt.Errorf("下载地址仅支持 HTTPS: %s", parsed.Scheme)
	}
	if net.ParseIP(host) != nil {
		return fmt.Errorf("不支持直接从 IP 地址下载更新: %s", host)
	}
	if host == "github.com" ||
		host == "api.github.com" ||
		host == "githubusercontent.com" ||
		strings.HasSuffix(host, ".githubusercontent.com") {
		return nil
	}
	return fmt.Errorf("不受信任的更新来源域名: %s", host)
}

// CheckForUpdate 检查 GitHub 最新 Release 并匹配当前平台安装包。
func (a *App) CheckForUpdate() (UpdateInfo, error) {
	result := UpdateInfo{
		CurrentVersion: AppVersion,
		InstallMode:    installModeManual,
	}

	endpoint := strings.TrimRight(updateAPIBase, "/") + "/repos/" + updateRepo + "/releases/latest"
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return result, fmt.Errorf("构建更新请求失败: %w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "iDBLink/"+AppVersion)

	a.updater.mu.Lock()
	etag := a.updater.cachedETag
	cached := a.updater.cachedInfo
	a.updater.mu.Unlock()
	if etag != "" && cached != nil {
		req.Header.Set("If-None-Match", etag)
	}

	client := getUpdateHTTPClient(15 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return result, fmt.Errorf("检查更新失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotModified && cached != nil {
		copyInfo := *cached
		copyInfo.CurrentVersion = AppVersion
		copyInfo.HasUpdate = compareVersions(normalizeVersion(copyInfo.LatestVersion), normalizeVersion(AppVersion)) > 0
		return copyInfo, nil
	}

	if resp.StatusCode == http.StatusNotFound {
		// 仓库尚未发布任何 Release，按「已是最新」处理而非报错
		result.LatestVersion = AppVersion
		result.HasUpdate = false
		return result, nil
	}
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
		return result, fmt.Errorf("GitHub API 请求频率受限（HTTP %d），请稍后再试", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		return result, fmt.Errorf("GitHub API 返回状态码: %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return result, fmt.Errorf("读取更新响应失败: %w", err)
	}

	var release GitHubRelease
	if err := json.Unmarshal(body, &release); err != nil {
		return result, fmt.Errorf("解析更新响应失败: %w", err)
	}

	latestVersion := normalizeVersion(release.TagName)
	currentVersion := normalizeVersion(AppVersion)

	result.LatestVersion = release.TagName
	result.ReleaseNotes = release.Body
	result.DownloadURL = release.HTMLURL
	result.PublishedAt = release.PublishedAt
	result.HasUpdate = compareVersions(latestVersion, currentVersion) > 0

	asset, checksumURL := selectReleaseAsset(release.Assets, updateCurrentGOOS(), updateCurrentGOARCH())
	if asset != nil {
		result.AssetName = asset.Name
		result.AssetURL = asset.BrowserDownloadURL
		result.AssetSize = asset.Size
	}
	result.ChecksumURL = checksumURL

	mode, canAuto := detectInstallCapability(result.AssetName)
	result.InstallMode = mode
	result.CanAutoInstall = canAuto

	if newETag := resp.Header.Get("ETag"); newETag != "" {
		infoCopy := result
		a.updater.mu.Lock()
		a.updater.cachedETag = newETag
		a.updater.cachedInfo = &infoCopy
		a.updater.mu.Unlock()
	}

	return result, nil
}

// DownloadUpdate 下载匹配的更新包到本地临时目录并可选执行 SHA256 校验，过程中推送进度事件。
func (a *App) DownloadUpdate(assetURL string, assetName string, checksumURL string) (DownloadUpdateResult, error) {
	var res DownloadUpdateResult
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

	ctx, cancel := context.WithCancel(context.Background())
	a.updater.mu.Lock()
	if a.updater.downloading {
		a.updater.mu.Unlock()
		cancel()
		return res, errors.New("已有更新正在下载中")
	}
	a.updater.downloading = true
	a.updater.cancel = cancel
	oldWorkDir := a.updater.readyWorkDir
	a.updater.readyFile = ""
	a.updater.readyAsset = ""
	a.updater.readyMode = ""
	a.updater.readyVerify = false
	a.updater.readyWorkDir = ""
	a.updater.mu.Unlock()

	if oldWorkDir != "" {
		_ = os.RemoveAll(oldWorkDir)
	}

	defer func() {
		cancel()
		a.updater.mu.Lock()
		a.updater.downloading = false
		a.updater.cancel = nil
		a.updater.mu.Unlock()
	}()

	workDir, err := os.MkdirTemp("", "idblink-update-*")
	if err != nil {
		return res, fmt.Errorf("创建临时目录失败: %w", err)
	}
	partPath := filepath.Join(workDir, safeName+".part")
	finalPath := filepath.Join(workDir, safeName)

	cleanupDir := true
	defer func() {
		if cleanupDir {
			_ = os.RemoveAll(workDir)
		}
	}()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, assetURL, nil)
	if err != nil {
		return res, fmt.Errorf("创建下载请求失败: %w", err)
	}
	req.Header.Set("User-Agent", "iDBLink/"+AppVersion)

	// 大文件下载不设固定短超时，由 ctx 取消控制
	client := getUpdateHTTPClient(0)
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "cancelled"})
			return res, context.Canceled
		}
		updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: err.Error()})
		return res, fmt.Errorf("下载更新失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errMsg := fmt.Sprintf("下载服务器返回状态码: %d", resp.StatusCode)
		updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: errMsg})
		return res, errors.New(errMsg)
	}
	if resp.ContentLength > maxUpdateAssetBytes {
		errMsg := "更新包体积超过安全限制"
		updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: errMsg})
		return res, errors.New(errMsg)
	}

	out, err := os.OpenFile(partPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return res, fmt.Errorf("创建临时文件失败: %w", err)
	}

	hasher := sha256.New()
	total := resp.ContentLength
	var downloaded int64
	buf := make([]byte, 32*1024)
	startedAt := time.Now()
	lastEmit := time.Time{}

	emitProgress := func(force bool) {
		now := time.Now()
		if !force && now.Sub(lastEmit) < updateProgressIntervalMs*time.Millisecond {
			return
		}
		lastEmit = now
		elapsed := now.Sub(startedAt).Seconds()
		var speed int64
		if elapsed > 0.05 {
			speed = int64(float64(downloaded) / elapsed)
		}
		var pct float64
		if total > 0 {
			pct = float64(downloaded) * 100 / float64(total)
			if pct > 100 {
				pct = 100
			}
		}
		updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{
			Phase:      "downloading",
			Downloaded: downloaded,
			Total:      total,
			Percent:    pct,
			SpeedBytes: speed,
		})
	}

	emitProgress(true)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			downloaded += int64(n)
			if downloaded > maxUpdateAssetBytes {
				_ = out.Close()
				errMsg := "更新包体积超过安全限制"
				updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: errMsg})
				return res, errors.New(errMsg)
			}
			if _, writeErr := out.Write(buf[:n]); writeErr != nil {
				_ = out.Close()
				updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: writeErr.Error()})
				return res, fmt.Errorf("写入更新包失败: %w", writeErr)
			}
			_, _ = hasher.Write(buf[:n])
			emitProgress(false)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = out.Close()
			if errors.Is(readErr, context.Canceled) || ctx.Err() != nil {
				updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "cancelled"})
				return res, context.Canceled
			}
			updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: readErr.Error()})
			return res, fmt.Errorf("读取更新包失败: %w", readErr)
		}
	}
	if err := out.Close(); err != nil {
		return res, fmt.Errorf("关闭临时文件失败: %w", err)
	}

	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	verified := false
	if checksumURL != "" {
		updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{
			Phase:      "verifying",
			Downloaded: downloaded,
			Total:      downloaded,
			Percent:    100,
		})
		expectedSHA, found, err := fetchExpectedSHA256(ctx, checksumURL, safeName)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "cancelled"})
				return res, context.Canceled
			}
			updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: err.Error()})
			return res, fmt.Errorf("获取校验文件失败: %w", err)
		}
		if found {
			if !strings.EqualFold(actualSHA, expectedSHA) {
				errMsg := fmt.Sprintf("安装包 SHA256 校验失败（期望 %s，实际 %s）", expectedSHA[:12], actualSHA[:12])
				updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{Phase: "error", Error: errMsg})
				return res, errors.New(errMsg)
			}
			verified = true
		}
	}

	if err := os.Rename(partPath, finalPath); err != nil {
		return res, fmt.Errorf("准备安装包失败: %w", err)
	}

	mode, canAuto := detectInstallCapability(safeName)
	cleanupDir = false

	a.updater.mu.Lock()
	a.updater.readyFile = finalPath
	a.updater.readyAsset = safeName
	a.updater.readyMode = mode
	a.updater.readyVerify = verified
	a.updater.readyWorkDir = workDir
	a.updater.mu.Unlock()

	updateEmitEvent(updateDownloadEvent, UpdateDownloadProgress{
		Phase:      "ready",
		Downloaded: downloaded,
		Total:      downloaded,
		Percent:    100,
		FilePath:   finalPath,
		Verified:   verified,
	})

	return DownloadUpdateResult{
		FilePath:       finalPath,
		AssetName:      safeName,
		Verified:       verified,
		CanAutoInstall: canAuto,
		InstallMode:    mode,
	}, nil
}

// CancelUpdateDownload 取消正在进行的更新包下载。
func (a *App) CancelUpdateDownload() {
	a.updater.mu.Lock()
	cancel := a.updater.cancel
	a.updater.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// InstallUpdate 安装已下载并校验通过的更新包（macOS 解压覆盖重启 / Windows 启动安装包退出）。
func (a *App) InstallUpdate(filePath string) (InstallUpdateResult, error) {
	a.updater.mu.Lock()
	readyFile := a.updater.readyFile
	workDir := a.updater.readyWorkDir
	a.updater.mu.Unlock()

	if readyFile == "" || filepath.Clean(filePath) != filepath.Clean(readyFile) {
		return InstallUpdateResult{}, errors.New("未找到已验证的安装包，请重新下载")
	}
	if _, err := os.Stat(readyFile); err != nil {
		return InstallUpdateResult{}, fmt.Errorf("安装包文件不存在: %w", err)
	}

	res, shouldQuit, err := installDownloadedUpdate(readyFile, workDir)
	if err != nil {
		return res, err
	}
	if shouldQuit {
		// 放行关闭保护，避免用户刚点确认安装又弹二次退出确认框
		a.updateRestarting.Store(true)
		updateScheduleQuitApp()
	}
	return res, nil
}

// GetAppVersion 获取当前应用版本。
func (a *App) GetAppVersion() string {
	return AppVersion
}

// GetReleaseHistory 获取 GitHub 历史 Release 版本记录（过滤草稿，支持 ETag 缓存）。
func (a *App) GetReleaseHistory(limit int) ([]ReleaseNoteItem, error) {
	if limit <= 0 {
		limit = 10
	}
	if limit > 20 {
		limit = 20
	}

	endpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d",
		strings.TrimRight(updateAPIBase, "/"), updateRepo, limit)
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return []ReleaseNoteItem{}, fmt.Errorf("构建版本历史请求失败: %w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "iDBLink/"+AppVersion)

	a.updater.mu.Lock()
	etag := a.updater.cachedHistoryETag
	cachedLimit := a.updater.cachedHistoryLimit
	cachedList := a.updater.cachedHistory
	a.updater.mu.Unlock()

	if etag != "" && cachedLimit == limit && cachedList != nil {
		req.Header.Set("If-None-Match", etag)
	}

	client := getUpdateHTTPClient(15 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return []ReleaseNoteItem{}, fmt.Errorf("获取版本更新记录失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotModified && cachedList != nil {
		out := make([]ReleaseNoteItem, len(cachedList))
		copy(out, cachedList)
		return out, nil
	}
	if resp.StatusCode == http.StatusNotFound {
		return []ReleaseNoteItem{}, nil
	}
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
		return []ReleaseNoteItem{}, fmt.Errorf("GitHub API 请求频率受限（HTTP %d），请稍后再试", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		return []ReleaseNoteItem{}, fmt.Errorf("GitHub API 返回状态码: %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return []ReleaseNoteItem{}, fmt.Errorf("读取版本历史失败: %w", err)
	}

	var releases []GitHubRelease
	if err := json.Unmarshal(body, &releases); err != nil {
		return []ReleaseNoteItem{}, fmt.Errorf("解析版本历史失败: %w", err)
	}

	items := make([]ReleaseNoteItem, 0, len(releases))
	for _, rel := range releases {
		if rel.Draft {
			continue
		}
		name := strings.TrimSpace(rel.Name)
		if name == "" {
			name = rel.TagName
		}
		items = append(items, ReleaseNoteItem{
			TagName:     rel.TagName,
			Name:        name,
			Body:        rel.Body,
			PublishedAt: rel.PublishedAt,
			HTMLURL:     rel.HTMLURL,
			Prerelease:  rel.Prerelease,
		})
	}

	if newETag := resp.Header.Get("ETag"); newETag != "" {
		cp := make([]ReleaseNoteItem, len(items))
		copy(cp, items)
		a.updater.mu.Lock()
		a.updater.cachedHistoryETag = newETag
		a.updater.cachedHistoryLimit = limit
		a.updater.cachedHistory = cp
		a.updater.mu.Unlock()
	}

	return items, nil
}

func fetchExpectedSHA256(ctx context.Context, checksumURL string, assetName string) (string, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, checksumURL, nil)
	if err != nil {
		return "", false, err
	}
	req.Header.Set("User-Agent", "iDBLink/"+AppVersion)

	client := getUpdateHTTPClient(15 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return "", false, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", false, fmt.Errorf("校验文件返回状态码: %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxChecksumFileBytes))
	if err != nil {
		return "", false, err
	}
	hash, ok := parseChecksumFile(string(data), assetName)
	return hash, ok, nil
}

// parseChecksumFile 从 sha256sum/shasum 格式文本中提取指定文件名的 64 位 SHA256。
func parseChecksumFile(content string, assetName string) (string, bool) {
	target := filepath.Base(strings.TrimSpace(assetName))
	if target == "" {
		return "", false
	}
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		sum := strings.ToLower(fields[0])
		if len(sum) != 64 || !isHexString(sum) {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
		if strings.EqualFold(name, target) {
			return sum, true
		}
	}
	return "", false
}

func isHexString(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

func sanitizeAssetName(assetName string, assetURL string) string {
	candidate := strings.TrimSpace(assetName)
	if candidate == "" {
		if u, err := url.Parse(assetURL); err == nil {
			candidate = u.Path
		}
	}
	candidate = strings.ReplaceAll(candidate, "\\", "/")
	base := filepath.Base(candidate)
	if base == "" || base == "." || base == "/" || base == ".." {
		return ""
	}
	return base
}

// selectReleaseAsset 按当前系统与架构挑出最合适的安装包资产和 checksums 文件。
func selectReleaseAsset(assets []GitHubReleaseAsset, goos string, goarch string) (*GitHubReleaseAsset, string) {
	var checksumURL string
	for _, asset := range assets {
		lower := strings.ToLower(asset.Name)
		if lower == "checksums.txt" || lower == "sha256sums" || lower == "sha256sums.txt" {
			checksumURL = asset.BrowserDownloadURL
			break
		}
	}

	var best *GitHubReleaseAsset
	bestScore := 0
	for i := range assets {
		score := scoreAssetForPlatform(assets[i].Name, goos, goarch)
		if score > bestScore {
			bestScore = score
			best = &assets[i]
		}
	}
	return best, checksumURL
}

func scoreAssetForPlatform(name string, goos string, goarch string) int {
	lower := strings.ToLower(name)
	if lower == "checksums.txt" || lower == "sha256sums" || lower == "sha256sums.txt" || strings.HasSuffix(lower, ".sha256") {
		return 0
	}

	archBonus := func() int {
		switch goarch {
		case "arm64":
			if strings.Contains(lower, "arm64") || strings.Contains(lower, "aarch64") {
				return 15
			}
			if strings.Contains(lower, "amd64") || strings.Contains(lower, "x64") || strings.Contains(lower, "x86_64") {
				return -30
			}
		case "amd64":
			if strings.Contains(lower, "amd64") || strings.Contains(lower, "x64") || strings.Contains(lower, "x86_64") {
				return 15
			}
			if strings.Contains(lower, "arm64") || strings.Contains(lower, "aarch64") {
				return -30
			}
		}
		if strings.Contains(lower, "universal") {
			return 10
		}
		return 0
	}

	switch goos {
	case "darwin":
		if strings.Contains(lower, "win") || strings.Contains(lower, "linux") || strings.HasSuffix(lower, ".exe") {
			return 0
		}
		// 应用内自动覆盖优先 .zip，其次 .dmg
		if strings.HasSuffix(lower, ".zip") && (strings.Contains(lower, "mac") || strings.Contains(lower, "darwin") || strings.Contains(lower, "osx")) {
			return 100 + archBonus()
		}
		if strings.HasSuffix(lower, ".dmg") {
			return 80 + archBonus()
		}
	case "windows":
		if strings.Contains(lower, "mac") || strings.Contains(lower, "darwin") || strings.Contains(lower, "linux") || strings.HasSuffix(lower, ".dmg") {
			return 0
		}
		if strings.HasSuffix(lower, ".exe") && strings.Contains(lower, "installer") {
			return 100 + archBonus()
		}
		if strings.HasSuffix(lower, ".msi") {
			return 90 + archBonus()
		}
		if strings.HasSuffix(lower, ".exe") {
			return 70 + archBonus()
		}
	case "linux":
		if strings.Contains(lower, "mac") || strings.Contains(lower, "darwin") || strings.Contains(lower, "win") || strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".dmg") {
			return 0
		}
		switch {
		case strings.HasSuffix(lower, ".appimage"):
			return 90 + archBonus()
		case strings.HasSuffix(lower, ".deb"):
			return 80 + archBonus()
		case strings.HasSuffix(lower, ".rpm"):
			return 75 + archBonus()
		case strings.HasSuffix(lower, ".tar.gz"):
			return 70 + archBonus()
		}
	}
	return 0
}

// normalizeVersion 去掉版本号前的 v/V 前缀与首尾空白。
func normalizeVersion(v string) string {
	s := strings.TrimSpace(v)
	if strings.HasPrefix(s, "v") || strings.HasPrefix(s, "V") {
		s = s[1:]
	}
	return s
}

type parsedSemver struct {
	nums [3]int
	pre  string
}

func parseSemver(v string) parsedSemver {
	s := normalizeVersion(v)
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		s = s[:idx]
	}
	var pre string
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		pre = s[idx+1:]
		s = s[:idx]
	}
	parts := strings.Split(s, ".")
	var nums [3]int
	for i := 0; i < 3 && i < len(parts); i++ {
		nums[i] = parseInt(parts[i])
	}
	return parsedSemver{nums: nums, pre: pre}
}

// compareVersions 比较两个语义化版本号，返回 1 / 0 / -1。
// 正式版大于同号预发布版（如 1.0.0 > 1.0.0-beta.1）。
func compareVersions(a, b string) int {
	pa := parseSemver(a)
	pb := parseSemver(b)
	for i := 0; i < 3; i++ {
		if pa.nums[i] > pb.nums[i] {
			return 1
		}
		if pa.nums[i] < pb.nums[i] {
			return -1
		}
	}
	if pa.pre == pb.pre {
		return 0
	}
	if pa.pre == "" {
		return 1
	}
	if pb.pre == "" {
		return -1
	}
	return comparePreRelease(pa.pre, pb.pre)
}

func comparePreRelease(a, b string) int {
	ap := strings.Split(a, ".")
	bp := strings.Split(b, ".")
	n := len(ap)
	if len(bp) < n {
		n = len(bp)
	}
	for i := 0; i < n; i++ {
		if ap[i] == bp[i] {
			continue
		}
		ai, aErr := strconv.Atoi(ap[i])
		bi, bErr := strconv.Atoi(bp[i])
		switch {
		case aErr == nil && bErr == nil:
			if ai > bi {
				return 1
			}
			return -1
		case aErr == nil:
			return -1
		case bErr == nil:
			return 1
		default:
			if ap[i] > bp[i] {
				return 1
			}
			return -1
		}
	}
	if len(ap) > len(bp) {
		return 1
	}
	if len(ap) < len(bp) {
		return -1
	}
	return 0
}

func parseInt(s string) int {
	n := 0
	for _, c := range s {
		if c >= '0' && c <= '9' {
			n = n*10 + int(c-'0')
		} else {
			break
		}
	}
	return n
}
