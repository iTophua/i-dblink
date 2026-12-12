package api

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"idblink/backend/models"
)

// InfluxBucketInfo 单个 InfluxDB v2 Bucket 概要
type InfluxBucketInfo struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	OrgID            string `json:"org_id,omitempty"`
	Type             string `json:"type,omitempty"` // user | system
	RetentionSeconds int64  `json:"retention_seconds"`
}

// InfluxQueryRequest Flux 查询请求
type InfluxQueryRequest struct {
	ConnectionID string `json:"connection_id"`
	Query        string `json:"query"`
}

// InfluxQueryResponse Flux 查询结果（解析后的表格列/行 + 原始 CSV）
type InfluxQueryResponse struct {
	Columns         []string   `json:"columns"`
	Rows            [][]string `json:"rows"`
	RawCSV          string     `json:"raw_csv,omitempty"`
	ExecutionTimeMs int64      `json:"execution_time_ms"`
	Error           string     `json:"error,omitempty"`
}

// InfluxWriteRequest Line Protocol 写入请求
type InfluxWriteRequest struct {
	ConnectionID string `json:"connection_id"`
	Bucket       string `json:"bucket"`
	LineProtocol string `json:"line_protocol"`
	Precision    string `json:"precision,omitempty"` // ns | us | ms | s
}

// ─── HTTP Handlers ───

func (h *Handler) InfluxListBuckets(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	buckets, err := h.influxListBuckets(ctx, req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(buckets)
}

func (h *Handler) InfluxListMeasurements(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Bucket       string `json:"bucket"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if strings.TrimSpace(req.Bucket) == "" {
		writeJSONError(w, "bucket is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	escapedBucket := strings.ReplaceAll(req.Bucket, `"`, `\"`)
	flux := fmt.Sprintf("import \"influxdata/influxdb/schema\"\nschema.measurements(bucket: \"%s\")", escapedBucket)
	res := h.influxQuery(ctx, req.ConnectionID, flux)
	if res.Error != "" {
		writeJSONError(w, res.Error)
		return
	}

	valIdx := -1
	for i, c := range res.Columns {
		if c == "_value" {
			valIdx = i
			break
		}
	}
	var measurements []string
	if valIdx >= 0 {
		for _, row := range res.Rows {
			if valIdx < len(row) && row[valIdx] != "" {
				measurements = append(measurements, row[valIdx])
			}
		}
	}
	sort.Strings(measurements)
	if measurements == nil {
		measurements = []string{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(measurements)
}

func (h *Handler) InfluxQuery(w http.ResponseWriter, r *http.Request) {
	var req InfluxQueryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	resp := h.influxQuery(ctx, req.ConnectionID, req.Query)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) InfluxWrite(w http.ResponseWriter, r *http.Request) {
	var req InfluxWriteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	if err := h.influxWrite(ctx, req); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

// ─── Core Implementation ───

func (h *Handler) influxListBuckets(ctx context.Context, connectionID string) ([]InfluxBucketInfo, error) {
	client, err := h.mgr.GetInflux(connectionID)
	if err != nil {
		return nil, err
	}
	status, data, err := client.Do(ctx, http.MethodGet, "/api/v2/buckets?limit=100", "", "application/json", nil)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("InfluxDB HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}
	var parsed struct {
		Buckets []struct {
			ID             string `json:"id"`
			Name           string `json:"name"`
			OrgID          string `json:"orgID"`
			Type           string `json:"type"`
			RetentionRules []struct {
				EverySeconds int64 `json:"everySeconds"`
			} `json:"retentionRules"`
		} `json:"buckets"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, err
	}
	out := make([]InfluxBucketInfo, 0, len(parsed.Buckets))
	for _, b := range parsed.Buckets {
		var ret int64
		if len(b.RetentionRules) > 0 {
			ret = b.RetentionRules[0].EverySeconds
		}
		out = append(out, InfluxBucketInfo{
			ID:               b.ID,
			Name:             b.Name,
			OrgID:            b.OrgID,
			Type:             b.Type,
			RetentionSeconds: ret,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Type == "system") != (out[j].Type == "system") {
			return out[i].Type != "system"
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

func (h *Handler) influxListBucketNames(ctx context.Context, connectionID string) ([]string, error) {
	buckets, err := h.influxListBuckets(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(buckets))
	for _, b := range buckets {
		if b.Type != "system" {
			names = append(names, b.Name)
		}
	}
	if len(names) == 0 {
		for _, b := range buckets {
			names = append(names, b.Name)
		}
	}
	return names, nil
}

// ParseInfluxAnnotatedCSV 解析 InfluxDB v2 Annotated CSV 为统一列/行二维表（兼容多结果表合并）。
func ParseInfluxAnnotatedCSV(raw string) ([]string, [][]string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return []string{}, [][]string{}
	}

	r := csv.NewReader(strings.NewReader(trimmed))
	r.FieldsPerRecord = -1
	r.LazyQuotes = true

	var colOrder []string
	colIndex := map[string]int{}
	var curHeaders []string
	var rowMaps []map[string]string

	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil || len(rec) == 0 {
			continue
		}
		first := strings.TrimSpace(rec[0])
		if strings.HasPrefix(first, "#") {
			// 注释行（#group / #datatype / #default）标志着新表头即将出现
			curHeaders = nil
			continue
		}
		// 空行重置当前表头
		allEmpty := true
		for _, cell := range rec {
			if strings.TrimSpace(cell) != "" {
				allEmpty = false
				break
			}
		}
		if allEmpty {
			curHeaders = nil
			continue
		}
		if curHeaders == nil {
			curHeaders = make([]string, len(rec))
			for i, h := range rec {
				name := strings.TrimSpace(h)
				curHeaders[i] = name
				if name == "" || name == "result" || name == "table" {
					continue
				}
				if _, ok := colIndex[name]; !ok {
					colIndex[name] = len(colOrder)
					colOrder = append(colOrder, name)
				}
			}
			continue
		}

		rowMap := make(map[string]string, len(curHeaders))
		for i, h := range curHeaders {
			if h == "" || h == "result" || h == "table" {
				continue
			}
			if i < len(rec) {
				rowMap[h] = rec[i]
			}
		}
		rowMaps = append(rowMaps, rowMap)
	}

	if colOrder == nil {
		colOrder = []string{}
	}
	rows := make([][]string, 0, len(rowMaps))
	for _, rm := range rowMaps {
		row := make([]string, len(colOrder))
		for i, c := range colOrder {
			row[i] = rm[c]
		}
		rows = append(rows, row)
	}
	return colOrder, rows
}

var fluxWriteSinkRe = regexp.MustCompile(`(?i)\|\>\s*(?:to|sql\.to|http\.post)\s*\(`)

// IsReadOnlyFluxQuery 校验 Flux 脚本不含写入 sink（|> to( / |> sql.to( / |> http.post(）。
func IsReadOnlyFluxQuery(flux string) bool {
	return !fluxWriteSinkRe.MatchString(flux)
}

func (h *Handler) influxQuery(ctx context.Context, connectionID, flux string) InfluxQueryResponse {
	start := time.Now()
	if strings.TrimSpace(flux) == "" {
		return InfluxQueryResponse{Columns: []string{}, Rows: [][]string{}, Error: "Flux query is empty"}
	}
	client, err := h.mgr.GetInflux(connectionID)
	if err != nil {
		return InfluxQueryResponse{Columns: []string{}, Rows: [][]string{}, Error: err.Error()}
	}
	org, err := client.ResolveOrg(ctx)
	if err != nil {
		return InfluxQueryResponse{Columns: []string{}, Rows: [][]string{}, ExecutionTimeMs: time.Since(start).Milliseconds(), Error: err.Error()}
	}

	path := "/api/v2/query?org=" + url.QueryEscape(org)
	status, data, err := client.Do(ctx, http.MethodPost, path, "application/vnd.flux", "application/csv", strings.NewReader(flux))
	elapsed := time.Since(start).Milliseconds()
	if err != nil {
		return InfluxQueryResponse{Columns: []string{}, Rows: [][]string{}, ExecutionTimeMs: elapsed, Error: err.Error()}
	}
	if status < 200 || status >= 300 {
		msg := strings.TrimSpace(string(data))
		var errObj struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(data, &errObj) == nil && errObj.Message != "" {
			msg = errObj.Message
		}
		return InfluxQueryResponse{Columns: []string{}, Rows: [][]string{}, ExecutionTimeMs: elapsed, Error: fmt.Sprintf("InfluxDB HTTP %d: %s", status, msg)}
	}

	rawCSV := string(data)
	cols, rows := ParseInfluxAnnotatedCSV(rawCSV)
	return InfluxQueryResponse{
		Columns:         cols,
		Rows:            rows,
		RawCSV:          rawCSV,
		ExecutionTimeMs: elapsed,
	}
}

func (h *Handler) influxWrite(ctx context.Context, req InfluxWriteRequest) error {
	if strings.TrimSpace(req.Bucket) == "" {
		return fmt.Errorf("bucket is required")
	}
	if strings.TrimSpace(req.LineProtocol) == "" {
		return fmt.Errorf("line_protocol payload is required")
	}
	client, err := h.mgr.GetInflux(req.ConnectionID)
	if err != nil {
		return err
	}
	org, err := client.ResolveOrg(ctx)
	if err != nil {
		return err
	}
	precision := strings.TrimSpace(req.Precision)
	if precision == "" {
		precision = "ns"
	}
	path := fmt.Sprintf("/api/v2/write?org=%s&bucket=%s&precision=%s",
		url.QueryEscape(org), url.QueryEscape(req.Bucket), url.QueryEscape(precision))
	status, data, err := client.Do(ctx, http.MethodPost, path, "text/plain; charset=utf-8", "application/json", strings.NewReader(req.LineProtocol))
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		msg := strings.TrimSpace(string(data))
		var errObj struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(data, &errObj) == nil && errObj.Message != "" {
			msg = errObj.Message
		}
		return fmt.Errorf("InfluxDB write HTTP %d: %s", status, msg)
	}
	return nil
}

func (h *Handler) influxGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetInflux(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	status, data, err := client.Do(ctx, http.MethodGet, "/health", "", "application/json", nil)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	if status < 200 || status >= 300 {
		return ServerInfoResponse{}, fmt.Errorf("HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}
	var health struct {
		Version string `json:"version"`
		Status  string `json:"status"`
		Name    string `json:"name"`
	}
	_ = json.Unmarshal(data, &health)
	return ServerInfoResponse{
		ServerType:   "influxdb",
		Version:      health.Version,
		CharacterSet: "UTF-8",
	}, nil
}

func (h *Handler) influxGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetInflux(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	status, data, err := client.Do(ctx, http.MethodGet, "/health", "", "application/json", nil)
	if err != nil {
		return ServerStatus{}, err
	}
	if status < 200 || status >= 300 {
		return ServerStatus{}, fmt.Errorf("HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}
	var health map[string]any
	_ = json.Unmarshal(data, &health)
	vars := map[string]string{}
	for k, v := range health {
		vars[k] = fmt.Sprint(v)
	}
	return ServerStatus{
		Version:   fmt.Sprint(health["version"]),
		Variables: vars,
	}, nil
}
