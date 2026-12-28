package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"
)

// SSH 隧道连目标端口、收尾失败连接用的时长（测试里会调短）
var (
	// 让 SSH 服务器试连目标的上限，和 SSH 握手超时（StartTunnel 里的 10s）一致
	tunnelDialTimeout = 10 * time.Second
	// 目标连不上时，关本地连接前最多等客户端多久把已发出的数据交完
	tunnelDrainWindow = 300 * time.Millisecond
)

// SSHTunnel SSH 隧道
type SSHTunnel struct {
	localListener net.Listener
	sshClient     *ssh.Client
	remoteHost    string
	remotePort    int
	localPort     int
	connectionID  string
	closing       atomic.Bool // Close 已调用：在途连接跟着失败是正常的，不记日志
	mu            sync.RWMutex
}

// TunnelManager 管理所有 SSH 隧道
type TunnelManager struct {
	mu      sync.RWMutex
	tunnels map[string]*SSHTunnel
}

// NewTunnelManager 创建隧道管理器
func NewTunnelManager() *TunnelManager {
	return &TunnelManager{
		tunnels: make(map[string]*SSHTunnel),
	}
}

// knownHostsEntry 持久化的 host key 记录（TOFU：首次记录，后续比对）
type knownHostsEntry struct {
	Host string `json:"host"`
	Key  string `json:"key"` // base64(ssh.PublicKey.Marshal())
}

// knownHostsPath 返回持久化 known_hosts 文件路径（用户配置目录下）
func knownHostsPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		// 回退到 home 目录
		home, err2 := os.UserHomeDir()
		if err2 != nil {
			return "", fmt.Errorf("cannot determine config dir: %w", err)
		}
		dir = filepath.Join(home, ".config")
	}
	appDir := filepath.Join(dir, "iDBLink")
	if err := os.MkdirAll(appDir, 0o700); err != nil {
		return "", fmt.Errorf("cannot create config dir: %w", err)
	}
	return filepath.Join(appDir, "ssh_known_hosts.json"), nil
}

// knownHostsFile 是 knownHostsPath 的调用入口，测试换成临时目录，免得写进用户真实的记录
var knownHostsFile = knownHostsPath

// loadKnownHosts 从文件加载已记录的 host keys
func loadKnownHosts() ([]knownHostsEntry, error) {
	p, err := knownHostsFile()
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var entries []knownHostsEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	return entries, nil
}

// saveKnownHost 追加一条 host key 记录
func saveKnownHost(entry knownHostsEntry) error {
	p, err := knownHostsFile()
	if err != nil {
		return err
	}
	entries, _ := loadKnownHosts()
	entries = append(entries, entry)
	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p, data, 0o600)
}

// tofuHostKeyCallback 实现 Trust-On-First-Use 校验：
// - 主机首次连接：记录其 host key 并接受
// - 后续连接：必须与已记录的 key 一致，否则拒绝（防 MITM）
func tofuHostKeyCallback() ssh.HostKeyCallback {
	return func(hostname string, _ net.Addr, key ssh.PublicKey) error {
		entries, err := loadKnownHosts()
		if err != nil {
			return fmt.Errorf("failed to load known_hosts: %w", err)
		}
		keyStr := base64.StdEncoding.EncodeToString(key.Marshal())
		for _, e := range entries {
			if e.Host == hostname {
				if e.Key == keyStr {
					return nil // 匹配
				}
				return fmt.Errorf("SSH host key mismatch for %q — possible man-in-the-middle attack; remove the old entry if the server key was legitimately changed", hostname)
			}
		}
		// 首次见到该主机：记录并接受
		if err := saveKnownHost(knownHostsEntry{Host: hostname, Key: keyStr}); err != nil {
			return fmt.Errorf("failed to record host key: %w", err)
		}
		return nil
	}
}

// StartTunnel 创建并启动 SSH 隧道
func (tm *TunnelManager) StartTunnel(
	connectionID string,
	sshHost string,
	sshPort int,
	sshUsername string,
	authMethod string,
	sshPassword string,
	privateKeyPath string,
	passphrase string,
	remoteHost string,
	remotePort int,
) (*SSHTunnel, error) {
	// 如果该 connectionID 已有隧道，先关闭旧的，避免泄漏 sshClient/listener/goroutine
	tm.mu.Lock()
	if old, exists := tm.tunnels[connectionID]; exists {
		delete(tm.tunnels, connectionID)
		tm.mu.Unlock()
		_ = old.Close()
		tm.mu.Lock()
	}
	tm.mu.Unlock()

	// 建立 SSH 连接
	config := &ssh.ClientConfig{
		User:            sshUsername,
		Auth:            []ssh.AuthMethod{},
		HostKeyCallback: tofuHostKeyCallback(),
		Timeout:         10 * time.Second,
	}

	if authMethod == "key" && privateKeyPath != "" {
		key, err := os.ReadFile(privateKeyPath)
		if err != nil {
			return nil, fmt.Errorf("failed to read private key: %w", err)
		}

		var signer ssh.Signer
		if passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(key, []byte(passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(key)
		}
		if err != nil {
			return nil, fmt.Errorf("failed to parse private key: %w", err)
		}
		config.Auth = append(config.Auth, ssh.PublicKeys(signer))
	} else {
		config.Auth = append(config.Auth, ssh.Password(sshPassword))
	}

	sshAddr := fmt.Sprintf("%s:%d", sshHost, sshPort)
	sshClient, err := ssh.Dial("tcp", sshAddr, config)
	if err != nil {
		return nil, fmt.Errorf("failed to connect to SSH server: %w", err)
	}

	// 隧道通了只说明 SSH 握手成功，目标端口它不一定转发得到（没监听、sshd 禁止转发、
	// 中间有防火墙）。先替这条隧道试连一次：连不上就在这里带着 sshd 给的原因报错，
	// 不然要等到第一条查询才失败，而且只剩本地转发的「connection reset by peer」（见 handleConn）
	remoteAddr := net.JoinHostPort(remoteHost, strconv.Itoa(remotePort))
	if err := probeRemote(sshClient, remoteAddr); err != nil {
		_ = sshClient.Close()
		return nil, fmt.Errorf("ssh tunnel is up, but the ssh server %w", err)
	}

	// 创建本地监听器（随机端口）
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		sshClient.Close()
		return nil, fmt.Errorf("failed to create local listener: %w", err)
	}

	localPort := listener.Addr().(*net.TCPAddr).Port

	tunnel := &SSHTunnel{
		localListener: listener,
		sshClient:     sshClient,
		remoteHost:    remoteHost,
		remotePort:    remotePort,
		localPort:     localPort,
		connectionID:  connectionID,
	}

	// 启动转发 goroutine
	go tunnel.forward()

	tm.mu.Lock()
	tm.tunnels[connectionID] = tunnel
	tm.mu.Unlock()

	return tunnel, nil
}

// StopTunnel 停止并移除 SSH 隧道
func (tm *TunnelManager) StopTunnel(connectionID string) error {
	tm.mu.Lock()
	tunnel, ok := tm.tunnels[connectionID]
	if ok {
		delete(tm.tunnels, connectionID)
	}
	tm.mu.Unlock()

	if !ok {
		return fmt.Errorf("tunnel not found for connection %s", connectionID)
	}

	return tunnel.Close()
}

// GetTunnel 获取指定连接的隧道
func (tm *TunnelManager) GetTunnel(connectionID string) *SSHTunnel {
	tm.mu.RLock()
	defer tm.mu.RUnlock()
	return tm.tunnels[connectionID]
}

// CloseAll 关闭所有隧道（用于 Shutdown）
func (tm *TunnelManager) CloseAll() {
	tm.mu.Lock()
	tunnels := tm.tunnels
	tm.tunnels = make(map[string]*SSHTunnel)
	tm.mu.Unlock()
	for _, t := range tunnels {
		_ = t.Close()
	}
}

// LocalPort 获取本地监听端口
func (t *SSHTunnel) LocalPort() int {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.localPort
}

// Close 关闭隧道
func (t *SSHTunnel) Close() error {
	t.closing.Store(true)
	if t.localListener != nil {
		t.localListener.Close()
	}
	if t.sshClient != nil {
		t.sshClient.Close()
	}
	return nil
}

// forward 处理端口转发
func (t *SSHTunnel) forward() {
	for {
		localConn, err := t.localListener.Accept()
		if err != nil {
			// 监听器已关闭
			return
		}

		go t.handleConn(localConn)
	}
}

// handleConn 把一条本地连接接到目标端口
func (t *SSHTunnel) handleConn(local net.Conn) {
	defer local.Close()

	remoteAddr := net.JoinHostPort(t.remoteHost, strconv.Itoa(t.remotePort))
	remoteConn, err := dialRemote(t.sshClient, remoteAddr)
	if err != nil {
		if !t.closing.Load() {
			slog.Warn("ssh tunnel cannot reach target",
				"connection_id", t.connectionID, "target", remoteAddr, "error", err)
		}
		endUnreachedConn(local, fmt.Errorf("the ssh server %w", describeRemoteDialError(remoteAddr, err)))
		return
	}
	defer remoteConn.Close()

	// 双向复制
	var sent atomic.Int64 // 客户端发往目标的字节数
	var tearingDown atomic.Bool
	done := make(chan struct{}, 2)
	go func() {
		io.Copy(remoteConn, tunnelByteCounter{r: local, n: &sent})
		done <- struct{}{}
	}()
	go func() {
		received, _ := io.Copy(local, remoteConn)
		// 通道建好了、客户端也把请求发过去了，目标却一个字都没回就断开：问题在目标那一侧
		// （进程异常退出、收到数据就被防火墙重置），不记下来的话客户端只剩一句 EOF
		if received == 0 && sent.Load() > 0 && !tearingDown.Load() && !t.closing.Load() {
			slog.Warn("ssh tunnel target closed the connection without replying",
				"connection_id", t.connectionID, "target", remoteAddr, "sent_bytes", sent.Load())
		}
		done <- struct{}{}
	}()
	<-done
	// 先于下面的 remoteConn.Close()：另一方向的复制是被这次关闭打断的，不算「目标没回应」
	tearingDown.Store(true)
}

// tunnelByteCounter 转发时累计读到的字节数（另一条协程会同时读它，所以要原子计数）
type tunnelByteCounter struct {
	r io.Reader
	n *atomic.Int64
}

func (c tunnelByteCounter) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n.Add(int64(n))
	return n, err
}

// dialRemote 让 SSH 服务器连上目标地址，得到一条经隧道转发的连接
func dialRemote(client *ssh.Client, addr string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), tunnelDialTimeout)
	defer cancel()
	return client.DialContext(ctx, "tcp", addr)
}

// probeRemote 让 SSH 服务器试连一次目标地址，随即断开：只确认它转发得到
func probeRemote(client *ssh.Client, addr string) error {
	conn, err := dialRemote(client, addr)
	if err != nil {
		return describeRemoteDialError(addr, err)
	}
	_ = conn.Close()
	return nil
}

// describeRemoteDialError 把「SSH 服务器打不开到目标的通道」写成一句话，带上 sshd 给的原因。
// 库里把每种拒绝都写成 administratively prohibited，目标只是没监听时这句会误导人
func describeRemoteDialError(addr string, err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("did not answer the connection request to %s in time", addr)
	}
	var rejected *ssh.OpenChannelError
	if errors.As(err, &rejected) {
		switch rejected.Reason {
		case ssh.ConnectionFailed:
			return fmt.Errorf("cannot connect to %s (%s)", addr, rejected.Message)
		case ssh.Prohibited:
			return fmt.Errorf("is not allowed to forward to %s (%s)", addr, rejected.Message)
		}
	}
	return fmt.Errorf("cannot open a channel to %s: %w", addr, err)
}

// httpMethods HTTP 请求行开头的几种方法
var httpMethods = []string{"GET ", "POST ", "PUT ", "PATCH ", "DELETE ", "HEAD ", "OPTIONS ", "CONNECT ", "TRACE "}

// endUnreachedConn 目标连不上时收尾本地连接。不能直接关：客户端的请求已经到了本地连接的
// 接收缓冲区，带着未读数据关闭会发 RST，客户端只看到「connection reset by peer」，原因却没了。
// HTTP 请求（TDengine、ClickHouse、Elasticsearch 这类走 HTTP 的驱动）回一条 502 把原因原样
// 带给客户端；其余协议没有状态码可回，把客户端已发出的数据排空再关，让它读到正常的 EOF
func endUnreachedConn(local net.Conn, cause error) {
	_ = local.SetReadDeadline(time.Now().Add(tunnelDrainWindow))

	// 先看客户端发的第一行是不是 HTTP 请求行（只认头一行，读到的数据不再转发）
	head := make([]byte, 0, 4096)
	buf := make([]byte, 1024)
	for !bytes.Contains(head, []byte("\n")) && len(head) < cap(head) {
		n, err := local.Read(buf)
		head = append(head, buf[:n]...)
		if err != nil {
			break
		}
	}
	if line, _, ok := bytes.Cut(head, []byte("\n")); ok && isHTTPRequestLine(string(line)) {
		body := "iDBLink SSH tunnel: " + cause.Error() + "\n"
		_, _ = fmt.Fprintf(local,
			"HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
			len(body), body)
	}
	// 等客户端把剩下的数据发完（读到它关闭，或超过上面设的读超时）再关
	_, _ = io.Copy(io.Discard, local)
}

// isHTTPRequestLine 请求行以「方法 空格」开头、以 HTTP 版本结尾
func isHTTPRequestLine(line string) bool {
	line = strings.TrimSuffix(line, "\r")
	if !strings.HasSuffix(line, " HTTP/1.1") && !strings.HasSuffix(line, " HTTP/1.0") {
		return false
	}
	for _, method := range httpMethods {
		if strings.HasPrefix(line, method) {
			return true
		}
	}
	return false
}
