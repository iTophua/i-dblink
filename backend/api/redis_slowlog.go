package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"idblink/backend/db"
)

// ─── Redis 慢日志类型定义 ───

// RedisSlowLogEntry 单条 Redis 慢日志记录。
type RedisSlowLogEntry struct {
	ID         int64   `json:"id"`
	Timestamp  int64   `json:"timestamp"` // Unix 秒
	DurationMs float64 `json:"durationMs"`
	Command    string  `json:"command"` // 命令和参数，用空格连起来；超长截到 500 字符
	Client     string  `json:"client,omitempty"`
	Name       string  `json:"name,omitempty"`
}

// RedisSlowLogResult Redis 慢日志查询结果。
type RedisSlowLogResult struct {
	Entries []RedisSlowLogEntry `json:"entries"`
	// 慢日志被关掉（slowlog-log-slower-than < 0）或条数上限为 0（slowlog-max-len == 0）时为 true
	Disabled bool  `json:"disabled"`
	Limit    int64 `json:"limit"` // slowlog-max-len
}

// RedisSlowLogRequest Redis 慢日志查询请求体。
type RedisSlowLogRequest struct {
	ConnectionID string `json:"connection_id"`
	Limit        int    `json:"limit,omitempty"`
}

const (
	redisSlowLogDefaultLimit = 128
	redisSlowLogMinLimit     = 1
	redisSlowLogMaxLimit     = 200
	redisSlowLogMaxCmdRunes  = 500
)

var redisSlowLogTimeout = 5 * time.Second

// GetRedisSlowLog 读取 Redis/Valkey 慢日志（只读命令：SLOWLOG GET + CONFIG GET）。
func (h *Handler) GetRedisSlowLog(w http.ResponseWriter, r *http.Request) {
	var req RedisSlowLogRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	connID := strings.TrimSpace(req.ConnectionID)
	if connID == "" {
		writeJSONError(w, "connection_id is required")
		return
	}

	dbType, err := h.mgr.GetDBType(connID)
	if err != nil {
		writeJSONError(w, fmt.Sprintf("connection lookup failed: %v", err))
		return
	}
	if !db.IsRedisFamily(dbType) {
		writeJSONError(w, fmt.Sprintf("slow log is only supported for Redis/Valkey connections, got %s", dbType))
		return
	}

	client, err := h.mgr.GetRedis(connID, -1)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), redisSlowLogTimeout)
	defer cancel()

	res, err := fetchRedisSlowLog(ctx, client, req.Limit)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if res.Entries == nil {
		res.Entries = []RedisSlowLogEntry{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

// clampRedisSlowLogLimit 将请求的条数夹到 1..200（<=0 时取默认值 128）。
func clampRedisSlowLogLimit(limit int) int {
	if limit <= 0 {
		return redisSlowLogDefaultLimit
	}
	if limit < redisSlowLogMinLimit {
		return redisSlowLogMinLimit
	}
	if limit > redisSlowLogMaxLimit {
		return redisSlowLogMaxLimit
	}
	return limit
}

// fetchRedisSlowLog 通过只读 pipeline 一次往返取齐 SLOWLOG GET 和两项慢日志配置。
// CONFIG GET 被禁用或无权限时不影响返回 SLOWLOG GET 的条目。
func fetchRedisSlowLog(ctx context.Context, client *redis.Client, limit int) (RedisSlowLogResult, error) {
	n := clampRedisSlowLogLimit(limit)

	var slowCmd *redis.Cmd
	var slowerThanCmd *redis.MapStringStringCmd
	var maxLenCmd *redis.MapStringStringCmd

	pipeErr := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
		slowCmd = p.Do(ctx, "SLOWLOG", "GET", n)
		slowerThanCmd = p.ConfigGet(ctx, "slowlog-log-slower-than")
		maxLenCmd = p.ConfigGet(ctx, "slowlog-max-len")
	})
	if isFatalRedisPipeError(ctx, pipeErr) {
		return RedisSlowLogResult{Entries: []RedisSlowLogEntry{}}, fmt.Errorf("failed to read Redis slow log: %w", pipeErr)
	}
	if slowCmd == nil || slowCmd.Err() != nil {
		if slowCmd == nil {
			return RedisSlowLogResult{Entries: []RedisSlowLogEntry{}}, fmt.Errorf("failed to execute SLOWLOG GET")
		}
		return RedisSlowLogResult{Entries: []RedisSlowLogEntry{}}, fmt.Errorf("SLOWLOG GET failed: %w", slowCmd.Err())
	}

	entries, err := parseRedisSlowLogReply(slowCmd.Val())
	if err != nil {
		return RedisSlowLogResult{Entries: []RedisSlowLogEntry{}}, fmt.Errorf("failed to parse SLOWLOG GET reply: %w", err)
	}

	var slowerThanCfg, maxLenCfg map[string]string
	if slowerThanCmd != nil && slowerThanCmd.Err() == nil {
		slowerThanCfg = slowerThanCmd.Val()
	}
	if maxLenCmd != nil && maxLenCmd.Err() == nil {
		maxLenCfg = maxLenCmd.Val()
	}

	return buildRedisSlowLogResult(entries, slowerThanCfg, maxLenCfg), nil
}

// buildRedisSlowLogResult 根据 SLOWLOG 条目与 CONFIG GET 结果组装最终返回。
func buildRedisSlowLogResult(entries []RedisSlowLogEntry, slowerThanCfg, maxLenCfg map[string]string) RedisSlowLogResult {
	if entries == nil {
		entries = []RedisSlowLogEntry{}
	}
	res := RedisSlowLogResult{
		Entries: entries,
	}
	if raw, ok := lookupCaseInsensitive(slowerThanCfg, "slowlog-log-slower-than"); ok {
		if v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64); err == nil && v < 0 {
			res.Disabled = true
		}
	}
	if raw, ok := lookupCaseInsensitive(maxLenCfg, "slowlog-max-len"); ok {
		if v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64); err == nil {
			res.Limit = v
			if v <= 0 {
				res.Disabled = true
			}
		}
	}
	return res
}

// parseRedisSlowLogReply 解析 SLOWLOG GET 的原始 RESP 数组回复（兼容 Redis 3.x 4 段与 4.0+ 6 段格式）。
func parseRedisSlowLogReply(raw any) ([]RedisSlowLogEntry, error) {
	if raw == nil {
		return []RedisSlowLogEntry{}, nil
	}
	items, ok := raw.([]any)
	if !ok {
		return nil, fmt.Errorf("unexpected SLOWLOG GET reply type %T", raw)
	}

	entries := make([]RedisSlowLogEntry, 0, len(items))
	for _, item := range items {
		arr, ok := item.([]any)
		if !ok || len(arr) < 4 {
			continue
		}
		id, okID := redisReplyInt64(arr[0])
		ts, okTS := redisReplyInt64(arr[1])
		durMicros, okDur := redisReplyInt64(arr[2])
		if !okID || !okTS || !okDur {
			continue
		}

		cmdParts := redisReplyStringSlice(arr[3])
		cmdText := truncateMonitorText(strings.Join(cmdParts, " "), redisSlowLogMaxCmdRunes)

		entry := RedisSlowLogEntry{
			ID:         id,
			Timestamp:  ts,
			DurationMs: float64(durMicros) / 1000.0,
			Command:    cmdText,
		}
		if len(arr) >= 5 {
			entry.Client = redisReplyString(arr[4])
		}
		if len(arr) >= 6 {
			entry.Name = redisReplyString(arr[5])
		}
		entries = append(entries, entry)
	}
	return entries, nil
}

func redisReplyInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case int32:
		return int64(n), true
	case uint64:
		if n > 1<<62 {
			return 0, false
		}
		return int64(n), true
	case float64:
		return int64(n), true
	case string:
		p, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
		return p, err == nil
	case []byte:
		p, err := strconv.ParseInt(strings.TrimSpace(string(n)), 10, 64)
		return p, err == nil
	default:
		return 0, false
	}
}

func redisReplyString(v any) string {
	switch s := v.(type) {
	case nil:
		return ""
	case string:
		return s
	case []byte:
		return string(s)
	default:
		return fmt.Sprint(s)
	}
}

func redisReplyStringSlice(v any) []string {
	switch arr := v.(type) {
	case []any:
		out := make([]string, 0, len(arr))
		for _, elem := range arr {
			out = append(out, redisReplyString(elem))
		}
		return out
	case []string:
		return append([]string(nil), arr...)
	default:
		if v == nil {
			return nil
		}
		return []string{redisReplyString(v)}
	}
}
