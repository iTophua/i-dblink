package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"idblink/backend/api"
)

// ==================== Redis ====================

// RedisListDatabases 获取 Redis 逻辑库列表（db0..dbN 含 key 数与过期数）。
func (a *App) RedisListDatabases(connectionID string) ([]api.RedisDatabaseInfo, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.RedisListDatabases, map[string]any{
		"connection_id": connectionID,
	})
	if err != nil {
		return nil, err
	}
	var resp []api.RedisDatabaseInfo
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []api.RedisDatabaseInfo{}
	}
	return resp, nil
}

// RedisScanKeys 按游标和模式扫描 Redis Key 列表。
func (a *App) RedisScanKeys(req api.RedisScanRequest) (*api.RedisScanResponse, error) {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.RedisScanKeys, req)
	if err != nil {
		return nil, err
	}
	var resp api.RedisScanResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Keys == nil {
		resp.Keys = []api.RedisKeySummary{}
	}
	return &resp, nil
}

// RedisGetKey 获取单个 Redis Key 的完整值与元信息。
func (a *App) RedisGetKey(connectionID string, dbIndex int, key string) (*api.RedisKeyValue, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.RedisGetKey, map[string]any{
		"connection_id": connectionID,
		"db":            dbIndex,
		"key":           key,
	})
	if err != nil {
		return nil, err
	}
	var resp api.RedisKeyValue
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	return &resp, nil
}

// RedisSetKey 创建或覆盖任意类型的 Redis Key。
func (a *App) RedisSetKey(req api.RedisSetKeyRequest) error {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.RedisSetKey, req)
	return err
}

// RedisMutateKey 对 Hash/List/Set/ZSet/Stream 执行细粒度增删改。
func (a *App) RedisMutateKey(req api.RedisMutateKeyRequest) error {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.RedisMutateKey, req)
	return err
}

// RedisSetTTL 修改或移除（ttlSeconds < 0 表示 PERSIST）Key 的过期时间。
func (a *App) RedisSetTTL(connectionID string, dbIndex int, key string, ttlSeconds int64) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.RedisSetTTL, map[string]any{
		"connection_id": connectionID,
		"db":            dbIndex,
		"key":           key,
		"ttl":           ttlSeconds,
	})
	return err
}

// RedisRenameKey 重命名 Redis Key。
func (a *App) RedisRenameKey(connectionID string, dbIndex int, oldKey, newKey string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.RedisRenameKey, map[string]any{
		"connection_id": connectionID,
		"db":            dbIndex,
		"old_key":       oldKey,
		"new_key":       newKey,
	})
	return err
}

// RedisDeleteKeys 批量删除 Redis Key，返回实际删除数量。
func (a *App) RedisDeleteKeys(connectionID string, dbIndex int, keys []string) (int64, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return 0, err
	}
	respBytes, err := callHandler(a.handler.RedisDeleteKeys, map[string]any{
		"connection_id": connectionID,
		"db":            dbIndex,
		"keys":          keys,
	})
	if err != nil {
		return 0, err
	}
	var resp struct {
		Deleted int64 `json:"deleted"`
	}
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return 0, err
	}
	return resp.Deleted, nil
}

// RedisFlushDB 清空指定 Redis 逻辑库。
func (a *App) RedisFlushDB(connectionID string, dbIndex int) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.RedisFlushDB, map[string]any{
		"connection_id": connectionID,
		"db":            dbIndex,
	})
	return err
}

// RedisExecuteCommand 在指定 Redis 逻辑库上执行命令行指令。
func (a *App) RedisExecuteCommand(connectionID string, dbIndex int, command string) (*api.RedisCommandResponse, error) {
	return a.RedisExecuteCommandCtx(context.Background(), connectionID, dbIndex, command)
}

// RedisExecuteCommandCtx 带 ctx 取消/超时的 Redis 命令执行（供 MCP 等调用）。
func (a *App) RedisExecuteCommandCtx(ctx context.Context, connectionID string, dbIndex int, command string) (*api.RedisCommandResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.RedisExecuteCommand, api.RedisCommandRequest{
		ConnectionID: connectionID,
		DB:           dbIndex,
		Command:      command,
	})
	if err != nil {
		a.recordOpHistory(connectionID, fmt.Sprintf("db%d", dbIndex), "nosql", command, time.Since(start).Milliseconds(), 0, false, err.Error())
		return nil, err
	}
	var resp api.RedisCommandResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, fmt.Sprintf("db%d", dbIndex), "nosql", command, time.Since(start).Milliseconds(), 0, resp.Error == "", resp.Error)
	return &resp, nil
}
