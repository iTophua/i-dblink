package db

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// CouchDBClient 是纯 Go CouchDB HTTP REST 客户端（零 CGO，支持 Basic Auth、SSH 隧道与 TLS）。
type CouchDBClient struct {
	BaseURL  string
	Username string
	Password string
	HTTP     *http.Client
}

func openCouchDB(args ConnectArgs) (*CouchDBClient, error) {
	rawHost := strings.TrimSpace(args.Host)
	if rawHost == "" {
		rawHost = "127.0.0.1"
	}
	port := args.Port
	if port <= 0 {
		port = DefaultPort("couchdb")
	}

	var baseURL string
	if strings.HasPrefix(rawHost, "http://") || strings.HasPrefix(rawHost, "https://") {
		baseURL = strings.TrimRight(rawHost, "/")
	} else {
		scheme := "http"
		if args.SSL.Enabled {
			scheme = "https"
		}
		baseURL = fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(rawHost, strconv.Itoa(port)))
	}

	transport := &http.Transport{
		MaxIdleConns:        16,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	}
	if args.SSL.Enabled {
		tlsCfg, err := buildTLSConfig(args.SSL)
		if err != nil {
			return nil, err
		}
		transport.TLSClientConfig = tlsCfg
	}

	return &CouchDBClient{
		BaseURL:  baseURL,
		Username: args.Username,
		Password: args.Password,
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   60 * time.Second,
		},
	}, nil
}

// Close 释放底层 HTTP 连接池。
func (c *CouchDBClient) Close() error {
	if c.HTTP != nil {
		c.HTTP.CloseIdleConnections()
	}
	return nil
}

// Do 向 CouchDB 发送一次 HTTP 请求，自动注入 Basic Auth 与 JSON Header。
func (c *CouchDBClient) Do(ctx context.Context, method, endpoint string, body []byte) (int, []byte, error) {
	path := strings.TrimSpace(endpoint)
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, strings.ToUpper(method), c.BaseURL+path, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Username != "" || c.Password != "" {
		req.SetBasicAuth(c.Username, c.Password)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()

	// 单次响应上限 32MB，避免超大附件撑爆内存
	data, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

// Ping 探测 CouchDB 服务与认证状态。
func (c *CouchDBClient) Ping(ctx context.Context) error {
	status, body, err := c.Do(ctx, http.MethodGet, "/", nil)
	if err != nil {
		return err
	}
	if status >= 400 {
		return fmt.Errorf("couchdb HTTP %d: %s", status, strings.TrimSpace(string(body)))
	}
	var root struct {
		CouchDB string `json:"couchdb"`
	}
	if err := json.Unmarshal(body, &root); err != nil || root.CouchDB == "" {
		return fmt.Errorf("unexpected response from CouchDB root endpoint")
	}
	// 顺便验证凭据权限（CouchDB 3.x 访问 /_all_dbs 需要认证）
	if c.Username != "" || c.Password != "" {
		st, b, err := c.Do(ctx, http.MethodGet, "/_session", nil)
		if err != nil {
			return err
		}
		if st >= 400 {
			return fmt.Errorf("couchdb auth failed (HTTP %d): %s", st, strings.TrimSpace(string(b)))
		}
	}
	return nil
}

// GetCouchDB 获取已连接的 CouchDB 客户端。
func (m *Manager) GetCouchDB(connectionID string) (*CouchDBClient, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if info.couchdb == nil {
		return nil, fmt.Errorf("connection %s (%s) is not a CouchDB connection", connectionID, info.dbType)
	}
	return info.couchdb, nil
}
