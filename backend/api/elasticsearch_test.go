package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

func TestElasticsearchEndToEndMockServer(t *testing.T) {
	docs := map[string]map[string]any{
		"1": {"title": "Hello ES", "views": 42},
	}

	esSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "elastic" || p != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/":
			_, _ = w.Write([]byte(`{"cluster_name":"docker-cluster","version":{"number":"8.15.0"}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/_cluster/health":
			_, _ = w.Write([]byte(`{"cluster_name":"docker-cluster","status":"green","number_of_nodes":1,"active_shards":2}`))
		case r.Method == http.MethodGet && r.URL.Path == "/_cat/indices":
			_, _ = w.Write([]byte(`[{"index":"articles","health":"green","status":"open","docs.count":"1","store.size":"12kb","pri":"1","rep":"0"},{"index":".kibana","health":"green","status":"open","docs.count":"5","store.size":"50kb","pri":"1","rep":"0"}]`))
		case r.Method == http.MethodPost && r.URL.Path == "/articles/_search":
			hits := make([]map[string]any, 0, len(docs))
			for id, src := range docs {
				hits = append(hits, map[string]any{"_id": id, "_index": "articles", "_score": 1.0, "_source": src})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"took": 3,
				"hits": map[string]any{
					"total": map[string]any{"value": len(hits)},
					"hits":  hits,
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/articles/_mapping":
			_, _ = w.Write([]byte(`{"articles":{"mappings":{"properties":{"title":{"type":"text"},"author":{"properties":{"name":{"type":"keyword"}}},"views":{"type":"long"}}}}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/articles/_settings":
			_, _ = w.Write([]byte(`{"articles":{"settings":{"index":{"number_of_shards":"1"}}}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/articles/_doc/2":
			var src map[string]any
			_ = json.NewDecoder(r.Body).Decode(&src)
			docs["2"] = src
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"_id":"2","result":"created"}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/articles/_doc/2":
			delete(docs, "2")
			_, _ = w.Write([]byte(`{"result":"deleted"}`))
		case r.Method == http.MethodPut && r.URL.Path == "/logs":
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/logs":
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"reason":"not found"}}`))
		}
	}))
	defer esSrv.Close()

	parsedURL, _ := url.Parse(esSrv.URL)
	port, _ := strconv.Atoi(parsedURL.Port())

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "es-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect（Basic Auth）
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "elasticsearch",
		Host:         parsedURL.Hostname(),
		Port:         port,
		Username:     "elastic",
		Password:     "secret",
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect elasticsearch failed: err=%v resp=%+v", err, connResp)
	}

	// 2. ListIndices + /databases
	rec = postJSON(t, mux, "/es/indices", map[string]any{"connection_id": connID})
	var indices []ESIndexInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &indices); err != nil || len(indices) != 2 || indices[0].Index != "articles" || !indices[1].IsSystem {
		t.Fatalf("ESListIndices unexpected: err=%v indices=%+v", err, indices)
	}

	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), `"articles"`) {
		t.Fatalf("ES /databases unexpected: %s", rec.Body.String())
	}

	// 3. Search + Mapping（嵌套属性扁平化）
	rec = postJSON(t, mux, "/es/search", ESSearchRequest{ConnectionID: connID, Index: "articles", Size: 20})
	var searchResp ESSearchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &searchResp); err != nil || searchResp.Error != "" || searchResp.Total != 1 || len(searchResp.Hits) != 1 {
		t.Fatalf("ESSearch failed: err=%v resp=%+v", err, searchResp)
	}

	rec = postJSON(t, mux, "/es/mapping", map[string]any{"connection_id": connID, "index": "articles"})
	var mapResp ESMappingResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &mapResp); err != nil || mapResp.Error != "" || len(mapResp.Fields) != 4 {
		t.Fatalf("ESGetMapping unexpected: err=%v resp=%+v", err, mapResp)
	}

	// 4. PutDocument + DeleteDocument + CreateIndex + DeleteIndex + REST Request
	rec = postJSON(t, mux, "/es/doc/put", map[string]any{
		"connection_id": connID, "index": "articles", "doc_id": "2", "body_json": `{"title":"Doc 2","views":100}`,
	})
	if !strings.Contains(rec.Body.String(), `"id":"2"`) {
		t.Fatalf("ESPutDocument unexpected: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/es/doc/delete", map[string]any{"connection_id": connID, "index": "articles", "doc_id": "2"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("ESDeleteDocument failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/es/index/create", map[string]any{"connection_id": connID, "index": "logs"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("ESCreateIndex failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/es/index/delete", map[string]any{"connection_id": connID, "index": "logs"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("ESDeleteIndex failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/es/request", ESRequestPayload{ConnectionID: connID, Method: "GET", Path: "_cluster/health"})
	var reqResp ESRequestResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &reqResp); err != nil || reqResp.StatusCode != 200 || !strings.Contains(reqResp.Body, "green") {
		t.Fatalf("ESRequest unexpected: err=%v resp=%+v", err, reqResp)
	}

	// 5. ServerInfo & ServerStatus
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || !strings.Contains(sinfo.Version, "8.15.0") {
		t.Fatalf("ES GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}
	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	var sstat ServerStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &sstat); err != nil || sstat.Variables["status"] != "green" {
		t.Fatalf("ES GetServerStatus unexpected: err=%v resp=%+v", err, sstat)
	}
}
