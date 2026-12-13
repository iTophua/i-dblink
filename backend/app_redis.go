package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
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

// RedisExportKeysToFile 将 Redis 键流式导出到本地文件（json / commands）。
func (a *App) RedisExportKeysToFile(connectionID string, opts api.RedisExportOptions, path string) (api.TransferResult, error) {
	return a.RedisExportKeysToFileCtx(context.Background(), connectionID, opts, path)
}

// RedisExportKeysToFileCtx 带 ctx 的 Redis 键导出。
func (a *App) RedisExportKeysToFileCtx(ctx context.Context, connectionID string, opts api.RedisExportOptions, path string) (api.TransferResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.TransferResult{}, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.RedisExportKeysToFile, api.RedisExportFileRequest{
		ConnectionID: connectionID,
		Options:      opts,
		Path:         path,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			a.recordOpHistory(connectionID, fmt.Sprintf("db%d", opts.DB), "export", fmt.Sprintf("redis export -> %s", filepath.Base(path)), time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return api.TransferResult{}, err
	}
	var resp api.TransferResult
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return api.TransferResult{}, err
	}
	a.recordOpHistory(connectionID, fmt.Sprintf("db%d", opts.DB), "export", fmt.Sprintf("redis export -> %s (%d keys%s)", filepath.Base(path), resp.Rows, truncatedNote(resp.Truncated)), time.Since(start).Milliseconds(), resp.Rows, true, "")
	return resp, nil
}

// RedisImportFile 从本工具导出的 json 文件流式导入键到指定 Redis 逻辑库。
func (a *App) RedisImportFile(connectionID string, opts api.RedisImportOptions) (api.ImportResult, error) {
	return a.RedisImportFileCtx(context.Background(), connectionID, opts)
}

// RedisImportFileCtx 带 ctx 的 Redis 文件导入。
func (a *App) RedisImportFileCtx(ctx context.Context, connectionID string, opts api.RedisImportOptions) (api.ImportResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.ImportResult{Errors: []string{}}, err
	}
	start := time.Now()
	mode := strings.TrimSpace(opts.Mode)
	if mode == "" {
		mode = "overwrite"
	}
	dbName := fmt.Sprintf("db%d", opts.DB)
	fileName := filepath.Base(strings.TrimSpace(opts.Path))
	if fileName == "." || fileName == string(filepath.Separator) {
		fileName = ""
	}

	respBytes, err := callHandlerCtx(ctx, a.handler.RedisImportFile, api.RedisImportFileRequest{
		ConnectionID: connectionID,
		Options:      opts,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			detail := fmt.Sprintf("redis import %s %s (mode=%s)", dbName, fileName, mode)
			a.recordOpHistory(connectionID, dbName, "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return api.ImportResult{Errors: []string{}}, err
	}
	var resp api.ImportResult
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return api.ImportResult{Errors: []string{}}, err
	}
	if resp.Errors == nil {
		resp.Errors = []string{}
	}
	detail := fmt.Sprintf("redis import %s %s (mode=%s, read=%d, inserted=%d, modified=%d, failed=%d)",
		dbName, fileName, mode, resp.Read, resp.Inserted, resp.Modified, resp.Failed)
	a.recordOpHistory(connectionID, dbName, "nosql", detail, time.Since(start).Milliseconds(), resp.Inserted, true, "")
	return resp, nil
}

// RedisAnalyzeBigKeys 以只读命令扫描指定 Redis 逻辑库并统计 BigKey TopN 与按类型汇总。
func (a *App) RedisAnalyzeBigKeys(connectionID string, opts api.RedisBigKeyOptions) (api.RedisBigKeyResult, error) {
	return a.RedisAnalyzeBigKeysCtx(context.Background(), connectionID, opts)
}

// RedisAnalyzeBigKeysCtx 带 ctx 的 Redis BigKey 分析。
func (a *App) RedisAnalyzeBigKeysCtx(ctx context.Context, connectionID string, opts api.RedisBigKeyOptions) (api.RedisBigKeyResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.RedisBigKeyResult{Keys: []api.RedisBigKey{}, ByType: []api.RedisBigKeyTypeStat{}}, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.RedisAnalyzeBigKeys, api.RedisAnalyzeBigKeysRequest{
		ConnectionID: connectionID,
		Options:      opts,
	})
	if err != nil {
		return api.RedisBigKeyResult{Keys: []api.RedisBigKey{}, ByType: []api.RedisBigKeyTypeStat{}}, err
	}
	var resp api.RedisBigKeyResult
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return api.RedisBigKeyResult{Keys: []api.RedisBigKey{}, ByType: []api.RedisBigKeyTypeStat{}}, err
	}
	if resp.Keys == nil {
		resp.Keys = []api.RedisBigKey{}
	}
	if resp.ByType == nil {
		resp.ByType = []api.RedisBigKeyTypeStat{}
	}
	return resp, nil
}
