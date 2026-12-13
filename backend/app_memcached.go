package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"idblink/backend/api"
	"idblink/backend/db"
)

// ==================== Memcached ====================

// MemcachedListKeys 列出 Memcached 缓存键（支持模糊匹配与数量上限）。
func (a *App) MemcachedListKeys(connectionID, pattern string, limit int) (*api.MemcachedListKeysResponse, error) {
	return a.MemcachedListKeysCtx(context.Background(), connectionID, pattern, limit)
}

// MemcachedListKeysCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedListKeysCtx(ctx context.Context, connectionID, pattern string, limit int) (*api.MemcachedListKeysResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MemcachedListKeys, api.MemcachedListKeysRequest{
		ConnectionID: connectionID,
		Pattern:      pattern,
		Limit:        limit,
	})
	if err != nil {
		return nil, err
	}
	var resp api.MemcachedListKeysResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Keys == nil {
		resp.Keys = []db.MemcachedKeyMeta{}
	}
	return &resp, nil
}

// MemcachedGetKey 获取单个 Memcached 缓存键的值。
func (a *App) MemcachedGetKey(connectionID, key string) (*db.MemcachedItem, error) {
	return a.MemcachedGetKeyCtx(context.Background(), connectionID, key)
}

// MemcachedGetKeyCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedGetKeyCtx(ctx context.Context, connectionID, key string) (*db.MemcachedItem, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MemcachedGetKey, api.MemcachedKeyRequest{
		ConnectionID: connectionID,
		Key:          key,
	})
	if err != nil {
		return nil, err
	}
	var resp db.MemcachedItem
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// MemcachedSetKey 写入 Memcached 缓存键。
func (a *App) MemcachedSetKey(req api.MemcachedSetKeyRequest) error {
	return a.MemcachedSetKeyCtx(context.Background(), req)
}

// MemcachedSetKeyCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedSetKeyCtx(ctx context.Context, req api.MemcachedSetKeyRequest) error {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return err
	}
	_, err := callHandlerCtx(ctx, a.handler.MemcachedSetKey, req)
	return err
}

// MemcachedDeleteKey 删除 Memcached 缓存键。
func (a *App) MemcachedDeleteKey(connectionID, key string) (bool, error) {
	return a.MemcachedDeleteKeyCtx(context.Background(), connectionID, key)
}

// MemcachedDeleteKeyCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedDeleteKeyCtx(ctx context.Context, connectionID, key string) (bool, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return false, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MemcachedDeleteKey, api.MemcachedKeyRequest{
		ConnectionID: connectionID,
		Key:          key,
	})
	if err != nil {
		return false, err
	}
	var resp struct {
		Deleted bool   `json:"deleted"`
		Error   string `json:"error,omitempty"`
	}
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return false, err
	}
	if resp.Error != "" {
		return false, fmt.Errorf("%s", resp.Error)
	}
	return resp.Deleted, nil
}

// MemcachedStats 获取 Memcached 统计信息（支持 "" / "slabs" / "items" / "settings"）。
func (a *App) MemcachedStats(connectionID, subcommand string) (map[string]string, error) {
	return a.MemcachedStatsCtx(context.Background(), connectionID, subcommand)
}

// MemcachedStatsCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedStatsCtx(ctx context.Context, connectionID, subcommand string) (map[string]string, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MemcachedStats, api.MemcachedStatsRequest{
		ConnectionID: connectionID,
		Subcommand:   subcommand,
	})
	if err != nil {
		return nil, err
	}
	var resp api.MemcachedStatsResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Stats == nil {
		resp.Stats = map[string]string{}
	}
	return resp.Stats, nil
}

// MemcachedFlushAll 清空 Memcached 全部缓存。
func (a *App) MemcachedFlushAll(connectionID string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MemcachedFlushAll, map[string]any{
		"connection_id": connectionID,
	})
	return err
}

// MemcachedExecuteCommand 执行 Memcached 文本协议命令。
func (a *App) MemcachedExecuteCommand(connectionID, command string) (*api.MemcachedCommandResponse, error) {
	return a.MemcachedExecuteCommandCtx(context.Background(), connectionID, command)
}

// MemcachedExecuteCommandCtx 带 ctx 版本（供 MCP 使用）。
func (a *App) MemcachedExecuteCommandCtx(ctx context.Context, connectionID, command string) (*api.MemcachedCommandResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.MemcachedExecuteCommand, api.MemcachedCommandRequest{
		ConnectionID: connectionID,
		Command:      command,
	})
	if err != nil {
		a.recordOpHistory(connectionID, "", "nosql", command, time.Since(start).Milliseconds(), 0, false, err.Error())
		return nil, err
	}
	var resp api.MemcachedCommandResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, "", "nosql", command, time.Since(start).Milliseconds(), 0, resp.Error == "", resp.Error)
	return &resp, nil
}
