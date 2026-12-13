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

// MeiliClient 是纯 Go Meilisearch HTTP REST 客户端（零 CGO，支持 Bearer API Key、SSH 隧道与 TLS）。
// 约定连接字段：Password = Master/API Key（开发模式可留空）。
type MeiliClient struct {
	BaseURL string
	APIKey  string
	HTTP    *http.Client
}

func openMeilisearch(args ConnectArgs) (*MeiliClient, error) {
	rawHost := strings.TrimSpace(args.Host)
	if rawHost == "" {
		rawHost = "127.0.0.1"
	}
	port := args.Port
	if port <= 0 {
		port = DefaultPort("meilisearch")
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

	return &MeiliClient{
		BaseURL: baseURL,
		APIKey:  strings.TrimSpace(args.Password),
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   60 * time.Second,
		},
	}, nil
}

// Close 释放底层 HTTP 连接池。
func (c *MeiliClient) Close() error {
	if c.HTTP != nil {
		c.HTTP.CloseIdleConnections()
	}
	return nil
}

// Do 向 Meilisearch 发送一次 HTTP 请求，自动注入 Bearer API Key 与 JSON Header。
func (c *MeiliClient) Do(ctx context.Context, method, endpoint string, body []byte) (int, []byte, error) {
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
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

// Ping 探测 Meilisearch 健康状态与 API Key 权限（/health 公开，/version 校验鉴权）。
func (c *MeiliClient) Ping(ctx context.Context) error {
	status, body, err := c.Do(ctx, http.MethodGet, "/health", nil)
	if err != nil {
		return err
	}
	if status >= 400 {
		return fmt.Errorf("meilisearch HTTP %d: %s", status, strings.TrimSpace(string(body)))
	}
	var health struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &health); err != nil || health.Status == "" {
		return fmt.Errorf("unexpected response from Meilisearch /health")
	}
	// /version 在启用 master key 时会校验 Bearer Token
	st, b, err := c.Do(ctx, http.MethodGet, "/version", nil)
	if err != nil {
		return err
	}
	if st >= 400 {
		return fmt.Errorf("meilisearch auth/version failed (HTTP %d): %s", st, strings.TrimSpace(string(b)))
	}
	return nil
}

// WaitTask 轮询等待异步任务完成（用于建删索引、写删文档与更新设置，确保界面刷新立即可见）。
func (c *MeiliClient) WaitTask(ctx context.Context, taskUID int64) error {
	if taskUID < 0 {
		return nil
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		status, body, err := c.Do(ctx, http.MethodGet, fmt.Sprintf("/tasks/%d", taskUID), nil)
		if err != nil {
			return err
		}
		if status >= 400 {
			return fmt.Errorf("meilisearch task %d HTTP %d: %s", taskUID, status, strings.TrimSpace(string(body)))
		}
		var task struct {
			Status string `json:"status"`
			Error  *struct {
				Message string `json:"message"`
				Code    string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(body, &task); err != nil {
			return nil
		}
		switch task.Status {
		case "succeeded":
			return nil
		case "failed":
			if task.Error != nil && task.Error.Message != "" {
				return fmt.Errorf("meilisearch task failed: %s", task.Error.Message)
			}
			return fmt.Errorf("meilisearch task %d failed", taskUID)
		case "canceled":
			return fmt.Errorf("meilisearch task %d canceled", taskUID)
		}
		if time.Now().After(deadline) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(80 * time.Millisecond):
		}
	}
}

// GetMeilisearch 获取已连接的 Meilisearch 客户端。
func (m *Manager) GetMeilisearch(connectionID string) (*MeiliClient, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if info.meili == nil {
		return nil, fmt.Errorf("connection %s (%s) is not a Meilisearch connection", connectionID, info.dbType)
	}
	return info.meili, nil
}
