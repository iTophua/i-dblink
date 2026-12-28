package api

import (
	"bytes"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"idblink/backend/internal/sshtest"

	"golang.org/x/crypto/ssh"
)

// isolateKnownHosts 让 TOFU 的 known_hosts 落在临时目录，不碰用户真实的记录
func isolateKnownHosts(t *testing.T) {
	t.Helper()
	old := knownHostsFile
	knownHostsFile = func() (string, error) {
		return filepath.Join(t.TempDir(), "ssh_known_hosts.json"), nil
	}
	t.Cleanup(func() { knownHostsFile = old })
}

// shortenTunnelDialTimeout 把「SSH 服务器试连目标」的超时调短，超时类用例不用真等
func shortenTunnelDialTimeout(t *testing.T, d time.Duration) {
	t.Helper()
	old := tunnelDialTimeout
	tunnelDialTimeout = d
	t.Cleanup(func() { tunnelDialTimeout = old })
}

func hostPort(t *testing.T, addr string) (string, int) {
	t.Helper()
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatalf("split %q: %v", addr, err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("port in %q: %v", addr, err)
	}
	return host, port
}

// startTunnel 对着假 SSH 服务器建一条转发到 target 的隧道
func startTunnel(t *testing.T, sshAddr, target string) (*TunnelManager, *SSHTunnel) {
	t.Helper()
	sshHost, sshPort := hostPort(t, sshAddr)
	targetHost, targetPort := hostPort(t, target)
	tm := NewTunnelManager()
	t.Cleanup(tm.CloseAll)
	tunnel, err := tm.StartTunnel(
		"conn-1", sshHost, sshPort, "user", "password", "pw", "", "", targetHost, targetPort,
	)
	if err != nil {
		t.Fatalf("start tunnel: %v", err)
	}
	return tm, tunnel
}

// requireErrorMentioning 断言错误里带着原因（目标地址 + sshd 的说明）
func requireErrorMentioning(t *testing.T, err error, wants ...string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected an error mentioning %v", wants)
	}
	msg := err.Error()
	for _, want := range wants {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q does not mention %q", msg, want)
		}
	}
}

func TestStartTunnelFailsWhenTargetUnreachable(t *testing.T) {
	isolateKnownHosts(t)
	// sshd 自己连不上目标时的回应
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		_ = newChan.Reject(ssh.ConnectionFailed, "connect failed: Connection refused")
	})
	sshHost, sshPort := hostPort(t, sshAddr)
	tm := NewTunnelManager()
	defer tm.CloseAll()

	_, err := tm.StartTunnel("conn-1", sshHost, sshPort, "user", "password", "pw", "", "", "127.0.0.1", 6041)
	requireErrorMentioning(t, err, "127.0.0.1:6041", "connect failed: Connection refused")
	if tm.GetTunnel("conn-1") != nil {
		t.Fatal("a tunnel whose target is unreachable must not be registered")
	}
}

func TestStartTunnelFailsWhenForwardingProhibited(t *testing.T) {
	isolateKnownHosts(t)
	// AllowTcpForwarding no / PermitOpen 不包含目标时的回应
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		_ = newChan.Reject(ssh.Prohibited, "open failed: administratively prohibited")
	})
	sshHost, sshPort := hostPort(t, sshAddr)
	tm := NewTunnelManager()
	defer tm.CloseAll()

	_, err := tm.StartTunnel("conn-1", sshHost, sshPort, "user", "password", "pw", "", "", "10.0.0.8", 6041)
	requireErrorMentioning(t, err, "10.0.0.8:6041", "administratively prohibited")
}

func TestStartTunnelFailsWhenTargetDialTimesOut(t *testing.T) {
	isolateKnownHosts(t)
	shortenTunnelDialTimeout(t, 300*time.Millisecond)
	// sshd 既不应答也不拒绝（目标端口被防火墙丢包时会这样）
	sshAddr := sshtest.Start(t, func(ssh.NewChannel) {})
	sshHost, sshPort := hostPort(t, sshAddr)
	tm := NewTunnelManager()
	defer tm.CloseAll()

	_, err := tm.StartTunnel("conn-1", sshHost, sshPort, "user", "password", "pw", "", "", "127.0.0.1", 6041)
	requireErrorMentioning(t, err, "127.0.0.1:6041", "did not answer")
}

func TestTunnelForwardsTrafficToTarget(t *testing.T) {
	isolateKnownHosts(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("taos ok"))
	}))
	defer target.Close()
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		sshtest.Forward(newChan, target.Listener.Addr().String())
	})
	_, tunnel := startTunnel(t, sshAddr, target.Listener.Addr().String())
	baseURL := "http://127.0.0.1:" + strconv.Itoa(tunnel.LocalPort())

	// 连发两条：第二条走的是同一个本地连接（HTTP keep-alive），隧道要一直留着它
	for i := 0; i < 2; i++ {
		resp, err := http.Post(baseURL+"/rest/sql?app=iDBLink", "text/plain", strings.NewReader("SHOW DATABASES;"))
		if err != nil {
			t.Fatalf("request %d through tunnel: %v", i+1, err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK || string(body) != "taos ok" {
			t.Fatalf("request %d: got %d %q, want 200 \"taos ok\"", i+1, resp.StatusCode, body)
		}
	}
}

// 建隧道时目标还在，之后才连不上：查询期走到这里，原因要原样到客户端手里
func TestTunnelReportsUnreachableTargetToHTTPClient(t *testing.T) {
	isolateKnownHosts(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer target.Close()
	targetAddr := target.Listener.Addr().String()
	var reject atomic.Bool
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		if reject.Load() {
			_ = newChan.Reject(ssh.ConnectionFailed, "connect failed: Connection refused")
			return
		}
		sshtest.Forward(newChan, targetAddr)
	})
	_, tunnel := startTunnel(t, sshAddr, targetAddr)
	reject.Store(true)

	resp, err := http.Post(
		"http://127.0.0.1:"+strconv.Itoa(tunnel.LocalPort())+"/rest/sql?app=iDBLink",
		"text/plain",
		strings.NewReader("SHOW DATABASES;"),
	)
	if err != nil {
		t.Fatalf("expected an HTTP 502, got a transport error: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("got status %d, want 502", resp.StatusCode)
	}
	if !strings.Contains(string(body), targetAddr) || !strings.Contains(string(body), "connect failed: Connection refused") {
		t.Fatalf("502 body does not carry the cause: %q", body)
	}
}

// 非 HTTP 协议（MySQL、PostgreSQL …）没法回状态码：要读到正常的 EOF，而不是 RST
func TestTunnelClosesNonHTTPConnectionCleanlyWhenTargetUnreachable(t *testing.T) {
	isolateKnownHosts(t)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer target.Close()
	targetAddr := target.Listener.Addr().String()
	var reject atomic.Bool
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		if reject.Load() {
			_ = newChan.Reject(ssh.ConnectionFailed, "connect failed: Connection refused")
			return
		}
		sshtest.Forward(newChan, targetAddr)
	})
	_, tunnel := startTunnel(t, sshAddr, targetAddr)
	reject.Store(true)

	conn, err := net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(tunnel.LocalPort()))
	if err != nil {
		t.Fatalf("dial tunnel: %v", err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("startup packet\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	buf := make([]byte, 32)
	if _, err := conn.Read(buf); !errors.Is(err, io.EOF) {
		t.Fatalf("expected a clean EOF, got %v", err)
	}
}

// lockedBuffer 日志捕获缓冲：隧道那边的协程在写、用例在读，读写都要加锁
type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// captureLogs 把默认 logger 换成写进内存的，用例结束后还原
func captureLogs(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return buf
}

// startTargetThatClosesAfterRequest 模拟「端口通、收到请求却不回一个字就断开」的目标。
// 收到数据才断：隧道这时肯定已经把客户端的请求转过去了
func startTargetThatClosesAfterRequest(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				_, _ = conn.Read(make([]byte, 1))
				_ = conn.Close()
			}(conn)
		}
	}()
	return ln.Addr().String()
}

// startTargetThatNeverReplies 模拟一直连着、但什么也不回的目标
func startTargetThatNeverReplies(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	var conns []net.Conn
	var mu sync.Mutex
	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
	})
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			conns = append(conns, conn)
			mu.Unlock()
		}
	}()
	return ln.Addr().String()
}

// 通道建得起来、请求也转过去了，目标却一个字不回就断开：客户端只剩一句 EOF，
// 原因要记进日志
func TestTunnelLogsWhenTargetClosesWithoutReplying(t *testing.T) {
	isolateKnownHosts(t)
	logs := captureLogs(t)
	targetAddr := startTargetThatClosesAfterRequest(t)
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		sshtest.Forward(newChan, targetAddr)
	})
	_, tunnel := startTunnel(t, sshAddr, targetAddr)

	_, err := http.Post(
		"http://127.0.0.1:"+strconv.Itoa(tunnel.LocalPort())+"/rest/sql?app=iDBLink",
		"text/plain",
		strings.NewReader("SHOW DATABASES;"),
	)
	if err == nil {
		t.Fatal("expected the request to fail: the target never replies")
	}
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(logs.String(), "ssh tunnel target closed the connection without replying") {
		if time.Now().After(deadline) {
			t.Fatalf("no log entry for the silent target, got: %q", logs.String())
		}
		time.Sleep(10 * time.Millisecond)
	}
	if entry := logs.String(); !strings.Contains(entry, "target="+targetAddr) || !strings.Contains(entry, "sent_bytes=") {
		t.Fatalf("log entry lacks target / sent_bytes: %q", entry)
	}
}

// 是客户端自己先断的（取消查询、关标签页），不能算到目标头上
func TestTunnelDoesNotBlameTargetWhenClientClosesFirst(t *testing.T) {
	isolateKnownHosts(t)
	logs := captureLogs(t)
	targetAddr := startTargetThatNeverReplies(t)
	sshAddr := sshtest.Start(t, func(newChan ssh.NewChannel) {
		sshtest.Forward(newChan, targetAddr)
	})
	_, tunnel := startTunnel(t, sshAddr, targetAddr)

	conn, err := net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(tunnel.LocalPort()))
	if err != nil {
		t.Fatalf("dial tunnel: %v", err)
	}
	if _, err := conn.Write([]byte("a request the client gives up on\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	// 只关写方向：目标那边不会先断，断开是这边发起的
	if err := conn.(*net.TCPConn).CloseWrite(); err != nil {
		t.Fatalf("close write side: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, _ = io.Copy(io.Discard, conn) // 等隧道把连接收尾
	_ = conn.Close()
	time.Sleep(100 * time.Millisecond)

	if strings.Contains(logs.String(), "without replying") {
		t.Fatalf("a client-side close must not be logged as the target's fault: %q", logs.String())
	}
}
