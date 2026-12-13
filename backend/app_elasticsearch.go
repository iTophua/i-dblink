package backend

import (
	"context"
	"encoding/json"
	"fmt"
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
