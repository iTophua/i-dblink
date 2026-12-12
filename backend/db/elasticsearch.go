package db

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ESClient 轻量纯 Go Elasticsearch / OpenSearch HTTP 客户端（零 CGO、原生支持 SSL 与 SSH 隧道）。
type ESClient struct {
	BaseURL  string
	Username string
	Password string
	HTTP     *http.Client
}

func openElasticsearch(args ConnectArgs) (*ESClient, error) {
	rawHost := strings.TrimSpace(args.Host)
	if rawHost == "" {
		rawHost = "127.0.0.1"
	}
	port := args.Port
	if port <= 0 {
		port = 9200
	}

	var baseURL string
	if strings.HasPrefix(rawHost, "http://") || strings.HasPrefix(rawHost, "https://") {
		u, err := url.Parse(rawHost)
		if err != nil {
			return nil, fmt.Errorf("invalid Elasticsearch URL: %w", err)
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

	return &ESClient{
		BaseURL:  baseURL,
		Username: strings.TrimSpace(args.Username),
		Password: args.Password,
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   30 * time.Second,
		},
	}, nil
}

// Do 向 Elasticsearch 发起带鉴权的 HTTP 请求，返回状态码与响应体。
func (c *ESClient) Do(ctx context.Context, method, path string, body io.Reader) (int, []byte, error) {
	cleanPath := "/" + strings.TrimLeft(strings.TrimSpace(path), "/")
	req, err := http.NewRequestWithContext(ctx, strings.ToUpper(method), c.BaseURL+cleanPath, body)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if strings.HasPrefix(c.Password, "ApiKey ") {
		req.Header.Set("Authorization", c.Password)
	} else if strings.EqualFold(c.Username, "ApiKey") && c.Password != "" {
		req.Header.Set("Authorization", "ApiKey "+c.Password)
	} else if c.Username != "" {
		req.SetBasicAuth(c.Username, c.Password)
	}

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()

	// 上限 16MB 防止误查超大响应耗尽内存
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

// Ping 检测 Elasticsearch 节点连通性与鉴权。
func (c *ESClient) Ping(ctx context.Context) error {
	status, data, err := c.Do(ctx, http.MethodGet, "/", nil)
	if err != nil {
		return err
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return fmt.Errorf("authentication failed (HTTP %d)", status)
	}
	if status < 200 || status >= 300 {
		msg := strings.TrimSpace(string(data))
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return fmt.Errorf("HTTP %d: %s", status, msg)
	}
	var root map[string]any
	if err := json.Unmarshal(data, &root); err != nil {
		return fmt.Errorf("unexpected non-JSON response from Elasticsearch endpoint")
	}
	return nil
}

// Close 释放空闲 HTTP 连接。
func (c *ESClient) Close() error {
	if c.HTTP != nil {
		c.HTTP.CloseIdleConnections()
	}
	return nil
}

// GetES 返回指定 Elasticsearch 连接的客户端。
func (m *Manager) GetES(connectionID string) (*ESClient, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if !IsElasticsearch(info.dbType) || info.es == nil {
		return nil, fmt.Errorf("connection %s (%s) is not an Elasticsearch connection", connectionID, info.dbType)
	}
	return info.es, nil
}
