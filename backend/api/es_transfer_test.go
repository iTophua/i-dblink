package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// testESClient 将 esHTTPClient 指向 httptest.Server
type testESClient struct {
	baseURL string
	hc      *http.Client
}

func (c *testESClient) Do(ctx context.Context, method, path string, body io.Reader) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	return resp.StatusCode, data, err
}

func TestESExportIndexScrollSequenceAndCleanup(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	scrollCleared := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		mu.Unlock()

		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/logs/_search":
			if r.URL.Query().Get("scroll") == "" {
				t.Errorf("missing scroll query param")
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{
				"_scroll_id": "scroll-1",
				"hits": {
					"total": {"value": 3, "relation": "eq"},
					"hits": [
						{"_index": "logs", "_id": "1", "_source": {"msg": "a"}},
						{"_index": "logs", "_id": "2", "_source": {"msg": "b"}}
					]
				}
			}`))
		case r.Method == http.MethodPost && r.URL.Path == "/_search/scroll":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{
				"_scroll_id": "scroll-2",
				"hits": {
					"total": {"value": 3, "relation": "eq"},
					"hits": [
						{"_index": "logs", "_id": "3", "_source": {"msg": "c"}}
					]
				}
			}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/_search/scroll":
			mu.Lock()
			scrollCleared = true
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"succeeded": true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &testESClient{baseURL: srv.URL, hc: srv.Client()}
	outPath := filepath.Join(t.TempDir(), "logs.jsonl")
	res, err := esExportIndexToFile(context.Background(), client, "logs", ESExportOptions{
		BatchSize: 2,
	}, outPath)
	if err != nil {
		t.Fatalf("esExportIndexToFile: %v", err)
	}
	if res.Rows != 3 || res.Truncated || !scrollCleared {
		t.Fatalf("unexpected export result: %+v scrollCleared=%v", res, scrollCleared)
	}

	raw, _ := os.ReadFile(outPath)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 lines, got %d", len(lines))
	}
	if !strings.Contains(lines[0], `"_index":"logs"`) || !strings.Contains(lines[0], `"_id":"1"`) {
		t.Fatalf("unexpected line 0: %s", lines[0])
	}

	// SourceOnly + MaxDocs=1 -> Truncated=true
	outPath2 := filepath.Join(t.TempDir(), "logs_src.jsonl")
	res2, err := esExportIndexToFile(context.Background(), client, "logs", ESExportOptions{
		SourceOnly: true,
		MaxDocs:    1,
		BatchSize:  2,
	}, outPath2)
	if err != nil {
		t.Fatalf("esExportIndexToFile sourceOnly: %v", err)
	}
	if res2.Rows != 1 || !res2.Truncated {
		t.Fatalf("expected rows=1 truncated=true, got %+v", res2)
	}
	raw2, _ := os.ReadFile(outPath2)
	if strings.TrimSpace(string(raw2)) != `{"msg":"a"}` {
		t.Fatalf("expected sourceOnly line, got %q", string(raw2))
	}
}

func TestESExportClearsScrollAndRemovesTempOnError(t *testing.T) {
	scrollCleared := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/logs/_search":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{
				"_scroll_id": "s-err",
				"hits": {"total": 10, "hits": [{"_index":"logs","_id":"1","_source":{"a":1}}]}
			}`))
		case r.Method == http.MethodPost && r.URL.Path == "/_search/scroll":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":{"reason":"scroll expired"}}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/_search/scroll":
			scrollCleared = true
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"succeeded":true}`))
		}
	}))
	defer srv.Close()

	dir := t.TempDir()
	outPath := filepath.Join(dir, "fail.jsonl")
	client := &testESClient{baseURL: srv.URL, hc: srv.Client()}
	if _, err := esExportIndexToFile(context.Background(), client, "logs", ESExportOptions{BatchSize: 1}, outPath); err == nil {
		t.Fatal("expected error on second scroll page")
	}
	if !scrollCleared {
		t.Fatal("expected scroll context to be cleared on failure")
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Fatalf("expected no leftover files, got %v", entries)
	}
}

func TestESReindexPayloadAndValidation(t *testing.T) {
	if _, err := buildESReindexPayload("idx", "idx", ESReindexOptions{}); err == nil || !strings.Contains(err.Error(), "must differ") {
		t.Fatalf("expected same-index error, got %v", err)
	}
	if _, err := buildESReindexPayload("a", "b", ESReindexOptions{DestOpType: "bad"}); err == nil {
		t.Fatal("expected invalid destOpType error")
	}
	if _, err := buildESReindexPayload("a", "b", ESReindexOptions{Conflicts: "ignore"}); err == nil {
		t.Fatal("expected invalid conflicts error")
	}
	if _, err := buildESReindexPayload("a", "b", ESReindexOptions{Query: "{bad"}); err == nil {
		t.Fatal("expected invalid query error")
	}

	raw, err := buildESReindexPayload("src", "dst", ESReindexOptions{
		Query:        `{"term":{"env":"prod"}}`,
		DestOpType:   "create",
		Pipeline:     "enrich",
		Conflicts:    "abort",
		BatchSize:    250,
		RequireAlias: true,
	})
	if err != nil {
		t.Fatalf("buildESReindexPayload: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if body["conflicts"] != "abort" {
		t.Fatalf("conflicts=%v", body["conflicts"])
	}
	dest := body["dest"].(map[string]any)
	if dest["index"] != "dst" || dest["op_type"] != "create" || dest["pipeline"] != "enrich" || dest["require_alias"] != true {
		t.Fatalf("unexpected dest: %v", dest)
	}
}

func TestESReindexTaskStatusAndCancel(t *testing.T) {
	taskMode := "running"
	cancelled := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/_reindex":
			if r.URL.Query().Get("wait_for_completion") != "false" {
				t.Errorf("reindex must pass wait_for_completion=false, got %q", r.URL.RawQuery)
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"task": "node1:42"}`))

		case r.Method == http.MethodGet && r.URL.Path == "/_tasks/node1:42":
			if r.URL.Query().Get("wait_for_completion") != "false" {
				t.Errorf("get task status must pass wait_for_completion=false, got %q", r.URL.RawQuery)
			}
			switch taskMode {
			case "running":
				_, _ = w.Write([]byte(`{
					"completed": false,
					"task": {
						"running_time_in_nanos": 1500000000,
						"status": {"total": 100, "created": 40, "updated": 5, "noops": 1, "version_conflicts": 2}
					}
				}`))
			case "done":
				_, _ = w.Write([]byte(`{
					"completed": true,
					"task": {"running_time_in_nanos": 2500000000, "status": {}},
					"response": {"took": 2400, "total": 100, "created": 95, "updated": 5, "noops": 0, "version_conflicts": 0, "failures": [{"cause":"x"}]}
				}`))
			case "failed":
				_, _ = w.Write([]byte(`{
					"completed": true,
					"task": {"running_time_in_nanos": 500000000, "status": {}},
					"error": {"type": "index_not_found_exception", "reason": "no such index [src]"}
				}`))
			case "404":
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error": {"reason": "resource_not_found"}}`))
			}

		case r.Method == http.MethodPost && r.URL.Path == "/_tasks/node1:42/_cancel":
			cancelled = true
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"nodes":{}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &testESClient{baseURL: srv.URL, hc: srv.Client()}

	handle, err := esStartReindex(context.Background(), client, "src", "dst", ESReindexOptions{})
	if err != nil || handle.TaskID != "node1:42" {
		t.Fatalf("esStartReindex: handle=%+v err=%v", handle, err)
	}

	// Running
	st, err := esGetTaskStatus(context.Background(), client, "node1:42")
	if err != nil || st.Completed || st.Total != 100 || st.Created != 40 || st.RunningTimeMs != 1500 || st.VersionConflicts != 2 {
		t.Fatalf("running status: %+v err=%v", st, err)
	}

	// Completed successfully
	taskMode = "done"
	st, err = esGetTaskStatus(context.Background(), client, "node1:42")
	if err != nil || !st.Completed || st.TookMs != 2400 || st.Created != 95 || st.Failures != 1 {
		t.Fatalf("done status: %+v err=%v", st, err)
	}

	// Completed with error
	taskMode = "failed"
	st, err = esGetTaskStatus(context.Background(), client, "node1:42")
	if err != nil || !st.Completed || !strings.Contains(st.Error, "no such index") {
		t.Fatalf("failed status: %+v err=%v", st, err)
	}

	// 404
	taskMode = "404"
	if _, err := esGetTaskStatus(context.Background(), client, "node1:42"); err == nil || !strings.Contains(err.Error(), "task not found") {
		t.Fatalf("expected task not found, got %v", err)
	}

	// Cancel
	if err := esCancelTask(context.Background(), client, "node1:42"); err != nil || !cancelled {
		t.Fatalf("esCancelTask: err=%v cancelled=%v", err, cancelled)
	}
}
