package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"idblink/backend/models"
)

// ─── Elasticsearch 导出与 Reindex 类型定义 ───

// ESExportOptions Elasticsearch 索引导出选项
type ESExportOptions struct {
	Query      string `json:"query"`      // JSON 查询 DSL 的 query 子句，空 = match_all
	SourceOnly bool   `json:"sourceOnly"` // true 时每行只输出 _source
	MaxDocs    int64  `json:"maxDocs"`    // 0 = 不限
	BatchSize  int    `json:"batchSize"`  // 默认 1000，夹到 1..10000
}

// ESReindexOptions Elasticsearch Reindex 选项
type ESReindexOptions struct {
	Query        string `json:"query"`        // 可选，源端过滤（query 子句）
	DestOpType   string `json:"destOpType"`   // "" | "create"
	Pipeline     string `json:"pipeline"`     // 可选 ingest pipeline
	Conflicts    string `json:"conflicts"`    // "proceed"(默认) | "abort"
	BatchSize    int    `json:"batchSize"`    // 默认 1000
	RequireAlias bool   `json:"requireAlias"` // 可选
}

// ESReindexHandle Reindex 后台任务句柄
type ESReindexHandle struct {
	TaskID string `json:"taskId"`
}

// ESReindexTaskStatus Reindex 任务状态
type ESReindexTaskStatus struct {
	TaskID           string `json:"taskId"`
	Completed        bool   `json:"completed"`
	Total            int64  `json:"total"`
	Created          int64  `json:"created"`
	Updated          int64  `json:"updated"`
	Noops            int64  `json:"noops"`
	VersionConflicts int64  `json:"versionConflicts"`
	Failures         int    `json:"failures"`
	TookMs           int64  `json:"tookMs"`        // 完成时的总耗时
	RunningTimeMs    int64  `json:"runningTimeMs"` // 未完成时的已运行时间
	Error            string `json:"error"`         // 任务级错误（已完成但失败时）
}

// ESExportFileRequest HTTP handler 请求体
type ESExportFileRequest struct {
	ConnectionID string          `json:"connection_id"`
	Index        string          `json:"index"`
	Options      ESExportOptions `json:"options"`
	Path         string          `json:"path"`
}

// ESReindexRequest HTTP handler 请求体
type ESReindexRequest struct {
	ConnectionID string           `json:"connection_id"`
	SourceIndex  string           `json:"source_index"`
	DestIndex    string           `json:"dest_index"`
	Options      ESReindexOptions `json:"options"`
}

// ESTaskRequest HTTP handler 请求体（查询状态 / 取消任务共用）
type ESTaskRequest struct {
	ConnectionID string `json:"connection_id"`
	TaskID       string `json:"task_id"`
}

const (
	esTransferTimeout = 30 * time.Minute
	esTaskAPITimeout  = 30 * time.Second
	esScrollKeepAlive = "2m"
)

// esHTTPClient 薄抽象，*db.ESClient 天然实现，便于用 httptest.Server 单测。
type esHTTPClient interface {
	Do(ctx context.Context, method, path string, body io.Reader) (int, []byte, error)
}

// ─── HTTP Handlers ───

func (h *Handler) ESExportIndexToFile(w http.ResponseWriter, r *http.Request) {
	var req ESExportFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), esTransferTimeout)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	res, err := esExportIndexToFile(ctx, client, req.Index, req.Options, req.Path)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) ESReindex(w http.ResponseWriter, r *http.Request) {
	var req ESReindexRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), esTaskAPITimeout)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	handle, err := esStartReindex(ctx, client, req.SourceIndex, req.DestIndex, req.Options)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(handle)
}

func (h *Handler) ESGetTaskStatus(w http.ResponseWriter, r *http.Request) {
	var req ESTaskRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), esTaskAPITimeout)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	status, err := esGetTaskStatus(ctx, client, req.TaskID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(status)
}

func (h *Handler) ESCancelTask(w http.ResponseWriter, r *http.Request) {
	var req ESTaskRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), esTaskAPITimeout)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if err := esCancelTask(ctx, client, req.TaskID); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

// ─── 导出实现（Scroll API） ───

func parseOptionalJSONObject(raw, paramName string) (json.RawMessage, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
		return nil, fmt.Errorf("invalid %s: must be a valid JSON object: %w", paramName, err)
	}
	return json.RawMessage(trimmed), nil
}

type esScrollHit struct {
	Index  string          `json:"_index"`
	ID     string          `json:"_id"`
	Source json.RawMessage `json:"_source"`
}

type esScrollResponse struct {
	ScrollID string `json:"_scroll_id"`
	Hits     struct {
		Total any           `json:"total"`
		Hits  []esScrollHit `json:"hits"`
	} `json:"hits"`
}

func parseESHitsTotal(raw any) int64 {
	switch v := raw.(type) {
	case float64:
		return int64(v)
	case map[string]any:
		if val, ok := v["value"].(float64); ok {
			return int64(val)
		}
	}
	return -1
}

func esExportIndexToFile(ctx context.Context, client esHTTPClient, index string, opts ESExportOptions, targetPath string) (TransferResult, error) {
	start := time.Now()
	index = strings.TrimSpace(index)
	targetPath = strings.TrimSpace(targetPath)
	if index == "" {
		return TransferResult{}, errors.New("invalid index: index name is required")
	}
	if targetPath == "" {
		return TransferResult{}, errors.New("invalid path: output file path is required")
	}
	if opts.MaxDocs < 0 {
		return TransferResult{}, errors.New("invalid maxDocs: must be >= 0")
	}
	queryRaw, err := parseOptionalJSONObject(opts.Query, "query")
	if err != nil {
		return TransferResult{}, err
	}
	batchSize := opts.BatchSize
	if batchSize <= 0 {
		batchSize = 1000
	} else if batchSize > 10000 {
		batchSize = 10000
	}

	searchBody := map[string]any{
		"size": batchSize,
	}
	if len(queryRaw) > 0 {
		searchBody["query"] = queryRaw
	} else {
		searchBody["query"] = map[string]any{"match_all": map[string]any{}}
	}
	bodyBytes, err := json.Marshal(searchBody)
	if err != nil {
		return TransferResult{}, fmt.Errorf("encode search request failed: %w", err)
	}

	tmpFile, tmpPath, err := createAtomicTempFile(targetPath)
	if err != nil {
		return TransferResult{}, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	var currentScrollID string
	defer func() {
		if currentScrollID == "" {
			return
		}
		clearCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		clearBody, _ := json.Marshal(map[string]any{"scroll_id": []string{currentScrollID}})
		_, _, _ = client.Do(clearCtx, http.MethodDelete, "/_search/scroll", bytes.NewReader(clearBody))
	}()

	bw := bufio.NewWriterSize(tmpFile, 64*1024)
	var rows int64
	var truncated bool

	searchPath := "/" + url.PathEscape(index) + "/_search?scroll=" + esScrollKeepAlive
	status, data, err := client.Do(ctx, http.MethodPost, searchPath, bytes.NewReader(bodyBytes))
	if err != nil {
		return TransferResult{}, fmt.Errorf("search request failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return TransferResult{}, fmt.Errorf("elasticsearch HTTP %d: %s", status, compactESError(data))
	}

	for {
		var resp esScrollResponse
		if err := json.Unmarshal(data, &resp); err != nil {
			return TransferResult{}, fmt.Errorf("decode scroll response failed: %w", err)
		}
		if resp.ScrollID != "" {
			currentScrollID = resp.ScrollID
		}
		if len(resp.Hits.Hits) == 0 {
			break
		}

		for _, hit := range resp.Hits.Hits {
			if err := ctx.Err(); err != nil {
				return TransferResult{}, err
			}
			if opts.MaxDocs > 0 && rows >= opts.MaxDocs {
				truncated = true
				break
			}
			line, err := formatESExportLine(hit, opts.SourceOnly)
			if err != nil {
				return TransferResult{}, err
			}
			if _, err := bw.Write(line); err != nil {
				return TransferResult{}, err
			}
			if err := bw.WriteByte('\n'); err != nil {
				return TransferResult{}, err
			}
			rows++
		}

		if truncated {
			break
		}
		if opts.MaxDocs > 0 && rows >= opts.MaxDocs {
			total := parseESHitsTotal(resp.Hits.Total)
			if total > rows || len(resp.Hits.Hits) >= batchSize {
				truncated = true
			}
			break
		}
		if currentScrollID == "" || len(resp.Hits.Hits) < batchSize {
			break
		}

		scrollReq, _ := json.Marshal(map[string]any{
			"scroll":    esScrollKeepAlive,
			"scroll_id": currentScrollID,
		})
		status, data, err = client.Do(ctx, http.MethodPost, "/_search/scroll", bytes.NewReader(scrollReq))
		if err != nil {
			return TransferResult{}, fmt.Errorf("scroll request failed: %w", err)
		}
		if status < 200 || status >= 300 {
			return TransferResult{}, fmt.Errorf("elasticsearch HTTP %d: %s", status, compactESError(data))
		}
	}

	if err := bw.Flush(); err != nil {
		return TransferResult{}, fmt.Errorf("flush output failed: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		return TransferResult{}, fmt.Errorf("sync output failed: %w", err)
	}
	info, err := tmpFile.Stat()
	if err != nil {
		return TransferResult{}, fmt.Errorf("stat output failed: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return TransferResult{}, fmt.Errorf("close output failed: %w", err)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return TransferResult{}, fmt.Errorf("commit output file failed: %w", err)
	}
	committed = true

	return TransferResult{
		Path:       targetPath,
		Rows:       rows,
		Bytes:      info.Size(),
		DurationMs: time.Since(start).Milliseconds(),
		Truncated:  truncated,
	}, nil
}

func formatESExportLine(hit esScrollHit, sourceOnly bool) ([]byte, error) {
	src := bytes.TrimSpace(hit.Source)
	if len(src) == 0 {
		src = []byte("{}")
	}
	if sourceOnly {
		var compact bytes.Buffer
		if err := json.Compact(&compact, src); err == nil {
			return compact.Bytes(), nil
		}
		return src, nil
	}
	return json.Marshal(struct {
		Index  string          `json:"_index"`
		ID     string          `json:"_id"`
		Source json.RawMessage `json:"_source"`
	}{
		Index:  hit.Index,
		ID:     hit.ID,
		Source: json.RawMessage(src),
	})
}

// ─── Reindex / 任务查询 / 取消 ───

func buildESReindexPayload(sourceIndex, destIndex string, opts ESReindexOptions) ([]byte, error) {
	sourceIndex = strings.TrimSpace(sourceIndex)
	destIndex = strings.TrimSpace(destIndex)
	if sourceIndex == "" {
		return nil, errors.New("invalid sourceIndex: source index is required")
	}
	if destIndex == "" {
		return nil, errors.New("invalid destIndex: destination index is required")
	}
	if sourceIndex == destIndex {
		return nil, errors.New("source and destination index must differ")
	}

	opType := strings.ToLower(strings.TrimSpace(opts.DestOpType))
	if opType != "" && opType != "create" {
		return nil, fmt.Errorf("invalid destOpType: %q (supported: \"\", \"create\")", opts.DestOpType)
	}

	conflicts := strings.ToLower(strings.TrimSpace(opts.Conflicts))
	if conflicts == "" {
		conflicts = "proceed"
	}
	if conflicts != "proceed" && conflicts != "abort" {
		return nil, fmt.Errorf("invalid conflicts: %q (supported: proceed, abort)", opts.Conflicts)
	}

	batchSize := opts.BatchSize
	if batchSize <= 0 {
		batchSize = 1000
	} else if batchSize > 10000 {
		batchSize = 10000
	}

	queryRaw, err := parseOptionalJSONObject(opts.Query, "query")
	if err != nil {
		return nil, err
	}

	source := map[string]any{
		"index": sourceIndex,
		"size":  batchSize,
	}
	if len(queryRaw) > 0 {
		source["query"] = queryRaw
	}

	dest := map[string]any{
		"index": destIndex,
	}
	if opType != "" {
		dest["op_type"] = opType
	}
	if p := strings.TrimSpace(opts.Pipeline); p != "" {
		dest["pipeline"] = p
	}
	if opts.RequireAlias {
		dest["require_alias"] = true
	}

	payload := map[string]any{
		"conflicts": conflicts,
		"source":    source,
		"dest":      dest,
	}
	return json.Marshal(payload)
}

func esStartReindex(ctx context.Context, client esHTTPClient, sourceIndex, destIndex string, opts ESReindexOptions) (ESReindexHandle, error) {
	body, err := buildESReindexPayload(sourceIndex, destIndex, opts)
	if err != nil {
		return ESReindexHandle{}, err
	}
	status, data, err := client.Do(ctx, http.MethodPost, "/_reindex?wait_for_completion=false", bytes.NewReader(body))
	if err != nil {
		return ESReindexHandle{}, fmt.Errorf("reindex request failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return ESReindexHandle{}, fmt.Errorf("elasticsearch HTTP %d: %s", status, compactESError(data))
	}
	var resp struct {
		Task string `json:"task"`
	}
	if err := json.Unmarshal(data, &resp); err != nil {
		return ESReindexHandle{}, fmt.Errorf("decode reindex response failed: %w", err)
	}
	if strings.TrimSpace(resp.Task) == "" {
		return ESReindexHandle{}, errors.New("elasticsearch did not return a task id")
	}
	return ESReindexHandle{TaskID: resp.Task}, nil
}

func esGetTaskStatus(ctx context.Context, client esHTTPClient, taskID string) (ESReindexTaskStatus, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return ESReindexTaskStatus{}, errors.New("invalid taskID: task id is required")
	}
	// 必须带 wait_for_completion=false，否则 ES 会阻塞到任务结束
	path := "/_tasks/" + url.PathEscape(taskID) + "?wait_for_completion=false"
	status, data, err := client.Do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return ESReindexTaskStatus{}, fmt.Errorf("get task status failed: %w", err)
	}
	if status == http.StatusNotFound {
		return ESReindexTaskStatus{}, fmt.Errorf("task not found: %s", taskID)
	}
	if status < 200 || status >= 300 {
		return ESReindexTaskStatus{}, fmt.Errorf("elasticsearch HTTP %d: %s", status, compactESError(data))
	}
	return parseESTaskStatusResponse(taskID, data)
}

func parseESTaskStatusResponse(taskID string, data []byte) (ESReindexTaskStatus, error) {
	var raw struct {
		Completed bool `json:"completed"`
		Task      struct {
			RunningTimeInNanos int64 `json:"running_time_in_nanos"`
			Status             struct {
				Total            int64 `json:"total"`
				Created          int64 `json:"created"`
				Updated          int64 `json:"updated"`
				Noops            int64 `json:"noops"`
				VersionConflicts int64 `json:"version_conflicts"`
			} `json:"status"`
		} `json:"task"`
		Response *struct {
			Took             int64             `json:"took"`
			Total            int64             `json:"total"`
			Created          int64             `json:"created"`
			Updated          int64             `json:"updated"`
			Noops            int64             `json:"noops"`
			VersionConflicts int64             `json:"version_conflicts"`
			Failures         []json.RawMessage `json:"failures"`
		} `json:"response"`
		Error any `json:"error"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return ESReindexTaskStatus{}, fmt.Errorf("decode task status failed: %w", err)
	}

	out := ESReindexTaskStatus{
		TaskID:           taskID,
		Completed:        raw.Completed,
		Total:            raw.Task.Status.Total,
		Created:          raw.Task.Status.Created,
		Updated:          raw.Task.Status.Updated,
		Noops:            raw.Task.Status.Noops,
		VersionConflicts: raw.Task.Status.VersionConflicts,
		RunningTimeMs:    raw.Task.RunningTimeInNanos / 1_000_000,
	}
	if raw.Response != nil {
		out.TookMs = raw.Response.Took
		out.Total = raw.Response.Total
		out.Created = raw.Response.Created
		out.Updated = raw.Response.Updated
		out.Noops = raw.Response.Noops
		out.VersionConflicts = raw.Response.VersionConflicts
		out.Failures = len(raw.Response.Failures)
	}
	if raw.Error != nil {
		out.Error = extractESTaskError(raw.Error)
	}
	return out, nil
}

func extractESTaskError(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case map[string]any:
		if reason, ok := v["reason"].(string); ok && reason != "" {
			if typ, ok := v["type"].(string); ok && typ != "" {
				return typ + ": " + reason
			}
			return reason
		}
		if b, err := json.Marshal(v); err == nil {
			return string(b)
		}
	}
	return fmt.Sprint(raw)
}

func esCancelTask(ctx context.Context, client esHTTPClient, taskID string) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return errors.New("invalid taskID: task id is required")
	}
	path := "/_tasks/" + url.PathEscape(taskID) + "/_cancel"
	status, data, err := client.Do(ctx, http.MethodPost, path, nil)
	if err != nil {
		return fmt.Errorf("cancel task failed: %w", err)
	}
	if status == http.StatusNotFound {
		return fmt.Errorf("task not found: %s", taskID)
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("elasticsearch HTTP %d: %s", status, compactESError(data))
	}
	return nil
}
