package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"idblink/backend/db"
	"idblink/backend/models"
)

// RedisDatabaseInfo 单个 Redis 逻辑库信息
type RedisDatabaseInfo struct {
	Index   int    `json:"index"`
	Name    string `json:"name"`
	Keys    int64  `json:"keys"`
	Expires int64  `json:"expires"`
}

// RedisKeySummary Key 列表概要项
type RedisKeySummary struct {
	Key  string `json:"key"`
	Type string `json:"type"`
	TTL  int64  `json:"ttl"` // 秒；-1 永不过期，-2 不存在
}

// RedisScanRequest SCAN 浏览请求
type RedisScanRequest struct {
	ConnectionID string `json:"connection_id"`
	DB           int    `json:"db"`
	Pattern      string `json:"pattern,omitempty"`
	KeyType      string `json:"key_type,omitempty"`
	Cursor       uint64 `json:"cursor"`
	Count        int64  `json:"count,omitempty"`
}

// RedisScanResponse SCAN 浏览响应
type RedisScanResponse struct {
	Keys    []RedisKeySummary `json:"keys"`
	Cursor  uint64            `json:"cursor"`
	HasMore bool              `json:"has_more"`
	DBSize  int64             `json:"db_size"`
	Error   string            `json:"error,omitempty"`
}

// RedisHashEntry Hash 字段条目
type RedisHashEntry struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

// RedisZSetMember Sorted Set 成员
type RedisZSetMember struct {
	Member string  `json:"member"`
	Score  float64 `json:"score"`
}

// RedisStreamEntry Stream 条目
type RedisStreamEntry struct {
	ID     string            `json:"id"`
	Fields map[string]string `json:"fields"`
}

// RedisKeyValue Key 完整值详情
type RedisKeyValue struct {
	Key           string             `json:"key"`
	Type          string             `json:"type"`
	TTL           int64              `json:"ttl"`
	Encoding      string             `json:"encoding,omitempty"`
	MemoryBytes   int64              `json:"memory_bytes,omitempty"`
	Length        int64              `json:"length"`
	StringValue   string             `json:"string_value,omitempty"`
	HashEntries   []RedisHashEntry   `json:"hash_entries,omitempty"`
	ListItems     []string           `json:"list_items,omitempty"`
	SetMembers    []string           `json:"set_members,omitempty"`
	ZSetMembers   []RedisZSetMember  `json:"zset_members,omitempty"`
	StreamEntries []RedisStreamEntry `json:"stream_entries,omitempty"`
	Error         string             `json:"error,omitempty"`
}

// RedisSetKeyRequest 新建或覆盖 Key 请求
type RedisSetKeyRequest struct {
	ConnectionID string            `json:"connection_id"`
	DB           int               `json:"db"`
	Key          string            `json:"key"`
	Type         string            `json:"type"`
	TTL          int64             `json:"ttl"` // <=0 表示不设置过期时间
	StringValue  string            `json:"string_value,omitempty"`
	HashEntries  []RedisHashEntry  `json:"hash_entries,omitempty"`
	ListItems    []string          `json:"list_items,omitempty"`
	SetMembers   []string          `json:"set_members,omitempty"`
	ZSetMembers  []RedisZSetMember `json:"zset_members,omitempty"`
	StreamFields map[string]string `json:"stream_fields,omitempty"`
}

// RedisMutateKeyRequest 集合类型细粒度增删改请求
type RedisMutateKeyRequest struct {
	ConnectionID string            `json:"connection_id"`
	DB           int               `json:"db"`
	Key          string            `json:"key"`
	Action       string            `json:"action"` // hset|hdel|lpush|rpush|lset|lrem|sadd|srem|zadd|zrem|xadd|xdel
	Field        string            `json:"field,omitempty"`
	Value        string            `json:"value,omitempty"`
	Index        int64             `json:"index,omitempty"`
	Score        float64           `json:"score,omitempty"`
	Fields       map[string]string `json:"fields,omitempty"`
	EntryID      string            `json:"entry_id,omitempty"`
}

// RedisCommandRequest 执行原生 Redis 命令请求
type RedisCommandRequest struct {
	ConnectionID string `json:"connection_id"`
	DB           int    `json:"db"`
	Command      string `json:"command"`
}

// RedisCommandResponse 命令执行结果
type RedisCommandResponse struct {
	Output          string `json:"output"`
	Raw             any    `json:"raw,omitempty"`
	ExecutionTimeMs int64  `json:"execution_time_ms"`
	Error           string `json:"error,omitempty"`
}

// ─── Redis HTTP Handlers ───

func (h *Handler) RedisListDatabases(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	dbs, err := h.redisListDatabases(ctx, req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(dbs)
}

func (h *Handler) RedisScanKeys(w http.ResponseWriter, r *http.Request) {
	var req RedisScanRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	resp := h.redisScanKeys(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) RedisGetKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		DB           int    `json:"db"`
		Key          string `json:"key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	resp := h.redisGetKey(ctx, req.ConnectionID, req.DB, req.Key)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) RedisSetKey(w http.ResponseWriter, r *http.Request) {
	var req RedisSetKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	if err := h.redisSetKey(ctx, req); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) RedisMutateKey(w http.ResponseWriter, r *http.Request) {
	var req RedisMutateKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	if err := h.redisMutateKey(ctx, req); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) RedisSetTTL(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		DB           int    `json:"db"`
		Key          string `json:"key"`
		TTL          int64  `json:"ttl"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.TTL < 0 {
		err = client.Persist(ctx, req.Key).Err()
	} else {
		err = client.Expire(ctx, req.Key, time.Duration(req.TTL)*time.Second).Err()
	}
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) RedisRenameKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		DB           int    `json:"db"`
		OldKey       string `json:"old_key"`
		NewKey       string `json:"new_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if req.OldKey == "" || req.NewKey == "" {
		writeJSONError(w, "old_key and new_key are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if err := client.Rename(ctx, req.OldKey, req.NewKey).Err(); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) RedisDeleteKeys(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string   `json:"connection_id"`
		DB           int      `json:"db"`
		Keys         []string `json:"keys"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if len(req.Keys) == 0 {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"deleted": 0})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	deleted, err := client.Del(ctx, req.Keys...).Result()
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"deleted": deleted})
}

func (h *Handler) RedisFlushDB(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		DB           int    `json:"db"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if err := client.FlushDB(ctx).Err(); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) RedisExecuteCommand(w http.ResponseWriter, r *http.Request) {
	var req RedisCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	resp := h.redisExecuteCommand(ctx, req.ConnectionID, req.DB, req.Command)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// ─── Core Redis Implementation ───

func (h *Handler) redisListDatabases(ctx context.Context, connectionID string) ([]RedisDatabaseInfo, error) {
	client, err := h.mgr.GetRedis(connectionID, -1)
	if err != nil {
		return nil, err
	}

	dbCount := 16
	if cfg, err := client.ConfigGet(ctx, "databases").Result(); err == nil {
		if raw, ok := cfg["databases"]; ok {
			if n, parseErr := strconv.Atoi(raw); parseErr == nil && n > 0 && n <= 128 {
				dbCount = n
			}
		}
	}

	keyspace := map[int]struct{ keys, expires int64 }{}
	if infoStr, err := client.Info(ctx, "keyspace").Result(); err == nil {
		for _, line := range strings.Split(infoStr, "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "db") {
				continue
			}
			parts := strings.SplitN(line, ":", 2)
			if len(parts) != 2 {
				continue
			}
			idx, parseErr := strconv.Atoi(strings.TrimPrefix(parts[0], "db"))
			if parseErr != nil || idx < 0 {
				continue
			}
			var keys, expires int64
			for _, kv := range strings.Split(parts[1], ",") {
				kvParts := strings.SplitN(strings.TrimSpace(kv), "=", 2)
				if len(kvParts) != 2 {
					continue
				}
				switch kvParts[0] {
				case "keys":
					keys, _ = strconv.ParseInt(kvParts[1], 10, 64)
				case "expires":
					expires, _ = strconv.ParseInt(kvParts[1], 10, 64)
				}
			}
			keyspace[idx] = struct{ keys, expires int64 }{keys: keys, expires: expires}
			if idx+1 > dbCount {
				dbCount = idx + 1
			}
		}
	}

	out := make([]RedisDatabaseInfo, 0, dbCount)
	for i := 0; i < dbCount; i++ {
		stat := keyspace[i]
		out = append(out, RedisDatabaseInfo{
			Index:   i,
			Name:    fmt.Sprintf("db%d", i),
			Keys:    stat.keys,
			Expires: stat.expires,
		})
	}
	return out, nil
}

func (h *Handler) redisListDatabaseNames(ctx context.Context, connectionID string) ([]string, error) {
	dbs, err := h.redisListDatabases(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	names := make([]string, len(dbs))
	for i, d := range dbs {
		names[i] = d.Name
	}
	return names, nil
}

func (h *Handler) redisScanKeys(ctx context.Context, req RedisScanRequest) RedisScanResponse {
	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		return RedisScanResponse{Keys: []RedisKeySummary{}, Error: err.Error()}
	}

	pattern := strings.TrimSpace(req.Pattern)
	if pattern == "" {
		pattern = "*"
	}
	count := req.Count
	if count <= 0 {
		count = 100
	}
	if count > 1000 {
		count = 1000
	}
	keyType := strings.TrimSpace(strings.ToLower(req.KeyType))
	if keyType == "all" {
		keyType = ""
	}

	dbSize, _ := client.DBSize(ctx).Result()

	// 过滤模式或类型时单轮 SCAN 可能返回空批：最多翻 15 轮直到攒够一批或扫完游标
	cursor := req.Cursor
	seen := make(map[string]struct{}, count)
	collected := make([]string, 0, count)
	for round := 0; round < 15 && int64(len(collected)) < count; round++ {
		var batch []string
		var next uint64
		if keyType != "" {
			batch, next, err = client.ScanType(ctx, cursor, pattern, count, keyType).Result()
			if err != nil {
				// 兼容旧版 Redis (< 6.0) 不支持 SCAN TYPE 参数
				batch, next, err = client.Scan(ctx, cursor, pattern, count).Result()
			}
		} else {
			batch, next, err = client.Scan(ctx, cursor, pattern, count).Result()
		}
		if err != nil {
			return RedisScanResponse{Keys: []RedisKeySummary{}, DBSize: dbSize, Error: err.Error()}
		}
		for _, k := range batch {
			if _, dup := seen[k]; dup {
				continue
			}
			seen[k] = struct{}{}
			collected = append(collected, k)
		}
		cursor = next
		if cursor == 0 {
			break
		}
	}

	sort.Strings(collected)

	summaries := make([]RedisKeySummary, 0, len(collected))
	if len(collected) > 0 {
		pipe := client.Pipeline()
		typeCmds := make([]*redis.StatusCmd, len(collected))
		ttlCmds := make([]*redis.DurationCmd, len(collected))
		for i, k := range collected {
			typeCmds[i] = pipe.Type(ctx, k)
			ttlCmds[i] = pipe.TTL(ctx, k)
		}
		_, _ = pipe.Exec(ctx)

		for i, k := range collected {
			kt := typeCmds[i].Val()
			if keyType != "" && !strings.EqualFold(kt, keyType) {
				continue
			}
			ttlSec := int64(-1)
			d := ttlCmds[i].Val()
			switch {
			case d == -2*time.Nanosecond || d == -2:
				ttlSec = -2
			case d < 0:
				ttlSec = -1
			default:
				ttlSec = int64(d / time.Second)
			}
			summaries = append(summaries, RedisKeySummary{
				Key:  k,
				Type: kt,
				TTL:  ttlSec,
			})
		}
	}

	return RedisScanResponse{
		Keys:    summaries,
		Cursor:  cursor,
		HasMore: cursor != 0,
		DBSize:  dbSize,
	}
}

func (h *Handler) redisGetKey(ctx context.Context, connectionID string, dbIndex int, key string) RedisKeyValue {
	if key == "" {
		return RedisKeyValue{Error: "key is required"}
	}
	client, err := h.mgr.GetRedis(connectionID, dbIndex)
	if err != nil {
		return RedisKeyValue{Key: key, Error: err.Error()}
	}

	keyType, err := client.Type(ctx, key).Result()
	if err != nil {
		return RedisKeyValue{Key: key, Error: err.Error()}
	}
	if keyType == "none" {
		return RedisKeyValue{Key: key, Type: "none", TTL: -2, Error: fmt.Sprintf("key %q does not exist", key)}
	}

	ttlDur, _ := client.TTL(ctx, key).Result()
	ttlSec := int64(-1)
	if ttlDur >= 0 {
		ttlSec = int64(ttlDur / time.Second)
	}
	encoding, _ := client.ObjectEncoding(ctx, key).Result()
	memBytes, _ := client.MemoryUsage(ctx, key).Result()

	out := RedisKeyValue{
		Key:         key,
		Type:        keyType,
		TTL:         ttlSec,
		Encoding:    encoding,
		MemoryBytes: memBytes,
	}

	switch keyType {
	case "string":
		val, err := client.Get(ctx, key).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		out.StringValue = val
		out.Length = int64(len(val))

	case "hash":
		m, err := client.HGetAll(ctx, key).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		fields := make([]string, 0, len(m))
		for f := range m {
			fields = append(fields, f)
		}
		sort.Strings(fields)
		entries := make([]RedisHashEntry, 0, len(fields))
		for _, f := range fields {
			entries = append(entries, RedisHashEntry{Field: f, Value: m[f]})
		}
		out.HashEntries = entries
		out.Length = int64(len(entries))

	case "list":
		length, _ := client.LLen(ctx, key).Result()
		items, err := client.LRange(ctx, key, 0, 999).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		out.ListItems = items
		out.Length = length

	case "set":
		length, _ := client.SCard(ctx, key).Result()
		members, err := client.SMembers(ctx, key).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		sort.Strings(members)
		out.SetMembers = members
		out.Length = length

	case "zset":
		length, _ := client.ZCard(ctx, key).Result()
		zs, err := client.ZRangeWithScores(ctx, key, 0, 999).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		members := make([]RedisZSetMember, 0, len(zs))
		for _, z := range zs {
			members = append(members, RedisZSetMember{
				Member: fmt.Sprint(z.Member),
				Score:  z.Score,
			})
		}
		out.ZSetMembers = members
		out.Length = length

	case "stream":
		length, _ := client.XLen(ctx, key).Result()
		msgs, err := client.XRevRangeN(ctx, key, "+", "-", 200).Result()
		if err != nil {
			out.Error = err.Error()
			return out
		}
		entries := make([]RedisStreamEntry, 0, len(msgs))
		for _, msg := range msgs {
			fields := make(map[string]string, len(msg.Values))
			for k, v := range msg.Values {
				fields[k] = fmt.Sprint(v)
			}
			entries = append(entries, RedisStreamEntry{ID: msg.ID, Fields: fields})
		}
		out.StreamEntries = entries
		out.Length = length
	}

	return out
}

func (h *Handler) redisSetKey(ctx context.Context, req RedisSetKeyRequest) error {
	if req.Key == "" {
		return fmt.Errorf("key is required")
	}
	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		return err
	}

	ttl := time.Duration(0)
	if req.TTL > 0 {
		ttl = time.Duration(req.TTL) * time.Second
	}

	switch strings.ToLower(req.Type) {
	case "", "string":
		return client.Set(ctx, req.Key, req.StringValue, ttl).Err()

	case "hash":
		if len(req.HashEntries) == 0 {
			return fmt.Errorf("at least one hash field is required")
		}
		args := make([]any, 0, len(req.HashEntries)*2)
		for _, e := range req.HashEntries {
			args = append(args, e.Field, e.Value)
		}
		pipe := client.TxPipeline()
		pipe.Del(ctx, req.Key)
		pipe.HSet(ctx, req.Key, args...)
		if ttl > 0 {
			pipe.Expire(ctx, req.Key, ttl)
		}
		_, err := pipe.Exec(ctx)
		return err

	case "list":
		if len(req.ListItems) == 0 {
			return fmt.Errorf("at least one list item is required")
		}
		args := make([]any, len(req.ListItems))
		for i, v := range req.ListItems {
			args[i] = v
		}
		pipe := client.TxPipeline()
		pipe.Del(ctx, req.Key)
		pipe.RPush(ctx, req.Key, args...)
		if ttl > 0 {
			pipe.Expire(ctx, req.Key, ttl)
		}
		_, err := pipe.Exec(ctx)
		return err

	case "set":
		if len(req.SetMembers) == 0 {
			return fmt.Errorf("at least one set member is required")
		}
		args := make([]any, len(req.SetMembers))
		for i, v := range req.SetMembers {
			args[i] = v
		}
		pipe := client.TxPipeline()
		pipe.Del(ctx, req.Key)
		pipe.SAdd(ctx, req.Key, args...)
		if ttl > 0 {
			pipe.Expire(ctx, req.Key, ttl)
		}
		_, err := pipe.Exec(ctx)
		return err

	case "zset":
		if len(req.ZSetMembers) == 0 {
			return fmt.Errorf("at least one sorted set member is required")
		}
		zs := make([]redis.Z, len(req.ZSetMembers))
		for i, m := range req.ZSetMembers {
			zs[i] = redis.Z{Score: m.Score, Member: m.Member}
		}
		pipe := client.TxPipeline()
		pipe.Del(ctx, req.Key)
		pipe.ZAdd(ctx, req.Key, zs...)
		if ttl > 0 {
			pipe.Expire(ctx, req.Key, ttl)
		}
		_, err := pipe.Exec(ctx)
		return err

	case "stream":
		if len(req.StreamFields) == 0 {
			return fmt.Errorf("at least one stream field is required")
		}
		vals := make(map[string]any, len(req.StreamFields))
		for k, v := range req.StreamFields {
			vals[k] = v
		}
		if err := client.XAdd(ctx, &redis.XAddArgs{Stream: req.Key, Values: vals}).Err(); err != nil {
			return err
		}
		if ttl > 0 {
			return client.Expire(ctx, req.Key, ttl).Err()
		}
		return nil

	default:
		return fmt.Errorf("unsupported Redis key type: %s", req.Type)
	}
}

func (h *Handler) redisMutateKey(ctx context.Context, req RedisMutateKeyRequest) error {
	if req.Key == "" {
		return fmt.Errorf("key is required")
	}
	client, err := h.mgr.GetRedis(req.ConnectionID, req.DB)
	if err != nil {
		return err
	}

	switch strings.ToLower(req.Action) {
	case "hset":
		return client.HSet(ctx, req.Key, req.Field, req.Value).Err()
	case "hdel":
		return client.HDel(ctx, req.Key, req.Field).Err()
	case "lpush":
		return client.LPush(ctx, req.Key, req.Value).Err()
	case "rpush":
		return client.RPush(ctx, req.Key, req.Value).Err()
	case "lset":
		return client.LSet(ctx, req.Key, req.Index, req.Value).Err()
	case "lrem":
		return client.LRem(ctx, req.Key, 1, req.Value).Err()
	case "sadd":
		return client.SAdd(ctx, req.Key, req.Value).Err()
	case "srem":
		return client.SRem(ctx, req.Key, req.Value).Err()
	case "zadd":
		return client.ZAdd(ctx, req.Key, redis.Z{Score: req.Score, Member: req.Value}).Err()
	case "zrem":
		return client.ZRem(ctx, req.Key, req.Value).Err()
	case "xadd":
		if len(req.Fields) == 0 {
			return fmt.Errorf("stream fields are required")
		}
		vals := make(map[string]any, len(req.Fields))
		for k, v := range req.Fields {
			vals[k] = v
		}
		id := req.EntryID
		if id == "" {
			id = "*"
		}
		return client.XAdd(ctx, &redis.XAddArgs{Stream: req.Key, ID: id, Values: vals}).Err()
	case "xdel":
		return client.XDel(ctx, req.Key, req.EntryID).Err()
	default:
		return fmt.Errorf("unsupported Redis mutation action: %s", req.Action)
	}
}

func (h *Handler) redisExecuteCommand(ctx context.Context, connectionID string, dbIndex int, command string) RedisCommandResponse {
	start := time.Now()
	args, err := ParseRedisCommandArgs(command)
	if err != nil {
		return RedisCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
	}
	if len(args) == 0 {
		return RedisCommandResponse{Error: "command is empty", ExecutionTimeMs: time.Since(start).Milliseconds()}
	}

	client, err := h.mgr.GetRedis(connectionID, dbIndex)
	if err != nil {
		return RedisCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
	}

	doArgs := make([]any, len(args))
	for i, a := range args {
		doArgs[i] = a
	}

	val, err := client.Do(ctx, doArgs...).Result()
	elapsed := time.Since(start).Milliseconds()
	if err == redis.Nil {
		return RedisCommandResponse{
			Output:          "(nil)",
			Raw:             nil,
			ExecutionTimeMs: elapsed,
		}
	}
	if err != nil {
		return RedisCommandResponse{
			Error:           err.Error(),
			ExecutionTimeMs: elapsed,
		}
	}
	return RedisCommandResponse{
		Output:          FormatRedisReply(val, 0),
		Raw:             normalizeRedisRaw(val),
		ExecutionTimeMs: elapsed,
	}
}

// ParseRedisCommandArgs 按 redis-cli 规则拆分命令行参数（支持双引号、单引号与反斜杠转义）。
func ParseRedisCommandArgs(cmd string) ([]string, error) {
	var args []string
	var cur strings.Builder
	inToken := false
	var quote rune

	runes := []rune(strings.TrimSpace(cmd))
	for i := 0; i < len(runes); i++ {
		ch := runes[i]
		if quote != 0 {
			if ch == '\\' && quote == '"' && i+1 < len(runes) {
				i++
				switch runes[i] {
				case 'n':
					cur.WriteRune('\n')
				case 'r':
					cur.WriteRune('\r')
				case 't':
					cur.WriteRune('\t')
				default:
					cur.WriteRune(runes[i])
				}
				continue
			}
			if ch == quote {
				quote = 0
				continue
			}
			cur.WriteRune(ch)
			continue
		}

		switch ch {
		case '"', '\'':
			quote = ch
			inToken = true
		case ' ', '\t', '\r', '\n':
			if inToken {
				args = append(args, cur.String())
				cur.Reset()
				inToken = false
			}
		default:
			cur.WriteRune(ch)
			inToken = true
		}
	}
	if quote != 0 {
		return nil, fmt.Errorf("unterminated quoted string in command")
	}
	if inToken {
		args = append(args, cur.String())
	}
	return args, nil
}

// FormatRedisReply 将 Redis 响应格式化为类 redis-cli 易读文本。
func FormatRedisReply(val any, indent int) string {
	if val == nil {
		return "(nil)"
	}
	prefix := strings.Repeat("  ", indent)
	switch v := val.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	case int64:
		return fmt.Sprintf("(integer) %d", v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(v)
	case []any:
		if len(v) == 0 {
			return "(empty array)"
		}
		var sb strings.Builder
		for i, item := range v {
			if i > 0 {
				sb.WriteByte('\n')
				sb.WriteString(prefix)
			}
			sb.WriteString(fmt.Sprintf("%d) %s", i+1, FormatRedisReply(item, indent+1)))
		}
		return sb.String()
	case map[any]any:
		if len(v) == 0 {
			return "(empty map)"
		}
		keys := make([]string, 0, len(v))
		strMap := make(map[string]any, len(v))
		for k, mv := range v {
			ks := fmt.Sprint(k)
			keys = append(keys, ks)
			strMap[ks] = mv
		}
		sort.Strings(keys)
		var sb strings.Builder
		for i, k := range keys {
			if i > 0 {
				sb.WriteByte('\n')
				sb.WriteString(prefix)
			}
			sb.WriteString(fmt.Sprintf("%s => %s", k, FormatRedisReply(strMap[k], indent+1)))
		}
		return sb.String()
	default:
		return fmt.Sprint(v)
	}
}

// normalizeRedisRaw 将 map[any]any 等 Go 类型转为可 JSON 序列化的结构。
func normalizeRedisRaw(val any) any {
	switch v := val.(type) {
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = normalizeRedisRaw(item)
		}
		return out
	case map[any]any:
		out := make(map[string]any, len(v))
		for k, mv := range v {
			out[fmt.Sprint(k)] = normalizeRedisRaw(mv)
		}
		return out
	case []byte:
		return string(v)
	default:
		return v
	}
}

// IsReadOnlyRedisCommand 判断 Redis 命令是否严格属于只读（供 MCP redis_read 门禁使用）。
func IsReadOnlyRedisCommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	cmd := strings.ToUpper(strings.TrimSpace(args[0]))
	switch cmd {
	case "PING", "ECHO", "TIME", "DBSIZE", "INFO", "ROLE", "LASTSAVE",
		"GET", "MGET", "STRLEN", "GETRANGE", "SUBSTR", "GETBIT", "BITCOUNT", "BITPOS",
		"EXISTS", "TYPE", "TTL", "PTTL", "EXPIRETIME", "PEXPIRETIME", "DUMP", "SCAN", "KEYS", "RANDOMKEY",
		"HGET", "HMGET", "HGETALL", "HKEYS", "HVALS", "HLEN", "HEXISTS", "HSTRLEN", "HSCAN", "HRANDFIELD",
		"LRANGE", "LLEN", "LINDEX", "LPOS",
		"SMEMBERS", "SCARD", "SISMEMBER", "SMISMEMBER", "SRANDMEMBER", "SSCAN", "SDIFF", "SINTER", "SUNION", "SINTERCARD",
		"ZRANGE", "ZREVRANGE", "ZRANGEBYSCORE", "ZREVRANGEBYSCORE", "ZRANGEBYLEX", "ZREVRANGEBYLEX",
		"ZCARD", "ZCOUNT", "ZLEXCOUNT", "ZSCORE", "ZMSCORE", "ZRANK", "ZREVRANK", "ZSCAN", "ZRANDMEMBER",
		"XRANGE", "XREVRANGE", "XLEN", "XPENDING",
		"PFCOUNT", "GEOPOS", "GEODIST", "GEOHASH", "GEOSEARCH":
		return true
	case "CONFIG":
		return len(args) >= 2 && strings.EqualFold(args[1], "GET")
	case "CLIENT":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "LIST" || sub == "ID" || sub == "INFO" || sub == "GETNAME"
	case "MEMORY":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "USAGE" || sub == "STATS" || sub == "DOCTOR"
	case "OBJECT":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "ENCODING" || sub == "IDLETIME" || sub == "FREQ" || sub == "REFCOUNT"
	case "CLUSTER":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "INFO" || sub == "NODES" || sub == "SLOTS" || sub == "SHARDS"
	case "SLOWLOG":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "GET" || sub == "LEN"
	case "XINFO":
		return len(args) >= 2
	case "ACL":
		if len(args) < 2 {
			return false
		}
		sub := strings.ToUpper(args[1])
		return sub == "LIST" || sub == "WHOAMI" || sub == "USERS" || sub == "GETUSER"
	}
	return false
}

// ─── 兼容标准 metadata / serverinfo / server_status ───

func (h *Handler) redisGetTables(ctx context.Context, connectionID string, database *string, search *string) ([]models.TableInfo, error) {
	dbIndex := 0
	if database != nil {
		dbIndex = db.ParseRedisDBIndex(*database)
	}
	pattern := "*"
	if search != nil && strings.TrimSpace(*search) != "" {
		s := strings.TrimSpace(*search)
		if strings.ContainsAny(s, "*?[]") {
			pattern = s
		} else {
			pattern = "*" + s + "*"
		}
	}
	res := h.redisScanKeys(ctx, RedisScanRequest{
		ConnectionID: connectionID,
		DB:           dbIndex,
		Pattern:      pattern,
		Cursor:       0,
		Count:        200,
	})
	if res.Error != "" {
		return nil, fmt.Errorf("%s", res.Error)
	}
	tables := make([]models.TableInfo, 0, len(res.Keys))
	for _, k := range res.Keys {
		kt := strings.ToUpper(k.Type)
		ttlStr := "No TTL"
		if k.TTL >= 0 {
			ttlStr = fmt.Sprintf("TTL: %ds", k.TTL)
		}
		tables = append(tables, models.TableInfo{
			TableName: k.Key,
			TableType: kt,
			Comment:   &ttlStr,
		})
	}
	return tables, nil
}

func parseRedisInfoMap(info string) map[string]string {
	m := make(map[string]string)
	for _, line := range strings.Split(info, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, ":", 2)
		if len(parts) == 2 {
			m[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
		}
	}
	return m
}

func (h *Handler) redisGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetRedis(connectionID, -1)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	dbType, _ := h.mgr.GetDBType(connectionID)
	if dbType == "" {
		dbType = "redis"
	}
	raw, err := client.Info(ctx, "server", "clients").Result()
	if err != nil {
		return ServerInfoResponse{}, err
	}
	kv := parseRedisInfoMap(raw)
	version := kv["redis_version"]
	if dbType == "valkey" && kv["valkey_version"] != "" {
		version = kv["valkey_version"]
	} else if version == "" {
		version = kv["valkey_version"]
	}
	resp := ServerInfoResponse{
		ServerType:   dbType,
		Version:      version,
		CharacterSet: "UTF-8",
	}
	if up := kv["uptime_in_seconds"]; up != "" {
		if sec, err := strconv.ParseInt(up, 10, 64); err == nil {
			s := formatDurationSeconds(sec)
			resp.Uptime = &s
		}
	}
	if mc := kv["maxclients"]; mc != "" {
		if n, err := strconv.Atoi(mc); err == nil {
			resp.MaxConnections = &n
		}
	}
	return resp, nil
}

func (h *Handler) redisGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetRedis(connectionID, -1)
	if err != nil {
		return ServerStatus{}, err
	}
	raw, err := client.Info(ctx, "server", "clients", "memory", "stats", "keyspace").Result()
	if err != nil {
		return ServerStatus{}, err
	}
	kv := parseRedisInfoMap(raw)

	var status ServerStatus
	status.Version = kv["redis_version"]
	if status.Version == "" {
		status.Version = kv["valkey_version"]
	}
	if sec, err := strconv.ParseInt(kv["uptime_in_seconds"], 10, 64); err == nil {
		status.Uptime = formatDurationSeconds(sec)
	}
	curConns, _ := strconv.Atoi(kv["connected_clients"])
	maxConns, _ := strconv.Atoi(kv["maxclients"])
	status.Connections = ConnectionStats{
		Current: curConns,
		Max:     maxConns,
		Active:  curConns,
	}
	status.Memory = MemoryStats{
		Used:  kv["used_memory_human"],
		Total: kv["maxmemory_human"],
	}
	if status.Memory.Total == "" || status.Memory.Total == "0B" {
		status.Memory.Total = kv["total_system_memory_human"]
	}
	status.Variables = map[string]string{
		"redis_mode":                kv["redis_mode"],
		"os":                        kv["os"],
		"used_memory_peak_human":    kv["used_memory_peak_human"],
		"instantaneous_ops_per_sec": kv["instantaneous_ops_per_sec"],
		"total_commands_processed":  kv["total_commands_processed"],
		"keyspace_hits":             kv["keyspace_hits"],
		"keyspace_misses":           kv["keyspace_misses"],
		"expired_keys":              kv["expired_keys"],
		"evicted_keys":              kv["evicted_keys"],
	}
	return status, nil
}

func formatDurationSeconds(sec int64) string {
	days := sec / 86400
	hours := (sec % 86400) / 3600
	mins := (sec % 3600) / 60
	if days > 0 {
		return fmt.Sprintf("%dd %dh %dm", days, hours, mins)
	}
	if hours > 0 {
		return fmt.Sprintf("%dh %dm", hours, mins)
	}
	return fmt.Sprintf("%dm %ds", mins, sec%60)
}
