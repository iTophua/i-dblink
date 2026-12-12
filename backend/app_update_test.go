package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func execCommand(name string, arg ...string) *exec.Cmd {
	return exec.Command(name, arg...)
}

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.2.0", "0.1.0", 1},
		{"v0.2.0", "0.2.0", 0},
		{"0.1.9", "0.2.0", -1},
		{"1.0.0", "0.99.99", 1},
		{"1.2", "1.2.0", 0},
		{"1.2.0", "1.2.0-beta.1", 1},
		{"1.2.0-beta.2", "1.2.0-beta.1", 1},
		{"1.2.0-beta.10", "1.2.0-beta.2", 1},
		{"1.2.0-rc.1", "1.2.0-beta.9", 1},
		{"1.2.0+build.1", "1.2.0", 0},
	}
	for _, tc := range cases {
		if got := compareVersions(tc.a, tc.b); got != tc.want {
			t.Errorf("compareVersions(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestValidateUpdateURL(t *testing.T) {
	prev := allowLoopbackUpdate
	allowLoopbackUpdate = false
	defer func() { allowLoopbackUpdate = prev }()

	valid := []string{
		"https://github.com/iTophua/i-dblink/releases/download/v0.2.0/iDBLink-macos.zip",
		"https://objects.githubusercontent.com/github-production-release-asset-123/asset.zip",
		"https://release-assets.githubusercontent.com/foo/bar",
		"https://api.github.com/repos/iTophua/i-dblink/releases/latest",
	}
	for _, u := range valid {
		if err := validateUpdateURL(u); err != nil {
			t.Errorf("validateUpdateURL(%q) unexpected err: %v", u, err)
		}
	}

	invalid := []string{
		"http://github.com/iTophua/i-dblink/releases/download/v0.2.0/a.zip",
		"https://evil.example.com/iDBLink-macos.zip",
		"https://github.com.evil.com/a.zip",
		"https://127.0.0.1/a.zip",
		"file:///etc/passwd",
	}
	for _, u := range invalid {
		if err := validateUpdateURL(u); err == nil {
			t.Errorf("validateUpdateURL(%q) expected error, got nil", u)
		}
	}
}

func TestSelectReleaseAsset(t *testing.T) {
	assets := []GitHubReleaseAsset{
		{Name: "iDBLink-macos.dmg", Size: 20_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink-macos.dmg"},
		{Name: "iDBLink-macos.zip", Size: 18_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink-macos.zip"},
		{Name: "iDBLink-amd64-installer.exe", Size: 15_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink-amd64-installer.exe"},
		{Name: "iDBLink.exe", Size: 14_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink.exe"},
		{Name: "checksums.txt", Size: 300, BrowserDownloadURL: "https://github.com/a/checksums.txt"},
	}

	macAsset, sum := selectReleaseAsset(assets, "darwin", "arm64")
	if macAsset == nil || macAsset.Name != "iDBLink-macos.zip" {
		t.Fatalf("darwin asset = %+v, want iDBLink-macos.zip", macAsset)
	}
	if sum != "https://github.com/a/checksums.txt" {
		t.Fatalf("checksumURL = %q", sum)
	}

	// 没有 zip 时回退到 dmg
	dmgOnly := []GitHubReleaseAsset{assets[0], assets[4]}
	macDmg, _ := selectReleaseAsset(dmgOnly, "darwin", "arm64")
	if macDmg == nil || macDmg.Name != "iDBLink-macos.dmg" {
		t.Fatalf("darwin fallback asset = %+v, want iDBLink-macos.dmg", macDmg)
	}

	winAsset, _ := selectReleaseAsset(assets, "windows", "amd64")
	if winAsset == nil || winAsset.Name != "iDBLink-amd64-installer.exe" {
		t.Fatalf("windows asset = %+v, want iDBLink-amd64-installer.exe", winAsset)
	}

	// Apple Silicon 专属包：darwin/arm64 优先 .zip，darwin/amd64 不得误匹配 arm64 包
	armOnly := []GitHubReleaseAsset{
		{Name: "iDBLink-macos-arm64.dmg", Size: 14_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink-macos-arm64.dmg"},
		{Name: "iDBLink-macos-arm64.zip", Size: 19_000_000, BrowserDownloadURL: "https://github.com/a/iDBLink-macos-arm64.zip"},
		{Name: "checksums.txt", Size: 300, BrowserDownloadURL: "https://github.com/a/checksums.txt"},
	}
	if armAsset, _ := selectReleaseAsset(armOnly, "darwin", "arm64"); armAsset == nil || armAsset.Name != "iDBLink-macos-arm64.zip" {
		t.Fatalf("darwin/arm64 asset = %+v, want iDBLink-macos-arm64.zip", armAsset)
	}
	if intelAsset, _ := selectReleaseAsset(armOnly, "darwin", "amd64"); intelAsset != nil {
		t.Fatalf("darwin/amd64 should not match arm64-only asset, got %+v", intelAsset)
	}
}

func TestParseChecksumFile(t *testing.T) {
	sum := strings.Repeat("a", 64)
	content := "# SHA256\n" +
		sum + "  iDBLink-macos.zip\n" +
		strings.Repeat("b", 64) + " *release/iDBLink-amd64-installer.exe\n"

	got, ok := parseChecksumFile(content, "iDBLink-macos.zip")
	if !ok || got != sum {
		t.Fatalf("parseChecksumFile mac = (%q, %v), want (%q, true)", got, ok, sum)
	}
	got2, ok2 := parseChecksumFile(content, "iDBLink-amd64-installer.exe")
	if !ok2 || got2 != strings.Repeat("b", 64) {
		t.Fatalf("parseChecksumFile win = (%q, %v)", got2, ok2)
	}
	if _, ok3 := parseChecksumFile(content, "missing.zip"); ok3 {
		t.Fatalf("expected missing asset not found")
	}
}

func withUpdateTestHooks(t *testing.T, srv *httptest.Server) {
	t.Helper()
	prevBase := updateAPIBase
	prevWebBase := updateWebBase
	prevRepo := updateRepo
	prevLoop := allowLoopbackUpdate
	prevClient := updateHTTPClient
	prevRetries := updateRetryDelays
	prevProxyReader := updateReadSystemProxy
	prevEmit := updateEmitEvent
	prevVer := AppVersion
	prevGOOS := updateCurrentGOOS
	prevGOARCH := updateCurrentGOARCH

	updateAPIBase = srv.URL
	updateWebBase = ""
	updateRepo = "iTophua/i-dblink"
	allowLoopbackUpdate = true
	updateHTTPClient = srv.Client()
	updateRetryDelays = []time.Duration{0, 0}

	t.Cleanup(func() {
		updateAPIBase = prevBase
		updateWebBase = prevWebBase
		updateRepo = prevRepo
		allowLoopbackUpdate = prevLoop
		updateHTTPClient = prevClient
		updateRetryDelays = prevRetries
		updateReadSystemProxy = prevProxyReader
		updateEmitEvent = prevEmit
		AppVersion = prevVer
		updateCurrentGOOS = prevGOOS
		updateCurrentGOARCH = prevGOARCH
	})
}

func TestCheckForUpdate_SuccessETagAnd404(t *testing.T) {
	var hits int
	var gotIfNoneMatch string
	statusCode := http.StatusOK

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		gotIfNoneMatch = r.Header.Get("If-None-Match")
		if statusCode == http.StatusNotFound {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if gotIfNoneMatch == `"etag-v020"` {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"etag-v020"`)
		_ = json.NewEncoder(w).Encode(GitHubRelease{
			TagName:     "v0.2.0",
			Body:        "## 更新内容\n- 支持在线更新",
			PublishedAt: "2026-12-12T10:00:00Z",
			HTMLURL:     "https://github.com/iTophua/i-dblink/releases/tag/v0.2.0",
			Assets: []GitHubReleaseAsset{
				{Name: "iDBLink-macos.zip", Size: 1024, BrowserDownloadURL: "https://github.com/iTophua/i-dblink/releases/download/v0.2.0/iDBLink-macos.zip"},
				{Name: "checksums.txt", Size: 120, BrowserDownloadURL: "https://github.com/iTophua/i-dblink/releases/download/v0.2.0/checksums.txt"},
			},
		})
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)
	AppVersion = "0.1.0"
	updateCurrentGOOS = func() string { return "darwin" }
	updateCurrentGOARCH = func() string { return "arm64" }

	app := NewApp()
	info, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("CheckForUpdate err: %v", err)
	}
	if !info.HasUpdate || info.LatestVersion != "v0.2.0" || info.AssetName != "iDBLink-macos.zip" {
		t.Fatalf("unexpected UpdateInfo: %+v", info)
	}
	if info.ChecksumURL == "" {
		t.Fatalf("expected ChecksumURL populated")
	}

	// 第二次应携带 ETag 命中 304 缓存
	info2, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("second CheckForUpdate err: %v", err)
	}
	if gotIfNoneMatch != `"etag-v020"` || !info2.HasUpdate || info2.LatestVersion != "v0.2.0" {
		t.Fatalf("ETag cache miss: header=%q info=%+v", gotIfNoneMatch, info2)
	}

	// 新 App 遇 404 不报错，返回 HasUpdate=false
	statusCode = http.StatusNotFound
	app404 := NewApp()
	info404, err := app404.CheckForUpdate()
	if err != nil {
		t.Fatalf("404 should not fail, got err: %v", err)
	}
	if info404.HasUpdate {
		t.Fatalf("expected HasUpdate=false on 404")
	}
	if hits != 3 {
		t.Fatalf("expected 3 HTTP calls, got %d", hits)
	}
}

func TestDownloadUpdate_VerifyChecksumAndTamperReject(t *testing.T) {
	payload := []byte("fake-idblink-package-payload-data-1234567890")
	digest := sha256.Sum256(payload)
	validHash := hex.EncodeToString(digest[:])
	checksumBody := validHash + "  iDBLink-macos.zip\n"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/iDBLink-macos.zip":
			w.Header().Set("Content-Length", "44")
			_, _ = w.Write(payload)
		case "/checksums.txt":
			_, _ = w.Write([]byte(checksumBody))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)

	var mu sync.Mutex
	var phases []string
	updateEmitEvent = func(name string, data any) {
		if name == updateDownloadEvent {
			if p, ok := data.(UpdateDownloadProgress); ok {
				mu.Lock()
				phases = append(phases, p.Phase)
				mu.Unlock()
			}
		}
	}

	app := NewApp()
	res, err := app.DownloadUpdate(srv.URL+"/iDBLink-macos.zip", "iDBLink-macos.zip", srv.URL+"/checksums.txt")
	if err != nil {
		t.Fatalf("DownloadUpdate err: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(res.FilePath)) })

	if !res.Verified || res.AssetName != "iDBLink-macos.zip" {
		t.Fatalf("unexpected DownloadUpdateResult: %+v", res)
	}
	gotBytes, err := os.ReadFile(res.FilePath)
	if err != nil || string(gotBytes) != string(payload) {
		t.Fatalf("downloaded file mismatch: err=%v len=%d", err, len(gotBytes))
	}
	mu.Lock()
	joined := strings.Join(phases, ",")
	mu.Unlock()
	if !strings.Contains(joined, "downloading") || !strings.Contains(joined, "verifying") || !strings.Contains(joined, "ready") {
		t.Fatalf("expected downloading->verifying->ready phases, got %q", joined)
	}

	// 校验不匹配时必须报错并拒绝保留文件
	checksumBody = strings.Repeat("0", 64) + "  iDBLink-macos.zip\n"
	_, err = app.DownloadUpdate(srv.URL+"/iDBLink-macos.zip", "iDBLink-macos.zip", srv.URL+"/checksums.txt")
	if err == nil || !strings.Contains(err.Error(), "SHA256") {
		t.Fatalf("expected SHA256 mismatch error, got: %v", err)
	}

	// 尝试安装未验证路径必须被拒绝
	if _, err := app.InstallUpdate("/tmp/arbitrary-unverified.zip"); err == nil {
		t.Fatalf("expected InstallUpdate to reject arbitrary path")
	}
}

func TestDownloadUpdate_Cancel(t *testing.T) {
	blockCh := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			_, _ = w.Write([]byte("partial"))
			flusher.Flush()
		}
		select {
		case <-blockCh:
		case <-r.Context().Done():
		}
	}))
	defer func() {
		close(blockCh)
		srv.Close()
	}()

	withUpdateTestHooks(t, srv)
	updateEmitEvent = func(string, any) {}

	app := NewApp()
	errCh := make(chan error, 1)
	go func() {
		_, err := app.DownloadUpdate(srv.URL+"/slow.zip", "slow.zip", "")
		errCh <- err
	}()

	time.Sleep(80 * time.Millisecond)
	app.CancelUpdateDownload()

	select {
	case err := <-errCh:
		if err != context.Canceled {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("DownloadUpdate did not cancel in time")
	}
}

func TestCloseGuardBypassedWhenUpdateRestarting(t *testing.T) {
	app := NewApp()
	app.SetCloseGuardState(true)
	if app.CloseGuardReason() == "" {
		t.Fatalf("expected close guard reason when dirty")
	}
	app.updateRestarting.Store(true)
	if reason := app.CloseGuardReason(); reason != "" {
		t.Fatalf("expected empty close guard reason during update restart, got %q", reason)
	}
}

func TestShortcutRecordingFlag(t *testing.T) {
	app := NewApp()
	if app.IsShortcutRecording() {
		t.Fatalf("expected shortcut recording false by default")
	}
	app.SetShortcutRecording(true)
	if !app.IsShortcutRecording() {
		t.Fatalf("expected shortcut recording true after SetShortcutRecording(true)")
	}
	app.SetShortcutRecording(false)
	if app.IsShortcutRecording() {
		t.Fatalf("expected shortcut recording false after SetShortcutRecording(false)")
	}
}

func TestMacBundleResolutionAndScript(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("darwin-specific test")
	}
	tmp := t.TempDir()
	fakeExe := filepath.Join(tmp, "iDBLink.app", "Contents", "MacOS", "iDBLink")
	if err := os.MkdirAll(filepath.Dir(fakeExe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fakeExe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	bundle, ok := resolveWritableMacAppBundle(fakeExe)
	if !ok || filepath.Base(bundle) != "iDBLink.app" {
		t.Fatalf("resolveWritableMacAppBundle = (%q, %v)", bundle, ok)
	}

	// 开发模式裸二进制、.dev.app 或 AppTranslocation 路径不允许原地覆盖
	if _, ok := resolveWritableMacAppBundle("/tmp/idblink"); ok {
		t.Fatalf("bare binary should not be treated as writable .app")
	}
	devExe := filepath.Join(tmp, "iDBLink.dev.app", "Contents", "MacOS", "iDBLink")
	if err := os.MkdirAll(filepath.Dir(devExe), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, ok := resolveWritableMacAppBundle(devExe); ok {
		t.Fatalf(".dev.app bundle should not be treated as writable production .app")
	}
	if _, ok := resolveWritableMacAppBundle("/private/var/folders/x/AppTranslocation/ABC/d/iDBLink.app/Contents/MacOS/iDBLink"); ok {
		t.Fatalf("AppTranslocation path should not be writable .app")
	}

	script := buildMacReplaceScript(12345, "/tmp/it's new/iDBLink.app", "/Applications/iDBLink.app", "/tmp/work")
	if !strings.Contains(script, `'/tmp/it'\''s new/iDBLink.app'`) {
		t.Fatalf("shell single quote escaping missing in script:\n%s", script)
	}
	if !strings.Contains(script, "PID=12345") || !strings.Contains(script, "open -n") {
		t.Fatalf("unexpected script content:\n%s", script)
	}
}

func TestMacRealEndToEndZipDownloadVerifyAndReplace(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("darwin-specific e2e test")
	}
	if _, err := os.Stat("/usr/bin/ditto"); err != nil {
		t.Skip("ditto not available")
	}

	root := t.TempDir()
	// 1. 构造「当前安装」的旧版 v0.1.0 iDBLink.app
	installParent := filepath.Join(root, "Applications")
	targetApp := filepath.Join(installParent, "iDBLink.app")
	oldBin := filepath.Join(targetApp, "Contents", "MacOS", "iDBLink")
	if err := os.MkdirAll(filepath.Dir(oldBin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(oldBin, []byte("#!/bin/sh\necho old-0.1.0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(targetApp, "Contents", "Info.plist"), []byte("0.1.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 2. 构造新版 v0.2.0 iDBLink.app 并用真实 ditto 打出与 CI 一致的 iDBLink-macos.zip
	stageDir := filepath.Join(root, "stage")
	newApp := filepath.Join(stageDir, "iDBLink.app")
	newBin := filepath.Join(newApp, "Contents", "MacOS", "iDBLink")
	if err := os.MkdirAll(filepath.Dir(newBin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(newBin, []byte("#!/bin/sh\necho new-0.2.0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(newApp, "Contents", "Info.plist"), []byte("0.2.0"), 0o644); err != nil {
		t.Fatal(err)
	}

	zipFile := filepath.Join(root, "iDBLink-macos.zip")
	if out, err := execCommand("ditto", "-c", "-k", "--keepParent", newApp, zipFile).CombinedOutput(); err != nil {
		t.Fatalf("ditto zip failed: %v (%s)", err, string(out))
	}
	zipBytes, err := os.ReadFile(zipFile)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(zipBytes)
	checksumText := hex.EncodeToString(sum[:]) + "  iDBLink-macos.zip\n"

	// 3. 本地 HTTP 模拟 GitHub Release + 资产下载 + checksums.txt
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/iTophua/i-dblink/releases/latest":
			_ = json.NewEncoder(w).Encode(GitHubRelease{
				TagName: "v0.2.0",
				Body:    "## v0.2.0\n- e2e update",
				HTMLURL: srvURL + "/release",
				Assets: []GitHubReleaseAsset{
					{Name: "iDBLink-macos.zip", Size: int64(len(zipBytes)), BrowserDownloadURL: srvURL + "/download/iDBLink-macos.zip"},
					{Name: "checksums.txt", Size: int64(len(checksumText)), BrowserDownloadURL: srvURL + "/download/checksums.txt"},
				},
			})
		case "/download/iDBLink-macos.zip":
			_, _ = w.Write(zipBytes)
		case "/download/checksums.txt":
			_, _ = w.Write([]byte(checksumText))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	withUpdateTestHooks(t, srv)
	prevExe := updateExecutablePath
	updateExecutablePath = func() (string, error) { return oldBin, nil }
	defer func() { updateExecutablePath = prevExe }()
	updateEmitEvent = func(string, any) {}
	AppVersion = "0.1.0"

	app := NewApp()
	info, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("CheckForUpdate: %v", err)
	}
	if !info.HasUpdate || !info.CanAutoInstall || info.InstallMode != installModeReplace {
		t.Fatalf("expected auto replace_restart update, got %+v", info)
	}

	dl, err := app.DownloadUpdate(info.AssetURL, info.AssetName, info.ChecksumURL)
	if err != nil {
		t.Fatalf("DownloadUpdate: %v", err)
	}
	if !dl.Verified {
		t.Fatalf("expected SHA256 verified")
	}

	// 4. 用真实 ditto 解压 + 运行真实 buildMacReplaceScript（用桩 open 记录启动参数而不弹窗）
	workDir := filepath.Dir(dl.FilePath)
	extractDir := filepath.Join(workDir, "extracted")
	if err := os.MkdirAll(extractDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if out, err := execCommand("ditto", "-x", "-k", dl.FilePath, extractDir).CombinedOutput(); err != nil {
		t.Fatalf("ditto extract failed: %v (%s)", err, string(out))
	}
	extractedApp, err := findExtractedMacApp(extractDir)
	if err != nil {
		t.Fatalf("findExtractedMacApp: %v", err)
	}

	// 准备假 open 记录重启调用参数
	fakeBinDir := filepath.Join(root, "fakebin")
	openLog := filepath.Join(root, "open_called.txt")
	if err := os.MkdirAll(fakeBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeOpen := filepath.Join(fakeBinDir, "open")
	if err := os.WriteFile(fakeOpen, []byte("#!/bin/sh\necho \"$@\" > "+shellSingleQuote(openLog)+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	// 启一个短命子进程模拟旧主进程 200ms 后退出
	sleeper := execCommand("/bin/sleep", "0.2")
	if err := sleeper.Start(); err != nil {
		t.Fatal(err)
	}
	waitDone := make(chan error, 1)
	go func() { waitDone <- sleeper.Wait() }()

	scriptPath := filepath.Join(workDir, "apply_update.sh")
	script := buildMacReplaceScript(sleeper.Process.Pid, extractedApp, targetApp, workDir)
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	cmd := execCommand("/bin/sh", scriptPath)
	cmd.Env = append(os.Environ(), "PATH="+fakeBinDir+":"+os.Getenv("PATH"))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("apply_update.sh failed: %v (%s)", err, string(out))
	}
	<-waitDone

	// 5. 断言：旧 .app 已被原子替换为 0.2.0、可执行权限保留、.bak 与 workDir 已清理、open -n 被正确调用
	gotPlist, err := os.ReadFile(filepath.Join(targetApp, "Contents", "Info.plist"))
	if err != nil || string(gotPlist) != "0.2.0" {
		t.Fatalf("expected replaced Info.plist=0.2.0, got %q (err=%v)", string(gotPlist), err)
	}
	gotBin, err := os.ReadFile(oldBin)
	if err != nil || !strings.Contains(string(gotBin), "new-0.2.0") {
		t.Fatalf("expected replaced binary containing new-0.2.0, got %q (err=%v)", string(gotBin), err)
	}
	if fi, err := os.Stat(oldBin); err != nil || fi.Mode().Perm()&0o111 == 0 {
		t.Fatalf("expected executable bit preserved on replaced binary: err=%v mode=%v", err, fi.Mode())
	}
	if _, err := os.Stat(workDir); !os.IsNotExist(err) {
		t.Fatalf("expected workDir %q cleaned up after update", workDir)
	}
	openArgs, err := os.ReadFile(openLog)
	if err != nil || !strings.Contains(string(openArgs), "-n "+targetApp) {
		t.Fatalf("expected open -n %s to be called, got %q (err=%v)", targetApp, string(openArgs), err)
	}
}

func TestGetReleaseHistory_FilterDraftETagAnd404(t *testing.T) {
	statusCode := http.StatusOK
	var gotIfNoneMatch string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotIfNoneMatch = r.Header.Get("If-None-Match")
		if statusCode == http.StatusNotFound {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if gotIfNoneMatch == `"hist-v2"` {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"hist-v2"`)
		_ = json.NewEncoder(w).Encode([]GitHubRelease{
			{TagName: "v0.3.0-draft", Name: "Draft", Draft: true},
			{TagName: "v0.2.0", Name: "v0.2.0 正式版", Body: "## 更新\n- 在线更新", PublishedAt: "2026-12-12T08:00:00Z", HTMLURL: "https://github.com/iTophua/i-dblink/releases/tag/v0.2.0"},
			{TagName: "v0.1.0", Name: "", Body: "首个版本", PublishedAt: "2026-12-01T08:00:00Z", HTMLURL: "https://github.com/iTophua/i-dblink/releases/tag/v0.1.0", Prerelease: true},
		})
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)

	app := NewApp()
	items, err := app.GetReleaseHistory(10)
	if err != nil {
		t.Fatalf("GetReleaseHistory err: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 non-draft releases, got %d: %+v", len(items), items)
	}
	if items[0].TagName != "v0.2.0" || items[1].Name != "v0.1.0" || !items[1].Prerelease {
		t.Fatalf("unexpected release items: %+v", items)
	}

	// 第二次应带 ETag 命中 304 缓存
	items2, err := app.GetReleaseHistory(10)
	if err != nil || gotIfNoneMatch != `"hist-v2"` || len(items2) != 2 {
		t.Fatalf("ETag cache miss: err=%v header=%q len=%d", err, gotIfNoneMatch, len(items2))
	}

	// 404 时返回非 nil 空列表且不报错
	statusCode = http.StatusNotFound
	app404 := NewApp()
	empty, err := app404.GetReleaseHistory(5)
	if err != nil {
		t.Fatalf("404 should not fail: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("expected non-nil empty slice on 404, got %#v", empty)
	}
}

func TestParseScutilProxyOutput(t *testing.T) {
	sample := `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : 127.0.0.1
    3 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7892
  SOCKSProxy : ::1
}`
	cfg := parseScutilProxyOutput(sample)

	httpsTarget, _ := url.Parse("https://api.github.com/repos/iTophua/i-dblink/releases/latest")
	if got := cfg.proxyURLFor(httpsTarget); got == nil || got.String() != "http://127.0.0.1:7891" {
		t.Fatalf("https proxy = %v, want http://127.0.0.1:7891", got)
	}

	httpTarget, _ := url.Parse("http://example.com/")
	if got := cfg.proxyURLFor(httpTarget); got == nil || got.String() != "http://127.0.0.1:7890" {
		t.Fatalf("http proxy = %v, want http://127.0.0.1:7890", got)
	}

	// ExceptionsList 命中时必须直连
	for _, bypassURL := range []string{
		"https://localhost/api",
		"https://127.0.0.1/api",
		"https://printer.local/api",
		"https://169.254.10.20/api",
	} {
		u, _ := url.Parse(bypassURL)
		if got := cfg.proxyURLFor(u); got != nil {
			t.Errorf("expected bypass for %s, got proxy %v", bypassURL, got)
		}
	}

	// 仅开启 SOCKS 时回退到 socks5（支持 IPv6 地址）
	cfg.HTTPSEnabled = false
	cfg.HTTPEnabled = false
	if got := cfg.proxyURLFor(httpsTarget); got == nil || got.String() != "socks5://[::1]:7892" {
		t.Fatalf("socks fallback proxy = %v, want socks5://[::1]:7892", got)
	}
}

func TestParseWindowsProxyConfig(t *testing.T) {
	// 统一代理地址 + ProxyOverride
	cfg := parseWindowsProxyConfig(true, "127.0.0.1:7890", "localhost;127.*;*.internal;<local>")
	gh, _ := url.Parse("https://api.github.com/")
	if got := cfg.proxyURLFor(gh); got == nil || got.String() != "http://127.0.0.1:7890" {
		t.Fatalf("windows unified proxy = %v, want http://127.0.0.1:7890", got)
	}
	for _, bypassURL := range []string{
		"https://localhost/",
		"https://127.0.0.5/",
		"https://git.internal/",
		"https://intranet/",
	} {
		u, _ := url.Parse(bypassURL)
		if got := cfg.proxyURLFor(u); got != nil {
			t.Errorf("expected windows bypass for %s, got %v", bypassURL, got)
		}
	}

	// 分协议格式 + socks 回退
	perScheme := parseWindowsProxyConfig(true, "http=127.0.0.1:8080;socks=127.0.0.1:1080", "")
	if got := perScheme.proxyURLFor(gh); got == nil || got.String() != "socks5://127.0.0.1:1080" {
		t.Fatalf("windows socks proxy = %v, want socks5://127.0.0.1:1080", got)
	}

	// 未启用时返回空
	disabled := parseWindowsProxyConfig(false, "127.0.0.1:7890", "")
	if got := disabled.proxyURLFor(gh); got != nil {
		t.Fatalf("disabled proxy should return nil, got %v", got)
	}
}

func TestUpdateProxyFunc_EnvOverridesSystem(t *testing.T) {
	prevReader := updateReadSystemProxy
	updateReadSystemProxy = func() systemProxyConfig {
		return systemProxyConfig{HTTPSEnabled: true, HTTPSAddr: "127.0.0.1:7890"}
	}
	t.Cleanup(func() { updateReadSystemProxy = prevReader })

	req, _ := http.NewRequest(http.MethodGet, "https://api.github.com/repos/iTophua/i-dblink/releases/latest", nil)

	// 无环境变量时回退到系统代理
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("https_proxy", "")
	t.Setenv("ALL_PROXY", "")
	t.Setenv("all_proxy", "")
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")
	if got, err := updateProxyFunc(req); err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
		t.Fatalf("system proxy fallback = (%v, %v), want http://127.0.0.1:7890", got, err)
	}

	// 环境变量优先覆盖系统代理
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:9999")
	if got, err := updateProxyFunc(req); err != nil || got == nil || got.String() != "http://127.0.0.1:9999" {
		t.Fatalf("env proxy override = (%v, %v), want http://127.0.0.1:9999", got, err)
	}

	// 支持 ALL_PROXY=socks5://
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("ALL_PROXY", "socks5://127.0.0.1:1080")
	if got, err := updateProxyFunc(req); err != nil || got == nil || got.String() != "socks5://127.0.0.1:1080" {
		t.Fatalf("ALL_PROXY override = (%v, %v), want socks5://127.0.0.1:1080", got, err)
	}

	// NO_PROXY 命中时必须直连，不得回退到系统代理
	t.Setenv("NO_PROXY", "github.com")
	if got, err := updateProxyFunc(req); err != nil || got != nil {
		t.Fatalf("NO_PROXY bypass = (%v, %v), want (nil, nil)", got, err)
	}
}

func TestCheckForUpdate_RetryOnTransientEOF(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		if n <= 2 {
			// 劫持底层 TCP 连接直接关闭，复现真实 EOF
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		_ = json.NewEncoder(w).Encode(GitHubRelease{
			TagName: "v0.2.0",
			HTMLURL: "https://github.com/iTophua/i-dblink/releases/tag/v0.2.0",
		})
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)
	AppVersion = "0.1.0"

	app := NewApp()
	info, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("CheckForUpdate should recover after transient EOF, got err: %v", err)
	}
	if attempts.Load() != 3 {
		t.Fatalf("expected 3 attempts, got %d", attempts.Load())
	}
	if !info.HasUpdate || info.LatestVersion != "v0.2.0" {
		t.Fatalf("unexpected UpdateInfo after retry: %+v", info)
	}
}

func TestCheckForUpdate_FallbackToWebRedirectOnAPIError(t *testing.T) {
	// API 服务始终断连返回 EOF
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
				return
			}
		}
	}))
	defer apiSrv.Close()

	// Web Releases 页面通过 302 Location 指向最新 tag
	redirectLocation := "/iTophua/i-dblink/releases/tag/v0.2.0"
	webSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/iTophua/i-dblink/releases/latest" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Location", redirectLocation)
		w.WriteHeader(http.StatusFound)
	}))
	defer webSrv.Close()

	withUpdateTestHooks(t, apiSrv)
	updateWebBase = webSrv.URL
	AppVersion = "0.1.0"

	app := NewApp()
	info, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("expected web redirect fallback to succeed, got err: %v", err)
	}
	if !info.HasUpdate || info.LatestVersion != "v0.2.0" || info.InstallMode != installModeManual {
		t.Fatalf("unexpected fallback UpdateInfo: %+v", info)
	}
	if !strings.HasSuffix(info.DownloadURL, "/iTophua/i-dblink/releases/tag/v0.2.0") {
		t.Fatalf("unexpected fallback DownloadURL: %q", info.DownloadURL)
	}

	// 仓库尚无 Release 时 302 指向 /releases，按「已是最新」处理
	redirectLocation = "/iTophua/i-dblink/releases"
	infoNoRel, err := app.CheckForUpdate()
	if err != nil {
		t.Fatalf("expected no-release redirect to succeed, got err: %v", err)
	}
	if infoNoRel.HasUpdate || infoNoRel.LatestVersion != "0.1.0" {
		t.Fatalf("unexpected no-release UpdateInfo: %+v", infoNoRel)
	}
}

func TestGetReleaseHistory_RetryOnTransientEOF(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		_ = json.NewEncoder(w).Encode([]GitHubRelease{
			{TagName: "v0.1.0", Name: "v0.1.0", Body: "initial"},
		})
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)

	app := NewApp()
	items, err := app.GetReleaseHistory(5)
	if err != nil {
		t.Fatalf("GetReleaseHistory should recover after transient EOF, got err: %v", err)
	}
	if attempts.Load() != 2 || len(items) != 1 || items[0].TagName != "v0.1.0" {
		t.Fatalf("unexpected history retry result: attempts=%d items=%+v", attempts.Load(), items)
	}
}

func TestStageUpdate_GetPending_And_TryApplyOnStartup(t *testing.T) {
	homeDir := t.TempDir()
	t.Setenv("HOME", homeDir)
	t.Setenv("USERPROFILE", homeDir)

	payload := []byte("staged-release-zip-payload-v0.2.0-content")
	digest := sha256.Sum256(payload)
	validHash := hex.EncodeToString(digest[:])
	checksumBody := validHash + "  iDBLink-macos-arm64.zip\n"

	var dlHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/iDBLink-macos-arm64.zip":
			dlHits.Add(1)
			_, _ = w.Write(payload)
		case "/checksums.txt":
			_, _ = w.Write([]byte(checksumBody))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)
	AppVersion = "0.1.0"

	// 模拟可写的 macOS .app 安装环境
	fakeAppBin := filepath.Join(t.TempDir(), "iDBLink.app", "Contents", "MacOS", "iDBLink")
	if err := os.MkdirAll(filepath.Dir(fakeAppBin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fakeAppBin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	prevExe := updateExecutablePath
	updateExecutablePath = func() (string, error) { return fakeAppBin, nil }
	t.Cleanup(func() { updateExecutablePath = prevExe })

	var stagedEvents []PendingUpdateInfo
	var progressEvents int
	updateEmitEvent = func(name string, data any) {
		if name == updateStagedEvent {
			if info, ok := data.(PendingUpdateInfo); ok {
				stagedEvents = append(stagedEvents, info)
			}
		}
		if name == updateDownloadEvent {
			progressEvents++
		}
	}

	app := NewApp()
	staged, err := app.StageUpdate("v0.2.0", srv.URL+"/iDBLink-macos-arm64.zip", "iDBLink-macos-arm64.zip", srv.URL+"/checksums.txt")
	if err != nil {
		t.Fatalf("StageUpdate err: %v", err)
	}
	if !staged.Verified || staged.Version != "v0.2.0" || staged.AssetName != "iDBLink-macos-arm64.zip" {
		t.Fatalf("unexpected staged info: %+v", staged)
	}
	if progressEvents != 0 || len(stagedEvents) != 1 {
		t.Fatalf("expected silent staging (progress=0, staged=1), got progress=%d staged=%d", progressEvents, len(stagedEvents))
	}

	// 同版本重复 StageUpdate 直接复用本地暂存，不重新下载
	stagedAgain, err := app.StageUpdate("v0.2.0", srv.URL+"/iDBLink-macos-arm64.zip", "iDBLink-macos-arm64.zip", srv.URL+"/checksums.txt")
	if err != nil || stagedAgain.FilePath != staged.FilePath || dlHits.Load() != 1 {
		t.Fatalf("expected idempotent StageUpdate reuse: hits=%d err=%v", dlHits.Load(), err)
	}

	// GetPendingUpdate 返回当前已暂存更新
	pending, err := app.GetPendingUpdate()
	if err != nil || pending == nil || pending.Version != "v0.2.0" {
		t.Fatalf("GetPendingUpdate = (%+v, %v)", pending, err)
	}

	// 下次启动时 TryApplyPendingUpdate 校验通过并调用安装函数（仅在可自动安装平台生效）
	prevApply := updateApplyPendingFunc
	var appliedFile string
	updateApplyPendingFunc = func(filePath string, workDir string) (InstallUpdateResult, bool, error) {
		appliedFile = filePath
		return InstallUpdateResult{Action: "restarting"}, true, nil
	}
	t.Cleanup(func() { updateApplyPendingFunc = prevApply })

	if runtime.GOOS == "darwin" {
		if applied := TryApplyPendingUpdate(app.DataDir()); !applied {
			t.Fatalf("expected TryApplyPendingUpdate to return true on darwin")
		}
		if appliedFile != staged.FilePath {
			t.Fatalf("appliedFile = %q, want %q", appliedFile, staged.FilePath)
		}
	}

	// 升级成功后 AppVersion == 0.2.0，再次检查应自动清理暂存目录
	AppVersion = "0.2.0"
	afterUpgrade, err := app.GetPendingUpdate()
	if err != nil || afterUpgrade != nil {
		t.Fatalf("expected nil pending update after upgrade, got (%+v, %v)", afterUpgrade, err)
	}
	if _, statErr := os.Stat(pendingUpdateDir(app.DataDir())); !os.IsNotExist(statErr) {
		t.Fatalf("expected pending-update dir removed after version caught up")
	}
}

func TestTryApplyPendingUpdate_GuardsTamperPathAndLoop(t *testing.T) {
	dataDir := t.TempDir()
	pDir := pendingUpdateDir(dataDir)
	if err := os.MkdirAll(pDir, 0o700); err != nil {
		t.Fatal(err)
	}

	prevVer := AppVersion
	AppVersion = "0.1.0"
	t.Cleanup(func() { AppVersion = prevVer })

	// 1. 文件内容被篡改（SHA256 不匹配）必须拒绝并清理
	pkgPath := filepath.Join(pDir, "iDBLink-macos-arm64.zip")
	if err := os.WriteFile(pkgPath, []byte("tampered-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writePendingManifest(dataDir, pendingUpdateManifest{
		Version:   "v0.2.0",
		AssetName: "iDBLink-macos-arm64.zip",
		FilePath:  pkgPath,
		SHA256:    strings.Repeat("a", 64),
		Verified:  true,
	}); err != nil {
		t.Fatal(err)
	}
	if TryApplyPendingUpdate(dataDir) {
		t.Fatalf("tampered pending update must not apply")
	}
	if _, err := os.Stat(pDir); !os.IsNotExist(err) {
		t.Fatalf("tampered pending-update dir should be cleaned up")
	}

	// 2. 路径穿越指向目录外文件必须拒绝
	if err := os.MkdirAll(pDir, 0o700); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(dataDir, "outside.zip")
	if err := os.WriteFile(outsideFile, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	outsideHash, _ := computeFileSHA256(outsideFile)
	if err := writePendingManifest(dataDir, pendingUpdateManifest{
		Version:   "v0.2.0",
		AssetName: "iDBLink-macos-arm64.zip",
		FilePath:  outsideFile,
		SHA256:    outsideHash,
		Verified:  true,
	}); err != nil {
		t.Fatal(err)
	}
	if TryApplyPendingUpdate(dataDir) {
		t.Fatalf("path-traversal pending update must not apply")
	}

	// 3. 超过最大重试次数必须放弃并清理，避免启动死循环
	if err := os.MkdirAll(pDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pkgPath, []byte("valid-pkg"), 0o600); err != nil {
		t.Fatal(err)
	}
	validHash, _ := computeFileSHA256(pkgPath)
	if err := writePendingManifest(dataDir, pendingUpdateManifest{
		Version:   "v0.2.0",
		AssetName: "iDBLink-macos-arm64.zip",
		FilePath:  pkgPath,
		SHA256:    validHash,
		Verified:  true,
		Attempts:  maxPendingApplyAttempts,
	}); err != nil {
		t.Fatal(err)
	}
	if TryApplyPendingUpdate(dataDir) {
		t.Fatalf("max-attempts pending update must not apply")
	}
	if _, err := os.Stat(pDir); !os.IsNotExist(err) {
		t.Fatalf("max-attempts pending-update dir should be cleaned up")
	}
}

func TestForegroundDownloadPreemptsBackgroundStage(t *testing.T) {
	homeDir := t.TempDir()
	t.Setenv("HOME", homeDir)
	t.Setenv("USERPROFILE", homeDir)

	bgStarted := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow-bg.zip" {
			w.WriteHeader(http.StatusOK)
			if f, ok := w.(http.Flusher); ok {
				_, _ = w.Write([]byte("part"))
				f.Flush()
			}
			select {
			case bgStarted <- struct{}{}:
			default:
			}
			<-r.Context().Done()
			return
		}
		_, _ = w.Write([]byte("fg-zip-content"))
	}))
	defer srv.Close()

	withUpdateTestHooks(t, srv)
	updateEmitEvent = func(string, any) {}
	AppVersion = "0.1.0"

	app := NewApp()
	bgErrCh := make(chan error, 1)
	go func() {
		_, err := app.StageUpdate("v0.2.0", srv.URL+"/slow-bg.zip", "slow-bg.zip", "")
		bgErrCh <- err
	}()

	select {
	case <-bgStarted:
	case <-time.After(3 * time.Second):
		t.Fatalf("background staging did not start in time")
	}

	// 用户主动点击前台下载，必须抢占取消后台下载并顺利完成
	res, err := app.DownloadUpdate(srv.URL+"/fg.zip", "fg.zip", "")
	if err != nil {
		t.Fatalf("foreground DownloadUpdate should preempt background stage, got err: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(res.FilePath)) })

	select {
	case bgErr := <-bgErrCh:
		if bgErr == nil {
			t.Fatalf("expected background stage to be canceled")
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("background stage did not terminate after preemption")
	}
}
