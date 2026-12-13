package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/redis/go-redis/v9"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"

	"idblink/backend/db"
	"idblink/backend/models"
)

// ─── 实时监控类型定义 ───

// MonitorMetric 一个数值指标。Key 采用标准指标 key 或 <组>.<名字> 扩展 key，前端按 key 取翻译和单位格式。
type MonitorMetric struct {
	Key   string  `json:"key"`
	Value float64 `json:"value"`
	// ""（个数）/ "bytes" / "ms" / "seconds" / "ratio"（0..1）
	Unit string `json:"unit"`
}

// MonitorInfoRow 一次采样附带的文本 / 静态信息行。
type MonitorInfoRow struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// MonitorSample 一次监控采样。各库类型按自己有的部分填；不支持时 Supported=false，不报错。
// 所有切片字段返回前保证非 nil，避免序列化成 JSON null。
type MonitorSample struct {
	DbType            string           `json:"dbType"`
	SampledAtMs       int64            `json:"sampledAtMs"`
	Supported         bool             `json:"supported"`
	UnsupportedReason string           `json:"unsupportedReason,omitempty"`
	Gauges            []MonitorMetric  `json:"gauges"`
	Counters          []MonitorMetric  `json:"counters"`
	Info              []MonitorInfoRow `json:"info"`
	Warnings          []string         `json:"warnings"`
}

// MonitorActivity 当前在跑的操作 / 会话，统一成带列表格（列名 + 行）。
type MonitorActivity struct {
	Supported         bool       `json:"supported"`
	UnsupportedReason string     `json:"unsupportedReason,omitempty"`
	Columns           []string   `json:"columns"`
	Rows              [][]string `json:"rows"`
	Truncated         bool       `json:"truncated"`
	Warnings          []string   `json:"warnings"`
}

// MonitorSampleRequest 监控采样请求体。
type MonitorSampleRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database,omitempty"`
}

// MonitorActivityRequest 运行中操作查询请求体。
type MonitorActivityRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database,omitempty"`
}

// CancelMonitorOperationRequest 取消运行中操作请求体。
type CancelMonitorOperationRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database,omitempty"`
	OperationID  string `json:"operation_id"`
}

var (
	monitorSampleTimeout   = 5 * time.Second
	monitorActivityTimeout = 5 * time.Second
	monitorCancelTimeout   = 10 * time.Second
	monitorActivityMaxRows = 200
)

const (
	clickhouseActivityMarker = "idblink:monitor_activity"
	monitorMaxCommandRunes   = 500
	clickhouseMaxQueryIDLen  = 256
)

// ─── HTTP Handlers ───

// GetMonitorSample 一次调用取齐当前连接的一份实时监控采样（只读、best-effort、带超时）。
func (h *Handler) GetMonitorSample(w http.ResponseWriter, r *http.Request) {
	var req MonitorSampleRequest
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

	ctx, cancel := context.WithTimeout(r.Context(), monitorSampleTimeout)
	defer cancel()

	var sample MonitorSample
	switch {
	case db.IsRedisFamily(dbType):
		client, err := h.mgr.GetRedis(connID, -1)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		sample = sampleRedisMonitor(ctx, dbType, client)

	case db.IsMongoDB(dbType):
		client, err := h.mgr.GetMongo(connID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		sample = sampleMongoMonitor(ctx, dbType, realMongoMonitorSource{client: client})

	case db.SQLFamily(dbType) == "clickhouse":
		exec, _, err := h.getExecAndType(connID, req.Database)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		sample = sampleClickHouseMonitor(ctx, dbType, exec)

	case db.IsPostgresFamily(dbType):
		exec, _, err := h.getExecAndType(connID, req.Database)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		sample = samplePostgresMonitor(ctx, dbType, exec, strings.TrimSpace(req.Database))

	case db.IsMySQLFamily(dbType):
		exec, _, err := h.getExecAndType(connID, req.Database)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		sample = sampleMySQLMonitor(ctx, dbType, exec)

	default:
		sample = newMonitorSample(dbType, false)
		sample.UnsupportedReason = fmt.Sprintf("real-time metrics sampling is not supported for %s", dbType)
	}

	ensureSampleSlices(&sample)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(sample)
}

// GetMonitorActivity 获取当前在跑的操作 / 会话列表（Redis / MongoDB / ClickHouse）。
// PG 系和 MySQL 系沿用现有 GetProcessList，此处返回 Supported=false。
func (h *Handler) GetMonitorActivity(w http.ResponseWriter, r *http.Request) {
	var req MonitorActivityRequest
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

	ctx, cancel := context.WithTimeout(r.Context(), monitorActivityTimeout)
	defer cancel()

	var activity MonitorActivity
	switch {
	case db.IsRedisFamily(dbType):
		client, err := h.mgr.GetRedis(connID, -1)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		activity = redisMonitorActivity(ctx, client, monitorActivityMaxRows)

	case db.IsMongoDB(dbType):
		client, err := h.mgr.GetMongo(connID)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		activity = mongoMonitorActivity(ctx, realMongoMonitorSource{client: client}, monitorActivityMaxRows)

	case db.SQLFamily(dbType) == "clickhouse":
		exec, _, err := h.getExecAndType(connID, req.Database)
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		activity = clickHouseMonitorActivity(ctx, exec, monitorActivityMaxRows)

	case db.IsPostgresFamily(dbType) || db.IsMySQLFamily(dbType):
		activity = newMonitorActivity(false, nil)
		activity.UnsupportedReason = fmt.Sprintf("use GetProcessList for %s process activity", dbType)

	default:
		activity = newMonitorActivity(false, nil)
		activity.UnsupportedReason = fmt.Sprintf("live activity monitoring is not supported for %s", dbType)
	}

	ensureActivitySlices(&activity)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(activity)
}

// CancelMonitorOperation 取消一条正在运行的监控操作（ClickHouse KILL QUERY / MongoDB killOp / Redis CLIENT KILL）。
// 属于写操作：只读连接上由 backend/readonly_guard.go 默认拒绝。
func (h *Handler) CancelMonitorOperation(w http.ResponseWriter, r *http.Request) {
	var req CancelMonitorOperationRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	connID := strings.TrimSpace(req.ConnectionID)
	if connID == "" {
		writeJSONError(w, "connection_id is required")
		return
	}
	opID := strings.TrimSpace(req.OperationID)
	if opID == "" {
		writeJSONError(w, "operation_id is required")
		return
	}

	dbType, err := h.mgr.GetDBType(connID)
	if err != nil {
		writeJSONError(w, fmt.Sprintf("connection lookup failed: %v", err))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), monitorCancelTimeout)
	defer cancel()

	switch {
	case db.IsRedisFamily(dbType):
		client, getErr := h.mgr.GetRedis(connID, -1)
		if getErr != nil {
			err = getErr
			break
		}
		err = redisCancelOperation(ctx, client, opID)

	case db.IsMongoDB(dbType):
		client, getErr := h.mgr.GetMongo(connID)
		if getErr != nil {
			err = getErr
			break
		}
		err = mongoCancelOperation(ctx, realMongoMonitorSource{client: client}, opID)

	case db.SQLFamily(dbType) == "clickhouse":
		exec, _, getErr := h.getExecAndType(connID, req.Database)
		if getErr != nil {
			err = getErr
			break
		}
		err = clickHouseCancelOperation(ctx, exec, opID)

	default:
		err = fmt.Errorf("canceling monitor operations is not supported for %s", dbType)
	}

	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

// ─── 通用工具 ───

func newMonitorSample(dbType string, supported bool) MonitorSample {
	return MonitorSample{
		DbType:      dbType,
		SampledAtMs: time.Now().UnixMilli(),
		Supported:   supported,
		Gauges:      []MonitorMetric{},
		Counters:    []MonitorMetric{},
		Info:        []MonitorInfoRow{},
		Warnings:    []string{},
	}
}

func ensureSampleSlices(s *MonitorSample) {
	if s.Gauges == nil {
		s.Gauges = []MonitorMetric{}
	}
	if s.Counters == nil {
		s.Counters = []MonitorMetric{}
	}
	if s.Info == nil {
		s.Info = []MonitorInfoRow{}
	}
	if s.Warnings == nil {
		s.Warnings = []string{}
	}
	if s.SampledAtMs == 0 {
		s.SampledAtMs = time.Now().UnixMilli()
	}
}

func newMonitorActivity(supported bool, columns []string) MonitorActivity {
	cols := columns
	if cols == nil {
		cols = []string{}
	}
	return MonitorActivity{
		Supported: supported,
		Columns:   cols,
		Rows:      [][]string{},
		Warnings:  []string{},
	}
}

func ensureActivitySlices(a *MonitorActivity) {
	if a.Columns == nil {
		a.Columns = []string{}
	}
	if a.Rows == nil {
		a.Rows = [][]string{}
	}
	if a.Warnings == nil {
		a.Warnings = []string{}
	}
}

func appendMetric(dst *[]MonitorMetric, key string, val float64, unit string) {
	if math.IsNaN(val) || math.IsInf(val, 0) {
		return
	}
	*dst = append(*dst, MonitorMetric{Key: key, Value: val, Unit: unit})
}

func appendInfo(dst *[]MonitorInfoRow, key, val string) {
	v := strings.TrimSpace(val)
	if v == "" {
		return
	}
	*dst = append(*dst, MonitorInfoRow{Key: key, Value: v})
}

func clampRatio(v float64) float64 {
	if math.IsNaN(v) || v < 0 {
		return 0
	}
	if math.IsInf(v, 1) || v > 1 {
		return 1
	}
	return v
}

func isMonitorContextErr(ctx context.Context, err error) bool {
	return ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled)
}

func contextTimeoutWarning(ctx context.Context, err error) string {
	if errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled) {
		return "sampling canceled; returning partial metrics"
	}
	return "sampling timed out; returning partial metrics"
}

func formatMonitorUptime(sec int64) string {
	if sec < 0 {
		sec = 0
	}
	days := sec / 86400
	hours := (sec % 86400) / 3600
	mins := (sec % 3600) / 60
	rem := sec % 60
	if days > 0 {
		return fmt.Sprintf("%dd %dh %dm", days, hours, mins)
	}
	if hours > 0 {
		return fmt.Sprintf("%dh %dm %ds", hours, mins, rem)
	}
	if mins > 0 {
		return fmt.Sprintf("%dm %ds", mins, rem)
	}
	return fmt.Sprintf("%ds", rem)
}

func truncateMonitorText(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-3]) + "..."
}

func parseFloatStrict(s string) (float64, bool) {
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, false
	}
	return v, true
}

// ─── Redis / Valkey ───

type parsedRedisInfo struct {
	fields        map[string]string
	hasKeyspace   bool
	keysTotal     float64
	keysExpiring  float64
	hasMaxLag     bool
	replicaMaxLag float64
}

// parseRedisInfoSections 解析 Redis/Valkey INFO 文本，提取普通字段、keyspace 汇总和主库视角的复制延迟。
func parseRedisInfoSections(raw string) parsedRedisInfo {
	out := parsedRedisInfo{
		fields: make(map[string]string),
	}
	section := ""
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(strings.TrimRight(line, "\r"))
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#") {
			section = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(line, "#")))
			if section == "keyspace" {
				out.hasKeyspace = true
			}
			continue
		}
		parts := strings.SplitN(line, ":", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.TrimSpace(parts[0])
		v := strings.TrimSpace(parts[1])
		if k == "" {
			continue
		}

		// Keyspace: db0:keys=100,expires=20,avg_ttl=3600
		if (section == "keyspace" || section == "") && isRedisKeyspaceDBKey(k) {
			out.hasKeyspace = true
			keys, expires := parseRedisKeyspaceLine(v)
			out.keysTotal += keys
			out.keysExpiring += expires
			continue
		}

		// Replication on master: slave0:ip=...,port=...,state=online,offset=...,lag=1
		if section == "replication" && strings.HasPrefix(k, "slave") && isAllDigits(strings.TrimPrefix(k, "slave")) {
			if lag, ok := parseRedisReplicaLag(v); ok {
				if !out.hasMaxLag || lag > out.replicaMaxLag {
					out.replicaMaxLag = lag
					out.hasMaxLag = true
				}
			}
			continue
		}

		// 避免覆盖已有的同名字段（commandstats 等段不会撞）
		if _, exists := out.fields[k]; !exists {
			out.fields[k] = v
		}
	}
	return out
}

func isRedisKeyspaceDBKey(k string) bool {
	if !strings.HasPrefix(k, "db") || len(k) <= 2 {
		return false
	}
	return isAllDigits(k[2:])
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func parseRedisKeyspaceLine(v string) (keys float64, expires float64) {
	for _, part := range strings.Split(v, ",") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) != 2 {
			continue
		}
		switch strings.TrimSpace(kv[0]) {
		case "keys":
			if n, ok := parseFloatStrict(kv[1]); ok && n >= 0 {
				keys = n
			}
		case "expires":
			if n, ok := parseFloatStrict(kv[1]); ok && n >= 0 {
				expires = n
			}
		}
	}
	return keys, expires
}

func parseRedisReplicaLag(v string) (float64, bool) {
	for _, part := range strings.Split(v, ",") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) == 2 && strings.TrimSpace(kv[0]) == "lag" {
			if n, ok := parseFloatStrict(kv[1]); ok && n >= 0 {
				return n, true
			}
		}
	}
	return 0, false
}

// buildRedisMonitorSample 将解析后的 Redis INFO 和可选 CONFIG GET 补充值组装成 MonitorSample。
func buildRedisMonitorSample(dbType string, info parsedRedisInfo, hasInfo bool, warnings []string) MonitorSample {
	sample := newMonitorSample(dbType, true)
	sample.Warnings = append(sample.Warnings, warnings...)
	if !hasInfo {
		return sample
	}

	kv := info.fields
	getNum := func(key string) (float64, bool) {
		raw, ok := kv[key]
		if !ok {
			return 0, false
		}
		return parseFloatStrict(raw)
	}

	// Gauges
	if v, ok := getNum("connected_clients"); ok {
		appendMetric(&sample.Gauges, "connections.active", v, "")
	}
	if v, ok := getNum("maxclients"); ok && v > 0 {
		appendMetric(&sample.Gauges, "connections.max", v, "")
	}
	if v, ok := getNum("blocked_clients"); ok {
		appendMetric(&sample.Gauges, "redis.blocked_clients", v, "")
	}

	usedMem, hasUsedMem := getNum("used_memory")
	if hasUsedMem {
		appendMetric(&sample.Gauges, "memory.used_bytes", usedMem, "bytes")
	}
	maxMem, hasMaxMem := getNum("maxmemory")
	if !hasMaxMem || maxMem <= 0 {
		if sysMem, ok := getNum("total_system_memory"); ok && sysMem > 0 {
			maxMem = sysMem
			hasMaxMem = true
		}
	}
	if hasMaxMem && maxMem > 0 {
		appendMetric(&sample.Gauges, "memory.max_bytes", maxMem, "bytes")
		if hasUsedMem {
			appendMetric(&sample.Gauges, "memory.ratio", clampRatio(usedMem/maxMem), "ratio")
		}
	}
	if v, ok := getNum("used_memory_rss"); ok {
		appendMetric(&sample.Gauges, "redis.memory_rss_bytes", v, "bytes")
	}
	if v, ok := getNum("used_memory_peak"); ok {
		appendMetric(&sample.Gauges, "redis.memory_peak_bytes", v, "bytes")
	}
	if v, ok := getNum("mem_fragmentation_ratio"); ok {
		appendMetric(&sample.Gauges, "redis.mem_fragmentation_ratio", v, "")
	}

	hits, hasHits := getNum("keyspace_hits")
	misses, hasMisses := getNum("keyspace_misses")
	if hasHits && hasMisses && hits+misses > 0 {
		appendMetric(&sample.Gauges, "cache.hit_ratio", clampRatio(hits/(hits+misses)), "ratio")
	}

	// INFO 成功时即使实例为空（0 key），键数也是明确观测到的 0
	appendMetric(&sample.Gauges, "keys.total", info.keysTotal, "")
	appendMetric(&sample.Gauges, "keys.expiring", info.keysExpiring, "")

	role := strings.ToLower(strings.TrimSpace(kv["role"]))
	if v, ok := getNum("connected_slaves"); ok {
		appendMetric(&sample.Gauges, "replication.connected_replicas", v, "")
	}
	if role == "slave" || role == "replica" {
		if v, ok := getNum("master_last_io_seconds_ago"); ok && v >= 0 {
			appendMetric(&sample.Gauges, "replication.lag_seconds", v, "seconds")
		}
	} else if info.hasMaxLag {
		appendMetric(&sample.Gauges, "replication.lag_seconds", info.replicaMaxLag, "seconds")
	}

	if up, ok := getNum("uptime_in_seconds"); ok {
		appendMetric(&sample.Gauges, "uptime.seconds", up, "seconds")
		appendInfo(&sample.Info, "uptime", formatMonitorUptime(int64(up)))
	}

	// Counters
	if v, ok := getNum("total_connections_received"); ok {
		appendMetric(&sample.Counters, "total_connections", v, "")
	}
	if v, ok := getNum("total_commands_processed"); ok {
		appendMetric(&sample.Counters, "total_commands", v, "")
	}
	if hasHits {
		appendMetric(&sample.Counters, "hits", hits, "")
	}
	if hasMisses {
		appendMetric(&sample.Counters, "misses", misses, "")
	}
	if v, ok := getNum("expired_keys"); ok {
		appendMetric(&sample.Counters, "expired_keys", v, "")
	}
	if v, ok := getNum("evicted_keys"); ok {
		appendMetric(&sample.Counters, "evicted_keys", v, "")
	}
	if v, ok := getNum("total_net_input_bytes"); ok {
		appendMetric(&sample.Counters, "net.input_bytes", v, "bytes")
	}
	if v, ok := getNum("total_net_output_bytes"); ok {
		appendMetric(&sample.Counters, "net.output_bytes", v, "bytes")
	}
	if v, ok := getNum("rejected_connections"); ok {
		appendMetric(&sample.Counters, "redis.rejected_connections", v, "")
	}

	// Info
	version := kv["redis_version"]
	if dbType == "valkey" && kv["valkey_version"] != "" {
		version = kv["valkey_version"]
	} else if version == "" {
		version = kv["valkey_version"]
	}
	appendInfo(&sample.Info, "version", version)
	appendInfo(&sample.Info, "role", normalizeRedisRole(kv["role"]))
	appendInfo(&sample.Info, "mode", kv["redis_mode"])
	if ce, ok := kv["cluster_enabled"]; ok {
		if ce == "1" {
			appendInfo(&sample.Info, "cluster", "enabled")
		} else {
			appendInfo(&sample.Info, "cluster", "disabled")
		}
	}
	appendInfo(&sample.Info, "maxmemory_policy", kv["maxmemory_policy"])
	appendInfo(&sample.Info, "os", kv["os"])
	appendInfo(&sample.Info, "master_link_status", kv["master_link_status"])

	return sample
}

// normalizeRedisRole Redis INFO 里主库写的是 master、从库是 slave（个别分支写 replica），
// 归一成前端有词条的 primary / replica（和 PG 一致）；别的取值原样返回
func normalizeRedisRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "master":
		return "primary"
	case "slave", "replica":
		return "replica"
	default:
		return role
	}
}

func sampleRedisMonitor(ctx context.Context, dbType string, client *redis.Client) MonitorSample {
	var warnings []string

	var infoCmd *redis.StringCmd
	err := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
		infoCmd = p.Info(ctx, "all")
	})
	rawInfo := ""
	hasInfo := false
	if err != nil {
		if isMonitorContextErr(ctx, err) {
			warnings = append(warnings, contextTimeoutWarning(ctx, err))
			return buildRedisMonitorSample(dbType, parsedRedisInfo{}, false, warnings)
		}
		// 部分代理或旧版 Redis 不支持 INFO all，降级到默认 INFO
		var fallbackCmd *redis.StringCmd
		err2 := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
			fallbackCmd = p.Info(ctx)
		})
		if err2 != nil {
			if isMonitorContextErr(ctx, err2) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err2))
			} else {
				warnings = append(warnings, fmt.Sprintf("INFO command failed: %v", err2))
			}
			return buildRedisMonitorSample(dbType, parsedRedisInfo{}, false, warnings)
		}
		rawInfo = fallbackCmd.Val()
		hasInfo = true
	} else {
		rawInfo = infoCmd.Val()
		hasInfo = true
	}

	parsed := parseRedisInfoSections(rawInfo)

	// maxmemory / maxclients 不在 INFO 中时（如旧版 Redis 或受限 INFO）通过 CONFIG GET 补充；
	// CONFIG GET 被禁用或无权限时仅记录 warning，不让采样报错。
	_, hasMaxMem := parsed.fields["maxmemory"]
	_, hasMaxClients := parsed.fields["maxclients"]
	if (!hasMaxMem || !hasMaxClients) && ctx.Err() == nil {
		var maxMemCmd, maxClientsCmd *redis.MapStringStringCmd
		cfgErr := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
			if !hasMaxMem {
				maxMemCmd = p.ConfigGet(ctx, "maxmemory")
			}
			if !hasMaxClients {
				maxClientsCmd = p.ConfigGet(ctx, "maxclients")
			}
		})
		if isMonitorContextErr(ctx, cfgErr) {
			warnings = append(warnings, contextTimeoutWarning(ctx, cfgErr))
			return buildRedisMonitorSample(dbType, parsed, hasInfo, warnings)
		}
		if maxMemCmd != nil {
			if maxMemCmd.Err() != nil {
				warnings = append(warnings, fmt.Sprintf("CONFIG GET maxmemory unavailable: %v", maxMemCmd.Err()))
			} else if v, ok := lookupCaseInsensitive(maxMemCmd.Val(), "maxmemory"); ok {
				parsed.fields["maxmemory"] = v
			}
		}
		if maxClientsCmd != nil {
			if maxClientsCmd.Err() != nil {
				warnings = append(warnings, fmt.Sprintf("CONFIG GET maxclients unavailable: %v", maxClientsCmd.Err()))
			} else if v, ok := lookupCaseInsensitive(maxClientsCmd.Val(), "maxclients"); ok {
				parsed.fields["maxclients"] = v
			}
		}
	}

	return buildRedisMonitorSample(dbType, parsed, hasInfo, warnings)
}

func lookupCaseInsensitive(m map[string]string, target string) (string, bool) {
	if v, ok := m[target]; ok {
		return v, true
	}
	for k, v := range m {
		if strings.EqualFold(k, target) {
			return v, true
		}
	}
	return "", false
}

var redisActivityColumns = []string{"id", "addr", "name", "cmd", "age", "idle", "db"}

// parseRedisClientList 解析 Redis CLIENT LIST 输出。
func parseRedisClientList(raw string, maxRows int) MonitorActivity {
	act := newMonitorActivity(true, append([]string(nil), redisActivityColumns...))
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(strings.TrimRight(line, "\r"))
		if line == "" {
			continue
		}
		if maxRows > 0 && len(act.Rows) >= maxRows {
			act.Truncated = true
			break
		}
		fields := make(map[string]string, 16)
		for _, tok := range strings.Fields(line) {
			kv := strings.SplitN(tok, "=", 2)
			if len(kv) == 2 {
				fields[kv[0]] = kv[1]
			}
		}
		row := []string{
			fields["id"],
			fields["addr"],
			fields["name"],
			fields["cmd"],
			fields["age"],
			fields["idle"],
			fields["db"],
		}
		act.Rows = append(act.Rows, row)
	}
	return act
}

func redisMonitorActivity(ctx context.Context, client *redis.Client, maxRows int) MonitorActivity {
	var listCmd *redis.StringCmd
	err := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
		listCmd = p.ClientList(ctx)
	})
	if err != nil {
		act := newMonitorActivity(true, append([]string(nil), redisActivityColumns...))
		if isMonitorContextErr(ctx, err) {
			act.Warnings = append(act.Warnings, contextTimeoutWarning(ctx, err))
		} else {
			act.Warnings = append(act.Warnings, fmt.Sprintf("CLIENT LIST failed: %v", err))
		}
		return act
	}
	return parseRedisClientList(listCmd.Val(), maxRows)
}

func validateRedisClientID(opID string) (string, error) {
	id := strings.TrimSpace(opID)
	if id == "" || !isAllDigits(id) {
		return "", fmt.Errorf("invalid Redis client id %q: must be a non-negative integer", opID)
	}
	if _, err := strconv.ParseUint(id, 10, 64); err != nil {
		return "", fmt.Errorf("invalid Redis client id %q: %w", opID, err)
	}
	return id, nil
}

func redisCancelOperation(ctx context.Context, client *redis.Client, opID string) error {
	id, err := validateRedisClientID(opID)
	if err != nil {
		return err
	}
	val, err := client.Do(ctx, "CLIENT", "KILL", "ID", id).Result()
	if err != nil {
		return fmt.Errorf("failed to kill Redis client %s: %w", id, err)
	}
	if n, ok := val.(int64); ok && n == 0 {
		return fmt.Errorf("Redis client %s was not found or already closed", id)
	}
	return nil
}

// ─── MongoDB ───

// mongoMonitorSource 隔离 MongoDB admin 命令调用，便于单元测试注入假实现。
type mongoMonitorSource interface {
	RunAdminCommand(ctx context.Context, cmd bson.D) (bson.M, error)
}

type realMongoMonitorSource struct {
	client *mongo.Client
}

func (s realMongoMonitorSource) RunAdminCommand(ctx context.Context, cmd bson.D) (bson.M, error) {
	var out bson.M
	if err := s.client.Database("admin").RunCommand(ctx, cmd).Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

// bsonGet 兼容 mongo-driver v2 解码嵌套文档为 bson.D 或 bson.M / map[string]any 的各种形态。
func bsonGet(doc any, keys ...string) (any, bool) {
	cur := doc
	for _, key := range keys {
		if cur == nil {
			return nil, false
		}
		switch m := cur.(type) {
		case bson.M:
			v, ok := m[key]
			if !ok {
				return nil, false
			}
			cur = v
		case map[string]any:
			v, ok := m[key]
			if !ok {
				return nil, false
			}
			cur = v
		case bson.D:
			found := false
			for _, elem := range m {
				if elem.Key == key {
					cur = elem.Value
					found = true
					break
				}
			}
			if !found {
				return nil, false
			}
		default:
			return nil, false
		}
	}
	return cur, cur != nil
}

func bsonEntries(doc any) []bson.E {
	switch m := doc.(type) {
	case bson.D:
		return m
	case bson.M:
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		out := make([]bson.E, 0, len(keys))
		for _, k := range keys {
			out = append(out, bson.E{Key: k, Value: m[k]})
		}
		return out
	case map[string]any:
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		out := make([]bson.E, 0, len(keys))
		for _, k := range keys {
			out = append(out, bson.E{Key: k, Value: m[k]})
		}
		return out
	default:
		return nil
	}
}

func bsonAsFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case int:
		return float64(n), true
	case int32:
		return float64(n), true
	case int64:
		return float64(n), true
	case uint:
		return float64(n), true
	case uint32:
		return float64(n), true
	case uint64:
		return float64(n), true
	case float32:
		f := float64(n)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return 0, false
		}
		return n, true
	case json.Number:
		return parseFloatStrict(n.String())
	default:
		return 0, false
	}
}

func bsonAsBool(v any) (bool, bool) {
	b, ok := v.(bool)
	return b, ok
}

func bsonAsString(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok
}

func bsonAsSlice(v any) ([]any, bool) {
	switch arr := v.(type) {
	case bson.A:
		return []any(arr), true
	case []any:
		return arr, true
	case []bson.M:
		out := make([]any, len(arr))
		for i := range arr {
			out[i] = arr[i]
		}
		return out, true
	case []bson.D:
		out := make([]any, len(arr))
		for i := range arr {
			out[i] = arr[i]
		}
		return out, true
	default:
		return nil, false
	}
}

func bsonAsTime(v any) (time.Time, bool) {
	switch t := v.(type) {
	case bson.DateTime:
		return t.Time(), true
	case time.Time:
		return t, true
	default:
		return time.Time{}, false
	}
}

// buildMongoMonitorSample 将 serverStatus / replSetGetStatus / buildInfo 文档解析为 MonitorSample。
func buildMongoMonitorSample(dbType string, srvStatus, replStatus, buildInfo bson.M, warnings []string) MonitorSample {
	sample := newMonitorSample(dbType, true)
	sample.Warnings = append(sample.Warnings, warnings...)

	if srvStatus == nil && buildInfo == nil {
		return sample
	}

	// Connections: current / available -> active / max
	if cur, ok := bsonGetNum(srvStatus, "connections", "current"); ok {
		appendMetric(&sample.Gauges, "connections.active", cur, "")
		if avail, okAvail := bsonGetNum(srvStatus, "connections", "available"); okAvail {
			appendMetric(&sample.Gauges, "connections.max", cur+avail, "")
		}
		if execActive, okAct := bsonGetNum(srvStatus, "connections", "active"); okAct {
			idle := cur - execActive
			if idle < 0 {
				idle = 0
			}
			appendMetric(&sample.Gauges, "connections.idle", idle, "")
		}
	}
	if created, ok := bsonGetNum(srvStatus, "connections", "totalCreated"); ok {
		appendMetric(&sample.Counters, "total_connections", created, "")
	}

	// Memory (MongoDB reports resident / virtual in MiB)
	const mib = 1024 * 1024
	if resMB, ok := bsonGetNum(srvStatus, "mem", "resident"); ok {
		appendMetric(&sample.Gauges, "memory.used_bytes", resMB*mib, "bytes")
	}
	if virtMB, ok := bsonGetNum(srvStatus, "mem", "virtual"); ok {
		appendMetric(&sample.Gauges, "mongo.memory_virtual_bytes", virtMB*mib, "bytes")
	}

	// WiredTiger cache & concurrentTransactions tickets
	if wtUsed, ok := bsonGetNum(srvStatus, "wiredTiger", "cache", "bytes currently in the cache"); ok {
		appendMetric(&sample.Gauges, "cache.used_bytes", wtUsed, "bytes")
	}
	if wtMax, ok := bsonGetNum(srvStatus, "wiredTiger", "cache", "maximum bytes configured"); ok {
		appendMetric(&sample.Gauges, "cache.total_bytes", wtMax, "bytes")
	}
	if wtDirty, ok := bsonGetNum(srvStatus, "wiredTiger", "cache", "tracked dirty bytes in the cache"); ok {
		appendMetric(&sample.Gauges, "mongo.cache_dirty_bytes", wtDirty, "bytes")
	}
	if reqPages, okReq := bsonGetNum(srvStatus, "wiredTiger", "cache", "pages requested from the cache"); okReq && reqPages > 0 {
		if readPages, okRead := bsonGetNum(srvStatus, "wiredTiger", "cache", "pages read into cache"); okRead {
			appendMetric(&sample.Gauges, "cache.hit_ratio", clampRatio((reqPages-readPages)/reqPages), "ratio")
		}
	}
	if v, ok := bsonGetNum(srvStatus, "wiredTiger", "concurrentTransactions", "read", "available"); ok {
		appendMetric(&sample.Gauges, "mongo.wt_read_tickets_available", v, "")
	}
	if v, ok := bsonGetNum(srvStatus, "wiredTiger", "concurrentTransactions", "read", "out"); ok {
		appendMetric(&sample.Gauges, "mongo.wt_read_tickets_out", v, "")
	}
	if v, ok := bsonGetNum(srvStatus, "wiredTiger", "concurrentTransactions", "write", "available"); ok {
		appendMetric(&sample.Gauges, "mongo.wt_write_tickets_available", v, "")
	}
	if v, ok := bsonGetNum(srvStatus, "wiredTiger", "concurrentTransactions", "write", "out"); ok {
		appendMetric(&sample.Gauges, "mongo.wt_write_tickets_out", v, "")
	}

	// Active / queued operations
	if activeOps, ok := bsonGetNum(srvStatus, "globalLock", "activeClients", "total"); ok {
		appendMetric(&sample.Gauges, "ops.active", activeOps, "")
	}
	if queuedOps, ok := bsonGetNum(srvStatus, "globalLock", "currentQueue", "total"); ok {
		appendMetric(&sample.Gauges, "ops.queued", queuedOps, "")
	}

	// Uptime
	uptimeSec, hasUptime := 0.0, false
	if ms, ok := bsonGetNum(srvStatus, "uptimeMillis"); ok {
		uptimeSec = ms / 1000.0
		hasUptime = true
	} else if s, ok := bsonGetNum(srvStatus, "uptime"); ok {
		uptimeSec = s
		hasUptime = true
	}
	if hasUptime {
		appendMetric(&sample.Gauges, "uptime.seconds", uptimeSec, "seconds")
		appendInfo(&sample.Info, "uptime", formatMonitorUptime(int64(uptimeSec)))
	}

	// Replication metrics from replSetGetStatus
	if replStatus != nil {
		if membersRaw, ok := bsonGet(replStatus, "members"); ok {
			if members, okSlice := bsonAsSlice(membersRaw); okSlice {
				var primaryTime time.Time
				hasPrimary := false
				var secondaryTimes []time.Time
				var connectedReplicas float64
				var selfLag float64
				hasSelfLag := false
				var selfTime time.Time
				selfIsSecondary := false

				for _, m := range members {
					state, _ := bsonGetNum(m, "state")
					stateStr, _ := bsonGetStr(m, "stateStr")
					health, hasHealth := bsonGetNum(m, "health")
					optTimeRaw, hasOpt := bsonGet(m, "optimeDate")
					optTime, okTime := bsonAsTime(optTimeRaw)
					isSelf, _ := bsonGetBool(m, "self")

					if state == 1 || strings.EqualFold(stateStr, "PRIMARY") {
						if hasOpt && okTime {
							primaryTime = optTime
							hasPrimary = true
						}
					} else if state == 2 || strings.EqualFold(stateStr, "SECONDARY") {
						if !hasHealth || health >= 1 {
							connectedReplicas++
							if hasOpt && okTime {
								secondaryTimes = append(secondaryTimes, optTime)
								if isSelf {
									selfIsSecondary = true
									selfTime = optTime
								}
							}
						}
					}
				}
				appendMetric(&sample.Gauges, "replication.connected_replicas", connectedReplicas, "")
				if hasPrimary {
					if selfIsSecondary {
						lag := primaryTime.Sub(selfTime).Seconds()
						if lag < 0 {
							lag = 0
						}
						selfLag = lag
						hasSelfLag = true
					} else if len(secondaryTimes) > 0 {
						maxLag := 0.0
						for _, st := range secondaryTimes {
							lag := primaryTime.Sub(st).Seconds()
							if lag > maxLag {
								maxLag = lag
							}
						}
						selfLag = maxLag
						hasSelfLag = true
					}
				}
				if hasSelfLag {
					appendMetric(&sample.Gauges, "replication.lag_seconds", selfLag, "seconds")
				}
			}
		}
	}

	// Counters: opcounters
	var writeTotal float64
	hasWrite := false
	if v, ok := bsonGetNum(srvStatus, "opcounters", "query"); ok {
		appendMetric(&sample.Counters, "queries", v, "")
	}
	if v, ok := bsonGetNum(srvStatus, "opcounters", "insert"); ok {
		appendMetric(&sample.Counters, "inserts", v, "")
		writeTotal += v
		hasWrite = true
	}
	if v, ok := bsonGetNum(srvStatus, "opcounters", "update"); ok {
		appendMetric(&sample.Counters, "updates", v, "")
		writeTotal += v
		hasWrite = true
	}
	if v, ok := bsonGetNum(srvStatus, "opcounters", "delete"); ok {
		appendMetric(&sample.Counters, "deletes", v, "")
		writeTotal += v
		hasWrite = true
	}
	if v, ok := bsonGetNum(srvStatus, "opcounters", "getmore"); ok {
		appendMetric(&sample.Counters, "gets", v, "")
	}
	if v, ok := bsonGetNum(srvStatus, "opcounters", "command"); ok {
		appendMetric(&sample.Counters, "total_commands", v, "")
	}
	if hasWrite {
		appendMetric(&sample.Counters, "write", writeTotal, "")
	}
	if v, ok := bsonGetNum(srvStatus, "metrics", "queryExecutor", "scannedObjects"); ok {
		appendMetric(&sample.Counters, "scan", v, "")
	}
	if cmdsRaw, ok := bsonGet(srvStatus, "metrics", "commands"); ok {
		var failedTotal float64
		hasFailed := false
		for _, entry := range bsonEntries(cmdsRaw) {
			if f, okF := bsonGetNum(entry.Value, "failed"); okF {
				failedTotal += f
				hasFailed = true
			}
		}
		if hasFailed {
			appendMetric(&sample.Counters, "mongo.commands_failed", failedTotal, "")
		}
	}

	// Network counters
	if v, ok := bsonGetNum(srvStatus, "network", "bytesIn"); ok {
		appendMetric(&sample.Counters, "net.input_bytes", v, "bytes")
	}
	if v, ok := bsonGetNum(srvStatus, "network", "bytesOut"); ok {
		appendMetric(&sample.Counters, "net.output_bytes", v, "bytes")
	}

	// Info
	version, _ := bsonGetStr(srvStatus, "version")
	if version == "" {
		version, _ = bsonGetStr(buildInfo, "version")
	}
	appendInfo(&sample.Info, "version", version)

	proc, _ := bsonGetStr(srvStatus, "process")
	appendInfo(&sample.Info, "mode", proc)

	role := "standalone"
	if replDoc, hasRepl := bsonGet(srvStatus, "repl"); hasRepl {
		if setName, ok := bsonGetStr(replDoc, "setName"); ok {
			appendInfo(&sample.Info, "cluster", setName)
		}
		if isPrimary, _ := bsonGetBool(replDoc, "isWritablePrimary"); isPrimary {
			role = "primary"
		} else if isMaster, _ := bsonGetBool(replDoc, "ismaster"); isMaster {
			role = "primary"
		} else if isSec, _ := bsonGetBool(replDoc, "secondary"); isSec {
			role = "secondary"
		} else if isArb, _ := bsonGetBool(replDoc, "arbiterOnly"); isArb {
			role = "arbiter"
		} else {
			role = "replica"
		}
	} else if proc == "mongos" {
		role = "mongos"
	}
	if srvStatus != nil {
		appendInfo(&sample.Info, "role", role)
	}
	if se, ok := bsonGetStr(srvStatus, "storageEngine", "name"); ok {
		appendInfo(&sample.Info, "storage_engine", se)
	}
	if host, ok := bsonGetStr(srvStatus, "host"); ok {
		appendInfo(&sample.Info, "host", host)
	}

	return sample
}

func bsonGetNum(doc any, keys ...string) (float64, bool) {
	v, ok := bsonGet(doc, keys...)
	if !ok {
		return 0, false
	}
	return bsonAsFloat64(v)
}

func bsonGetStr(doc any, keys ...string) (string, bool) {
	v, ok := bsonGet(doc, keys...)
	if !ok {
		return "", false
	}
	return bsonAsString(v)
}

func bsonGetBool(doc any, keys ...string) (bool, bool) {
	v, ok := bsonGet(doc, keys...)
	if !ok {
		return false, false
	}
	return bsonAsBool(v)
}

func sampleMongoMonitor(ctx context.Context, dbType string, src mongoMonitorSource) MonitorSample {
	var warnings []string
	var srvStatus, replStatus, buildInfo bson.M

	doc, err := src.RunAdminCommand(ctx, bson.D{{Key: "serverStatus", Value: 1}})
	if err == nil {
		if okVal, hasOK := bsonGetNum(doc, "ok"); hasOK && okVal == 0 {
			msg, _ := bsonGetStr(doc, "errmsg")
			if msg == "" {
				msg = "command returned ok=0"
			}
			err = errors.New(msg)
		}
	}
	if err != nil {
		if isMonitorContextErr(ctx, err) {
			warnings = append(warnings, contextTimeoutWarning(ctx, err))
			return buildMongoMonitorSample(dbType, nil, nil, nil, warnings)
		}
		warnings = append(warnings, fmt.Sprintf("serverStatus unavailable: %v", err))
		// 降级尝试 buildInfo，至少提供版本号
		if ctx.Err() == nil {
			if bi, biErr := src.RunAdminCommand(ctx, bson.D{{Key: "buildInfo", Value: 1}}); biErr == nil {
				buildInfo = bi
			}
		}
		return buildMongoMonitorSample(dbType, nil, nil, buildInfo, warnings)
	}
	srvStatus = doc

	// 仅在副本集模式下请求 replSetGetStatus，避免单节点每次轮询报 "not running with --replSet"
	if _, hasRepl := bsonGet(srvStatus, "repl"); hasRepl && ctx.Err() == nil {
		rs, rsErr := src.RunAdminCommand(ctx, bson.D{{Key: "replSetGetStatus", Value: 1}})
		if rsErr != nil {
			if isMonitorContextErr(ctx, rsErr) {
				warnings = append(warnings, contextTimeoutWarning(ctx, rsErr))
			} else {
				warnings = append(warnings, fmt.Sprintf("replSetGetStatus unavailable: %v", rsErr))
			}
		} else {
			replStatus = rs
		}
	}

	return buildMongoMonitorSample(dbType, srvStatus, replStatus, buildInfo, warnings)
}

var mongoActivityColumns = []string{"opid", "active", "op", "ns", "secs_running", "client", "desc", "command"}

func formatMongoOpID(v any) string {
	switch id := v.(type) {
	case nil:
		return ""
	case string:
		return id
	case int:
		return strconv.Itoa(id)
	case int32:
		return strconv.FormatInt(int64(id), 10)
	case int64:
		return strconv.FormatInt(id, 10)
	case uint32:
		return strconv.FormatUint(uint64(id), 10)
	case uint64:
		return strconv.FormatUint(id, 10)
	case float64:
		if math.Trunc(id) == id && !math.IsInf(id, 0) && !math.IsNaN(id) {
			return strconv.FormatInt(int64(id), 10)
		}
		return strconv.FormatFloat(id, 'f', -1, 64)
	default:
		return fmt.Sprint(v)
	}
}

// parseMongoOpID 还原 killOp 所需的 op 字段类型：纯十进制整数按 int64，分片格式（如 "shard01:123"）按原串保留。
func parseMongoOpID(opID string) any {
	trimmed := strings.TrimSpace(opID)
	if n, err := strconv.ParseInt(trimmed, 10, 64); err == nil && strconv.FormatInt(n, 10) == trimmed {
		return n
	}
	return trimmed
}

func formatMongoCommandCell(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return truncateMonitorText(s, monitorMaxCommandRunes)
	}
	if b, err := bson.MarshalExtJSON(v, false, false); err == nil {
		return truncateMonitorText(string(b), monitorMaxCommandRunes)
	}
	if b, err := json.Marshal(v); err == nil {
		return truncateMonitorText(string(b), monitorMaxCommandRunes)
	}
	return truncateMonitorText(fmt.Sprint(v), monitorMaxCommandRunes)
}

// parseMongoCurrentOp 将 currentOp 响应文档转为 MonitorActivity。
func parseMongoCurrentOp(doc bson.M, maxRows int) MonitorActivity {
	act := newMonitorActivity(true, append([]string(nil), mongoActivityColumns...))
	inprogRaw, ok := bsonGet(doc, "inprog")
	if !ok {
		return act
	}
	inprog, ok := bsonAsSlice(inprogRaw)
	if !ok {
		return act
	}

	for _, item := range inprog {
		if maxRows > 0 && len(act.Rows) >= maxRows {
			act.Truncated = true
			break
		}
		opidRaw, _ := bsonGet(item, "opid")
		activeVal, hasActive := bsonGetBool(item, "active")
		activeStr := ""
		if hasActive {
			activeStr = strconv.FormatBool(activeVal)
		}
		opName, _ := bsonGetStr(item, "op")
		ns, _ := bsonGetStr(item, "ns")

		secsStr := ""
		if secs, okSecs := bsonGetNum(item, "secs_running"); okSecs {
			secsStr = strconv.FormatFloat(secs, 'f', -1, 64)
		} else if usecs, okUs := bsonGetNum(item, "microsecs_running"); okUs {
			secsStr = strconv.FormatFloat(usecs/1e6, 'f', 3, 64)
		}

		clientStr, _ := bsonGetStr(item, "client")
		if clientStr == "" {
			clientStr, _ = bsonGetStr(item, "client_s")
		}
		desc, _ := bsonGetStr(item, "desc")

		cmdRaw, okCmd := bsonGet(item, "command")
		if !okCmd {
			cmdRaw, _ = bsonGet(item, "query")
		}
		cmdStr := formatMongoCommandCell(cmdRaw)

		act.Rows = append(act.Rows, []string{
			formatMongoOpID(opidRaw),
			activeStr,
			opName,
			ns,
			secsStr,
			clientStr,
			desc,
			cmdStr,
		})
	}
	return act
}

func mongoMonitorActivity(ctx context.Context, src mongoMonitorSource, maxRows int) MonitorActivity {
	doc, err := src.RunAdminCommand(ctx, bson.D{{Key: "currentOp", Value: 1}, {Key: "$all", Value: true}})
	if err == nil {
		if okVal, hasOK := bsonGetNum(doc, "ok"); hasOK && okVal == 0 {
			msg, _ := bsonGetStr(doc, "errmsg")
			if msg == "" {
				msg = "command returned ok=0"
			}
			err = errors.New(msg)
		}
	}
	if err != nil {
		act := newMonitorActivity(true, append([]string(nil), mongoActivityColumns...))
		if isMonitorContextErr(ctx, err) {
			act.Warnings = append(act.Warnings, contextTimeoutWarning(ctx, err))
		} else {
			act.Warnings = append(act.Warnings, fmt.Sprintf("currentOp failed: %v", err))
		}
		return act
	}
	return parseMongoCurrentOp(doc, maxRows)
}

func mongoCancelOperation(ctx context.Context, src mongoMonitorSource, opID string) error {
	trimmed := strings.TrimSpace(opID)
	if trimmed == "" {
		return fmt.Errorf("operation_id is required")
	}
	res, err := src.RunAdminCommand(ctx, bson.D{
		{Key: "killOp", Value: 1},
		{Key: "op", Value: parseMongoOpID(trimmed)},
	})
	if err != nil {
		return fmt.Errorf("killOp %s failed: %w", trimmed, err)
	}
	if okVal, hasOK := bsonGetNum(res, "ok"); hasOK && okVal == 0 {
		msg, _ := bsonGetStr(res, "errmsg")
		if msg == "" {
			msg = "command returned ok=0"
		}
		return fmt.Errorf("killOp %s failed: %s", trimmed, msg)
	}
	return nil
}

// ─── ClickHouse 系 ───

// buildClickHouseMonitorSample 将 system.metrics / system.events / system.asynchronous_metrics 汇总为 MonitorSample。
func buildClickHouseMonitorSample(
	dbType string,
	version string,
	uptimeSec float64,
	hasUptime bool,
	metricsMap map[string]float64,
	eventsMap map[string]float64,
	asyncMap map[string]float64,
	warnings []string,
) MonitorSample {
	sample := newMonitorSample(dbType, true)
	sample.Warnings = append(sample.Warnings, warnings...)

	// Active connections: TCP + HTTP + MySQL + PostgreSQL
	var connSum float64
	hasConn := false
	for _, k := range []string{"TCPConnection", "HTTPConnection", "MySQLConnection", "PostgreSQLConnection"} {
		if v, ok := metricsMap[k]; ok {
			connSum += v
			hasConn = true
		}
	}
	if hasConn {
		appendMetric(&sample.Gauges, "connections.active", connSum, "")
	}

	if v, ok := metricsMap["Query"]; ok {
		appendMetric(&sample.Gauges, "ops.active", v, "")
	}
	if v, ok := metricsMap["QueryPreempted"]; ok {
		appendMetric(&sample.Gauges, "ops.queued", v, "")
	}

	// Memory
	usedMem, hasUsedMem := metricsMap["MemoryTracking"]
	if !hasUsedMem {
		if v, ok := asyncMap["CGroupMemoryUsed"]; ok && v > 0 {
			usedMem, hasUsedMem = v, true
		} else if v, ok := asyncMap["MemoryResident"]; ok && v > 0 {
			usedMem, hasUsedMem = v, true
		}
	}
	if hasUsedMem {
		appendMetric(&sample.Gauges, "memory.used_bytes", usedMem, "bytes")
	}

	maxMem, hasMaxMem := 0.0, false
	if v, ok := asyncMap["CGroupMemoryTotal"]; ok && v > 0 {
		maxMem, hasMaxMem = v, true
	} else if v, ok := asyncMap["OSMemoryTotal"]; ok && v > 0 {
		maxMem, hasMaxMem = v, true
	}
	if hasMaxMem {
		appendMetric(&sample.Gauges, "memory.max_bytes", maxMem, "bytes")
		if hasUsedMem {
			appendMetric(&sample.Gauges, "memory.ratio", clampRatio(usedMem/maxMem), "ratio")
		}
	}

	// Cache
	var cacheUsed float64
	hasCache := false
	if v, ok := metricsMap["MarkCacheBytes"]; ok {
		cacheUsed += v
		hasCache = true
		appendMetric(&sample.Gauges, "clickhouse.mark_cache_bytes", v, "bytes")
	}
	if v, ok := metricsMap["UncompressedCacheBytes"]; ok {
		cacheUsed += v
		hasCache = true
		appendMetric(&sample.Gauges, "clickhouse.uncompressed_cache_bytes", v, "bytes")
	}
	if hasCache {
		appendMetric(&sample.Gauges, "cache.used_bytes", cacheUsed, "bytes")
	}

	if hits, okH := eventsMap["MarkCacheHits"]; okH {
		if misses, okM := eventsMap["MarkCacheMisses"]; okM && hits+misses > 0 {
			appendMetric(&sample.Gauges, "cache.hit_ratio", clampRatio(hits/(hits+misses)), "ratio")
		}
	}

	// ClickHouse-specific gauges
	if v, ok := metricsMap["Merge"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.active_merges", v, "")
	}
	if v, ok := metricsMap["BackgroundPoolTask"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.background_pool_tasks", v, "")
	}
	if v, ok := metricsMap["ReplicasMaxQueueSize"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.replicas_max_queue_size", v, "")
	}
	if v, ok := metricsMap["ReadonlyReplica"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.readonly_replicas", v, "")
	}
	if v, ok := asyncMap["MemoryResident"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.memory_resident_bytes", v, "bytes")
	}
	if v, ok := asyncMap["MaxPartCountForPartition"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.max_part_count_for_partition", v, "")
	}
	if v, ok := asyncMap["LoadAverage1"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.load_average_1m", v, "")
	}
	if v, ok := asyncMap["TotalBytesOfMergeTreeTables"]; ok {
		appendMetric(&sample.Gauges, "clickhouse.merge_tree_bytes", v, "bytes")
	}

	// Uptime (prefer uptime(), fallback to async Uptime)
	if !hasUptime {
		if v, ok := asyncMap["Uptime"]; ok {
			uptimeSec = v
			hasUptime = true
		}
	}
	if hasUptime {
		appendMetric(&sample.Gauges, "uptime.seconds", uptimeSec, "seconds")
		appendInfo(&sample.Info, "uptime", formatMonitorUptime(int64(uptimeSec)))
	}

	// Counters from system.events
	if v, ok := eventsMap["Query"]; ok {
		appendMetric(&sample.Counters, "queries", v, "")
	}
	if v, ok := eventsMap["SelectQuery"]; ok {
		appendMetric(&sample.Counters, "scan", v, "")
	}
	if v, ok := eventsMap["InsertQuery"]; ok {
		appendMetric(&sample.Counters, "write", v, "")
	}
	if v, ok := eventsMap["MarkCacheHits"]; ok {
		appendMetric(&sample.Counters, "hits", v, "")
	}
	if v, ok := eventsMap["MarkCacheMisses"]; ok {
		appendMetric(&sample.Counters, "misses", v, "")
	}
	if v, ok := eventsMap["NetworkReceiveBytes"]; ok {
		appendMetric(&sample.Counters, "net.input_bytes", v, "bytes")
	}
	if v, ok := eventsMap["NetworkSendBytes"]; ok {
		appendMetric(&sample.Counters, "net.output_bytes", v, "bytes")
	}
	if v, ok := eventsMap["SlowRead"]; ok {
		appendMetric(&sample.Counters, "slow_queries", v, "")
	}
	if v, ok := eventsMap["FailedQuery"]; ok {
		appendMetric(&sample.Counters, "clickhouse.failed_queries", v, "")
	}
	if v, ok := eventsMap["InsertedRows"]; ok {
		appendMetric(&sample.Counters, "clickhouse.inserted_rows", v, "")
	}
	if v, ok := eventsMap["SelectedRows"]; ok {
		appendMetric(&sample.Counters, "clickhouse.selected_rows", v, "")
	}
	if v, ok := eventsMap["InsertedBytes"]; ok {
		appendMetric(&sample.Counters, "clickhouse.inserted_bytes", v, "bytes")
	}
	if v, ok := eventsMap["SelectedBytes"]; ok {
		appendMetric(&sample.Counters, "clickhouse.selected_bytes", v, "bytes")
	}

	// Info
	appendInfo(&sample.Info, "version", version)
	return sample
}

func queryKeyFloatMap(ctx context.Context, exec db.Executor, query string) (map[string]float64, error) {
	rows, err := exec.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]float64)
	for rows.Next() {
		var k, rawVal sql.NullString
		if err := rows.Scan(&k, &rawVal); err != nil {
			continue
		}
		if !k.Valid || !rawVal.Valid {
			continue
		}
		if f, ok := parseFloatStrict(rawVal.String); ok {
			out[k.String] = f
		}
	}
	return out, rows.Err()
}

func sampleClickHouseMonitor(ctx context.Context, dbType string, exec db.Executor) MonitorSample {
	var warnings []string
	var version string
	var uptimeSec float64
	hasUptime := false
	metricsMap := make(map[string]float64)
	eventsMap := make(map[string]float64)
	asyncMap := make(map[string]float64)

	// 1. Version & Uptime
	var verNS, upNS sql.NullString
	err := exec.QueryRowContext(ctx, "SELECT version(), toString(uptime())").Scan(&verNS, &upNS)
	if err != nil {
		if isMonitorContextErr(ctx, err) {
			warnings = append(warnings, contextTimeoutWarning(ctx, err))
			return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
		}
		// 降级：某些分支无 uptime() 函数
		if err2 := exec.QueryRowContext(ctx, "SELECT version()").Scan(&verNS); err2 != nil {
			if isMonitorContextErr(ctx, err2) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err2))
				return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("version/uptime query failed: %v", err))
		} else {
			version = verNS.String
			warnings = append(warnings, fmt.Sprintf("uptime() unavailable: %v", err))
		}
	} else {
		version = verNS.String
		if v, ok := parseFloatStrict(upNS.String); ok {
			uptimeSec = v
			hasUptime = true
		}
	}

	// 2. system.metrics
	if ctx.Err() == nil {
		m, mErr := queryKeyFloatMap(ctx, exec, `
			SELECT metric, toString(value) FROM system.metrics
			WHERE metric IN (
				'Query', 'Merge', 'TCPConnection', 'HTTPConnection', 'MySQLConnection', 'PostgreSQLConnection',
				'MemoryTracking', 'MarkCacheBytes', 'UncompressedCacheBytes',
				'BackgroundPoolTask', 'ReadonlyReplica', 'ReplicasMaxQueueSize', 'QueryPreempted'
			)`)
		if mErr != nil {
			if isMonitorContextErr(ctx, mErr) {
				warnings = append(warnings, contextTimeoutWarning(ctx, mErr))
				return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("system.metrics unavailable: %v", mErr))
		} else {
			metricsMap = m
		}
	}

	// 3. system.events
	if ctx.Err() == nil {
		e, eErr := queryKeyFloatMap(ctx, exec, `
			SELECT event, toString(value) FROM system.events
			WHERE event IN (
				'Query', 'SelectQuery', 'InsertQuery', 'FailedQuery',
				'InsertedRows', 'InsertedBytes', 'SelectedRows', 'SelectedBytes',
				'MarkCacheHits', 'MarkCacheMisses',
				'NetworkReceiveBytes', 'NetworkSendBytes', 'SlowRead'
			)`)
		if eErr != nil {
			if isMonitorContextErr(ctx, eErr) {
				warnings = append(warnings, contextTimeoutWarning(ctx, eErr))
				return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("system.events unavailable: %v", eErr))
		} else {
			eventsMap = e
		}
	}

	// 4. system.asynchronous_metrics
	if ctx.Err() == nil {
		a, aErr := queryKeyFloatMap(ctx, exec, `
			SELECT metric, toString(value) FROM system.asynchronous_metrics
			WHERE metric IN (
				'OSMemoryTotal', 'MemoryResident', 'CGroupMemoryTotal', 'CGroupMemoryUsed',
				'MaxPartCountForPartition', 'TotalBytesOfMergeTreeTables', 'LoadAverage1', 'Uptime'
			)`)
		if aErr != nil {
			if isMonitorContextErr(ctx, aErr) {
				warnings = append(warnings, contextTimeoutWarning(ctx, aErr))
				return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("system.asynchronous_metrics unavailable: %v", aErr))
		} else {
			asyncMap = a
		}
	}

	return buildClickHouseMonitorSample(dbType, version, uptimeSec, hasUptime, metricsMap, eventsMap, asyncMap, warnings)
}

var clickHouseActivityColumns = []string{"query_id", "user", "elapsed", "read_rows", "memory_usage", "query"}

type clickHouseProcessRow struct {
	queryID     string
	user        string
	elapsed     string
	readRows    string
	memoryUsage string
	query       string
}

func buildClickHouseActivity(rawRows []clickHouseProcessRow, maxRows int) MonitorActivity {
	act := newMonitorActivity(true, append([]string(nil), clickHouseActivityColumns...))
	for _, r := range rawRows {
		// 过滤掉本次采集自身的 system.processes 查询
		if strings.Contains(r.query, clickhouseActivityMarker) {
			continue
		}
		if maxRows > 0 && len(act.Rows) >= maxRows {
			act.Truncated = true
			break
		}
		elapsed := r.elapsed
		if f, ok := parseFloatStrict(elapsed); ok {
			elapsed = strconv.FormatFloat(f, 'f', 3, 64)
		}
		act.Rows = append(act.Rows, []string{
			r.queryID,
			r.user,
			elapsed,
			r.readRows,
			r.memoryUsage,
			truncateMonitorText(r.query, monitorMaxCommandRunes),
		})
	}
	return act
}

func clickHouseMonitorActivity(ctx context.Context, exec db.Executor, maxRows int) MonitorActivity {
	limit := maxRows + 2 // 多取 2 行：1 行抵消自身查询过滤，1 行探测截断
	if maxRows <= 0 {
		limit = monitorActivityMaxRows + 2
	}
	query := fmt.Sprintf(`
		SELECT /* %s */
			query_id,
			user,
			toString(elapsed),
			toString(read_rows),
			toString(memory_usage),
			query
		FROM system.processes
		ORDER BY elapsed DESC
		LIMIT %d`, clickhouseActivityMarker, limit)

	rows, err := exec.QueryContext(ctx, query)
	if err != nil {
		act := newMonitorActivity(true, append([]string(nil), clickHouseActivityColumns...))
		if isMonitorContextErr(ctx, err) {
			act.Warnings = append(act.Warnings, contextTimeoutWarning(ctx, err))
		} else {
			act.Warnings = append(act.Warnings, fmt.Sprintf("system.processes unavailable: %v", err))
		}
		return act
	}
	defer rows.Close()

	var rawRows []clickHouseProcessRow
	for rows.Next() {
		var qid, user, elapsed, readRows, memUsage, q sql.NullString
		if err := rows.Scan(&qid, &user, &elapsed, &readRows, &memUsage, &q); err != nil {
			continue
		}
		rawRows = append(rawRows, clickHouseProcessRow{
			queryID:     qid.String,
			user:        user.String,
			elapsed:     elapsed.String,
			readRows:    readRows.String,
			memoryUsage: memUsage.String,
			query:       q.String,
		})
	}
	act := buildClickHouseActivity(rawRows, maxRows)
	if err := rows.Err(); err != nil {
		if isMonitorContextErr(ctx, err) {
			act.Warnings = append(act.Warnings, contextTimeoutWarning(ctx, err))
		} else {
			act.Warnings = append(act.Warnings, fmt.Sprintf("reading system.processes failed: %v", err))
		}
	}
	return act
}

func validateClickHouseQueryID(opID string) (string, error) {
	id := strings.TrimSpace(opID)
	if id == "" {
		return "", fmt.Errorf("query_id is required")
	}
	if len(id) > clickhouseMaxQueryIDLen {
		return "", fmt.Errorf("invalid ClickHouse query_id: exceeds maximum length %d", clickhouseMaxQueryIDLen)
	}
	for i := 0; i < len(id); i++ {
		if id[i] < 0x20 || id[i] == 0x7f {
			return "", fmt.Errorf("invalid ClickHouse query_id: contains control characters")
		}
	}
	return id, nil
}

// escapeClickHouseStringLiteral 转义 ClickHouse 单引号字符串字面量（ClickHouse 视反斜杠为转义符）。
func escapeClickHouseStringLiteral(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `'`, `\'`)
	return s
}

func clickHouseCancelOperation(ctx context.Context, exec db.Executor, opID string) error {
	id, err := validateClickHouseQueryID(opID)
	if err != nil {
		return err
	}
	stmt := fmt.Sprintf("KILL QUERY WHERE query_id = '%s'", escapeClickHouseStringLiteral(id))
	if _, err := exec.ExecContext(ctx, stmt); err != nil {
		return fmt.Errorf("KILL QUERY %s failed: %w", id, err)
	}
	return nil
}

// ─── PostgreSQL 系 ───

type pgSettingEntry struct {
	setting string
	unit    string
}

type pgMonitorRawData struct {
	version       string
	hasUptime     bool
	uptimeSec     float64
	hasInRecovery bool
	inRecovery    bool

	hasActivity   bool
	connsTotal    float64
	connsActive   float64
	connsIdle     float64
	connsIdleInTx float64

	settings map[string]pgSettingEntry

	hasStatDB    bool
	numBackends  float64
	xactCommit   float64
	xactRollback float64
	blksRead     float64
	blksHit      float64
	tupReturned  float64
	tupFetched   float64
	tupInserted  float64
	tupUpdated   float64
	tupDeleted   float64
	tempFiles    float64
	tempBytes    float64
	deadlocks    float64

	hasLocksWaiting bool
	locksWaiting    float64

	hasReplicas bool
	replicas    float64
	hasReplLag  bool
	replLagSec  float64

	hasDBSize   bool
	dbSizeBytes float64
}

// pgSettingToBytes 将 pg_settings 的 (setting, unit) 转为字节数（支持 B / kB / 8kB / 16kB / MB / GB / TB）。
func pgSettingToBytes(setting, unit string) (float64, bool) {
	s := strings.TrimSpace(setting)
	u := strings.TrimSpace(unit)
	if s == "" {
		return 0, false
	}

	// 部分兼容库可能把单位直接拼在 setting 里（如 "128MB"）
	if u == "" {
		numPart, suffix := splitNumberAndSuffix(s)
		if numPart == "" {
			return 0, false
		}
		n, ok := parseFloatStrict(numPart)
		if !ok {
			return 0, false
		}
		if suffix == "" {
			return n, true
		}
		mult, ok := pgUnitMultiplier(suffix)
		if !ok {
			return 0, false
		}
		return n * mult, true
	}

	n, ok := parseFloatStrict(s)
	if !ok {
		return 0, false
	}
	mult, ok := pgUnitMultiplier(u)
	if !ok {
		return 0, false
	}
	return n * mult, true
}

func splitNumberAndSuffix(s string) (string, string) {
	i := 0
	for i < len(s) && ((s[i] >= '0' && s[i] <= '9') || s[i] == '.' || s[i] == '-' || s[i] == '+') {
		i++
	}
	return s[:i], strings.TrimSpace(s[i:])
}

func pgUnitMultiplier(unit string) (float64, bool) {
	u := strings.TrimSpace(unit)
	if u == "" {
		return 1, true
	}
	// 处理前缀倍率，如 "8kB"、"16kB"、"32kB"、"16MB"
	prefixNum, suffix := splitNumberAndSuffix(u)
	factor := 1.0
	if prefixNum != "" {
		f, ok := parseFloatStrict(prefixNum)
		if !ok || f <= 0 {
			return 0, false
		}
		factor = f
	}
	switch strings.ToLower(suffix) {
	case "b", "byte", "bytes":
		return factor, true
	case "kb":
		return factor * 1024, true
	case "mb":
		return factor * 1024 * 1024, true
	case "gb":
		return factor * 1024 * 1024 * 1024, true
	case "tb":
		return factor * 1024 * 1024 * 1024 * 1024, true
	default:
		return 0, false
	}
}

// buildPostgresMonitorSample 将 PG 各类系统视图的原始采样数据组装成 MonitorSample。
func buildPostgresMonitorSample(dbType string, raw pgMonitorRawData, warnings []string) MonitorSample {
	sample := newMonitorSample(dbType, true)
	sample.Warnings = append(sample.Warnings, warnings...)

	// Connections
	if raw.hasActivity {
		appendMetric(&sample.Gauges, "connections.active", raw.connsTotal, "")
		appendMetric(&sample.Gauges, "connections.idle", raw.connsIdle, "")
		appendMetric(&sample.Gauges, "ops.active", raw.connsActive, "")
		appendMetric(&sample.Gauges, "pg.connections_idle_in_tx", raw.connsIdleInTx, "")
	} else if raw.hasStatDB {
		appendMetric(&sample.Gauges, "connections.active", raw.numBackends, "")
	}

	if mc, ok := raw.settings["max_connections"]; ok {
		if n, okNum := parseFloatStrict(mc.setting); okNum && n > 0 {
			appendMetric(&sample.Gauges, "connections.max", n, "")
		}
	}

	// Cache / Memory settings
	if sb, ok := raw.settings["shared_buffers"]; ok {
		if b, okB := pgSettingToBytes(sb.setting, sb.unit); okB && b > 0 {
			appendMetric(&sample.Gauges, "cache.total_bytes", b, "bytes")
		}
	}
	if wm, ok := raw.settings["work_mem"]; ok {
		if b, okB := pgSettingToBytes(wm.setting, wm.unit); okB && b > 0 {
			appendMetric(&sample.Gauges, "pg.work_mem_bytes", b, "bytes")
		}
	}
	if ec, ok := raw.settings["effective_cache_size"]; ok {
		if b, okB := pgSettingToBytes(ec.setting, ec.unit); okB && b > 0 {
			appendMetric(&sample.Gauges, "pg.effective_cache_bytes", b, "bytes")
		}
	}

	// pg_stat_database
	if raw.hasStatDB {
		if raw.blksHit+raw.blksRead > 0 {
			appendMetric(&sample.Gauges, "cache.hit_ratio", clampRatio(raw.blksHit/(raw.blksHit+raw.blksRead)), "ratio")
		}
		appendMetric(&sample.Counters, "hits", raw.blksHit, "")
		appendMetric(&sample.Counters, "misses", raw.blksRead, "")
		appendMetric(&sample.Counters, "inserts", raw.tupInserted, "")
		appendMetric(&sample.Counters, "updates", raw.tupUpdated, "")
		appendMetric(&sample.Counters, "deletes", raw.tupDeleted, "")
		appendMetric(&sample.Counters, "scan", raw.tupReturned, "")
		appendMetric(&sample.Counters, "pg.xact_commit", raw.xactCommit, "")
		appendMetric(&sample.Counters, "pg.xact_rollback", raw.xactRollback, "")
		appendMetric(&sample.Counters, "pg.tup_fetched", raw.tupFetched, "")
		appendMetric(&sample.Counters, "pg.temp_files", raw.tempFiles, "")
		appendMetric(&sample.Counters, "pg.temp_bytes", raw.tempBytes, "bytes")
		appendMetric(&sample.Counters, "pg.deadlocks", raw.deadlocks, "")
	}

	// Lock waits
	if raw.hasLocksWaiting {
		appendMetric(&sample.Gauges, "pg.locks_waiting", raw.locksWaiting, "")
	}

	// Replication
	if raw.hasReplicas {
		appendMetric(&sample.Gauges, "replication.connected_replicas", raw.replicas, "")
	}
	if raw.hasReplLag {
		appendMetric(&sample.Gauges, "replication.lag_seconds", raw.replLagSec, "seconds")
	}

	// Database size
	if raw.hasDBSize {
		appendMetric(&sample.Gauges, "pg.database_size_bytes", raw.dbSizeBytes, "bytes")
	}

	// Uptime & Info
	if raw.hasUptime {
		appendMetric(&sample.Gauges, "uptime.seconds", raw.uptimeSec, "seconds")
		appendInfo(&sample.Info, "uptime", formatMonitorUptime(int64(raw.uptimeSec)))
	}
	appendInfo(&sample.Info, "version", raw.version)
	if raw.hasInRecovery {
		if raw.inRecovery {
			appendInfo(&sample.Info, "role", "replica")
		} else {
			appendInfo(&sample.Info, "role", "primary")
		}
	}

	return sample
}

func samplePostgresMonitor(ctx context.Context, dbType string, exec db.Executor, database string) MonitorSample {
	var warnings []string
	raw := pgMonitorRawData{
		settings: make(map[string]pgSettingEntry),
	}

	// 1. Version, uptime, role
	var ver sql.NullString
	var up sql.NullFloat64
	var inRec sql.NullBool
	err := exec.QueryRowContext(ctx, `
		SELECT version(),
			EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::double precision,
			pg_is_in_recovery()`).Scan(&ver, &up, &inRec)
	if err != nil {
		if isMonitorContextErr(ctx, err) {
			warnings = append(warnings, contextTimeoutWarning(ctx, err))
			return buildPostgresMonitorSample(dbType, raw, warnings)
		}
		// 兼容库（如 CockroachDB）可能没有 pg_postmaster_start_time() 或 pg_is_in_recovery()
		if err2 := exec.QueryRowContext(ctx, "SELECT version()").Scan(&ver); err2 != nil {
			if isMonitorContextErr(ctx, err2) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err2))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("version/uptime query failed: %v", err))
		} else {
			raw.version = ver.String
			warnings = append(warnings, fmt.Sprintf("uptime/recovery status unavailable: %v", err))
		}
	} else {
		raw.version = ver.String
		if up.Valid {
			raw.uptimeSec = up.Float64
			raw.hasUptime = true
		}
		if inRec.Valid {
			raw.inRecovery = inRec.Bool
			raw.hasInRecovery = true
		}
	}

	// 2. pg_stat_activity 汇总
	if ctx.Err() == nil {
		var total, active, idle, idleInTx sql.NullInt64
		err := exec.QueryRowContext(ctx, `
			SELECT
				COUNT(*),
				COALESCE(SUM(CASE WHEN state = 'active' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN state = 'idle' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN state IN ('idle in transaction', 'idle in transaction (aborted)') THEN 1 ELSE 0 END), 0)
			FROM pg_stat_activity`).Scan(&total, &active, &idle, &idleInTx)
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("pg_stat_activity unavailable: %v", err))
		} else {
			raw.hasActivity = true
			raw.connsTotal = float64(total.Int64)
			raw.connsActive = float64(active.Int64)
			raw.connsIdle = float64(idle.Int64)
			raw.connsIdleInTx = float64(idleInTx.Int64)
		}
	}

	// 3. pg_settings
	if ctx.Err() == nil {
		rows, err := exec.QueryContext(ctx, `
			SELECT name, setting, COALESCE(unit, '')
			FROM pg_settings
			WHERE name IN ('max_connections', 'shared_buffers', 'work_mem', 'effective_cache_size')`)
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("pg_settings unavailable: %v", err))
		} else {
			for rows.Next() {
				var name, setting, unit sql.NullString
				if scanErr := rows.Scan(&name, &setting, &unit); scanErr == nil && name.Valid {
					raw.settings[name.String] = pgSettingEntry{setting: setting.String, unit: unit.String}
				}
			}
			if rowErr := rows.Err(); rowErr != nil {
				if isMonitorContextErr(ctx, rowErr) {
					_ = rows.Close()
					warnings = append(warnings, contextTimeoutWarning(ctx, rowErr))
					return buildPostgresMonitorSample(dbType, raw, warnings)
				}
				warnings = append(warnings, fmt.Sprintf("reading pg_settings failed: %v", rowErr))
			}
			_ = rows.Close()
		}
	}

	// 4. pg_stat_database
	if ctx.Err() == nil {
		var (
			numBackends, xactCommit, xactRollback, blksRead, blksHit sql.NullInt64
			tupReturned, tupFetched, tupInserted, tupUpdated, tupDel sql.NullInt64
			tempFiles, tempBytes, deadlocks                          sql.NullInt64
		)
		var err error
		if database != "" {
			err = exec.QueryRowContext(ctx, `
				SELECT
					COALESCE(SUM(numbackends), 0),
					COALESCE(SUM(xact_commit), 0),
					COALESCE(SUM(xact_rollback), 0),
					COALESCE(SUM(blks_read), 0),
					COALESCE(SUM(blks_hit), 0),
					COALESCE(SUM(tup_returned), 0),
					COALESCE(SUM(tup_fetched), 0),
					COALESCE(SUM(tup_inserted), 0),
					COALESCE(SUM(tup_updated), 0),
					COALESCE(SUM(tup_deleted), 0),
					COALESCE(SUM(temp_files), 0),
					COALESCE(SUM(temp_bytes), 0),
					COALESCE(SUM(deadlocks), 0)
				FROM pg_stat_database
				WHERE datname = $1`, database).Scan(
				&numBackends, &xactCommit, &xactRollback, &blksRead, &blksHit,
				&tupReturned, &tupFetched, &tupInserted, &tupUpdated, &tupDel,
				&tempFiles, &tempBytes, &deadlocks,
			)
		} else {
			err = exec.QueryRowContext(ctx, `
				SELECT
					COALESCE(SUM(numbackends), 0),
					COALESCE(SUM(xact_commit), 0),
					COALESCE(SUM(xact_rollback), 0),
					COALESCE(SUM(blks_read), 0),
					COALESCE(SUM(blks_hit), 0),
					COALESCE(SUM(tup_returned), 0),
					COALESCE(SUM(tup_fetched), 0),
					COALESCE(SUM(tup_inserted), 0),
					COALESCE(SUM(tup_updated), 0),
					COALESCE(SUM(tup_deleted), 0),
					COALESCE(SUM(temp_files), 0),
					COALESCE(SUM(temp_bytes), 0),
					COALESCE(SUM(deadlocks), 0)
				FROM pg_stat_database
				WHERE datname IS NOT NULL`).Scan(
				&numBackends, &xactCommit, &xactRollback, &blksRead, &blksHit,
				&tupReturned, &tupFetched, &tupInserted, &tupUpdated, &tupDel,
				&tempFiles, &tempBytes, &deadlocks,
			)
		}
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("pg_stat_database unavailable: %v", err))
		} else {
			raw.hasStatDB = true
			raw.numBackends = float64(numBackends.Int64)
			raw.xactCommit = float64(xactCommit.Int64)
			raw.xactRollback = float64(xactRollback.Int64)
			raw.blksRead = float64(blksRead.Int64)
			raw.blksHit = float64(blksHit.Int64)
			raw.tupReturned = float64(tupReturned.Int64)
			raw.tupFetched = float64(tupFetched.Int64)
			raw.tupInserted = float64(tupInserted.Int64)
			raw.tupUpdated = float64(tupUpdated.Int64)
			raw.tupDeleted = float64(tupDel.Int64)
			raw.tempFiles = float64(tempFiles.Int64)
			raw.tempBytes = float64(tempBytes.Int64)
			raw.deadlocks = float64(deadlocks.Int64)
		}
	}

	// 5. pg_locks 等待数
	if ctx.Err() == nil {
		var waiting sql.NullInt64
		err := exec.QueryRowContext(ctx, "SELECT COUNT(*) FROM pg_locks WHERE NOT granted").Scan(&waiting)
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("pg_locks unavailable: %v", err))
		} else {
			raw.hasLocksWaiting = true
			raw.locksWaiting = float64(waiting.Int64)
		}
	}

	// 6. Replication
	if ctx.Err() == nil {
		if raw.hasInRecovery && raw.inRecovery {
			var lag sql.NullFloat64
			err := exec.QueryRowContext(ctx, `
				SELECT CASE
					WHEN pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0::double precision
					ELSE COALESCE(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))::double precision, 0)
				END`).Scan(&lag)
			if err != nil {
				if isMonitorContextErr(ctx, err) {
					warnings = append(warnings, contextTimeoutWarning(ctx, err))
					return buildPostgresMonitorSample(dbType, raw, warnings)
				}
				// PG < 10 或部分兼容库无 pg_last_wal_* 函数时降级
				err2 := exec.QueryRowContext(ctx, `
					SELECT COALESCE(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))::double precision, 0)`).Scan(&lag)
				if err2 != nil {
					if isMonitorContextErr(ctx, err2) {
						warnings = append(warnings, contextTimeoutWarning(ctx, err2))
						return buildPostgresMonitorSample(dbType, raw, warnings)
					}
					warnings = append(warnings, fmt.Sprintf("replication lag unavailable: %v", err2))
				} else if lag.Valid {
					raw.hasReplLag = true
					raw.replLagSec = max(0, lag.Float64)
				}
			} else if lag.Valid {
				raw.hasReplLag = true
				raw.replLagSec = max(0, lag.Float64)
			}
		} else {
			var cnt sql.NullInt64
			var lag sql.NullFloat64
			err := exec.QueryRowContext(ctx, `
				SELECT COUNT(*), COALESCE(MAX(EXTRACT(EPOCH FROM replay_lag))::double precision, 0)
				FROM pg_stat_replication`).Scan(&cnt, &lag)
			if err != nil {
				if isMonitorContextErr(ctx, err) {
					warnings = append(warnings, contextTimeoutWarning(ctx, err))
					return buildPostgresMonitorSample(dbType, raw, warnings)
				}
				// 老版本无 replay_lag 列时降级仅查副本数
				if err2 := exec.QueryRowContext(ctx, "SELECT COUNT(*) FROM pg_stat_replication").Scan(&cnt); err2 != nil {
					if isMonitorContextErr(ctx, err2) {
						warnings = append(warnings, contextTimeoutWarning(ctx, err2))
						return buildPostgresMonitorSample(dbType, raw, warnings)
					}
					warnings = append(warnings, fmt.Sprintf("pg_stat_replication unavailable: %v", err))
				} else if cnt.Valid {
					raw.hasReplicas = true
					raw.replicas = float64(cnt.Int64)
				}
			} else {
				raw.hasReplicas = true
				raw.replicas = float64(cnt.Int64)
				if cnt.Int64 > 0 && lag.Valid {
					raw.hasReplLag = true
					raw.replLagSec = max(0, lag.Float64)
				}
			}
		}
	}

	// 7. Database size
	if ctx.Err() == nil {
		var dbSize sql.NullInt64
		var err error
		if database != "" {
			err = exec.QueryRowContext(ctx, "SELECT pg_database_size($1)", database).Scan(&dbSize)
		} else {
			err = exec.QueryRowContext(ctx, "SELECT COALESCE(SUM(pg_database_size(datname)), 0) FROM pg_database WHERE NOT datistemplate").Scan(&dbSize)
		}
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildPostgresMonitorSample(dbType, raw, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("pg_database_size unavailable: %v", err))
		} else if dbSize.Valid {
			raw.hasDBSize = true
			raw.dbSizeBytes = float64(dbSize.Int64)
		}
	}

	return buildPostgresMonitorSample(dbType, raw, warnings)
}

// ─── MySQL 系 ───

// buildMySQLMonitorSample 将 SHOW GLOBAL STATUS 和 SHOW GLOBAL VARIABLES 结果组装成 MonitorSample。
func buildMySQLMonitorSample(dbType string, statusMap, varMap map[string]string, warnings []string) MonitorSample {
	sample := newMonitorSample(dbType, true)
	sample.Warnings = append(sample.Warnings, warnings...)

	getStatus := func(k string) (float64, bool) {
		v, ok := statusMap[k]
		if !ok {
			return 0, false
		}
		return parseFloatStrict(v)
	}
	getVar := func(k string) (float64, bool) {
		v, ok := varMap[k]
		if !ok {
			return 0, false
		}
		return parseFloatStrict(v)
	}

	// Gauges
	connCur, hasConnCur := getStatus("Threads_connected")
	connRun, hasConnRun := getStatus("Threads_running")
	if hasConnCur {
		appendMetric(&sample.Gauges, "connections.active", connCur, "")
	}
	if maxConn, ok := getVar("max_connections"); ok && maxConn > 0 {
		appendMetric(&sample.Gauges, "connections.max", maxConn, "")
	}
	if hasConnCur && hasConnRun {
		idle := connCur - connRun
		if idle < 0 {
			idle = 0
		}
		appendMetric(&sample.Gauges, "connections.idle", idle, "")
	}
	if hasConnRun {
		appendMetric(&sample.Gauges, "ops.active", connRun, "")
	}

	if bpSize, ok := getVar("innodb_buffer_pool_size"); ok && bpSize > 0 {
		appendMetric(&sample.Gauges, "cache.total_bytes", bpSize, "bytes")
	}
	if dataPages, okD := getStatus("Innodb_buffer_pool_pages_data"); okD {
		if pageSize, okP := getStatus("Innodb_page_size"); okP && pageSize > 0 {
			appendMetric(&sample.Gauges, "cache.used_bytes", dataPages*pageSize, "bytes")
		}
	}
	if readReqs, okR := getStatus("Innodb_buffer_pool_read_requests"); okR && readReqs > 0 {
		if diskReads, okD := getStatus("Innodb_buffer_pool_reads"); okD {
			appendMetric(&sample.Gauges, "cache.hit_ratio", clampRatio(1-diskReads/readReqs), "ratio")
		}
	}
	if up, ok := getStatus("Uptime"); ok {
		appendMetric(&sample.Gauges, "uptime.seconds", up, "seconds")
		appendInfo(&sample.Info, "uptime", formatMonitorUptime(int64(up)))
	}

	// Counters
	if v, ok := getStatus("Queries"); ok {
		appendMetric(&sample.Counters, "queries", v, "")
	} else if v, ok := getStatus("Questions"); ok {
		appendMetric(&sample.Counters, "queries", v, "")
	}
	if v, ok := getStatus("Com_insert"); ok {
		appendMetric(&sample.Counters, "inserts", v, "")
	}
	if v, ok := getStatus("Com_update"); ok {
		appendMetric(&sample.Counters, "updates", v, "")
	}
	if v, ok := getStatus("Com_delete"); ok {
		appendMetric(&sample.Counters, "deletes", v, "")
	}
	if v, ok := getStatus("Com_select"); ok {
		appendMetric(&sample.Counters, "scan", v, "")
	}
	if v, ok := getStatus("Slow_queries"); ok {
		appendMetric(&sample.Counters, "slow_queries", v, "")
	}
	if v, ok := getStatus("Bytes_received"); ok {
		appendMetric(&sample.Counters, "net.input_bytes", v, "bytes")
	}
	if v, ok := getStatus("Bytes_sent"); ok {
		appendMetric(&sample.Counters, "net.output_bytes", v, "bytes")
	}
	if v, ok := getStatus("Connections"); ok {
		appendMetric(&sample.Counters, "total_connections", v, "")
	}

	// Info
	appendInfo(&sample.Info, "version", varMap["version"])
	return sample
}

func queryKeyStringMap(ctx context.Context, exec db.Executor, query string) (map[string]string, error) {
	rows, err := exec.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]string)
	for rows.Next() {
		var k, v sql.NullString
		if err := rows.Scan(&k, &v); err != nil {
			continue
		}
		if k.Valid {
			out[k.String] = v.String
		}
	}
	return out, rows.Err()
}

func sampleMySQLMonitor(ctx context.Context, dbType string, exec db.Executor) MonitorSample {
	var warnings []string
	statusMap := make(map[string]string)
	varMap := make(map[string]string)

	if m, err := queryKeyStringMap(ctx, exec, "SHOW GLOBAL STATUS"); err != nil {
		if isMonitorContextErr(ctx, err) {
			warnings = append(warnings, contextTimeoutWarning(ctx, err))
			return buildMySQLMonitorSample(dbType, statusMap, varMap, warnings)
		}
		warnings = append(warnings, fmt.Sprintf("SHOW GLOBAL STATUS unavailable: %v", err))
	} else {
		statusMap = m
	}

	if ctx.Err() == nil {
		v, err := queryKeyStringMap(ctx, exec, "SHOW GLOBAL VARIABLES WHERE Variable_name IN ('version', 'max_connections', 'innodb_buffer_pool_size')")
		if err != nil {
			if isMonitorContextErr(ctx, err) {
				warnings = append(warnings, contextTimeoutWarning(ctx, err))
				return buildMySQLMonitorSample(dbType, statusMap, varMap, warnings)
			}
			warnings = append(warnings, fmt.Sprintf("SHOW GLOBAL VARIABLES unavailable: %v", err))
		} else {
			varMap = v
		}
	}

	return buildMySQLMonitorSample(dbType, statusMap, varMap, warnings)
}
