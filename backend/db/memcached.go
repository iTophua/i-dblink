package db

import (
	"bufio"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// MemcachedClient 是基于 Memcached 文本协议的纯 Go 客户端（零 CGO / 零外部依赖）。
// 使用单条受互斥锁保护的持久连接并在断线/EOF 时自动重连，兼容 SSH 隧道与 TLS。
type MemcachedClient struct {
	addr   string
	tlsCfg *tls.Config

	mu     sync.Mutex
	conn   net.Conn
	reader *bufio.Reader
}

// MemcachedKeyMeta 表示扫描出的单个缓存键摘要。
type MemcachedKeyMeta struct {
	Key    string `json:"key"`
	Size   int64  `json:"size"`
	Exp    int64  `json:"exp"`     // Unix 过期时间戳；-1 或 0 表示永不过期
	SlabID int    `json:"slab_id"` // 所属 Slab 编号
	CAS    uint64 `json:"cas,omitempty"`
}

// MemcachedItem 表示单个缓存项的完整值与元数据。
type MemcachedItem struct {
	Key   string `json:"key"`
	Value string `json:"value"`
	Flags uint32 `json:"flags"`
	Bytes int    `json:"bytes"`
	CAS   uint64 `json:"cas,omitempty"`
	Found bool   `json:"found"`
}

func openMemcached(args ConnectArgs) (*MemcachedClient, error) {
	host := strings.TrimSpace(args.Host)
	if host == "" {
		host = "127.0.0.1"
	}
	port := args.Port
	if port <= 0 {
		port = DefaultPort("memcached")
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))

	var tlsCfg *tls.Config
	if args.SSL.Enabled {
		cfg, err := buildTLSConfig(args.SSL)
		if err != nil {
			return nil, err
		}
		tlsCfg = cfg
	}

	return &MemcachedClient{
		addr:   addr,
		tlsCfg: tlsCfg,
	}, nil
}

// GetMemcached 获取已连接的 Memcached 客户端。
func (m *Manager) GetMemcached(connectionID string) (*MemcachedClient, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if info.memcached == nil {
		return nil, fmt.Errorf("connection %s (%s) is not a Memcached connection", connectionID, info.dbType)
	}
	return info.memcached, nil
}

// Close 关闭底层 TCP 连接。
func (c *MemcachedClient) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != nil {
		err := c.conn.Close()
		c.conn = nil
		c.reader = nil
		return err
	}
	return nil
}

func (c *MemcachedClient) dropLocked() {
	if c.conn != nil {
		_ = c.conn.Close()
		c.conn = nil
		c.reader = nil
	}
}

func (c *MemcachedClient) ensureConnLocked(ctx context.Context) error {
	if c.conn != nil {
		return nil
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	var conn net.Conn
	var err error
	if c.tlsCfg != nil {
		tlsDialer := &tls.Dialer{NetDialer: dialer, Config: c.tlsCfg}
		conn, err = tlsDialer.DialContext(ctx, "tcp", c.addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", c.addr)
	}
	if err != nil {
		return err
	}
	c.conn = conn
	c.reader = bufio.NewReaderSize(conn, 32*1024)
	return nil
}

func (c *MemcachedClient) setDeadlineLocked(ctx context.Context) {
	if c.conn == nil {
		return
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(15 * time.Second)
	}
	_ = c.conn.SetDeadline(deadline)
}

func validateMemcachedKey(key string) error {
	if key == "" {
		return fmt.Errorf("memcached key cannot be empty")
	}
	if len(key) > 250 {
		return fmt.Errorf("memcached key exceeds 250 bytes")
	}
	for i := 0; i < len(key); i++ {
		b := key[i]
		if b <= 0x20 || b == 0x7f {
			return fmt.Errorf("memcached key cannot contain whitespace or control characters")
		}
	}
	return nil
}

// withConn 在互斥锁下执行一次协议交互；若遇到空闲断线（EOF/broken pipe），自动重连重试一次。
func (c *MemcachedClient) withConn(ctx context.Context, fn func(net.Conn, *bufio.Reader) error) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	for attempt := 0; attempt < 2; attempt++ {
		if err := c.ensureConnLocked(ctx); err != nil {
			return err
		}
		c.setDeadlineLocked(ctx)
		err := fn(c.conn, c.reader)
		if err == nil {
			return nil
		}
		// 协议级业务错误不丢连接；网络/EOF 错误重建连接后重试一次
		if attempt == 0 && (err == io.EOF || isConnBroken(err)) {
			c.dropLocked()
			continue
		}
		if isConnBroken(err) || err == io.EOF {
			c.dropLocked()
		}
		return err
	}
	return nil
}

func isConnBroken(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "eof") ||
		strings.Contains(msg, "broken pipe") ||
		strings.Contains(msg, "connection reset") ||
		strings.Contains(msg, "use of closed network connection")
}

func readLineCRLF(r *bufio.Reader) (string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return "", err
	}
	return strings.TrimRight(line, "\r\n"), nil
}

// Version 获取 Memcached 版本号。
func (c *MemcachedClient) Version(ctx context.Context) (string, error) {
	var ver string
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := io.WriteString(conn, "version\r\n"); err != nil {
			return err
		}
		line, err := readLineCRLF(r)
		if err != nil {
			return err
		}
		if !strings.HasPrefix(line, "VERSION ") {
			return fmt.Errorf("unexpected version reply: %s", line)
		}
		ver = strings.TrimSpace(strings.TrimPrefix(line, "VERSION "))
		return nil
	})
	return ver, err
}

// Ping 测试连通性。
func (c *MemcachedClient) Ping(ctx context.Context) error {
	_, err := c.Version(ctx)
	return err
}

// Stats 执行 stats [subcmd] 并返回键值对。
func (c *MemcachedClient) Stats(ctx context.Context, subcmd string) (map[string]string, error) {
	sub := strings.TrimSpace(subcmd)
	if strings.ContainsAny(sub, "\r\n") {
		return nil, fmt.Errorf("invalid stats subcommand")
	}
	cmd := "stats\r\n"
	if sub != "" {
		cmd = "stats " + sub + "\r\n"
	}
	out := make(map[string]string)
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := io.WriteString(conn, cmd); err != nil {
			return err
		}
		for {
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			if line == "END" {
				return nil
			}
			if strings.HasPrefix(line, "ERROR") || strings.HasPrefix(line, "CLIENT_ERROR") || strings.HasPrefix(line, "SERVER_ERROR") {
				return fmt.Errorf("%s", line)
			}
			if strings.HasPrefix(line, "STAT ") {
				rest := strings.TrimPrefix(line, "STAT ")
				if idx := strings.IndexByte(rest, ' '); idx > 0 {
					out[rest[:idx]] = strings.TrimSpace(rest[idx+1:])
				}
			}
		}
	})
	return out, err
}

// Get 读取单个缓存键（使用 gets 同时获取 CAS 令牌）。
func (c *MemcachedClient) Get(ctx context.Context, key string) (*MemcachedItem, error) {
	if err := validateMemcachedKey(key); err != nil {
		return nil, err
	}
	item := &MemcachedItem{Key: key, Found: false}
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := fmt.Fprintf(conn, "gets %s\r\n", key); err != nil {
			return err
		}
		for {
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			if line == "END" {
				return nil
			}
			if strings.HasPrefix(line, "ERROR") || strings.HasPrefix(line, "CLIENT_ERROR") || strings.HasPrefix(line, "SERVER_ERROR") {
				return fmt.Errorf("%s", line)
			}
			if strings.HasPrefix(line, "VALUE ") {
				parts := strings.Fields(line)
				if len(parts) < 4 {
					return fmt.Errorf("malformed VALUE header: %s", line)
				}
				flags, _ := strconv.ParseUint(parts[2], 10, 32)
				size, err := strconv.Atoi(parts[3])
				if err != nil || size < 0 {
					return fmt.Errorf("invalid VALUE byte length: %s", line)
				}
				var cas uint64
				if len(parts) >= 5 {
					cas, _ = strconv.ParseUint(parts[4], 10, 64)
				}
				buf := make([]byte, size+2)
				if _, err := io.ReadFull(r, buf); err != nil {
					return err
				}
				item.Found = true
				item.Key = parts[1]
				item.Flags = uint32(flags)
				item.Bytes = size
				item.CAS = cas
				item.Value = string(buf[:size])
			}
		}
	})
	return item, err
}

// Set 写入缓存键。ttlSec 为相对秒数（0 表示永不过期）。
func (c *MemcachedClient) Set(ctx context.Context, key string, value []byte, flags uint32, ttlSec int64) error {
	if err := validateMemcachedKey(key); err != nil {
		return err
	}
	if ttlSec < 0 {
		ttlSec = 0
	}
	return c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		header := fmt.Sprintf("set %s %d %d %d\r\n", key, flags, ttlSec, len(value))
		if _, err := io.WriteString(conn, header); err != nil {
			return err
		}
		if _, err := conn.Write(value); err != nil {
			return err
		}
		if _, err := io.WriteString(conn, "\r\n"); err != nil {
			return err
		}
		line, err := readLineCRLF(r)
		if err != nil {
			return err
		}
		if line != "STORED" {
			return fmt.Errorf("memcached set failed: %s", line)
		}
		return nil
	})
}

// Delete 删除缓存键；返回是否确实存在并已删除。
func (c *MemcachedClient) Delete(ctx context.Context, key string) (bool, error) {
	if err := validateMemcachedKey(key); err != nil {
		return false, err
	}
	var deleted bool
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := fmt.Fprintf(conn, "delete %s\r\n", key); err != nil {
			return err
		}
		line, err := readLineCRLF(r)
		if err != nil {
			return err
		}
		switch line {
		case "DELETED":
			deleted = true
			return nil
		case "NOT_FOUND":
			deleted = false
			return nil
		default:
			return fmt.Errorf("memcached delete failed: %s", line)
		}
	})
	return deleted, err
}

// FlushAll 清空全部缓存。
func (c *MemcachedClient) FlushAll(ctx context.Context) error {
	return c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := io.WriteString(conn, "flush_all\r\n"); err != nil {
			return err
		}
		line, err := readLineCRLF(r)
		if err != nil {
			return err
		}
		if line != "OK" {
			return fmt.Errorf("memcached flush_all failed: %s", line)
		}
		return nil
	})
}

// ListKeys 列出缓存键：优先使用 Memcached 1.5+ 原生 `lru_crawler metadump all`，
// 不支持时回退至 `stats items` + `stats cachedump <slab> <limit>`。
func (c *MemcachedClient) ListKeys(ctx context.Context, pattern string, limit int) ([]MemcachedKeyMeta, error) {
	if limit <= 0 || limit > 2000 {
		limit = 200
	}
	needle := strings.ToLower(strings.TrimSpace(pattern))
	if needle == "*" {
		needle = ""
	}

	keys, ok, err := c.listKeysMetadump(ctx, needle, limit)
	if err == nil && ok {
		sort.Slice(keys, func(i, j int) bool { return keys[i].Key < keys[j].Key })
		return keys, nil
	}

	// 回退到 stats items + stats cachedump
	fallbackKeys, fbErr := c.listKeysCachedump(ctx, needle, limit)
	if fbErr != nil {
		if err != nil {
			return nil, err
		}
		return nil, fbErr
	}
	sort.Slice(fallbackKeys, func(i, j int) bool { return fallbackKeys[i].Key < fallbackKeys[j].Key })
	return fallbackKeys, nil
}

func (c *MemcachedClient) listKeysMetadump(ctx context.Context, needle string, limit int) ([]MemcachedKeyMeta, bool, error) {
	var result []MemcachedKeyMeta
	supported := true
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := io.WriteString(conn, "lru_crawler metadump all\r\n"); err != nil {
			return err
		}
		for {
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			if line == "END" {
				return nil
			}
			if strings.HasPrefix(line, "ERROR") || strings.HasPrefix(line, "CLIENT_ERROR") || strings.HasPrefix(line, "BUSY") {
				supported = false
				return nil
			}
			if !strings.HasPrefix(line, "key=") {
				continue
			}
			if len(result) >= limit {
				// 读完剩余行保持连接同步，避免残留数据污染下次命令
				continue
			}
			meta := parseMetadumpLine(line)
			if meta.Key == "" {
				continue
			}
			if needle != "" && !strings.Contains(strings.ToLower(meta.Key), needle) {
				continue
			}
			result = append(result, meta)
		}
	})
	return result, supported, err
}

// parseMetadumpLine 解析 `key=foo%20bar exp=1700000000 la=1699999900 cas=12 fetch=yes cls=1 size=72`。
func parseMetadumpLine(line string) MemcachedKeyMeta {
	var meta MemcachedKeyMeta
	for _, field := range strings.Fields(line) {
		k, v, ok := strings.Cut(field, "=")
		if !ok {
			continue
		}
		switch k {
		case "key":
			if decoded, err := url.PathUnescape(v); err == nil {
				meta.Key = decoded
			} else {
				meta.Key = v
			}
		case "exp":
			meta.Exp, _ = strconv.ParseInt(v, 10, 64)
		case "size":
			meta.Size, _ = strconv.ParseInt(v, 10, 64)
		case "cls":
			meta.SlabID, _ = strconv.Atoi(v)
		case "cas":
			meta.CAS, _ = strconv.ParseUint(v, 10, 64)
		}
	}
	return meta
}

func (c *MemcachedClient) listKeysCachedump(ctx context.Context, needle string, limit int) ([]MemcachedKeyMeta, error) {
	itemsStats, err := c.Stats(ctx, "items")
	if err != nil {
		return nil, err
	}
	slabSet := make(map[int]struct{})
	for k := range itemsStats {
		// 格式：items:<slab_id>:number
		parts := strings.Split(k, ":")
		if len(parts) >= 3 && parts[0] == "items" {
			if id, err := strconv.Atoi(parts[1]); err == nil && id > 0 {
				slabSet[id] = struct{}{}
			}
		}
	}
	var slabs []int
	for id := range slabSet {
		slabs = append(slabs, id)
	}
	sort.Ints(slabs)

	var result []MemcachedKeyMeta
	seen := make(map[string]struct{})
	for _, slabID := range slabs {
		if len(result) >= limit {
			break
		}
		err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
			if _, err := fmt.Fprintf(conn, "stats cachedump %d %d\r\n", slabID, limit); err != nil {
				return err
			}
			for {
				line, err := readLineCRLF(r)
				if err != nil {
					return err
				}
				if line == "END" {
					return nil
				}
				if strings.HasPrefix(line, "ERROR") || strings.HasPrefix(line, "CLIENT_ERROR") {
					return nil
				}
				// 格式：ITEM <key> [<bytes> b; <exp> s]
				if !strings.HasPrefix(line, "ITEM ") {
					continue
				}
				rest := strings.TrimPrefix(line, "ITEM ")
				sp := strings.IndexByte(rest, ' ')
				if sp <= 0 {
					continue
				}
				key := rest[:sp]
				if _, dup := seen[key]; dup {
					continue
				}
				if needle != "" && !strings.Contains(strings.ToLower(key), needle) {
					continue
				}
				seen[key] = struct{}{}
				var size, exp int64
				if lbr := strings.IndexByte(rest, '['); lbr >= 0 {
					inner := strings.Trim(rest[lbr:], "[]")
					parts := strings.Split(inner, ";")
					if len(parts) >= 1 {
						f := strings.Fields(parts[0])
						if len(f) >= 1 {
							size, _ = strconv.ParseInt(f[0], 10, 64)
						}
					}
					if len(parts) >= 2 {
						f := strings.Fields(parts[1])
						if len(f) >= 1 {
							exp, _ = strconv.ParseInt(f[0], 10, 64)
						}
					}
				}
				if len(result) < limit {
					result = append(result, MemcachedKeyMeta{
						Key:    key,
						Size:   size,
						Exp:    exp,
						SlabID: slabID,
					})
				}
			}
		})
		if err != nil {
			return nil, err
		}
	}
	return result, nil
}

// ExecuteCommand 执行 Memcached 文本协议命令。
// 支持单行命令（get/gets/stats/version/delete/incr/decr/touch/flush_all 等）
// 以及写命令的便捷单行形式：`set <key> <flags> <ttl> <value>`（自动计算字节长度）。
func (c *MemcachedClient) ExecuteCommand(ctx context.Context, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("empty command")
	}
	lines := strings.Split(strings.ReplaceAll(trimmed, "\r\n", "\n"), "\n")
	firstLine := strings.TrimSpace(lines[0])
	fields := strings.Fields(firstLine)
	if len(fields) == 0 {
		return "", fmt.Errorf("empty command")
	}
	verb := strings.ToLower(fields[0])

	// 存储类命令（set/add/replace/append/prepend）：支持标准两行格式或便捷单行格式
	switch verb {
	case "set", "add", "replace", "append", "prepend":
		var header, payload string
		if len(lines) >= 2 {
			header = firstLine
			payload = strings.Join(lines[1:], "\n")
		} else if len(fields) >= 5 {
			// 便捷单行：set mykey 0 60 hello world
			key := fields[1]
			flags := fields[2]
			ttl := fields[3]
			// 从第 4 个字段之后取原样值
			idx := nthFieldEnd(firstLine, 4)
			payload = strings.TrimSpace(firstLine[idx:])
			header = fmt.Sprintf("%s %s %s %s %d", verb, key, flags, ttl, len(payload))
		} else {
			return "", fmt.Errorf("usage: %s <key> <flags> <ttl> <value>", verb)
		}
		var reply string
		err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
			if _, err := fmt.Fprintf(conn, "%s\r\n%s\r\n", header, payload); err != nil {
				return err
			}
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			reply = line
			return nil
		})
		return reply, err
	}

	// 多行响应直至 END 的命令
	multiLine := verb == "get" || verb == "gets" || verb == "stats" || (verb == "lru_crawler" && len(fields) >= 2 && strings.ToLower(fields[1]) == "metadump")
	var out strings.Builder
	err := c.withConn(ctx, func(conn net.Conn, r *bufio.Reader) error {
		if _, err := io.WriteString(conn, firstLine+"\r\n"); err != nil {
			return err
		}
		if !multiLine {
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			out.WriteString(line)
			return nil
		}
		for {
			line, err := readLineCRLF(r)
			if err != nil {
				return err
			}
			if line == "END" {
				out.WriteString("END")
				return nil
			}
			if strings.HasPrefix(line, "ERROR") || strings.HasPrefix(line, "CLIENT_ERROR") || strings.HasPrefix(line, "SERVER_ERROR") {
				out.WriteString(line)
				return nil
			}
			out.WriteString(line)
			out.WriteByte('\n')
			if strings.HasPrefix(line, "VALUE ") {
				parts := strings.Fields(line)
				if len(parts) >= 4 {
					if size, err := strconv.Atoi(parts[3]); err == nil && size >= 0 {
						buf := make([]byte, size+2)
						if _, err := io.ReadFull(r, buf); err != nil {
							return err
						}
						out.Write(buf[:size])
						out.WriteByte('\n')
					}
				}
			}
		}
	})
	return out.String(), err
}

// nthFieldEnd 返回第 n 个（1-based）空白分隔词之后的索引。
func nthFieldEnd(s string, n int) int {
	i := 0
	count := 0
	for i < len(s) {
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i >= len(s) {
			break
		}
		for i < len(s) && s[i] != ' ' && s[i] != '\t' {
			i++
		}
		count++
		if count == n {
			return i
		}
	}
	return len(s)
}
