//go:build darwin

package backend

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestMacBundleResolutionAndScript(t *testing.T) {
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
	if out, err := exec.Command("ditto", "-c", "-k", "--keepParent", newApp, zipFile).CombinedOutput(); err != nil {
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
	if out, err := exec.Command("ditto", "-x", "-k", dl.FilePath, extractDir).CombinedOutput(); err != nil {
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
	sleeper := exec.Command("/bin/sleep", "0.2")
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

	cmd := exec.Command("/bin/sh", scriptPath)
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
