package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"idblink/backend/api"
)

// ==================== InfluxDB ====================

// InfluxListBuckets 获取 InfluxDB v2 Bucket 列表。
func (a *App) InfluxListBuckets(connectionID string) ([]api.InfluxBucketInfo, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.InfluxListBuckets, map[string]any{
		"connection_id": connectionID,
	})
	if err != nil {
		return nil, err
	}
	var resp []api.InfluxBucketInfo
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []api.InfluxBucketInfo{}
	}
	return resp, nil
}

// InfluxListMeasurements 列出指定 Bucket 下的全部 Measurement。
func (a *App) InfluxListMeasurements(connectionID, bucket string) ([]string, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.InfluxListMeasurements, map[string]any{
		"connection_id": connectionID,
		"bucket":        bucket,
	})
	if err != nil {
		return nil, err
	}
	var resp []string
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []string{}
	}
	return resp, nil
}

// InfluxQuery 执行 Flux 查询并返回结构化列/行与原始 CSV。
func (a *App) InfluxQuery(connectionID, fluxQuery string) (*api.InfluxQueryResponse, error) {
	return a.InfluxQueryCtx(context.Background(), connectionID, fluxQuery)
}

// InfluxQueryCtx 带 ctx 的 Flux 查询（供 MCP 使用）。
func (a *App) InfluxQueryCtx(ctx context.Context, connectionID, fluxQuery string) (*api.InfluxQueryResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.InfluxQuery, api.InfluxQueryRequest{
		ConnectionID: connectionID,
		Query:        fluxQuery,
	})
	if err != nil {
		return nil, err
	}
	var resp api.InfluxQueryResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	if resp.Rows == nil {
		resp.Rows = [][]string{}
	}
	return &resp, nil
}

// InfluxWrite 向指定 Bucket 写入 Line Protocol 时序数据。
func (a *App) InfluxWrite(connectionID, bucket, lineProtocol, precision string) error {
	return a.InfluxWriteCtx(context.Background(), connectionID, bucket, lineProtocol, precision)
}

// InfluxWriteCtx 带 ctx 的 Line Protocol 写入（供 MCP 使用）。
func (a *App) InfluxWriteCtx(ctx context.Context, connectionID, bucket, lineProtocol, precision string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	start := time.Now()
	_, err := callHandlerCtx(ctx, a.handler.InfluxWrite, api.InfluxWriteRequest{
		ConnectionID: connectionID,
		Bucket:       bucket,
		LineProtocol: lineProtocol,
		Precision:    precision,
	})
	errMsg := ""
	if err != nil {
		errMsg = err.Error()
	}
	a.recordOpHistory(connectionID, bucket, "nosql", lineProtocol, time.Since(start).Milliseconds(), 0, err == nil, errMsg)
	return err
}
