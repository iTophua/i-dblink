package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

func TestIsReadOnlyMeiliRequest(t *testing.T) {
	allowed := [][2]string{
		{"GET", "/health"},
		{"GET", "/indexes"},
		{"HEAD", "/version"},
		{"POST", "/indexes/movies/search"},
		{"POST", "indexes/movies/search?limit=10"},
		{"POST", "/multi-search"},
		{"POST", "/indexes/movies/facet-search"},
		{"POST", "/indexes/movies/documents/fetch"},
	}
	for _, c := range allowed {
		if !IsReadOnlyMeiliRequest(c[0], c[1]) {
			t.Errorf("expected %s %s to be read-only", c[0], c[1])
		}
	}

	rejected := [][2]string{
		{"POST", "/indexes"},
		{"POST", "/indexes/movies/documents"},
		{"PUT", "/indexes/movies/documents"},
		{"PATCH", "/indexes/movies/settings"},
		{"DELETE", "/indexes/movies"},
		{"DELETE", "/indexes/movies/documents/1"},
	}
	for _, c := range rejected {
		if IsReadOnlyMeiliRequest(c[0], c[1]) {
			t.Errorf("expected %s %s to be rejected", c[0], c[1])
		}
	}
}

// TestMeilisearchEndToEndMock 搭建高保真状态化 Meilisearch Mock 服务器，
// 验证鉴权、Connect、索引创建/列表/删除、文档写入/全文搜索/删除、Settings 读写、任务轮询、ServerInfo/ServerStatus。
func TestMeilisearchEndToEndMock(t *testing.T) {
	const masterKey = "meili-secret-key"

	var mu sync.Mutex
	indices := map[string]map[string]any{}
	docs := map[string][]map[string]any{}
	settings := map[string]map[string]any{}
	var taskSeq int64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/health" {
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "available"})
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+masterKey {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "The provided API key is invalid.", "code": "invalid_api_key"})
			return
		}

		mu.Lock()
		defer mu.Unlock()

		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/version":
			_ = json.NewEncoder(w).Encode(map[string]string{"pkgVersion": "1.12.0"})
		case r.Method == http.MethodGet && r.URL.Path == "/stats":
			idxStats := map[string]any{}
			for uid := range indices {
				idxStats[uid] = map[string]any{"numberOfDocuments": len(docs[uid]), "isIndexing": false}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"databaseSize": 102400, "indexes": idxStats})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tasks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"uid": 1, "status": "succeeded"})
		case r.Method == http.MethodGet && r.URL.Path == "/indexes":
			results := make([]map[string]any, 0, len(indices))
			for _, meta := range indices {
				results = append(results, meta)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes":
			var body struct {
				UID        string `json:"uid"`
				PrimaryKey string `json:"primaryKey"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			indices[body.UID] = map[string]any{"uid": body.UID, "primaryKey": body.PrimaryKey}
			docs[body.UID] = nil
			settings[body.UID] = map[string]any{"searchableAttributes": []string{"*"}}
			taskSeq++
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/indexes/") && !strings.Contains(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/"):
			uid := strings.TrimPrefix(r.URL.Path, "/indexes/")
			delete(indices, uid)
			delete(docs, uid)
			delete(settings, uid)
			taskSeq++
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/documents"):
			uid := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/documents")
			var arr []map[string]any
			raw := json.NewDecoder(r.Body)
			var anyPayload any
			_ = raw.Decode(&anyPayload)
			switch v := anyPayload.(type) {
			case []any:
				for _, item := range v {
					if m, ok := item.(map[string]any); ok {
						arr = append(arr, m)
					}
				}
			case map[string]any:
				arr = append(arr, v)
			}
			docs[uid] = append(docs[uid], arr...)
			taskSeq++
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/documents/"):
			rest := strings.TrimPrefix(r.URL.Path, "/indexes/")
			parts := strings.SplitN(rest, "/documents/", 2)
			uid, docID := parts[0], parts[1]
			var kept []map[string]any
			for _, d := range docs[uid] {
				if fmt.Sprint(d["id"]) != docID {
					kept = append(kept, d)
				}
			}
			docs[uid] = kept
			taskSeq++
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/search"):
			uid := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/search")
			var body struct {
				Q string `json:"q"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			q := strings.ToLower(strings.TrimSpace(body.Q))
			var hits []map[string]any
			for _, d := range docs[uid] {
				raw, _ := json.Marshal(d)
				if q == "" || strings.Contains(strings.ToLower(string(raw)), q) {
					hits = append(hits, d)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"hits":               hits,
				"estimatedTotalHits": len(hits),
				"processingTimeMs":   2,
			})
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/settings"):
			uid := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/settings")
			_ = json.NewEncoder(w).Encode(settings[uid])
		case r.Method == http.MethodPatch && strings.HasSuffix(r.URL.Path, "/settings"):
			uid := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/settings")
			var patch map[string]any
			_ = json.NewDecoder(r.Body).Decode(&patch)
			if settings[uid] == nil {
				settings[uid] = map[string]any{}
			}
			for k, v := range patch {
				settings[uid][k] = v
			}
			taskSeq++
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		default:
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "not found"})
		}
	}))
	defer srv.Close()

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)
	connID := "meili-mock-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 错误 Key 应被拒
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "meilisearch",
		Host:         srv.URL,
		Password:     "wrong-key",
	})
	if !strings.Contains(rec.Body.String(), "invalid_api_key") {
		t.Fatalf("expected invalid_api_key error, got: %s", rec.Body.String())
	}

	// 正确 Key 连接成功
	rec = postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "meilisearch",
		Host:         srv.URL,
		Password:     masterKey,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect failed: err=%v resp=%+v", err, connResp)
	}

	// 建索引 → 写文档 → 查索引列表 → 全文检索 → Settings 更新 → 删除文档 → 删索引
	rec = postJSON(t, mux, "/meili/index/create", MeiliCreateIndexRequest{
		ConnectionID: connID, UID: "movies", PrimaryKey: "id",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("CreateIndex failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/meili/docs/put", MeiliPutDocumentsRequest{
		ConnectionID:  connID,
		Index:         "movies",
		DocumentsJSON: `[{"id":"1","title":"Interstellar","year":2014},{"id":"2","title":"Inception","year":2010}]`,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("PutDocuments failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), "movies") {
		t.Fatalf("expected movies in /databases: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/meili/search", MeiliSearchRequest{
		ConnectionID: connID, Index: "movies", Query: "Interstellar", Limit: 10,
	})
	var searchResp MeiliSearchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &searchResp); err != nil || searchResp.Error != "" || len(searchResp.Hits) != 1 {
		t.Fatalf("Search failed: err=%v resp=%+v", err, searchResp)
	}

	rec = postJSON(t, mux, "/meili/settings/update", MeiliSettingsRequest{
		ConnectionID: connID, Index: "movies", SettingsJSON: `{"filterableAttributes":["year"]}`,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("UpdateSettings failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/meili/settings/get", MeiliSettingsRequest{ConnectionID: connID, Index: "movies"})
	if !strings.Contains(rec.Body.String(), "filterableAttributes") {
		t.Fatalf("GetSettings missing updated field: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/meili/doc/delete", MeiliDeleteDocumentRequest{
		ConnectionID: connID, Index: "movies", DocID: "1",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("DeleteDocument failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), "1.12.0") {
		t.Fatalf("ServerInfo failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), "total_documents") {
		t.Fatalf("ServerStatus failed: %s", rec.Body.String())
	}

	rec = postJSON(t, mux, "/meili/index/delete", MeiliDeleteIndexRequest{ConnectionID: connID, UID: "movies"})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("DeleteIndex failed: %s", rec.Body.String())
	}
}

// TestRealMeilisearchEndToEnd 针对真实 Meilisearch 容器验证全链路。
func TestRealMeilisearchEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_MEILISEARCH") != "1" {
		t.Skip("set IDBLINK_SMOKE_MEILISEARCH=1 with a running Meilisearch container")
	}
	host := envOrDefault("IDBLINK_MEILI_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_MEILI_PORT", "17700"))
	key := envOrDefault("IDBLINK_MEILI_KEY", "meili-test-master-key-123456")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)
	connID := "meili-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID, DbType: "meilisearch", Host: host, Port: port, Password: key,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect meilisearch failed: err=%v resp=%+v", err, connResp)
	}
	_ = postJSON(t, mux, "/meili/index/delete", MeiliDeleteIndexRequest{ConnectionID: connID, UID: "idblink_smoke"})
	rec = postJSON(t, mux, "/meili/index/create", MeiliCreateIndexRequest{
		ConnectionID: connID, UID: "idblink_smoke", PrimaryKey: "id",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("CreateIndex failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/meili/docs/put", MeiliPutDocumentsRequest{
		ConnectionID: connID, Index: "idblink_smoke",
		DocumentsJSON: `[{"id":"1","title":"Wails Desktop Client"}]`,
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("PutDocuments failed: %s", rec.Body.String())
	}
	rec = postJSON(t, mux, "/meili/search", MeiliSearchRequest{
		ConnectionID: connID, Index: "idblink_smoke", Query: "Wails", Limit: 10,
	})
	var sResp MeiliSearchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sResp); err != nil || len(sResp.Hits) != 1 {
		t.Fatalf("Search failed: err=%v resp=%+v", err, sResp)
	}
	_ = postJSON(t, mux, "/meili/index/delete", MeiliDeleteIndexRequest{ConnectionID: connID, UID: "idblink_smoke"})
}
