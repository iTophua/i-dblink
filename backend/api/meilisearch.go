package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ==================== Meilisearch 请求/响应模型 ====================

type MeiliIndexInfo struct {
	UID               string `json:"uid"`
	PrimaryKey        string `json:"primary_key,omitempty"`
	NumberOfDocuments int64  `json:"number_of_documents"`
	IsIndexing        bool   `json:"is_indexing"`
	CreatedAt         string `json:"created_at,omitempty"`
	UpdatedAt         string `json:"updated_at,omitempty"`
}

type MeiliCreateIndexRequest struct {
	ConnectionID string `json:"connection_id"`
	UID          string `json:"uid"`
	PrimaryKey   string `json:"primary_key,omitempty"`
}

type MeiliDeleteIndexRequest struct {
	ConnectionID string `json:"connection_id"`
	UID          string `json:"uid"`
}

type MeiliSearchRequest struct {
	ConnectionID string   `json:"connection_id"`
	Index        string   `json:"index"`
	Query        string   `json:"query,omitempty"`
	Filter       string   `json:"filter,omitempty"`
	Sort         []string `json:"sort,omitempty"`
	Offset       int      `json:"offset,omitempty"`
	Limit        int      `json:"limit,omitempty"`
}

type MeiliHit struct {
	ID      string         `json:"id"`
	Doc     map[string]any `json:"doc"`
	DocJSON string         `json:"doc_json"`
}

type MeiliSearchResponse struct {
	Hits               []MeiliHit `json:"hits"`
	Columns            []string   `json:"columns"`
	EstimatedTotalHits int64      `json:"estimated_total_hits"`
	ProcessingTimeMs   int64      `json:"processing_time_ms"`
	ExecutionTimeMs    int64      `json:"execution_time_ms"`
	Error              string     `json:"error,omitempty"`
}

type MeiliPutDocumentsRequest struct {
	ConnectionID  string `json:"connection_id"`
	Index         string `json:"index"`
	DocumentsJSON string `json:"documents_json"` // 单个 JSON 对象或对象数组
	PrimaryKey    string `json:"primary_key,omitempty"`
}

type MeiliDeleteDocumentRequest struct {
	ConnectionID string `json:"connection_id"`
	Index        string `json:"index"`
	DocID        string `json:"doc_id"`
}

type MeiliSettingsRequest struct {
	ConnectionID string `json:"connection_id"`
	Index        string `json:"index"`
	SettingsJSON string `json:"settings_json,omitempty"`
}

type MeiliRequestPayload struct {
	ConnectionID string `json:"connection_id"`
	Method       string `json:"method"`
	Path         string `json:"path"`
	Body         string `json:"body,omitempty"`
}

type MeiliRequestResponse struct {
	StatusCode      int    `json:"status_code"`
	Body            string `json:"body"`
	ExecutionTimeMs int64  `json:"execution_time_ms"`
	Error           string `json:"error,omitempty"`
}

// ==================== 内部工具 ====================

func parseMeiliError(status int, body []byte) string {
	var errObj struct {
		Message string `json:"message"`
		Code    string `json:"code"`
	}
	if err := json.Unmarshal(body, &errObj); err == nil && errObj.Message != "" {
		if errObj.Code != "" {
			return fmt.Sprintf("HTTP %d (%s): %s", status, errObj.Code, errObj.Message)
		}
		return fmt.Sprintf("HTTP %d: %s", status, errObj.Message)
	}
	text := strings.TrimSpace(string(body))
	if len(text) > 300 {
		text = text[:300] + "..."
	}
	return fmt.Sprintf("HTTP %d: %s", status, text)
}

func extractMeiliTaskUID(body []byte) int64 {
	var task struct {
		TaskUID int64 `json:"taskUid"`
		UID     int64 `json:"uid"`
	}
	if json.Unmarshal(body, &task) == nil {
		if task.TaskUID > 0 {
			return task.TaskUID
		}
		if task.UID > 0 {
			return task.UID
		}
	}
	return -1
}

func (h *Handler) meiliListIndexInfos(ctx context.Context, connectionID string) ([]MeiliIndexInfo, error) {
	client, err := h.mgr.GetMeilisearch(connectionID)
	if err != nil {
		return nil, err
	}
	status, body, err := client.Do(ctx, http.MethodGet, "/indexes?limit=200", nil)
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, fmt.Errorf("%s", parseMeiliError(status, body))
	}
	var parsed struct {
		Results []struct {
			UID        string `json:"uid"`
			PrimaryKey string `json:"primaryKey"`
			CreatedAt  string `json:"createdAt"`
			UpdatedAt  string `json:"updatedAt"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}

	// 附带每个索引的文档数与构建状态
	statsMap := map[string]struct {
		NumberOfDocuments int64 `json:"numberOfDocuments"`
		IsIndexing        bool  `json:"isIndexing"`
	}{}
	if st, sBody, sErr := client.Do(ctx, http.MethodGet, "/stats", nil); sErr == nil && st < 400 {
		var globalStats struct {
			Indexes map[string]struct {
				NumberOfDocuments int64 `json:"numberOfDocuments"`
				IsIndexing        bool  `json:"isIndexing"`
			} `json:"indexes"`
		}
		if json.Unmarshal(sBody, &globalStats) == nil && globalStats.Indexes != nil {
			statsMap = globalStats.Indexes
		}
	}

	out := make([]MeiliIndexInfo, 0, len(parsed.Results))
	for _, r := range parsed.Results {
		st := statsMap[r.UID]
		out = append(out, MeiliIndexInfo{
			UID:               r.UID,
			PrimaryKey:        r.PrimaryKey,
			NumberOfDocuments: st.NumberOfDocuments,
			IsIndexing:        st.IsIndexing,
			CreatedAt:         r.CreatedAt,
			UpdatedAt:         r.UpdatedAt,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UID < out[j].UID })
	return out, nil
}

func (h *Handler) meiliListIndexNames(ctx context.Context, connectionID string) ([]string, error) {
	infos, err := h.meiliListIndexInfos(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(infos))
	for _, info := range infos {
		names = append(names, info.UID)
	}
	return names, nil
}

// ==================== Meilisearch HTTP Handlers ====================

func (h *Handler) MeiliListIndices(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	infos, err := h.meiliListIndexInfos(ctx, req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(infos)
}

func (h *Handler) MeiliCreateIndex(w http.ResponseWriter, r *http.Request) {
	var req MeiliCreateIndexRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	uid := strings.TrimSpace(req.UID)
	if uid == "" {
		writeJSONError(w, "index uid is required")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	payloadMap := map[string]any{"uid": uid}
	if pk := strings.TrimSpace(req.PrimaryKey); pk != "" {
		payloadMap["primaryKey"] = pk
	}
	payload, _ := json.Marshal(payloadMap)

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodPost, "/indexes", payload)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	if uid := extractMeiliTaskUID(body); uid >= 0 {
		if err := client.WaitTask(ctx, uid); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MeiliDeleteIndex(w http.ResponseWriter, r *http.Request) {
	var req MeiliDeleteIndexRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	uid := strings.TrimSpace(req.UID)
	if uid == "" {
		writeJSONError(w, "index uid is required")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodDelete, "/indexes/"+url.PathEscape(uid), nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	if taskUID := extractMeiliTaskUID(body); taskUID >= 0 {
		if err := client.WaitTask(ctx, taskUID); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MeiliSearch(w http.ResponseWriter, r *http.Request) {
	var req MeiliSearchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	limit := req.Limit
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	offset := req.Offset
	if offset < 0 {
		offset = 0
	}
	bodyMap := map[string]any{
		"q":      req.Query,
		"limit":  limit,
		"offset": offset,
	}
	if f := strings.TrimSpace(req.Filter); f != "" {
		bodyMap["filter"] = f
	}
	if len(req.Sort) > 0 {
		bodyMap["sort"] = req.Sort
	}
	payload, _ := json.Marshal(bodyMap)

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	start := time.Now()
	endpoint := fmt.Sprintf("/indexes/%s/search", url.PathEscape(req.Index))
	status, body, err := client.Do(ctx, http.MethodPost, endpoint, payload)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}

	var parsed struct {
		Hits               []map[string]any `json:"hits"`
		EstimatedTotalHits int64            `json:"estimatedTotalHits"`
		TotalHits          int64            `json:"totalHits"`
		ProcessingTimeMs   int64            `json:"processingTimeMs"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		writeJSONError(w, "failed to parse Meilisearch search response: "+err.Error())
		return
	}

	colSet := make(map[string]struct{})
	hits := make([]MeiliHit, 0, len(parsed.Hits))
	for i, doc := range parsed.Hits {
		for k := range doc {
			colSet[k] = struct{}{}
		}
		idVal := ""
		if v, ok := doc["id"]; ok {
			idVal = fmt.Sprint(v)
		} else if v, ok := doc["_id"]; ok {
			idVal = fmt.Sprint(v)
		} else {
			idVal = strconv.Itoa(offset + i)
		}
		pretty, _ := json.MarshalIndent(doc, "", "  ")
		hits = append(hits, MeiliHit{
			ID:      idVal,
			Doc:     doc,
			DocJSON: string(pretty),
		})
	}
	cols := make([]string, 0, len(colSet))
	for k := range colSet {
		cols = append(cols, k)
	}
	sort.Strings(cols)
	// 把 id 列排在最前面更直观
	for i, c := range cols {
		if c == "id" && i > 0 {
			cols = append([]string{"id"}, append(cols[:i], cols[i+1:]...)...)
			break
		}
	}

	total := parsed.EstimatedTotalHits
	if parsed.TotalHits > total {
		total = parsed.TotalHits
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(MeiliSearchResponse{
		Hits:               hits,
		Columns:            cols,
		EstimatedTotalHits: total,
		ProcessingTimeMs:   parsed.ProcessingTimeMs,
		ExecutionTimeMs:    time.Since(start).Milliseconds(),
	})
}

func (h *Handler) MeiliPutDocuments(w http.ResponseWriter, r *http.Request) {
	var req MeiliPutDocumentsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	raw := strings.TrimSpace(req.DocumentsJSON)
	if raw == "" {
		writeJSONError(w, "documents_json is required")
		return
	}
	var check any
	if err := json.Unmarshal([]byte(raw), &check); err != nil {
		writeJSONError(w, "invalid JSON document(s): "+err.Error())
		return
	}
	endpoint := fmt.Sprintf("/indexes/%s/documents", url.PathEscape(req.Index))
	if pk := strings.TrimSpace(req.PrimaryKey); pk != "" {
		endpoint += "?primaryKey=" + url.QueryEscape(pk)
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodPost, endpoint, []byte(raw))
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	if taskUID := extractMeiliTaskUID(body); taskUID >= 0 {
		if err := client.WaitTask(ctx, taskUID); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MeiliDeleteDocument(w http.ResponseWriter, r *http.Request) {
	var req MeiliDeleteDocumentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	endpoint := fmt.Sprintf("/indexes/%s/documents/%s", url.PathEscape(req.Index), url.PathEscape(req.DocID))
	status, body, err := client.Do(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	if taskUID := extractMeiliTaskUID(body); taskUID >= 0 {
		if err := client.WaitTask(ctx, taskUID); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MeiliGetSettings(w http.ResponseWriter, r *http.Request) {
	var req MeiliSettingsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodGet, fmt.Sprintf("/indexes/%s/settings", url.PathEscape(req.Index)), nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	pretty := string(body)
	var js any
	if json.Unmarshal(body, &js) == nil {
		if formatted, mErr := json.MarshalIndent(js, "", "  "); mErr == nil {
			pretty = string(formatted)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{"settings_json": pretty})
}

func (h *Handler) MeiliUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var req MeiliSettingsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	var check map[string]any
	if err := json.Unmarshal([]byte(req.SettingsJSON), &check); err != nil {
		writeJSONError(w, "invalid settings JSON: "+err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodPatch, fmt.Sprintf("/indexes/%s/settings", url.PathEscape(req.Index)), []byte(req.SettingsJSON))
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseMeiliError(status, body))
		return
	}
	if taskUID := extractMeiliTaskUID(body); taskUID >= 0 {
		if err := client.WaitTask(ctx, taskUID); err != nil {
			writeJSONError(w, err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MeiliRequest(w http.ResponseWriter, r *http.Request) {
	var req MeiliRequestPayload
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMeilisearch(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	start := time.Now()
	status, body, err := client.Do(ctx, method, req.Path, []byte(req.Body))
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	pretty := string(body)
	var js any
	if json.Unmarshal(body, &js) == nil {
		if formatted, mErr := json.MarshalIndent(js, "", "  "); mErr == nil {
			pretty = string(formatted)
		}
	}
	resp := MeiliRequestResponse{
		StatusCode:      status,
		Body:            pretty,
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	}
	if status >= 400 {
		resp.Error = parseMeiliError(status, body)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// ==================== ServerInfo / ServerStatus / 只读校验 ====================

func (h *Handler) meiliGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetMeilisearch(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	status, body, err := client.Do(ctx, http.MethodGet, "/version", nil)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	if status >= 400 {
		return ServerInfoResponse{}, fmt.Errorf("%s", parseMeiliError(status, body))
	}
	var ver struct {
		PkgVersion string `json:"pkgVersion"`
	}
	_ = json.Unmarshal(body, &ver)
	return ServerInfoResponse{
		ServerType:   "meilisearch",
		Version:      ver.PkgVersion,
		CharacterSet: "UTF-8",
	}, nil
}

func (h *Handler) meiliGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetMeilisearch(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	info, err := h.meiliGetServerInfo(ctx, connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	vars := map[string]string{}
	if st, body, err := client.Do(ctx, http.MethodGet, "/stats", nil); err == nil && st < 400 {
		var stats struct {
			DatabaseSize int64  `json:"databaseSize"`
			LastUpdate   string `json:"lastUpdate"`
			Indexes      map[string]struct {
				NumberOfDocuments int64 `json:"numberOfDocuments"`
			} `json:"indexes"`
		}
		if json.Unmarshal(body, &stats) == nil {
			var totalDocs int64
			for _, idx := range stats.Indexes {
				totalDocs += idx.NumberOfDocuments
			}
			vars["database_size"] = formatBytesIEC(stats.DatabaseSize)
			vars["indexes"] = strconv.Itoa(len(stats.Indexes))
			vars["total_documents"] = strconv.FormatInt(totalDocs, 10)
			if stats.LastUpdate != "" {
				vars["last_update"] = stats.LastUpdate
			}
		}
	}
	return ServerStatus{
		Version:   info.Version,
		Uptime:    "-",
		Variables: vars,
	}, nil
}

// IsReadOnlyMeiliRequest 判定 Meilisearch HTTP 请求是否只读。
func IsReadOnlyMeiliRequest(method, path string) bool {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == http.MethodGet || m == http.MethodHead {
		return true
	}
	if m == http.MethodPost {
		clean := strings.Split(strings.TrimSpace(path), "?")[0]
		return strings.HasSuffix(clean, "/search") ||
			strings.HasSuffix(clean, "/multi-search") ||
			strings.HasSuffix(clean, "/facet-search") ||
			strings.HasSuffix(clean, "/documents/fetch")
	}
	return false
}
