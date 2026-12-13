package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"time"

	"idblink/backend/api"
)

// ==================== Elasticsearch ====================

// ESListIndices 获取 Elasticsearch 索引列表及健康状态/文档数/体积。
func (a *App) ESListIndices(connectionID string) ([]api.ESIndexInfo, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.ESListIndices, map[string]any{
		"connection_id": connectionID,
	})
	if err != nil {
		return nil, err
	}
	var resp []api.ESIndexInfo
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []api.ESIndexInfo{}
	}
	return resp, nil
}

// ESSearch 在指定索引上执行 Query DSL 检索。
func (a *App) ESSearch(req api.ESSearchRequest) (*api.ESSearchResponse, error) {
	return a.ESSearchCtx(context.Background(), req)
}

// ESSearchCtx 带 ctx 的 Elasticsearch 检索（供 MCP 使用）。
func (a *App) ESSearchCtx(ctx context.Context, req api.ESSearchRequest) (*api.ESSearchResponse, error) {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.ESSearch, req)
	if err != nil {
		return nil, err
	}
	var resp api.ESSearchResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Hits == nil {
		resp.Hits = []api.ESDocument{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

// ESGetMapping 获取索引 Mapping 与 Settings。
func (a *App) ESGetMapping(connectionID, index string) (*api.ESMappingResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.ESGetMapping, map[string]any{
		"connection_id": connectionID,
		"index":         index,
	})
	if err != nil {
		return nil, err
	}
	var resp api.ESMappingResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Fields == nil {
		resp.Fields = []api.ESMappingField{}
	}
	return &resp, nil
}

// ESPutDocument 写入或更新 Elasticsearch 文档，返回文档 _id。
func (a *App) ESPutDocument(connectionID, index, docID, bodyJSON string) (string, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return "", err
	}
	respBytes, err := callHandler(a.handler.ESPutDocument, map[string]any{
		"connection_id": connectionID,
		"index":         index,
		"doc_id":        docID,
		"body_json":     bodyJSON,
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(respBytes, &resp)
	return resp.ID, nil
}

// ESDeleteDocument 删除指定索引中的文档。
func (a *App) ESDeleteDocument(connectionID, index, docID string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.ESDeleteDocument, map[string]any{
		"connection_id": connectionID,
		"index":         index,
		"doc_id":        docID,
	})
	return err
}

// ESCreateIndex 创建 Elasticsearch 索引。
func (a *App) ESCreateIndex(connectionID, index, bodyJSON string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.ESCreateIndex, map[string]any{
		"connection_id": connectionID,
		"index":         index,
		"body_json":     bodyJSON,
	})
	return err
}

// ESDeleteIndex 删除 Elasticsearch 索引。
func (a *App) ESDeleteIndex(connectionID, index string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.ESDeleteIndex, map[string]any{
		"connection_id": connectionID,
		"index":         index,
	})
	return err
}

// ESRequest 向 Elasticsearch 发起自定义 REST / Query DSL 请求。
func (a *App) ESRequest(connectionID, method, path, body string) (*api.ESRequestResponse, error) {
	return a.ESRequestCtx(context.Background(), connectionID, method, path, body)
}

// ESRequestCtx 带 ctx 的 Elasticsearch REST 请求（供 MCP 使用）。
func (a *App) ESRequestCtx(ctx context.Context, connectionID, method, path, body string) (*api.ESRequestResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.ESRequest, api.ESRequestPayload{
		ConnectionID: connectionID,
		Method:       method,
		Path:         path,
		Body:         body,
	})
	detail := fmt.Sprintf("%s %s", method, path)
	if err != nil {
		a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
		return nil, err
	}
	var resp api.ESRequestResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, resp.StatusCode < 400, "")
	return &resp, nil
}

// ESExportIndexToFile 通过 scroll API 将 Elasticsearch 索引流式导出为 JSON Lines 文件。
func (a *App) ESExportIndexToFile(connectionID, index string, opts api.ESExportOptions, path string) (api.TransferResult, error) {
	return a.ESExportIndexToFileCtx(context.Background(), connectionID, index, opts, path)
}

// ESExportIndexToFileCtx 带 ctx 的 Elasticsearch 索引导出。
func (a *App) ESExportIndexToFileCtx(ctx context.Context, connectionID, index string, opts api.ESExportOptions, path string) (api.TransferResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.TransferResult{}, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.ESExportIndexToFile, api.ESExportFileRequest{
		ConnectionID: connectionID,
		Index:        index,
		Options:      opts,
		Path:         path,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			a.recordOpHistory(connectionID, "", "export", fmt.Sprintf("es export %s -> %s", index, filepath.Base(path)), time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return api.TransferResult{}, err
	}
	var resp api.TransferResult
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return api.TransferResult{}, err
	}
	a.recordOpHistory(connectionID, "", "export", fmt.Sprintf("es export %s -> %s (%d docs%s)", index, filepath.Base(path), resp.Rows, truncatedNote(resp.Truncated)), time.Since(start).Milliseconds(), resp.Rows, true, "")
	return resp, nil
}

// ESReindex 提交 Elasticsearch 后台 Reindex 任务并立即返回任务 ID。
func (a *App) ESReindex(connectionID, sourceIndex, destIndex string, opts api.ESReindexOptions) (api.ESReindexHandle, error) {
	return a.ESReindexCtx(context.Background(), connectionID, sourceIndex, destIndex, opts)
}

// ESReindexCtx 带 ctx 的 Elasticsearch Reindex 提交。
func (a *App) ESReindexCtx(ctx context.Context, connectionID, sourceIndex, destIndex string, opts api.ESReindexOptions) (api.ESReindexHandle, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.ESReindexHandle{}, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.ESReindex, api.ESReindexRequest{
		ConnectionID: connectionID,
		SourceIndex:  sourceIndex,
		DestIndex:    destIndex,
		Options:      opts,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			detail := fmt.Sprintf("es reindex %s -> %s", sourceIndex, destIndex)
			a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return api.ESReindexHandle{}, err
	}
	var handle api.ESReindexHandle
	if err := json.Unmarshal(respBytes, &handle); err != nil {
		return api.ESReindexHandle{}, err
	}
	detail := fmt.Sprintf("es reindex %s -> %s (task=%s)", sourceIndex, destIndex, handle.TaskID)
	a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, true, "")
	return handle, nil
}

// ESGetTaskStatus 查询 Elasticsearch 后台任务进度（不阻塞等待完成）。
func (a *App) ESGetTaskStatus(connectionID, taskID string) (api.ESReindexTaskStatus, error) {
	return a.ESGetTaskStatusCtx(context.Background(), connectionID, taskID)
}

// ESGetTaskStatusCtx 带 ctx 的 Elasticsearch 任务状态查询。
func (a *App) ESGetTaskStatusCtx(ctx context.Context, connectionID, taskID string) (api.ESReindexTaskStatus, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.ESReindexTaskStatus{}, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.ESGetTaskStatus, api.ESTaskRequest{
		ConnectionID: connectionID,
		TaskID:       taskID,
	})
	if err != nil {
		return api.ESReindexTaskStatus{}, err
	}
	var status api.ESReindexTaskStatus
	if err := json.Unmarshal(respBytes, &status); err != nil {
		return api.ESReindexTaskStatus{}, err
	}
	return status, nil
}

// ESCancelTask 取消正在运行的 Elasticsearch 后台任务。
func (a *App) ESCancelTask(connectionID, taskID string) error {
	return a.ESCancelTaskCtx(context.Background(), connectionID, taskID)
}

// ESCancelTaskCtx 带 ctx 的 Elasticsearch 任务取消。
func (a *App) ESCancelTaskCtx(ctx context.Context, connectionID, taskID string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	start := time.Now()
	_, err := callHandlerCtx(ctx, a.handler.ESCancelTask, api.ESTaskRequest{
		ConnectionID: connectionID,
		TaskID:       taskID,
	})
	detail := fmt.Sprintf("es cancel task %s", taskID)
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return err
	}
	a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, true, "")
	return nil
}
