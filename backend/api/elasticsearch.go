package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"idblink/backend/models"
)

// ESIndexInfo 单个 Elasticsearch 索引概要
type ESIndexInfo struct {
	Index     string `json:"index"`
	Health    string `json:"health"`
	Status    string `json:"status"`
	DocsCount int64  `json:"docs_count"`
	StoreSize string `json:"store_size"`
	PriShards int    `json:"pri_shards"`
	RepShards int    `json:"rep_shards"`
	IsSystem  bool   `json:"is_system"`
}

// ESDocument 检索命中的文档
type ESDocument struct {
	ID         string         `json:"id"`
	Index      string         `json:"index"`
	Score      float64        `json:"score"`
	SourceJSON string         `json:"source_json"`
	Source     map[string]any `json:"source"`
}

// ESSearchRequest 文档搜索请求
type ESSearchRequest struct {
	ConnectionID string `json:"connection_id"`
	Index        string `json:"index"`
	QueryJSON    string `json:"query_json,omitempty"` // 完整 DSL 或仅 query 对象；留空为 match_all
	From         int    `json:"from"`
	Size         int    `json:"size"`
}

// ESSearchResponse 搜索响应
type ESSearchResponse struct {
	Hits            []ESDocument `json:"hits"`
	Columns         []string     `json:"columns"`
	Total           int64        `json:"total"`
	TookMs          int64        `json:"took_ms"`
	ExecutionTimeMs int64        `json:"execution_time_ms"`
	Error           string       `json:"error,omitempty"`
}

// ESMappingField 扁平化后的 Mapping 字段
type ESMappingField struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

// ESMappingResponse 索引 Mapping 与 Settings 响应
type ESMappingResponse struct {
	Index        string           `json:"index"`
	MappingJSON  string           `json:"mapping_json"`
	SettingsJSON string           `json:"settings_json"`
	Fields       []ESMappingField `json:"fields"`
	Error        string           `json:"error,omitempty"`
}

// ESRequestPayload 通用 REST / Query DSL 请求
type ESRequestPayload struct {
	ConnectionID string `json:"connection_id"`
	Method       string `json:"method"`
	Path         string `json:"path"`
	Body         string `json:"body,omitempty"`
}

// ESRequestResponse REST 控制台响应
type ESRequestResponse struct {
	StatusCode      int    `json:"status_code"`
	Body            string `json:"body"`
	ExecutionTimeMs int64  `json:"execution_time_ms"`
	Error           string `json:"error,omitempty"`
}

// ─── HTTP Handlers ───

func (h *Handler) ESListIndices(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	indices, err := h.esListIndices(ctx, req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(indices)
}

func (h *Handler) ESSearch(w http.ResponseWriter, r *http.Request) {
	var req ESSearchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	resp := h.esSearch(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) ESGetMapping(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Index        string `json:"index"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	resp := h.esGetMapping(ctx, req.ConnectionID, req.Index)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) ESPutDocument(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Index        string `json:"index"`
		DocID        string `json:"doc_id,omitempty"`
		BodyJSON     string `json:"body_json"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if req.Index == "" || strings.TrimSpace(req.BodyJSON) == "" {
		writeJSONError(w, "index and body_json are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	method := http.MethodPost
	path := fmt.Sprintf("/%s/_doc?refresh=wait_for", url.PathEscape(req.Index))
	if strings.TrimSpace(req.DocID) != "" {
		method = http.MethodPut
		path = fmt.Sprintf("/%s/_doc/%s?refresh=wait_for", url.PathEscape(req.Index), url.PathEscape(strings.TrimSpace(req.DocID)))
	}
	status, data, err := client.Do(ctx, method, path, strings.NewReader(req.BodyJSON))
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status < 200 || status >= 300 {
		writeJSONError(w, fmt.Sprintf("Elasticsearch HTTP %d: %s", status, compactESError(data)))
		return
	}
	var out struct {
		ID string `json:"_id"`
	}
	_ = json.Unmarshal(data, &out)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"id": out.ID})
}

func (h *Handler) ESDeleteDocument(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Index        string `json:"index"`
		DocID        string `json:"doc_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if req.Index == "" || req.DocID == "" {
		writeJSONError(w, "index and doc_id are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	path := fmt.Sprintf("/%s/_doc/%s?refresh=wait_for", url.PathEscape(req.Index), url.PathEscape(req.DocID))
	status, data, err := client.Do(ctx, http.MethodDelete, path, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status < 200 || status >= 300 {
		writeJSONError(w, fmt.Sprintf("Elasticsearch HTTP %d: %s", status, compactESError(data)))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) ESCreateIndex(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Index        string `json:"index"`
		BodyJSON     string `json:"body_json,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if strings.TrimSpace(req.Index) == "" {
		writeJSONError(w, "index is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	var body io.Reader
	if strings.TrimSpace(req.BodyJSON) != "" {
		body = strings.NewReader(req.BodyJSON)
	}
	status, data, err := client.Do(ctx, http.MethodPut, "/"+url.PathEscape(strings.TrimSpace(req.Index)), body)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status < 200 || status >= 300 {
		writeJSONError(w, fmt.Sprintf("Elasticsearch HTTP %d: %s", status, compactESError(data)))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) ESDeleteIndex(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Index        string `json:"index"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if strings.TrimSpace(req.Index) == "" {
		writeJSONError(w, "index is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	status, data, err := client.Do(ctx, http.MethodDelete, "/"+url.PathEscape(strings.TrimSpace(req.Index)), nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status < 200 || status >= 300 {
		writeJSONError(w, fmt.Sprintf("Elasticsearch HTTP %d: %s", status, compactESError(data)))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) ESRequest(w http.ResponseWriter, r *http.Request) {
	var req ESRequestPayload
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	resp := h.esRequest(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// IsReadOnlyESRequest 判定 Elasticsearch REST 请求是否只读：GET / HEAD，以及 POST 的搜索类端点。
// method 的归一化与 esRequest 一致（空方法按 GET 处理）。
func IsReadOnlyESRequest(method, path string) bool {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = http.MethodGet
	}
	if m == http.MethodGet || m == http.MethodHead {
		return true
	}
	if m != http.MethodPost {
		return false
	}
	clean := strings.TrimRight(strings.Split(strings.TrimSpace(path), "?")[0], "/")
	for _, suffix := range []string{
		"/_search", "/_msearch", "/_count", "/_explain", "/_analyze",
		"/_validate/query", "/_mget", "/_search_shards", "/_field_caps", "/_terms_enum",
	} {
		if clean == suffix || strings.HasSuffix(clean, suffix) {
			return true
		}
	}
	return false
}

// ─── Core Implementation ───

func prettyJSONBytes(data []byte) string {
	var buf bytes.Buffer
	if json.Indent(&buf, data, "", "  ") == nil {
		return buf.String()
	}
	return string(data)
}

func compactESError(data []byte) string {
	var parsed struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(data, &parsed) == nil && parsed.Error != nil {
		if m, ok := parsed.Error.(map[string]any); ok {
			if reason, ok := m["reason"].(string); ok && reason != "" {
				return reason
			}
		}
		if s, ok := parsed.Error.(string); ok {
			return s
		}
	}
	s := strings.TrimSpace(string(data))
	if len(s) > 300 {
		return s[:300]
	}
	return s
}

func (h *Handler) esListIndices(ctx context.Context, connectionID string) ([]ESIndexInfo, error) {
	client, err := h.mgr.GetES(connectionID)
	if err != nil {
		return nil, err
	}
	status, data, err := client.Do(ctx, http.MethodGet, "/_cat/indices?format=json&h=index,health,status,docs.count,store.size,pri,rep", nil)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("Elasticsearch HTTP %d: %s", status, compactESError(data))
	}

	var raw []map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	out := make([]ESIndexInfo, 0, len(raw))
	for _, row := range raw {
		idx := fmt.Sprint(row["index"])
		docsCnt, _ := strconv.ParseInt(fmt.Sprint(row["docs.count"]), 10, 64)
		pri, _ := strconv.Atoi(fmt.Sprint(row["pri"]))
		rep, _ := strconv.Atoi(fmt.Sprint(row["rep"]))
		storeSize := ""
		if row["store.size"] != nil {
			storeSize = fmt.Sprint(row["store.size"])
		}
		out = append(out, ESIndexInfo{
			Index:     idx,
			Health:    fmt.Sprint(row["health"]),
			Status:    fmt.Sprint(row["status"]),
			DocsCount: docsCnt,
			StoreSize: storeSize,
			PriShards: pri,
			RepShards: rep,
			IsSystem:  strings.HasPrefix(idx, "."),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsSystem != out[j].IsSystem {
			return !out[i].IsSystem
		}
		return out[i].Index < out[j].Index
	})
	return out, nil
}

func (h *Handler) esListIndexNames(ctx context.Context, connectionID string) ([]string, error) {
	indices, err := h.esListIndices(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(indices))
	for _, item := range indices {
		if !item.IsSystem {
			names = append(names, item.Index)
		}
	}
	if len(names) == 0 {
		for _, item := range indices {
			names = append(names, item.Index)
		}
	}
	return names, nil
}

func (h *Handler) esSearch(ctx context.Context, req ESSearchRequest) ESSearchResponse {
	start := time.Now()
	if strings.TrimSpace(req.Index) == "" {
		return ESSearchResponse{Hits: []ESDocument{}, Columns: []string{}, Error: "index is required"}
	}
	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		return ESSearchResponse{Hits: []ESDocument{}, Columns: []string{}, Error: err.Error()}
	}

	size := req.Size
	if size <= 0 {
		size = 20
	}
	if size > 500 {
		size = 500
	}
	from := req.From
	if from < 0 {
		from = 0
	}

	bodyMap := map[string]any{
		"from":  from,
		"size":  size,
		"query": map[string]any{"match_all": map[string]any{}},
	}
	if qRaw := strings.TrimSpace(req.QueryJSON); qRaw != "" && qRaw != "{}" {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(qRaw), &parsed); err != nil {
			return ESSearchResponse{Hits: []ESDocument{}, Columns: []string{}, Error: "invalid query JSON: " + err.Error()}
		}
		// 若用户直接写了完整 DSL（含 query / sort / aggs 等）直接沿用，否则包进 query 字段
		if _, hasQuery := parsed["query"]; hasQuery || parsed["sort"] != nil || parsed["aggs"] != nil {
			for k, v := range parsed {
				bodyMap[k] = v
			}
		} else {
			bodyMap["query"] = parsed
		}
	}

	payload, _ := json.Marshal(bodyMap)
	path := fmt.Sprintf("/%s/_search", url.PathEscape(req.Index))
	status, data, err := client.Do(ctx, http.MethodPost, path, bytes.NewReader(payload))
	elapsed := time.Since(start).Milliseconds()
	if err != nil {
		return ESSearchResponse{Hits: []ESDocument{}, Columns: []string{}, ExecutionTimeMs: elapsed, Error: err.Error()}
	}
	if status < 200 || status >= 300 {
		return ESSearchResponse{
			Hits:            []ESDocument{},
			Columns:         []string{},
			ExecutionTimeMs: elapsed,
			Error:           fmt.Sprintf("Elasticsearch HTTP %d: %s", status, compactESError(data)),
		}
	}

	var parsed struct {
		Took int64 `json:"took"`
		Hits struct {
			Total any `json:"total"`
			Hits  []struct {
				ID     string          `json:"_id"`
				Index  string          `json:"_index"`
				Score  float64         `json:"_score"`
				Source json.RawMessage `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return ESSearchResponse{Hits: []ESDocument{}, Columns: []string{}, ExecutionTimeMs: elapsed, Error: err.Error()}
	}

	var total int64
	switch tv := parsed.Hits.Total.(type) {
	case float64:
		total = int64(tv)
	case map[string]any:
		if v, ok := tv["value"].(float64); ok {
			total = int64(v)
		}
	}

	colSet := make(map[string]struct{})
	hits := make([]ESDocument, 0, len(parsed.Hits.Hits))
	for _, hit := range parsed.Hits.Hits {
		var src map[string]any
		_ = json.Unmarshal(hit.Source, &src)
		if src == nil {
			src = map[string]any{}
		}
		for k := range src {
			colSet[k] = struct{}{}
		}
		hits = append(hits, ESDocument{
			ID:         hit.ID,
			Index:      hit.Index,
			Score:      hit.Score,
			SourceJSON: prettyJSONBytes(hit.Source),
			Source:     src,
		})
	}
	cols := make([]string, 0, len(colSet))
	for k := range colSet {
		cols = append(cols, k)
	}
	sort.Strings(cols)
	cols = append([]string{"_id"}, cols...)

	return ESSearchResponse{
		Hits:            hits,
		Columns:         cols,
		Total:           total,
		TookMs:          parsed.Took,
		ExecutionTimeMs: elapsed,
	}
}

func flattenESMappingProps(prefix string, props map[string]any, out *[]ESMappingField) {
	keys := make([]string, 0, len(props))
	for k := range props {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		full := k
		if prefix != "" {
			full = prefix + "." + k
		}
		m, ok := props[k].(map[string]any)
		if !ok {
			continue
		}
		ft := "object"
		if tStr, ok := m["type"].(string); ok && tStr != "" {
			ft = tStr
		}
		*out = append(*out, ESMappingField{Name: full, Type: ft})
		if sub, ok := m["properties"].(map[string]any); ok {
			flattenESMappingProps(full, sub, out)
		}
	}
}

func (h *Handler) esGetMapping(ctx context.Context, connectionID, index string) ESMappingResponse {
	if strings.TrimSpace(index) == "" {
		return ESMappingResponse{Fields: []ESMappingField{}, Error: "index is required"}
	}
	client, err := h.mgr.GetES(connectionID)
	if err != nil {
		return ESMappingResponse{Index: index, Fields: []ESMappingField{}, Error: err.Error()}
	}
	escIdx := url.PathEscape(index)
	status, mapData, err := client.Do(ctx, http.MethodGet, "/"+escIdx+"/_mapping", nil)
	if err != nil {
		return ESMappingResponse{Index: index, Fields: []ESMappingField{}, Error: err.Error()}
	}
	if status < 200 || status >= 300 {
		return ESMappingResponse{Index: index, Fields: []ESMappingField{}, Error: fmt.Sprintf("HTTP %d: %s", status, compactESError(mapData))}
	}

	_, setData, _ := client.Do(ctx, http.MethodGet, "/"+escIdx+"/_settings", nil)

	fields := make([]ESMappingField, 0)
	var parsed map[string]any
	if json.Unmarshal(mapData, &parsed) == nil {
		for _, idxVal := range parsed {
			idxObj, ok := idxVal.(map[string]any)
			if !ok {
				continue
			}
			mappings, ok := idxObj["mappings"].(map[string]any)
			if !ok {
				continue
			}
			if props, ok := mappings["properties"].(map[string]any); ok {
				flattenESMappingProps("", props, &fields)
			}
		}
	}

	return ESMappingResponse{
		Index:        index,
		MappingJSON:  prettyJSONBytes(mapData),
		SettingsJSON: prettyJSONBytes(setData),
		Fields:       fields,
	}
}

func (h *Handler) esRequest(ctx context.Context, req ESRequestPayload) ESRequestResponse {
	start := time.Now()
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}
	path := strings.TrimSpace(req.Path)
	if path == "" {
		path = "/"
	}
	client, err := h.mgr.GetES(req.ConnectionID)
	if err != nil {
		return ESRequestResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
	}

	var body io.Reader
	if strings.TrimSpace(req.Body) != "" {
		body = strings.NewReader(req.Body)
	}
	status, data, err := client.Do(ctx, method, path, body)
	elapsed := time.Since(start).Milliseconds()
	if err != nil {
		return ESRequestResponse{Error: err.Error(), ExecutionTimeMs: elapsed}
	}
	return ESRequestResponse{
		StatusCode:      status,
		Body:            prettyJSONBytes(data),
		ExecutionTimeMs: elapsed,
	}
}

// ─── 兼容标准 serverinfo / server_status ───

func (h *Handler) esGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetES(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	status, data, err := client.Do(ctx, http.MethodGet, "/", nil)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	if status < 200 || status >= 300 {
		return ServerInfoResponse{}, fmt.Errorf("HTTP %d: %s", status, compactESError(data))
	}
	var root struct {
		ClusterName string `json:"cluster_name"`
		Version     struct {
			Number       string `json:"number"`
			Distribution string `json:"distribution"`
		} `json:"version"`
	}
	_ = json.Unmarshal(data, &root)
	ver := root.Version.Number
	if root.ClusterName != "" {
		ver = fmt.Sprintf("%s (%s)", ver, root.ClusterName)
	}
	return ServerInfoResponse{
		ServerType:   "elasticsearch",
		Version:      ver,
		CharacterSet: "UTF-8",
	}, nil
}

func (h *Handler) esGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	info, err := h.esGetServerInfo(ctx, connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	client, err := h.mgr.GetES(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	vars := map[string]string{}
	if status, data, err := client.Do(ctx, http.MethodGet, "/_cluster/health", nil); err == nil && status >= 200 && status < 300 {
		var health map[string]any
		if json.Unmarshal(data, &health) == nil {
			for _, k := range []string{"cluster_name", "status", "number_of_nodes", "active_primary_shards", "active_shards", "unassigned_shards"} {
				if v, ok := health[k]; ok {
					vars[k] = fmt.Sprint(v)
				}
			}
		}
	}
	return ServerStatus{
		Version:   info.Version,
		Variables: vars,
	}, nil
}
