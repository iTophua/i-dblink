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

// ==================== CouchDB 请求/响应模型 ====================

type CouchDBDatabaseInfo struct {
	Name        string `json:"name"`
	DocCount    int64  `json:"doc_count"`
	DocDelCount int64  `json:"doc_del_count"`
	DiskSize    int64  `json:"disk_size"`
	IsSystem    bool   `json:"is_system"`
}

type CouchDBListDocsRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Prefix       string `json:"prefix,omitempty"`
	Skip         int    `json:"skip,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

type CouchDBDocument struct {
	ID      string         `json:"id"`
	Rev     string         `json:"rev,omitempty"`
	Doc     map[string]any `json:"doc"`
	DocJSON string         `json:"doc_json"`
}

type CouchDBDocsResponse struct {
	Documents       []CouchDBDocument `json:"documents"`
	Columns         []string          `json:"columns"`
	Total           int64             `json:"total"`
	ExecutionTimeMs int64             `json:"execution_time_ms"`
	Error           string            `json:"error,omitempty"`
}

type CouchDBFindRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	QueryJSON    string `json:"query_json"` // Mango JSON: {"selector": {...}, "limit": 20, "skip": 0, "sort": [...]}
}

type CouchDBPutDocRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	DocID        string `json:"doc_id,omitempty"`
	BodyJSON     string `json:"body_json"`
}

type CouchDBPutDocResponse struct {
	ID    string `json:"id"`
	Rev   string `json:"rev"`
	Error string `json:"error,omitempty"`
}

type CouchDBDeleteDocRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	DocID        string `json:"doc_id"`
	Rev          string `json:"rev"`
}

type CouchDBDatabaseOpRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
}

type CouchDBRequestPayload struct {
	ConnectionID string `json:"connection_id"`
	Method       string `json:"method"`
	Path         string `json:"path"`
	Body         string `json:"body,omitempty"`
}

type CouchDBRequestResponse struct {
	StatusCode      int    `json:"status_code"`
	Body            string `json:"body"`
	ExecutionTimeMs int64  `json:"execution_time_ms"`
	Error           string `json:"error,omitempty"`
}

// ==================== 内部工具 ====================

func parseCouchDBError(status int, body []byte) string {
	var errObj struct {
		Error  string `json:"error"`
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(body, &errObj); err == nil && (errObj.Error != "" || errObj.Reason != "") {
		if errObj.Reason != "" {
			return fmt.Sprintf("HTTP %d %s: %s", status, errObj.Error, errObj.Reason)
		}
		return fmt.Sprintf("HTTP %d %s", status, errObj.Error)
	}
	text := strings.TrimSpace(string(body))
	if len(text) > 300 {
		text = text[:300] + "..."
	}
	return fmt.Sprintf("HTTP %d: %s", status, text)
}

func collectCouchDocColumns(docs []CouchDBDocument) []string {
	seen := map[string]struct{}{"_id": {}, "_rev": {}}
	extras := []string{}
	for _, d := range docs {
		for k := range d.Doc {
			if _, ok := seen[k]; !ok {
				seen[k] = struct{}{}
				extras = append(extras, k)
			}
		}
	}
	sort.Strings(extras)
	cols := []string{"_id", "_rev"}
	return append(cols, extras...)
}

func (h *Handler) couchdbListDatabaseNames(ctx context.Context, connectionID string) ([]string, error) {
	client, err := h.mgr.GetCouchDB(connectionID)
	if err != nil {
		return nil, err
	}
	status, body, err := client.Do(ctx, http.MethodGet, "/_all_dbs", nil)
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, fmt.Errorf("%s", parseCouchDBError(status, body))
	}
	var names []string
	if err := json.Unmarshal(body, &names); err != nil {
		return nil, err
	}
	sort.Strings(names)
	return names, nil
}

// ==================== CouchDB HTTP Handlers ====================

func (h *Handler) CouchDBListDatabases(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	names, err := h.couchdbListDatabaseNames(ctx, req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	infoByName := make(map[string]CouchDBDatabaseInfo, len(names))
	for _, n := range names {
		infoByName[n] = CouchDBDatabaseInfo{
			Name:     n,
			IsSystem: strings.HasPrefix(n, "_"),
		}
	}

	// CouchDB 2.2+ 支持批量 /_dbs_info 获取每个库的文档数和磁盘大小
	if len(names) > 0 {
		payload, _ := json.Marshal(map[string]any{"keys": names})
		st, b, err := client.Do(ctx, http.MethodPost, "/_dbs_info", payload)
		if err == nil && st < 400 {
			var entries []struct {
				Key  string `json:"key"`
				Info *struct {
					DocCount    int64 `json:"doc_count"`
					DocDelCount int64 `json:"doc_del_count"`
					Sizes       struct {
						File int64 `json:"file"`
					} `json:"sizes"`
				} `json:"info"`
			}
			if json.Unmarshal(b, &entries) == nil {
				for _, e := range entries {
					if e.Info != nil {
						cur := infoByName[e.Key]
						cur.DocCount = e.Info.DocCount
						cur.DocDelCount = e.Info.DocDelCount
						cur.DiskSize = e.Info.Sizes.File
						infoByName[e.Key] = cur
					}
				}
			}
		}
	}

	result := make([]CouchDBDatabaseInfo, 0, len(names))
	for _, n := range names {
		result = append(result, infoByName[n])
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}

func (h *Handler) CouchDBCreateDatabase(w http.ResponseWriter, r *http.Request) {
	var req CouchDBDatabaseOpRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	dbName := strings.TrimSpace(req.Database)
	if dbName == "" {
		writeJSONError(w, "database name is required")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodPut, "/"+url.PathEscape(dbName), nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) CouchDBDeleteDatabase(w http.ResponseWriter, r *http.Request) {
	var req CouchDBDatabaseOpRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	dbName := strings.TrimSpace(req.Database)
	if dbName == "" {
		writeJSONError(w, "database name is required")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	status, body, err := client.Do(ctx, http.MethodDelete, "/"+url.PathEscape(dbName), nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) CouchDBListDocs(w http.ResponseWriter, r *http.Request) {
	var req CouchDBListDocsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	limit := req.Limit
	if limit <= 0 || limit > 500 {
		limit = 20
	}
	skip := req.Skip
	if skip < 0 {
		skip = 0
	}

	params := url.Values{}
	params.Set("include_docs", "true")
	params.Set("limit", strconv.Itoa(limit))
	params.Set("skip", strconv.Itoa(skip))
	if prefix := strings.TrimSpace(req.Prefix); prefix != "" {
		sk, _ := json.Marshal(prefix)
		ek, _ := json.Marshal(prefix + "\ufff0")
		params.Set("startkey", string(sk))
		params.Set("endkey", string(ek))
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	start := time.Now()
	endpoint := fmt.Sprintf("/%s/_all_docs?%s", url.PathEscape(req.Database), params.Encode())
	status, body, err := client.Do(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}

	var parsed struct {
		TotalRows int64 `json:"total_rows"`
		Rows      []struct {
			ID    string         `json:"id"`
			Value map[string]any `json:"value"`
			Doc   map[string]any `json:"doc"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		writeJSONError(w, "failed to parse CouchDB _all_docs response: "+err.Error())
		return
	}

	docs := make([]CouchDBDocument, 0, len(parsed.Rows))
	for _, row := range parsed.Rows {
		docMap := row.Doc
		if docMap == nil {
			docMap = map[string]any{"_id": row.ID}
		}
		rev, _ := docMap["_rev"].(string)
		if rev == "" && row.Value != nil {
			rev, _ = row.Value["rev"].(string)
		}
		pretty, _ := json.MarshalIndent(docMap, "", "  ")
		docs = append(docs, CouchDBDocument{
			ID:      row.ID,
			Rev:     rev,
			Doc:     docMap,
			DocJSON: string(pretty),
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(CouchDBDocsResponse{
		Documents:       docs,
		Columns:         collectCouchDocColumns(docs),
		Total:           parsed.TotalRows,
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	})
}

func (h *Handler) CouchDBFind(w http.ResponseWriter, r *http.Request) {
	var req CouchDBFindRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	q := strings.TrimSpace(req.QueryJSON)
	if q == "" {
		q = `{"selector":{},"limit":20}`
	}
	var rawObj map[string]any
	if err := json.Unmarshal([]byte(q), &rawObj); err != nil {
		writeJSONError(w, "invalid Mango JSON query: "+err.Error())
		return
	}
	if _, hasSelector := rawObj["selector"]; !hasSelector {
		// 便捷用法：用户直接写 {"type":"user"} 时自动包一层 {"selector": ...}
		rawObj = map[string]any{"selector": rawObj, "limit": 20}
	}
	payload, _ := json.Marshal(rawObj)

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	start := time.Now()
	endpoint := fmt.Sprintf("/%s/_find", url.PathEscape(req.Database))
	status, body, err := client.Do(ctx, http.MethodPost, endpoint, payload)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}

	var parsed struct {
		Docs []map[string]any `json:"docs"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		writeJSONError(w, "failed to parse CouchDB _find response: "+err.Error())
		return
	}

	docs := make([]CouchDBDocument, 0, len(parsed.Docs))
	for _, docMap := range parsed.Docs {
		id, _ := docMap["_id"].(string)
		rev, _ := docMap["_rev"].(string)
		pretty, _ := json.MarshalIndent(docMap, "", "  ")
		docs = append(docs, CouchDBDocument{
			ID:      id,
			Rev:     rev,
			Doc:     docMap,
			DocJSON: string(pretty),
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(CouchDBDocsResponse{
		Documents:       docs,
		Columns:         collectCouchDocColumns(docs),
		Total:           int64(len(docs)),
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	})
}

func (h *Handler) CouchDBPutDoc(w http.ResponseWriter, r *http.Request) {
	var req CouchDBPutDocRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	var docMap map[string]any
	if err := json.Unmarshal([]byte(req.BodyJSON), &docMap); err != nil {
		writeJSONError(w, "invalid JSON document: "+err.Error())
		return
	}
	docID := strings.TrimSpace(req.DocID)
	if docID == "" {
		if id, ok := docMap["_id"].(string); ok {
			docID = strings.TrimSpace(id)
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	var status int
	var body []byte
	if docID != "" {
		status, body, err = client.Do(ctx, http.MethodPut, fmt.Sprintf("/%s/%s", url.PathEscape(req.Database), url.PathEscape(docID)), []byte(req.BodyJSON))
	} else {
		status, body, err = client.Do(ctx, http.MethodPost, "/"+url.PathEscape(req.Database), []byte(req.BodyJSON))
	}
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}
	var resp CouchDBPutDocResponse
	_ = json.Unmarshal(body, &resp)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) CouchDBDeleteDoc(w http.ResponseWriter, r *http.Request) {
	var req CouchDBDeleteDocRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	endpoint := fmt.Sprintf("/%s/%s?rev=%s", url.PathEscape(req.Database), url.PathEscape(req.DocID), url.QueryEscape(req.Rev))
	status, body, err := client.Do(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if status >= 400 {
		writeJSONError(w, parseCouchDBError(status, body))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) CouchDBRequest(w http.ResponseWriter, r *http.Request) {
	var req CouchDBRequestPayload
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetCouchDB(req.ConnectionID)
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
	resp := CouchDBRequestResponse{
		StatusCode:      status,
		Body:            pretty,
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	}
	if status >= 400 {
		resp.Error = parseCouchDBError(status, body)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// ==================== ServerInfo / ServerStatus / 只读校验 ====================

func (h *Handler) couchdbGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetCouchDB(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	status, body, err := client.Do(ctx, http.MethodGet, "/", nil)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	if status >= 400 {
		return ServerInfoResponse{}, fmt.Errorf("%s", parseCouchDBError(status, body))
	}
	var root struct {
		Version string `json:"version"`
		Vendor  struct {
			Name string `json:"name"`
		} `json:"vendor"`
	}
	_ = json.Unmarshal(body, &root)
	return ServerInfoResponse{
		ServerType:   "couchdb",
		Version:      root.Version,
		CharacterSet: "UTF-8",
	}, nil
}

func (h *Handler) couchdbGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetCouchDB(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	info, err := h.couchdbGetServerInfo(ctx, connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	vars := map[string]string{}
	if dbs, dErr := h.couchdbListDatabaseNames(ctx, connectionID); dErr == nil {
		vars["databases"] = strconv.Itoa(len(dbs))
	}
	uptime := "-"
	if st, body, err := client.Do(ctx, http.MethodGet, "/_node/_local/_system", nil); err == nil && st < 400 {
		var sys struct {
			Uptime       int64 `json:"uptime"`
			ProcessCount int   `json:"process_count"`
			Memory       struct {
				Total int64 `json:"total"`
			} `json:"memory"`
		}
		if json.Unmarshal(body, &sys) == nil {
			if sys.Uptime > 0 {
				uptime = formatUptime(strconv.FormatInt(sys.Uptime, 10))
			}
			vars["erlang_processes"] = strconv.Itoa(sys.ProcessCount)
			vars["memory_total"] = formatBytesIEC(sys.Memory.Total)
		}
	}
	return ServerStatus{
		Version:   info.Version,
		Uptime:    uptime,
		Variables: vars,
	}, nil
}

// IsReadOnlyCouchDBRequest 判定 CouchDB HTTP 请求是否只读。
func IsReadOnlyCouchDBRequest(method, path string) bool {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == http.MethodGet || m == http.MethodHead {
		return true
	}
	if m == http.MethodPost {
		clean := strings.Split(strings.TrimSpace(path), "?")[0]
		return strings.HasSuffix(clean, "/_find") ||
			strings.HasSuffix(clean, "/_explain") ||
			strings.HasSuffix(clean, "/_all_docs") ||
			strings.HasSuffix(clean, "/_dbs_info") ||
			strings.Contains(clean, "/_view/")
	}
	return false
}
