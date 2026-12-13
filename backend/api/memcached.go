package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"idblink/backend/db"
)

// ==================== Memcached 请求/响应模型 ====================

type MemcachedListKeysRequest struct {
	ConnectionID string `json:"connection_id"`
	Pattern      string `json:"pattern,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

type MemcachedListKeysResponse struct {
	Keys       []db.MemcachedKeyMeta `json:"keys"`
	TotalItems int64                 `json:"total_items"`
	Error      string                `json:"error,omitempty"`
}

type MemcachedKeyRequest struct {
	ConnectionID string `json:"connection_id"`
	Key          string `json:"key"`
}

type MemcachedSetKeyRequest struct {
	ConnectionID string `json:"connection_id"`
	Key          string `json:"key"`
	Value        string `json:"value"`
	Flags        uint32 `json:"flags,omitempty"`
	TTL          int64  `json:"ttl,omitempty"` // 秒，0 表示永不过期
}

type MemcachedStatsRequest struct {
	ConnectionID string `json:"connection_id"`
	Subcommand   string `json:"subcommand,omitempty"` // "" | "slabs" | "items" | "settings"
}

type MemcachedStatsResponse struct {
	Stats map[string]string `json:"stats"`
	Error string            `json:"error,omitempty"`
}

type MemcachedCommandRequest struct {
	ConnectionID string `json:"connection_id"`
	Command      string `json:"command"`
}

type MemcachedCommandResponse struct {
	Output          string `json:"output"`
	ExecutionTimeMs int64  `json:"execution_time_ms"`
	Error           string `json:"error,omitempty"`
}

// ==================== Memcached HTTP Handlers ====================

func (h *Handler) MemcachedListKeys(w http.ResponseWriter, r *http.Request) {
	var req MemcachedListKeysRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	keys, err := client.ListKeys(ctx, req.Pattern, req.Limit)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if keys == nil {
		keys = []db.MemcachedKeyMeta{}
	}
	var totalItems int64
	if stats, sErr := client.Stats(ctx, ""); sErr == nil {
		totalItems, _ = strconv.ParseInt(stats["curr_items"], 10, 64)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(MemcachedListKeysResponse{
		Keys:       keys,
		TotalItems: totalItems,
	})
}

func (h *Handler) MemcachedGetKey(w http.ResponseWriter, r *http.Request) {
	var req MemcachedKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	item, err := client.Get(ctx, req.Key)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(item)
}

func (h *Handler) MemcachedSetKey(w http.ResponseWriter, r *http.Request) {
	var req MemcachedSetKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	if err := client.Set(ctx, req.Key, []byte(req.Value), req.Flags, req.TTL); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MemcachedDeleteKey(w http.ResponseWriter, r *http.Request) {
	var req MemcachedKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	deleted, err := client.Delete(ctx, req.Key)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"deleted": deleted})
}

func (h *Handler) MemcachedStats(w http.ResponseWriter, r *http.Request) {
	var req MemcachedStatsRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	stats, err := client.Stats(ctx, req.Subcommand)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(MemcachedStatsResponse{Stats: stats})
}

func (h *Handler) MemcachedFlushAll(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	if err := client.FlushAll(ctx); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
}

func (h *Handler) MemcachedExecuteCommand(w http.ResponseWriter, r *http.Request) {
	var req MemcachedCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	client, err := h.mgr.GetMemcached(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	start := time.Now()
	output, err := client.ExecuteCommand(ctx, req.Command)
	resp := MemcachedCommandResponse{
		Output:          output,
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	}
	if err != nil {
		resp.Error = err.Error()
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// ==================== ServerInfo / ServerStatus / 只读校验 ====================

func (h *Handler) memcachedGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetMemcached(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	ver, err := client.Version(ctx)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	resp := ServerInfoResponse{
		ServerType:   "memcached",
		Version:      ver,
		CharacterSet: "UTF-8",
	}
	if stats, sErr := client.Stats(ctx, ""); sErr == nil {
		if stats["uptime"] != "" {
			s := formatUptime(stats["uptime"])
			resp.Uptime = &s
		}
		if mc, err := strconv.Atoi(stats["max_connections"]); err == nil {
			resp.MaxConnections = &mc
		}
	}
	return resp, nil
}

func (h *Handler) memcachedGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetMemcached(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	stats, err := client.Stats(ctx, "")
	if err != nil {
		return ServerStatus{}, err
	}
	currConns, _ := strconv.Atoi(stats["curr_connections"])
	maxConns, _ := strconv.Atoi(stats["max_connections"])
	usedBytes, _ := strconv.ParseInt(stats["bytes"], 10, 64)
	maxBytes, _ := strconv.ParseInt(stats["limit_maxbytes"], 10, 64)

	hits, _ := strconv.ParseFloat(stats["get_hits"], 64)
	misses, _ := strconv.ParseFloat(stats["get_misses"], 64)
	hitRate := "0%"
	if hits+misses > 0 {
		hitRate = fmt.Sprintf("%.2f%%", (hits/(hits+misses))*100)
	}

	vars := map[string]string{
		"curr_items":    stats["curr_items"],
		"total_items":   stats["total_items"],
		"cmd_get":       stats["cmd_get"],
		"cmd_set":       stats["cmd_set"],
		"get_hits":      stats["get_hits"],
		"get_misses":    stats["get_misses"],
		"hit_rate":      hitRate,
		"evictions":     stats["evictions"],
		"bytes_read":    stats["bytes_read"],
		"bytes_written": stats["bytes_written"],
	}

	return ServerStatus{
		Version: stats["version"],
		Uptime:  formatUptime(stats["uptime"]),
		Connections: ConnectionStats{
			Current: currConns,
			Max:     maxConns,
			Active:  currConns,
		},
		Memory: MemoryStats{
			Used:  formatBytesIEC(usedBytes),
			Total: formatBytesIEC(maxBytes),
		},
		Variables: vars,
	}, nil
}

func formatBytesIEC(b int64) string {
	if b <= 0 {
		return "0 B"
	}
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.2f %ciB", float64(b)/float64(div), "KMGTPE"[exp])
}

// IsReadOnlyMemcachedCommand 判定一条 Memcached 文本协议命令是否为只读命令（供 MCP 只读门禁使用）。
func IsReadOnlyMemcachedCommand(cmd string) bool {
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" || strings.ContainsAny(trimmed, "\r\n") {
		return false
	}
	fields := strings.Fields(trimmed)
	if len(fields) == 0 {
		return false
	}
	verb := strings.ToLower(fields[0])
	switch verb {
	case "get", "gets", "version":
		return true
	case "stats":
		if len(fields) == 1 {
			return true
		}
		sub := strings.ToLower(fields[1])
		return sub == "items" || sub == "slabs" || sub == "settings" || sub == "sizes" || sub == "cachedump"
	case "lru_crawler":
		return len(fields) >= 2 && strings.ToLower(fields[1]) == "metadump"
	default:
		return false
	}
}
