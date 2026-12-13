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

// ==================== MongoDB ====================

// MongoFindDocuments 查询 MongoDB 集合文档（支持 filter / sort / projection / 分页）。
func (a *App) MongoFindDocuments(req api.MongoFindRequest) (*api.MongoFindResponse, error) {
	return a.MongoFindDocumentsCtx(context.Background(), req)
}

// MongoFindDocumentsCtx 带 ctx 的 MongoDB 文档查询（供 MCP 使用）。
func (a *App) MongoFindDocumentsCtx(ctx context.Context, req api.MongoFindRequest) (*api.MongoFindResponse, error) {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MongoFindDocuments, req)
	if err != nil {
		return nil, err
	}
	var resp api.MongoFindResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Documents == nil {
		resp.Documents = []api.MongoDocument{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

// MongoInsertDocument 向集合插入单条文档或文档数组（Extended JSON）。
func (a *App) MongoInsertDocument(connectionID, database, collection, documentJSON string) (*api.MongoInsertResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.MongoInsertDocument, api.MongoInsertRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		Document:     documentJSON,
	})
	if err != nil {
		return nil, err
	}
	var resp api.MongoInsertResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	return &resp, nil
}

// MongoUpdateDocument 按 _id（规范 Extended JSON）替换文档内容。
func (a *App) MongoUpdateDocument(connectionID, database, collection, idJSON, documentJSON string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MongoUpdateDocument, api.MongoUpdateRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		IDJSON:       idJSON,
		Document:     documentJSON,
	})
	return err
}

// MongoDeleteDocuments 按 _id 列表批量删除 MongoDB 文档。
func (a *App) MongoDeleteDocuments(connectionID, database, collection string, idJSONs []string) (int64, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return 0, err
	}
	respBytes, err := callHandler(a.handler.MongoDeleteDocuments, api.MongoDeleteRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		IDJSONs:      idJSONs,
	})
	if err != nil {
		return 0, err
	}
	var resp struct {
		DeletedCount int64 `json:"deleted_count"`
	}
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return 0, err
	}
	return resp.DeletedCount, nil
}

// MongoAggregate 执行 MongoDB 聚合管道查询。
func (a *App) MongoAggregate(connectionID, database, collection, pipelineJSON string) (*api.MongoFindResponse, error) {
	return a.MongoAggregateCtx(context.Background(), connectionID, database, collection, pipelineJSON)
}

// MongoAggregateCtx 带 ctx 的聚合管道查询（供 MCP 使用）。
func (a *App) MongoAggregateCtx(ctx context.Context, connectionID, database, collection, pipelineJSON string) (*api.MongoFindResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MongoAggregate, api.MongoAggregateRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		Pipeline:     pipelineJSON,
	})
	if err != nil {
		return nil, err
	}
	var resp api.MongoFindResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Documents == nil {
		resp.Documents = []api.MongoDocument{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

// MongoCreateCollection 创建 MongoDB 集合。
func (a *App) MongoCreateCollection(connectionID, database, collection string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MongoCreateCollection, map[string]any{
		"connection_id": connectionID,
		"database":      database,
		"collection":    collection,
	})
	return err
}

// MongoRunCommand 在指定 MongoDB 库上执行 JSON 命令或 mongosh 风格命令。
func (a *App) MongoRunCommand(connectionID, database, command string) (*api.MongoCommandResponse, error) {
	return a.MongoRunCommandCtx(context.Background(), connectionID, database, command)
}

// MongoRunCommandCtx 带 ctx 的 MongoDB 命令执行（供 MCP 使用）。
func (a *App) MongoRunCommandCtx(ctx context.Context, connectionID, database, command string) (*api.MongoCommandResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.MongoRunCommand, api.MongoCommandRequest{
		ConnectionID: connectionID,
		Database:     database,
		Command:      command,
	})
	if err != nil {
		a.recordOpHistory(connectionID, database, "nosql", command, time.Since(start).Milliseconds(), 0, false, err.Error())
		return nil, err
	}
	var resp api.MongoCommandResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, database, "nosql", command, time.Since(start).Milliseconds(), 0, resp.Error == "", resp.Error)
	return &resp, nil
}

// MongoExportCollectionToFile 将 MongoDB 集合流式导出到本地文件（jsonl / json / csv）。
func (a *App) MongoExportCollectionToFile(connectionID, database, collection string, opts api.MongoExportOptions, path string) (api.TransferResult, error) {
	return a.MongoExportCollectionToFileCtx(context.Background(), connectionID, database, collection, opts, path)
}

// MongoExportCollectionToFileCtx 带 ctx 的 MongoDB 集合导出。
func (a *App) MongoExportCollectionToFileCtx(ctx context.Context, connectionID, database, collection string, opts api.MongoExportOptions, path string) (api.TransferResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.TransferResult{}, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.MongoExportCollectionToFile, api.MongoExportFileRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		Options:      opts,
		Path:         path,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			a.recordOpHistory(connectionID, database, "export", fmt.Sprintf("mongo export %s -> %s", collection, filepath.Base(path)), time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return api.TransferResult{}, err
	}
	var resp api.TransferResult
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return api.TransferResult{}, err
	}
	a.recordOpHistory(connectionID, database, "export", fmt.Sprintf("mongo export %s -> %s (%d docs%s)", collection, filepath.Base(path), resp.Rows, truncatedNote(resp.Truncated)), time.Since(start).Milliseconds(), resp.Rows, true, "")
	return resp, nil
}

// MongoImportFile 从本地文件流式导入文档到 MongoDB 集合（自动识别 jsonl / json / csv）。
func (a *App) MongoImportFile(connectionID, database, collection string, opts api.MongoImportOptions) (api.ImportResult, error) {
	return a.MongoImportFileCtx(context.Background(), connectionID, database, collection, opts)
}

// MongoImportFileCtx 带 ctx 的 MongoDB 文件导入。
func (a *App) MongoImportFileCtx(ctx context.Context, connectionID, database, collection string, opts api.MongoImportOptions) (api.ImportResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.ImportResult{Errors: []string{}}, err
	}
	start := time.Now()
	mode := opts.Mode
	if mode == "" {
		mode = "insert"
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MongoImportFile, api.MongoImportFileRequest{
		ConnectionID: connectionID,
		Database:     database,
		Collection:   collection,
		Options:      opts,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			detail := fmt.Sprintf("mongo import %s (mode=%s)", collection, mode)
			a.recordOpHistory(connectionID, database, "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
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
	detail := fmt.Sprintf("mongo import %s (mode=%s, read=%d, inserted=%d, modified=%d, failed=%d)",
		collection, mode, resp.Read, resp.Inserted, resp.Modified, resp.Failed)
	a.recordOpHistory(connectionID, database, "nosql", detail, time.Since(start).Milliseconds(), resp.Inserted+resp.Modified, true, "")
	return resp, nil
}
