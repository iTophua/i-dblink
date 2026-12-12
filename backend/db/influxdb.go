package db

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// InfluxClient 纯 Go InfluxDB v2 HTTP 客户端（零 CGO，支持 Token 鉴权、SSH 隧道与 SSL/TLS）。
// 约定连接字段映射：Username = Org（可选，留空自动探测）、Password = API Token、Database = 默认 Bucket。
type InfluxClient struct {
	BaseURL string
	Token   string
	Bucket  string
	HTTP    *http.Client

	orgMu sync.RWMutex
	org   string
}

func openInfluxDB(args ConnectArgs) (*InfluxClient, error) {
	rawHost := strings.TrimSpace(args.Host)
	if rawHost == "" {
		rawHost = "127.0.0.1"
	}
	port := args.Port
	if port <= 0 {
		port = 8086
	}

	var baseURL string
	if strings.HasPrefix(rawHost, "http://") || strings.HasPrefix(rawHost, "https://") {
		u, err := url.Parse(rawHost)
		if err != nil {
			return nil, fmt.Errorf("invalid InfluxDB URL: %w", err)
		}
		if u.Port() == "" && args.Port > 0 && args.Port != 80 && args.Port != 443 {
			u.Host = fmt.Sprintf("%s:%d", u.Hostname(), port)
		}
		baseURL = strings.TrimRight(u.String(), "/")
	} else {
		scheme := "http"
		if args.SSL.Enabled {
			scheme = "https"
		}
		baseURL = fmt.Sprintf("%s://%s:%d", scheme, rawHost, port)
	}

	transport := &http.Transport{
		MaxIdleConns:        10,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	}
	if tlsCfg, err := buildTLSConfig(args.SSL); err != nil {
		return nil, err
	} else if tlsCfg != nil {
		transport.TLSClientConfig = tlsCfg
	}

	return &InfluxClient{
		BaseURL: baseURL,
		Token:   strings.TrimSpace(args.Password),
		Bucket:  strings.TrimSpace(args.Database),
		org:     strings.TrimSpace(args.Username),
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   30 * time.Second,
		},
	}, nil
}

// Do 向 InfluxDB v2 发起带 Token 鉴权的 HTTP 请求。
func (c *InfluxClient) Do(ctx context.Context, method, path, contentType, accept string, body io.Reader) (int, []byte, error) {
	cleanPath := "/" + strings.TrimLeft(strings.TrimSpace(path), "/")
	req, err := http.NewRequestWithContext(ctx, strings.ToUpper(method), c.BaseURL+cleanPath, body)
	if err != nil {
		return 0, nil, err
	}
	if c.Token != "" {
		if strings.HasPrefix(c.Token, "Token ") || strings.HasPrefix(c.Token, "Bearer ") {
			req.Header.Set("Authorization", c.Token)
		} else {
			req.Header.Set("Authorization", "Token "+c.Token)
		}
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

// ResolveOrg 返回连接的 Org 名称；未显式填写时自动调用 /api/v2/orgs 探测首个组织。
func (c *InfluxClient) ResolveOrg(ctx context.Context) (string, error) {
	c.orgMu.RLock()
	org := c.org
	c.orgMu.RUnlock()
	if org != "" {
		return org, nil
	}

	status, data, err := c.Do(ctx, http.MethodGet, "/api/v2/orgs?limit=1", "", "application/json", nil)
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("failed to detect InfluxDB org (HTTP %d): %s", status, strings.TrimSpace(string(data)))
	}
	var parsed struct {
		Orgs []struct {
			Name string `json:"name"`
		} `json:"orgs"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil || len(parsed.Orgs) == 0 {
		return "", fmt.Errorf("no InfluxDB organization found; specify Org in the Username field")
	}
	org = parsed.Orgs[0].Name
	c.orgMu.Lock()
	c.org = org
	c.orgMu.Unlock()
	return org, nil
}

// Ping 验证 InfluxDB 健康状态与 API Token 鉴权。
func (c *InfluxClient) Ping(ctx context.Context) error {
	status, data, err := c.Do(ctx, http.MethodGet, "/health", "", "application/json", nil)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("InfluxDB /health HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}
	// 同时验证 Token 是否有权访问 API
	bStatus, bData, bErr := c.Do(ctx, http.MethodGet, "/api/v2/buckets?limit=1", "", "application/json", nil)
	if bErr != nil {
		return bErr
	}
	if bStatus == http.StatusUnauthorized || bStatus == http.StatusForbidden {
		return fmt.Errorf("InfluxDB authentication failed (HTTP %d): check your API Token", bStatus)
	}
	if bStatus < 200 || bStatus >= 300 {
		return fmt.Errorf("InfluxDB buckets check HTTP %d: %s", bStatus, strings.TrimSpace(string(bData)))
	}
	return nil
}

// Close 释放空闲 HTTP 连接。
func (c *InfluxClient) Close() error {
	if c.HTTP != nil {
		c.HTTP.CloseIdleConnections()
	}
	return nil
}

// GetInflux 返回指定 InfluxDB 连接的客户端。
func (m *Manager) GetInflux(connectionID string) (*InfluxClient, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if !IsInfluxDB(info.dbType) || info.influx == nil {
		return nil, fmt.Errorf("connection %s (%s) is not an InfluxDB connection", connectionID, info.dbType)
	}
	return info.influx, nil
}
