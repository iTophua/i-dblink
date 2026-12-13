package api

import (
	"bufio"
	"bytes"
	"container/heap"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/redis/go-redis/v9"
)

// ─── Redis 导入导出与 BigKey 分析类型定义 ───

// RedisExportOptions Redis 键导出选项
type RedisExportOptions struct {
	DB         int      `json:"db"`         // 库号，不能为负
	Pattern    string   `json:"pattern"`    // 默认 "*"；Keys 非空时忽略
	Keys       []string `json:"keys"`       // 指定键名（与 Pattern 二选一，优先）
	Format     string   `json:"format"`     // "json"(默认) | "commands"
	IncludeTTL *bool    `json:"includeTtl"` // 默认 true：导出 TTL，commands 格式里写 EXPIRE
	Limit      int64    `json:"limit"`      // 0 = 不限
	// 单个集合类键最多导出的元素个数，0 = 不限；超过则截断并在该键上标 truncated
	MaxElementsPerKey int64 `json:"maxElementsPerKey"`
}

// RedisImportOptions Redis 从文件导入选项（仅支持本工具导出的 json 格式）
type RedisImportOptions struct {
	Path      string `json:"path"`
	DB        int    `json:"db"`
	Mode      string `json:"mode"`      // "overwrite"(默认，同名键覆盖) | "skip"(已存在则跳过)
	FlushDB   bool   `json:"flushDb"`   // 默认 false；true 时导入前 FLUSHDB 该库（前端会二次确认）
	TTLMode   string `json:"ttlMode"`   // "file"(默认，按文件里记录的 ttl 还原) | "keep"(沿用目标库已有键的 ttl) | "none"(不设 ttl)
	BatchSize int    `json:"batchSize"` // 默认 200 个键一批，夹到 1..5000
}

// RedisBigKeyOptions Redis BigKey 分析选项
type RedisBigKeyOptions struct {
	DB          int    `json:"db"`
	Pattern     string `json:"pattern"`     // 默认 "*"
	SampleCount int    `json:"sampleCount"` // SCAN 的 COUNT，默认 1000，夹到 10..10000
	TopN        int    `json:"topN"`        // 默认 100，夹到 1..1000
	UseMemory   *bool  `json:"useMemory"`   // 默认 true：逐键 MEMORY USAGE（准但慢）；false 只按元素个数 / 字节数估
	MaxKeys     int64  `json:"maxKeys"`     // 0 = 不限；扫到这么多键就停，防止超大库扫不完
}

// RedisBigKey 单个大键统计结果
type RedisBigKey struct {
	Key      string `json:"key"`
	Type     string `json:"type"` // string / list / set / zset / hash / stream
	Encoding string `json:"encoding"`
	Elements int64  `json:"elements"` // 元素个数（string 为字节数）
	Bytes    int64  `json:"bytes"`    // 估算字节数：各元素 UTF-8 字节长之和（zset / hash 含成员 / 字段名）
	Memory   int64  `json:"memory"`   // MEMORY USAGE 的结果；未启用或取不到为 0
	TTL      int64  `json:"ttl"`      // 秒；-1 = 永不过期
}

// RedisBigKeyTypeStat 按键类型汇总的大键统计
type RedisBigKeyTypeStat struct {
	Type   string `json:"type"`
	Count  int64  `json:"count"`
	Bytes  int64  `json:"bytes"`
	Memory int64  `json:"memory"`
}

// RedisBigKeyResult BigKey 分析最终结果
type RedisBigKeyResult struct {
	Keys       []RedisBigKey         `json:"keys"` // 按大小降序（有 memory 按 memory，否则按 bytes）的前 TopN
	ByType     []RedisBigKeyTypeStat `json:"byType"`
	Scanned    int64                 `json:"scanned"`   // 实际扫描的键数
	Truncated  bool                  `json:"truncated"` // 因 MaxKeys 提前停止
	Skipped    int64                 `json:"skipped"`   // 认不出 / 读取失败而跳过的键数
	DurationMs int64                 `json:"duration_ms"`
	Note       string                `json:"note"` // 给人看的说明，如 "MEMORY USAGE 不可用，已按元素大小统计"
}

// RedisExportFileRequest HTTP handler 请求体
type RedisExportFileRequest struct {
	ConnectionID string             `json:"connection_id"`
	Options      RedisExportOptions `json:"options"`
	Path         string             `json:"path"`
}

// RedisImportFileRequest HTTP handler 请求体
type RedisImportFileRequest struct {
	ConnectionID string             `json:"connection_id"`
	Options      RedisImportOptions `json:"options"`
}

// RedisAnalyzeBigKeysRequest HTTP handler 请求体
type RedisAnalyzeBigKeysRequest struct {
	ConnectionID string             `json:"connection_id"`
	Options      RedisBigKeyOptions `json:"options"`
}

const (
	// redisExportDocType / redisExportDocVersion 导出文件的格式标识；导入只认这一种，version 留给以后改结构
	redisExportDocType    = "idblink-redis-export"
	redisExportDocVersion = 1

	// redisTransferTimeout 导入导出 / 分析的长操作上限（对齐全量导出 30 分钟约定）
	redisTransferTimeout = 30 * time.Minute

	// redisExportScanCount 导出时 SCAN 的 COUNT 提示
	redisExportScanCount = 1000
	// redisExportFetchKeys 取值时一批最多放多少个键
	redisExportFetchKeys = 200
	// redisExportFetchBytes 一批取回的值超过这个数，下一批就少放键（单键自身超限时独占一批）
	redisExportFetchBytes = int64(64 << 20)
	// redisExportMaxSkipped 导出文档里最多保留多少条被跳过键的明细（总数另计）
	redisExportMaxSkipped = 50
	// redisScanDedupeMaxEntries SCAN 去重表最多登记多少个键，超过后不再登记——内存有界，
	// 代价是超出部分的重复键去不了重
	redisScanDedupeMaxEntries = 2_000_000
	// redisScanMaxRounds SCAN / HSCAN 逐键翻页的轮数上限，到了还没取够就按截断处理
	redisScanMaxRounds = 64

	// redisWriteChunkSize commands 格式与导入写入时单条命令的参数上限。Redis 一条命令最多
	// 1024*1024 个参数，大集合不拆的话回放时整条命令都会被拒
	redisWriteChunkSize = 1000
	// redisImportBatchBytes 导入时一批键的值累计超过这个数就先写出去，控制内存占用
	redisImportBatchBytes = int64(32 << 20)

	redisBigKeyBatchSize   = 200 // 一次 pipeline 检查多少个键
	redisBigKeySampleElems = 100 // 集合元素超过这个数时只抽前 N 个估算字节数

	// redisMemoryProbeKey 探测 MEMORY USAGE 是否可用用的键名（不存在也没关系，不会创建任何键）
	redisMemoryProbeKey = "__idblink_memory_usage_probe__"
)

// ─── HTTP Handlers ───

func (h *Handler) RedisExportKeysToFile(w http.ResponseWriter, r *http.Request) {
	var req RedisExportFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), redisTransferTimeout)
	defer cancel()

	res, err := h.redisExportKeysToFile(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) RedisImportFile(w http.ResponseWriter, r *http.Request) {
	var req RedisImportFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), redisTransferTimeout)
	defer cancel()

	res, err := h.redisImportFile(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) RedisAnalyzeBigKeys(w http.ResponseWriter, r *http.Request) {
	var req RedisAnalyzeBigKeysRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), redisTransferTimeout)
	defer cancel()

	res, err := h.redisAnalyzeBigKeys(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) redisExportKeysToFile(ctx context.Context, req RedisExportFileRequest) (TransferResult, error) {
	opts, err := normalizeRedisExportOptions(req.Options, req.Path)
	if err != nil {
		return TransferResult{}, err
	}
	client, err := h.mgr.GetRedis(req.ConnectionID, opts.db)
	if err != nil {
		return TransferResult{}, err
	}
	return exportRedisKeys(ctx, &realRedisExportSource{client: client}, opts)
}

func (h *Handler) redisImportFile(ctx context.Context, req RedisImportFileRequest) (ImportResult, error) {
	opts, err := normalizeRedisImportOptions(req.Options)
	if err != nil {
		return ImportResult{}, err
	}
	client, err := h.mgr.GetRedis(req.ConnectionID, opts.db)
	if err != nil {
		return ImportResult{}, err
	}
	return importRedisKeys(ctx, &realRedisImportTarget{client: client}, opts)
}

func (h *Handler) redisAnalyzeBigKeys(ctx context.Context, req RedisAnalyzeBigKeysRequest) (RedisBigKeyResult, error) {
	opts, err := normalizeRedisBigKeyOptions(req.Options)
	if err != nil {
		return RedisBigKeyResult{}, err
	}
	client, err := h.mgr.GetRedis(req.ConnectionID, opts.db)
	if err != nil {
		return RedisBigKeyResult{}, err
	}
	return analyzeRedisBigKeys(ctx, &realRedisBigKeySource{client: client}, opts)
}

// ─── 参数校验与归一化（先于任何副作用） ───

type redisExportParams struct {
	db                int
	keys              []string // 指定键名（已去重）；nil = 按 pattern SCAN
	pattern           string
	format            string
	includeTTL        bool
	limit             int64
	maxElementsPerKey int64
	path              string
}

// normalizeRedisExportOptions 校验并填充默认值。空 pattern 按 "*" 处理（同 redisScanKeys）。
func normalizeRedisExportOptions(opts RedisExportOptions, path string) (redisExportParams, error) {
	p := redisExportParams{
		db:                opts.DB,
		keys:              opts.Keys,
		pattern:           strings.TrimSpace(opts.Pattern),
		includeTTL:        opts.IncludeTTL == nil || *opts.IncludeTTL,
		limit:             opts.Limit,
		maxElementsPerKey: opts.MaxElementsPerKey,
		path:              strings.TrimSpace(path),
	}
	p.format = strings.ToLower(strings.TrimSpace(opts.Format))
	if p.format == "" {
		p.format = "json"
	}
	switch {
	case p.db < 0:
		return p, errors.New("invalid db: must be >= 0")
	case p.path == "":
		return p, errors.New("invalid path: output file path is required")
	case p.limit < 0:
		return p, errors.New("invalid limit: must be >= 0")
	case p.maxElementsPerKey < 0:
		return p, errors.New("invalid maxElementsPerKey: must be >= 0")
	}
	switch p.format {
	case "json", "commands":
	default:
		return p, fmt.Errorf("invalid format: %q (supported: json, commands)", opts.Format)
	}
	if len(p.keys) > 0 {
		p.keys = dedupeStrings(p.keys)
	} else if p.pattern == "" {
		p.pattern = "*"
	}
	return p, nil
}

type redisImportParams struct {
	db        int
	path      string
	mode      string // overwrite | skip
	ttlMode   string // file | keep | none
	flush     bool
	batchSize int
}

func normalizeRedisImportOptions(opts RedisImportOptions) (redisImportParams, error) {
	p := redisImportParams{
		db:        opts.DB,
		path:      strings.TrimSpace(opts.Path),
		mode:      strings.ToLower(strings.TrimSpace(opts.Mode)),
		ttlMode:   strings.ToLower(strings.TrimSpace(opts.TTLMode)),
		flush:     opts.FlushDB,
		batchSize: opts.BatchSize,
	}
	switch {
	case p.db < 0:
		return p, errors.New("invalid db: must be >= 0")
	case p.path == "":
		return p, errors.New("invalid path: input file path is required")
	}
	if p.mode == "" {
		p.mode = "overwrite"
	}
	if p.mode != "overwrite" && p.mode != "skip" {
		return p, fmt.Errorf("invalid mode: %q (supported: overwrite, skip)", opts.Mode)
	}
	if p.ttlMode == "" {
		p.ttlMode = "file"
	}
	if p.ttlMode != "file" && p.ttlMode != "keep" && p.ttlMode != "none" {
		return p, fmt.Errorf("invalid ttlMode: %q (supported: file, keep, none)", opts.TTLMode)
	}
	if p.batchSize <= 0 {
		p.batchSize = 200
	} else if p.batchSize > 5000 {
		p.batchSize = 5000
	}
	info, err := os.Stat(p.path)
	if err != nil {
		return p, fmt.Errorf("invalid path: %w", err)
	}
	if !info.Mode().IsRegular() {
		return p, errors.New("invalid path: must be a regular file")
	}
	return p, nil
}

type redisBigKeyParams struct {
	db          int
	pattern     string
	sampleCount int
	topN        int
	useMemory   bool
	maxKeys     int64
}

// normalizeRedisBigKeyOptions 校验并夹到约定范围。空 pattern 按 "*" 处理。
func normalizeRedisBigKeyOptions(opts RedisBigKeyOptions) (redisBigKeyParams, error) {
	p := redisBigKeyParams{
		db:          opts.DB,
		pattern:     strings.TrimSpace(opts.Pattern),
		sampleCount: opts.SampleCount,
		topN:        opts.TopN,
		useMemory:   opts.UseMemory == nil || *opts.UseMemory,
		maxKeys:     opts.MaxKeys,
	}
	switch {
	case p.db < 0:
		return p, errors.New("invalid db: must be >= 0")
	case p.maxKeys < 0:
		return p, errors.New("invalid maxKeys: must be >= 0")
	}
	if p.pattern == "" {
		p.pattern = "*"
	}
	if p.sampleCount <= 0 {
		p.sampleCount = 1000
	}
	p.sampleCount = min(max(p.sampleCount, 10), 10000)
	if p.topN <= 0 {
		p.topN = 100
	}
	p.topN = min(max(p.topN, 1), 1000)
	return p, nil
}

func dedupeStrings(list []string) []string {
	seen := make(map[string]struct{}, len(list))
	out := make([]string, 0, len(list))
	for _, s := range list {
		if _, dup := seen[s]; dup {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}

// ─── 二进制安全的字节串编解码 ───
//
// Redis 的键、值、字段名都是任意字节。导出时每个字节串按下面的规则写：本身是合法 UTF-8 且不含
// U+FFFD 的写成 JSON 字符串，其余写成 {"$b64":"<base64>"}；导入按同一规则还原——JSON 字符串
// 原样当字节，对象解 base64。内容恰好是文本 {"$b64":"x"} 的值导出后仍是 JSON 字符串，不会被误还原。

const redisHexDigits = "0123456789abcdef"

// redisTextOK 字节串能否原样写成 JSON 字符串。含 U+FFFD 的也算不能：导入时字符串按原字节还原，
// 文本里混着替换字符就分不清它本来就是内容、还是哪里转码丢过字节，这种情况一律走 base64。
func redisTextOK(s string) bool {
	return utf8.ValidString(s) && !strings.Contains(s, "\uFFFD")
}

// appendRedisBytesJSON 按 redisBytes 的规则把字节串写成 JSON
func appendRedisBytesJSON(dst []byte, s string) []byte {
	if !redisTextOK(s) {
		dst = append(dst, `{"$b64":"`...)
		dst = base64.StdEncoding.AppendEncode(dst, []byte(s))
		return append(dst, '"', '}')
	}
	return appendJSONText(dst, s)
}

// appendJSONText 把合法 UTF-8 文本写成 JSON 字符串。不转义 < > &（Redis 里大量值本身是
// JSON / HTML 片段，保持可读）；U+2028 / U+2029 照 encoding/json 的做法转义。
func appendJSONText(dst []byte, s string) []byte {
	dst = append(dst, '"')
	start := 0
	for i := 0; i < len(s); {
		c := s[i]
		if c < utf8.RuneSelf {
			if c >= 0x20 && c != '"' && c != '\\' && c != 0x7f {
				i++
				continue
			}
			dst = append(dst, s[start:i]...)
			switch c {
			case '"', '\\':
				dst = append(dst, '\\', c)
			case '\n':
				dst = append(dst, `\n`...)
			case '\r':
				dst = append(dst, `\r`...)
			case '\t':
				dst = append(dst, `\t`...)
			default:
				dst = append(dst, `\u00`...)
				dst = append(dst, redisHexDigits[c>>4], redisHexDigits[c&0x0f])
			}
			i++
			start = i
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == '\u2028' || r == '\u2029' {
			dst = append(dst, s[start:i]...)
			dst = append(dst, `\u202`...)
			dst = append(dst, redisHexDigits[r&0x0f])
			i += size
			start = i
			continue
		}
		i += size
	}
	dst = append(dst, s[start:]...)
	return append(dst, '"')
}

// appendRedisScoreJSON zset 分值写成 JSON 数字；±inf 不是合法的 JSON 数字，写成字符串 "+inf" / "-inf"
func appendRedisScoreJSON(dst []byte, f float64) []byte {
	switch {
	case math.IsInf(f, 1):
		return append(dst, `"+inf"`...)
	case math.IsInf(f, -1):
		return append(dst, `"-inf"`...)
	}
	return strconv.AppendFloat(dst, f, 'g', -1, 64)
}

// redisBytes 导入侧的字节串解码（规则见上）
type redisBytes string

func (b *redisBytes) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return errors.New("empty value")
	}
	switch data[0] {
	case '"':
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		if strings.Contains(s, "\uFFFD") {
			return errors.New(`text contains U+FFFD; binary data must be written as {"$b64":"..."}`)
		}
		*b = redisBytes(s)
		return nil
	case '{':
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(data, &obj); err != nil {
			return err
		}
		raw, ok := obj["$b64"]
		if !ok || len(obj) != 1 {
			return errors.New(`expected {"$b64":"..."}`)
		}
		var encoded string
		if err := json.Unmarshal(raw, &encoded); err != nil {
			return fmt.Errorf("invalid $b64: %w", err)
		}
		decoded, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return fmt.Errorf("invalid base64: %w", err)
		}
		*b = redisBytes(decoded)
		return nil
	default:
		return errors.New(`expected a JSON string or {"$b64":"..."}`)
	}
}

// redisScore 导入侧的 zset 分值：JSON 数字，或 "+inf" / "-inf" 字符串
type redisScore float64

func (s *redisScore) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if len(data) > 0 && data[0] == '"' {
		var str string
		if err := json.Unmarshal(data, &str); err != nil {
			return err
		}
		switch strings.ToLower(strings.TrimSpace(str)) {
		case "+inf", "inf", "+infinity", "infinity":
			*s = redisScore(math.Inf(1))
			return nil
		case "-inf", "-infinity":
			*s = redisScore(math.Inf(-1))
			return nil
		}
		return fmt.Errorf("invalid zset score %q", str)
	}
	var f float64
	if err := json.Unmarshal(data, &f); err != nil {
		return err
	}
	*s = redisScore(f)
	return nil
}

type redisHashPairJSON struct {
	Field redisBytes
	Value redisBytes
}

func (p *redisHashPairJSON) UnmarshalJSON(data []byte) error {
	var arr []json.RawMessage
	if err := json.Unmarshal(data, &arr); err != nil {
		return err
	}
	if len(arr) != 2 {
		return fmt.Errorf("expected a [field, value] pair, got %d elements", len(arr))
	}
	if err := json.Unmarshal(arr[0], &p.Field); err != nil {
		return fmt.Errorf("invalid field: %w", err)
	}
	if err := json.Unmarshal(arr[1], &p.Value); err != nil {
		return fmt.Errorf("invalid value: %w", err)
	}
	return nil
}

type redisZSetPairJSON struct {
	Score  redisScore
	Member redisBytes
}

func (p *redisZSetPairJSON) UnmarshalJSON(data []byte) error {
	var arr []json.RawMessage
	if err := json.Unmarshal(data, &arr); err != nil {
		return err
	}
	if len(arr) != 2 {
		return fmt.Errorf("expected a [score, member] pair, got %d elements", len(arr))
	}
	if err := json.Unmarshal(arr[0], &p.Score); err != nil {
		return fmt.Errorf("invalid score: %w", err)
	}
	if err := json.Unmarshal(arr[1], &p.Member); err != nil {
		return fmt.Errorf("invalid member: %w", err)
	}
	return nil
}

type redisStreamItemJSON struct {
	ID     string
	Fields []redisHashPairJSON
}

func (e *redisStreamItemJSON) UnmarshalJSON(data []byte) error {
	var arr []json.RawMessage
	if err := json.Unmarshal(data, &arr); err != nil {
		return err
	}
	if len(arr) != 2 {
		return fmt.Errorf("expected an [id, fields] stream entry, got %d elements", len(arr))
	}
	if err := json.Unmarshal(arr[0], &e.ID); err != nil {
		return fmt.Errorf("invalid stream entry id: %w", err)
	}
	if err := json.Unmarshal(arr[1], &e.Fields); err != nil {
		return fmt.Errorf("invalid stream entry fields: %w", err)
	}
	return nil
}

// ─── 键值的内存表示 ───

type redisZSetPair struct {
	Score  float64
	Member string
}

// redisStreamEntry 一条 stream 记录。字段值对保持服务器返回的顺序（stream 的字段对是有序的，
// 同一条记录里允许出现重名字段），所以不用 map
type redisStreamEntry struct {
	ID     string
	Fields [][2]string
}

// redisKeyDump 导出途中一个键的类型、TTL 和值（只填 Type 对应的那一个字段）
type redisKeyDump struct {
	Key       string
	Type      string
	TTL       int64 // 秒；-1 = 永不过期；includeTTL=false 时恒为 -1
	Encoding  string
	Str       string
	List      []string
	Set       []string
	Hash      [][2]string
	ZSet      []redisZSetPair
	Stream    []redisStreamEntry
	Truncated bool // 被 MaxElementsPerKey 截断，只取到前 N 个元素
	Missing   bool // SCAN 之后键已过期 / 被删：不导出也不算跳过
	Err       error
}

func (d *redisKeyDump) size() int64 {
	var n int64
	switch d.Type {
	case "string":
		return int64(len(d.Str))
	case "list":
		for _, v := range d.List {
			n += int64(len(v))
		}
	case "set":
		for _, v := range d.Set {
			n += int64(len(v))
		}
	case "hash":
		for _, kv := range d.Hash {
			n += int64(len(kv[0])) + int64(len(kv[1]))
		}
	case "zset":
		for _, z := range d.ZSet {
			n += int64(len(z.Member))
		}
	case "stream":
		for _, e := range d.Stream {
			for _, kv := range e.Fields {
				n += int64(len(kv[0])) + int64(len(kv[1]))
			}
		}
	}
	return n
}

// isSupportedRedisType 导出 / 导入 / 分析只认五种基础类型加 stream，模块自定义类型等一律跳过
func isSupportedRedisType(t string) bool {
	switch t {
	case "string", "list", "set", "zset", "hash", "stream":
		return true
	}
	return false
}

// ─── 导出：JSON 文档与 commands 文本的生成 ───

type redisExportSkippedEntry struct {
	Key    string
	Type   string
	Reason string
}

func appendRedisSkippedJSON(dst []byte, skipped []redisExportSkippedEntry) []byte {
	dst = append(dst, '[')
	for i, s := range skipped {
		if i > 0 {
			dst = append(dst, ',')
		}
		dst = append(dst, `{"key":`...)
		dst = appendRedisBytesJSON(dst, s.Key)
		dst = append(dst, `,"type":`...)
		dst = appendJSONText(dst, s.Type)
		dst = append(dst, `,"reason":`...)
		dst = appendJSONText(dst, s.Reason)
		dst = append(dst, '}')
	}
	return append(dst, ']')
}

// appendRedisExportEntry 写出一个键：{"key":…,"type":…,"ttl":…,"encoding":…,"value":…,"truncated":true}
func appendRedisExportEntry(dst []byte, d *redisKeyDump, includeTTL bool) []byte {
	dst = append(dst, `{"key":`...)
	dst = appendRedisBytesJSON(dst, d.Key)
	dst = append(dst, `,"type":"`...)
	dst = append(dst, d.Type...)
	dst = append(dst, '"')
	if includeTTL {
		dst = append(dst, `,"ttl":`...)
		dst = strconv.AppendInt(dst, d.TTL, 10)
	}
	if d.Encoding != "" {
		dst = append(dst, `,"encoding":`...)
		dst = appendJSONText(dst, d.Encoding)
	}
	dst = append(dst, `,"value":`...)
	switch d.Type {
	case "string":
		dst = appendRedisBytesJSON(dst, d.Str)
	case "list":
		dst = appendRedisByteListJSON(dst, d.List)
	case "set":
		dst = appendRedisByteListJSON(dst, d.Set)
	case "hash":
		dst = append(dst, '[')
		for i, kv := range d.Hash {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = append(dst, '[')
			dst = appendRedisBytesJSON(dst, kv[0])
			dst = appendRedisBytesJSON(append(dst, ','), kv[1])
			dst = append(dst, ']')
		}
		dst = append(dst, ']')
	case "zset":
		dst = append(dst, '[')
		for i, z := range d.ZSet {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendRedisScoreJSON(append(dst, '['), z.Score)
			dst = appendRedisBytesJSON(append(dst, ','), z.Member)
			dst = append(dst, ']')
		}
		dst = append(dst, ']')
	case "stream":
		dst = append(dst, '[')
		for i, e := range d.Stream {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendJSONText(append(dst, '['), e.ID)
			dst = append(dst, ',', '[')
			for j, kv := range e.Fields {
				if j > 0 {
					dst = append(dst, ',')
				}
				dst = append(dst, '[')
				dst = appendRedisBytesJSON(dst, kv[0])
				dst = appendRedisBytesJSON(append(dst, ','), kv[1])
				dst = append(dst, ']')
			}
			dst = append(dst, ']', ']')
		}
		dst = append(dst, ']')
	}
	if d.Truncated {
		dst = append(dst, `,"truncated":true`...)
	}
	return append(dst, '}')
}

func appendRedisByteListJSON(dst []byte, items []string) []byte {
	dst = append(dst, '[')
	for i, v := range items {
		if i > 0 {
			dst = append(dst, ',')
		}
		dst = appendRedisBytesJSON(dst, v)
	}
	return append(dst, ']')
}

// appendRedisInlineArg 追加一个按 redis-cli inline command 规则转义的参数：前面带一个空格，
// 整体用双引号包住，\ 和 " 转义；控制字符、DEL、U+FFFD 与非法 UTF-8 字节写成 \xHH，
// 其余可打印文本原样输出（sdssplitargs 在双引号里原样接收这些字节）
func appendRedisInlineArg(dst []byte, s string) []byte {
	dst = append(dst, ' ', '"')
	for i := 0; i < len(s); {
		c := s[i]
		if c < utf8.RuneSelf {
			switch {
			case c == '\\' || c == '"':
				dst = append(dst, '\\', c)
			case c == '\n':
				dst = append(dst, `\n`...)
			case c == '\r':
				dst = append(dst, `\r`...)
			case c == '\t':
				dst = append(dst, `\t`...)
			case c >= 0x20 && c != 0x7f:
				dst = append(dst, c)
			default:
				dst = appendRedisHexByte(dst, c)
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		// U+FFFD 原样写出、以及解码失败的字节，都按字节转义：命令文本里不留替换字符
		if r == utf8.RuneError || !unicode.IsPrint(r) {
			for j := 0; j < size; j++ {
				dst = appendRedisHexByte(dst, s[i+j])
			}
		} else {
			dst = append(dst, s[i:i+size]...)
		}
		i += size
	}
	return append(dst, '"')
}

func appendRedisHexByte(dst []byte, b byte) []byte {
	dst = append(dst, `\x`...)
	return append(dst, redisHexDigits[b>>4], redisHexDigits[b&0x0f])
}

func appendRedisScoreArg(dst []byte, f float64) []byte {
	switch {
	case math.IsInf(f, 1):
		return append(dst, ` "+inf"`...)
	case math.IsInf(f, -1):
		return append(dst, ` "-inf"`...)
	}
	dst = append(dst, ' ', '"')
	dst = strconv.AppendFloat(dst, f, 'g', -1, 64)
	return append(dst, '"')
}

type redisCommandWriter struct{ dst []byte }

func (w *redisCommandWriter) begin(name, key string) {
	w.dst = append(w.dst, name...)
	w.dst = appendRedisInlineArg(w.dst, key)
}

func (w *redisCommandWriter) arg(s string) { w.dst = appendRedisInlineArg(w.dst, s) }
func (w *redisCommandWriter) end()         { w.dst = append(w.dst, '\n') }

// appendRedisDumpCommands 把一个键写成 redis-cli 可回放的命令文本，每行一条命令：
//
//	SET  "k" "v"                       （ttl > 0 时追加 EXPIRE）
//	DEL  "k"  RPUSH "k" …              list / set / zset / hash / stream：先 DEL 再写，
//	                                  回放到已有同名键的库上才是「覆盖」而不是追加 / 合并
//
// 集合按 redisWriteChunkSize 拆成多条命令；stream 每条记录一条 XADD（保留原 ID）。
func appendRedisDumpCommands(dst []byte, d *redisKeyDump, includeTTL bool) []byte {
	w := redisCommandWriter{dst: dst}
	switch d.Type {
	case "string":
		w.begin("SET", d.Key)
		w.arg(d.Str)
		w.end()

	case "list":
		w.begin("DEL", d.Key)
		w.end()
		for start := 0; start < len(d.List); start += redisWriteChunkSize {
			end := min(start+redisWriteChunkSize, len(d.List))
			w.begin("RPUSH", d.Key)
			for _, v := range d.List[start:end] {
				w.arg(v)
			}
			w.end()
		}

	case "set":
		w.begin("DEL", d.Key)
		w.end()
		for start := 0; start < len(d.Set); start += redisWriteChunkSize {
			end := min(start+redisWriteChunkSize, len(d.Set))
			w.begin("SADD", d.Key)
			for _, v := range d.Set[start:end] {
				w.arg(v)
			}
			w.end()
		}

	case "zset":
		w.begin("DEL", d.Key)
		w.end()
		for start := 0; start < len(d.ZSet); start += redisWriteChunkSize / 2 {
			end := min(start+redisWriteChunkSize/2, len(d.ZSet))
			w.begin("ZADD", d.Key)
			for _, z := range d.ZSet[start:end] {
				w.dst = appendRedisScoreArg(w.dst, z.Score)
				w.arg(z.Member)
			}
			w.end()
		}

	case "hash":
		w.begin("DEL", d.Key)
		w.end()
		for start := 0; start < len(d.Hash); start += redisWriteChunkSize / 2 {
			end := min(start+redisWriteChunkSize/2, len(d.Hash))
			w.begin("HSET", d.Key)
			for _, kv := range d.Hash[start:end] {
				w.arg(kv[0])
				w.arg(kv[1])
			}
			w.end()
		}

	case "stream":
		w.begin("DEL", d.Key)
		w.end()
		for _, e := range d.Stream {
			w.begin("XADD", d.Key)
			w.arg(e.ID)
			for _, kv := range e.Fields {
				w.arg(kv[0])
				w.arg(kv[1])
			}
			w.end()
		}
	}

	if includeTTL && d.TTL > 0 {
		w.begin("EXPIRE", d.Key)
		w.dst = append(w.dst, ' ')
		w.dst = strconv.AppendInt(w.dst, d.TTL, 10)
		w.end()
	}
	return w.dst
}

// ─── 导出核心 ───

type redisExportWant struct {
	includeTTL        bool
	maxElementsPerKey int64
}

// redisExportSource 导出读数据的薄接口：真实实现包着 go-redis 客户端且只发只读命令，测试用内存实现
type redisExportSource interface {
	Scan(ctx context.Context, cursor uint64, pattern string, count int64) (keys []string, next uint64, err error)
	// Fetch 取一批键的类型、TTL 和值，每个键调用一次 emit（键已不存在时 Missing=true）。
	// 服务器拒绝读某个键放在 dump.Err；断线、超时、取消这类整体性失败用返回值表示
	Fetch(ctx context.Context, keys []string, want redisExportWant, emit func(d *redisKeyDump)) error
}

// redisKeyDeduper SCAN 去重表：SCAN 在 rehash 期间可能把同一个键返回多次。存 64 位哈希而不是键名，
// 两百万个键也只占二十来 MB；登记数到上限后不再登记，内存有界
type redisKeyDeduper struct {
	set  map[uint64]struct{}
	seed maphash.Seed
}

func newRedisKeyDeduper() *redisKeyDeduper {
	return &redisKeyDeduper{set: make(map[uint64]struct{}), seed: maphash.MakeSeed()}
}

func (d *redisKeyDeduper) seen(key string) bool {
	h := maphash.String(d.seed, key)
	if _, dup := d.set[h]; dup {
		return true
	}
	if len(d.set) < redisScanDedupeMaxEntries {
		d.set[h] = struct{}{}
	}
	return false
}

// exportRedisKeys 流式导出：边 SCAN 边取值边写，键值逐个落盘不攒在内存里；文件原子写
// （同目录临时文件 + rename，失败清理）。Truncated 表示导出不完整：达到了 Limit，
// 或有键因为类型不支持 / 读取失败被跳过（json 格式里能看到明细）
func exportRedisKeys(ctx context.Context, src redisExportSource, p redisExportParams) (TransferResult, error) {
	start := time.Now()

	tmpFile, tmpPath, err := createAtomicTempFile(p.path)
	if err != nil {
		return TransferResult{}, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	bw := bufio.NewWriterSize(tmpFile, 64*1024)
	if p.format == "json" {
		_, _ = bw.WriteString(`{"version":` + strconv.Itoa(redisExportDocVersion) +
			`,"type":"` + redisExportDocType + `","db":` + strconv.Itoa(p.db) + `,"keys":[`)
	}

	var (
		written      int64
		processed    int64 // 已处理的键数（写入 + 跳过），Limit 按它计
		skippedCount int64
		skipped      = make([]redisExportSkippedEntry, 0, redisExportMaxSkipped)
		buf          []byte
	)
	emit := func(d *redisKeyDump) {
		switch {
		case d.Missing:
			// SCAN 之后过期或被删：没什么可导出的，不算处理过也不算跳过
		case d.Err != nil || !isSupportedRedisType(d.Type):
			processed++
			skippedCount++
			if len(skipped) < redisExportMaxSkipped {
				reason := "unsupported key type"
				if d.Err != nil {
					reason = d.Err.Error()
				}
				skipped = append(skipped, redisExportSkippedEntry{Key: d.Key, Type: d.Type, Reason: reason})
			}
		case p.format == "json":
			processed++
			buf = appendRedisExportEntry(buf[:0], d, p.includeTTL)
			if written == 0 {
				_, _ = bw.WriteString("\n  ")
			} else {
				_, _ = bw.WriteString(",\n  ")
			}
			_, _ = bw.Write(buf)
			written++
		default:
			processed++
			buf = appendRedisDumpCommands(buf[:0], d, p.includeTTL)
			_, _ = bw.Write(buf)
			written++
		}
	}

	// fetch 取一批键并立刻写出，写完刷盘：磁盘写不进去（空间满了、盘被拔了）当场发现，
	// 不等整个库扫完
	fetch := func(keys []string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := src.Fetch(ctx, keys, redisExportWant{includeTTL: p.includeTTL, maxElementsPerKey: p.maxElementsPerKey}, emit); err != nil {
			return err
		}
		if err := bw.Flush(); err != nil {
			return fmt.Errorf("write output file failed: %w", err)
		}
		return nil
	}

	var truncated bool
	if p.keys != nil {
		end := int64(len(p.keys))
		if p.limit > 0 && p.limit < end {
			end = p.limit
			truncated = true
		}
		for i := int64(0); i < end; i += redisExportFetchKeys {
			j := min(i+redisExportFetchKeys, end)
			if err := fetch(p.keys[i:j]); err != nil {
				return TransferResult{}, err
			}
		}
	} else {
		dedupe := newRedisKeyDeduper()
		pending := make([]string, 0, redisExportFetchKeys)
		flushPending := func() error {
			if len(pending) == 0 {
				return nil
			}
			err := fetch(pending)
			pending = pending[:0]
			return err
		}
		var cursor uint64
		for {
			if err := ctx.Err(); err != nil {
				return TransferResult{}, err
			}
			prev := cursor
			keys, next, err := src.Scan(ctx, cursor, p.pattern, redisExportScanCount)
			if err != nil {
				return TransferResult{}, fmt.Errorf("scan keys failed: %w", err)
			}
			for _, k := range keys {
				if dedupe.seen(k) {
					continue
				}
				// Limit 按处理过的键数计（含跳过的），还没取的键先占位
				if p.limit > 0 && processed+int64(len(pending)) >= p.limit {
					truncated = true
					continue
				}
				pending = append(pending, k)
				if len(pending) >= redisExportFetchKeys {
					if err := flushPending(); err != nil {
						return TransferResult{}, err
					}
				}
			}
			cursor = next
			if p.limit > 0 && processed >= p.limit {
				if cursor != 0 {
					truncated = true
				}
				break
			}
			if cursor == 0 {
				break
			}
			if cursor == prev {
				return TransferResult{}, errors.New("scan keys failed: server returned a cursor that does not advance")
			}
		}
		if err := flushPending(); err != nil {
			return TransferResult{}, err
		}
	}

	if p.format == "json" {
		if written > 0 {
			_, _ = bw.WriteString("\n]")
		} else {
			_ = bw.WriteByte(']')
		}
		buf = appendRedisSkippedJSON(buf[:0], skipped)
		_, _ = bw.WriteString(`,"skipped":`)
		_, _ = bw.Write(buf)
		_, _ = bw.WriteString(`,"skippedCount":` + strconv.FormatInt(skippedCount, 10) + "}" + "\n")
	}

	if err := bw.Flush(); err != nil {
		return TransferResult{}, fmt.Errorf("flush output failed: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		return TransferResult{}, fmt.Errorf("sync output failed: %w", err)
	}
	info, err := tmpFile.Stat()
	if err != nil {
		return TransferResult{}, fmt.Errorf("stat output failed: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return TransferResult{}, fmt.Errorf("close output failed: %w", err)
	}
	if err := os.Rename(tmpPath, p.path); err != nil {
		return TransferResult{}, fmt.Errorf("commit output file failed: %w", err)
	}
	committed = true

	return TransferResult{
		Path:       p.path,
		Rows:       written,
		Bytes:      info.Size(),
		DurationMs: time.Since(start).Milliseconds(),
		Truncated:  truncated || skippedCount > 0,
	}, nil
}

// ─── 导入核心 ───

type redisExpireKind uint8

const (
	redisExpireNone redisExpireKind = iota
	redisExpireSeconds
	redisExpireMillis
)

// redisExpire 写入一个键之后要设置的过期时间
type redisExpire struct {
	kind  redisExpireKind
	value int64
}

// redisImportRecord 文件里的一个键解析后的写入计划
type redisImportRecord struct {
	index   int // 在文件 keys 数组里的序号（从 1 起），只用于错误提示
	key     string
	typ     string
	str     string
	list    []string
	set     []string
	hash    [][2]string
	zset    []redisZSetPair
	stream  []redisStreamEntry
	fileTTL int64 // 文件里记录的 ttl（秒）；-1 = 没有过期时间
	existed bool  // 写入前目标库里已有同名键
	expire  redisExpire
}

func (r *redisImportRecord) size() int64 {
	var n int64
	switch r.typ {
	case "string":
		n = int64(len(r.str))
	case "list":
		for _, v := range r.list {
			n += int64(len(v))
		}
	case "set":
		for _, v := range r.set {
			n += int64(len(v))
		}
	case "hash":
		for _, kv := range r.hash {
			n += int64(len(kv[0])) + int64(len(kv[1]))
		}
	case "zset":
		for _, z := range r.zset {
			n += int64(len(z.Member))
		}
	case "stream":
		for _, e := range r.stream {
			for _, kv := range e.Fields {
				n += int64(len(kv[0])) + int64(len(kv[1]))
			}
		}
	}
	return n + int64(len(r.key))
}

// resolveRedisImportExpire ttlMode、文件里的 ttl 和目标库现状 → 写入后要设置的过期时间。
// keep 模式下目标库里没有这个键时无从沿用，按文件还原。
func resolveRedisImportExpire(ttlMode string, fileTTL int64, existed bool, existingPTTL int64) redisExpire {
	if ttlMode == "none" {
		return redisExpire{}
	}
	if ttlMode == "keep" && existed {
		if existingPTTL > 0 {
			return redisExpire{kind: redisExpireMillis, value: existingPTTL}
		}
		return redisExpire{} // 目标键本来就没有过期时间：保持
	}
	if fileTTL > 0 {
		return redisExpire{kind: redisExpireSeconds, value: fileTTL}
	}
	return redisExpire{}
}

// redisImportTarget 导入写入的薄接口
type redisImportTarget interface {
	// Exists 返回一批键在目标库里是否存在
	Exists(ctx context.Context, keys []string) ([]bool, error)
	// PTTL 返回一批键的剩余过期毫秒数（-1 = 没有过期时间，-2 = 不存在）
	PTTL(ctx context.Context, keys []string) ([]int64, error)
	// Write 在一个事务（MULTI / EXEC）里写入一批键，flushFirst 为 true 时事务的第一条命令是 FLUSHDB。
	// flushed 只在 FLUSHDB 确认执行过时为 true。服务器在执行阶段拒绝了某个键的命令放在 errs[i]；
	// 事务整体失败（这批键的最终状态不确定）用 error 返回
	Write(ctx context.Context, records []redisImportRecord, flushFirst bool) (errs []error, flushed bool, err error)
}

// parseRedisImportRecord 解析 keys 数组里的一个元素。结构不对（缺字段、类型不认识、值不是该有的形状）
// 返回的错误只关涉这一个键，导入继续
func parseRedisImportRecord(index int, raw []byte) (redisImportRecord, error) {
	var wire struct {
		Key   *redisBytes     `json:"key"`
		Type  string          `json:"type"`
		TTL   *int64          `json:"ttl"`
		Value json.RawMessage `json:"value"`
	}
	rec := redisImportRecord{index: index, fileTTL: -1}
	if err := json.Unmarshal(raw, &wire); err != nil {
		return rec, fmt.Errorf("key #%d: not a valid key entry", index)
	}
	if wire.Key == nil {
		return rec, fmt.Errorf("key #%d: missing field \"key\"", index)
	}
	rec.key = string(*wire.Key)
	rec.typ = strings.ToLower(strings.TrimSpace(wire.Type))
	if !isSupportedRedisType(rec.typ) {
		return rec, fmt.Errorf("key #%d (%s): unsupported key type %q", index, safeKeyLabel(rec.key), wire.Type)
	}
	if len(wire.Value) == 0 {
		return rec, fmt.Errorf("key #%d (%s): missing field \"value\"", index, safeKeyLabel(rec.key))
	}
	if wire.TTL != nil {
		rec.fileTTL = *wire.TTL
	}
	where := fmt.Sprintf("key #%d (%s)", index, safeKeyLabel(rec.key))

	switch rec.typ {
	case "string":
		var v redisBytes
		if err := json.Unmarshal(wire.Value, &v); err != nil {
			return rec, fmt.Errorf("%s: invalid string value: %w", where, err)
		}
		rec.str = string(v)

	case "list", "set":
		var arr []redisBytes
		if err := json.Unmarshal(wire.Value, &arr); err != nil {
			return rec, fmt.Errorf("%s: invalid %s value: %w", where, rec.typ, err)
		}
		if len(arr) == 0 {
			return rec, fmt.Errorf("%s: %s value is empty", where, rec.typ)
		}
		items := make([]string, len(arr))
		for i, item := range arr {
			items[i] = string(item)
		}
		if rec.typ == "list" {
			rec.list = items
		} else {
			rec.set = items
		}

	case "hash":
		var pairs []redisHashPairJSON
		if err := json.Unmarshal(wire.Value, &pairs); err != nil {
			return rec, fmt.Errorf("%s: invalid hash value: %w", where, err)
		}
		if len(pairs) == 0 {
			return rec, fmt.Errorf("%s: hash value is empty", where)
		}
		rec.hash = make([][2]string, len(pairs))
		for i, kv := range pairs {
			rec.hash[i] = [2]string{string(kv.Field), string(kv.Value)}
		}

	case "zset":
		var pairs []redisZSetPairJSON
		if err := json.Unmarshal(wire.Value, &pairs); err != nil {
			return rec, fmt.Errorf("%s: invalid zset value: %w", where, err)
		}
		if len(pairs) == 0 {
			return rec, fmt.Errorf("%s: zset value is empty", where)
		}
		rec.zset = make([]redisZSetPair, len(pairs))
		for i, z := range pairs {
			rec.zset[i] = redisZSetPair{Score: float64(z.Score), Member: string(z.Member)}
		}

	case "stream":
		var items []redisStreamItemJSON
		if err := json.Unmarshal(wire.Value, &items); err != nil {
			return rec, fmt.Errorf("%s: invalid stream value: %w", where, err)
		}
		if len(items) == 0 {
			return rec, fmt.Errorf("%s: stream value is empty", where)
		}
		rec.stream = make([]redisStreamEntry, len(items))
		for i, item := range items {
			if strings.TrimSpace(item.ID) == "" {
				return rec, fmt.Errorf("%s: stream entry #%d has no id", where, i+1)
			}
			if len(item.Fields) == 0 {
				return rec, fmt.Errorf("%s: stream entry %s has no fields", where, item.ID)
			}
			fields := make([][2]string, len(item.Fields))
			for j, kv := range item.Fields {
				fields[j] = [2]string{string(kv.Field), string(kv.Value)}
			}
			rec.stream[i] = redisStreamEntry{ID: item.ID, Fields: fields}
		}
	}
	return rec, nil
}

// skipJSONValue 流式跳过 decoder 位置上的整个 JSON 值：数组 / 对象逐层走过去，不整块读进内存
func skipJSONValue(dec *json.Decoder) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	delim, ok := tok.(json.Delim)
	if !ok || (delim != '[' && delim != '{') {
		return nil
	}
	for dec.More() {
		if delim == '{' {
			if _, err := dec.Token(); err != nil { // 对象的键
				return err
			}
		}
		if err := skipJSONValue(dec); err != nil {
			return err
		}
	}
	_, err = dec.Token() // ']' / '}'
	return err
}

// redisDocumentError 文档级解析失败统一成不带文件内容的错误：encoding/json 的语法错误会带出出错位置
// 附近的字符，不往提示和审计里带
func redisDocumentError(err error) error {
	switch {
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return errors.New("invalid redis export file: the file is truncated")
	default:
		var syn *json.SyntaxError
		if errors.As(err, &syn) {
			return fmt.Errorf("invalid redis export file: malformed JSON at byte offset %d", syn.Offset)
		}
		return errors.New("invalid redis export file: malformed JSON document")
	}
}

func newRedisExportDecoder(f *os.File) (*json.Decoder, error) {
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("seek input file failed: %w", err)
	}
	br := bufio.NewReaderSize(f, 64*1024)
	stripUTF8BOM(br)
	dec := json.NewDecoder(br)
	tok, err := dec.Token()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return nil, errors.New("invalid redis export file: the file is empty")
		}
		return nil, redisDocumentError(err)
	}
	if delim, ok := tok.(json.Delim); !ok || delim != '{' {
		return nil, errors.New("invalid redis export file: expected a top-level JSON object")
	}
	return dec, nil
}

func validateRedisExportHeader(hasType bool, docType string, hasVersion bool, version int, hasKeys bool) error {
	switch {
	case !hasType:
		return errors.New(`invalid redis export file: missing "type"`)
	case docType != redisExportDocType:
		return fmt.Errorf("invalid redis export file: unsupported type %q (expected %q)", docType, redisExportDocType)
	case !hasVersion:
		return errors.New(`invalid redis export file: missing "version"`)
	case version != redisExportDocVersion:
		return fmt.Errorf("invalid redis export file: unsupported version %d (expected %d)", version, redisExportDocVersion)
	case !hasKeys:
		return errors.New(`invalid redis export file: missing "keys" array`)
	}
	return nil
}

// openRedisExportKeys 校验文档头（type / version）并把 decoder 停在 keys 数组的 '[' 之后。
// 本工具写出的文件 version / type 在最前面，读到 keys 就停；keys 排在前面的文件（手工整理过）要先把
// 数组跳过去才看得到头字段，这时校验通过后再从文件开头定位一次。所有校验失败都发生在动数据库之前
func openRedisExportKeys(f *os.File) (*json.Decoder, error) {
	for pass := 1; pass <= 2; pass++ {
		dec, err := newRedisExportDecoder(f)
		if err != nil {
			return nil, err
		}
		var (
			hasType, hasVersion, hasKeys bool
			docType                      string
			version                      int
		)
		for dec.More() {
			nameTok, err := dec.Token()
			if err != nil {
				return nil, redisDocumentError(err)
			}
			name, _ := nameTok.(string)
			switch name {
			case "type":
				if err := dec.Decode(&docType); err != nil {
					return nil, errors.New(`invalid redis export file: "type" must be a string`)
				}
				hasType = true
			case "version":
				var v float64
				if err := dec.Decode(&v); err != nil || math.Trunc(v) != v {
					return nil, fmt.Errorf("invalid redis export file: invalid \"version\" (expected %d)", redisExportDocVersion)
				}
				version = int(v)
				hasVersion = true
			case "keys":
				tok, err := dec.Token()
				if err != nil {
					return nil, redisDocumentError(err)
				}
				if delim, ok := tok.(json.Delim); !ok || delim != '[' {
					return nil, errors.New(`invalid redis export file: "keys" must be a JSON array`)
				}
				if pass == 2 {
					return dec, nil
				}
				hasKeys = true
				if hasType && hasVersion {
					if err := validateRedisExportHeader(hasType, docType, hasVersion, version, hasKeys); err != nil {
						return nil, err
					}
					return dec, nil
				}
				for dec.More() {
					if err := skipJSONValue(dec); err != nil {
						return nil, redisDocumentError(err)
					}
				}
				if _, err := dec.Token(); err != nil {
					return nil, redisDocumentError(err)
				}
			default:
				if err := skipJSONValue(dec); err != nil {
					return nil, redisDocumentError(err)
				}
			}
		}
		if err := validateRedisExportHeader(hasType, docType, hasVersion, version, hasKeys); err != nil {
			return nil, err
		}
		// 走到这里说明 keys 排在头字段前面（validateRedisExportHeader 已保证有 keys），再定位一次
	}
	return nil, errors.New(`invalid redis export file: missing "keys" array`)
}

// streamRedisExportKeys 逐个读出 keys 数组的元素（原始 JSON，内存里一次只放一个），读完数组后把
// 外层对象余下的内容走到结尾——文件在中途被截断的情况在这里暴露。onRaw 返回非 nil 即停止并原样返回
func streamRedisExportKeys(dec *json.Decoder, onRaw func(index int, raw []byte) error) error {
	for index := 1; dec.More(); index++ {
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return redisDocumentError(err)
		}
		if err := onRaw(index, raw); err != nil {
			return err
		}
	}
	if _, err := dec.Token(); err != nil { // ']'
		return redisDocumentError(err)
	}
	for dec.More() {
		if _, err := dec.Token(); err != nil {
			return redisDocumentError(err)
		}
		if err := skipJSONValue(dec); err != nil {
			return redisDocumentError(err)
		}
	}
	if _, err := dec.Token(); err != nil { // '}'
		return redisDocumentError(err)
	}
	return nil
}

// validateRedisImportFile 清库前的整文件预检：keys 数组逐条解析一遍，任何一条不合法都报错。返回键数
func validateRedisImportFile(f *os.File) (int64, error) {
	dec, err := openRedisExportKeys(f)
	if err != nil {
		return 0, err
	}
	var count int64
	err = streamRedisExportKeys(dec, func(index int, raw []byte) error {
		if _, err := parseRedisImportRecord(index, raw); err != nil {
			return fmt.Errorf("invalid redis export file: %w", err)
		}
		count++
		return nil
	})
	if err != nil {
		return 0, err
	}
	if count == 0 {
		return 0, errors.New("invalid redis export file: it contains no keys, refusing to flush the database")
	}
	return count, nil
}

// importRedisKeys 流式读文件、分批写入。ImportResult 的口径：Read = 文件里的键数；
// Inserted = 写入的键数（含覆盖）；Modified = 其中覆盖了已有键的个数；Failed = 失败的键数。
// FlushDB 只在整文件预检通过之后、随第一批写入放在同一个事务里执行；之后任何失败都会在错误里
// 写明库已被清空
func importRedisKeys(ctx context.Context, target redisImportTarget, p redisImportParams) (ImportResult, error) {
	start := time.Now()
	result := ImportResult{Path: p.path, Errors: []string{}}

	f, err := os.Open(p.path)
	if err != nil {
		return result, fmt.Errorf("open input file failed: %w", err)
	}
	defer f.Close()

	if p.flush {
		if _, err := validateRedisImportFile(f); err != nil {
			return result, err
		}
	}
	dec, err := openRedisExportKeys(f)
	if err != nil {
		return result, err
	}

	const (
		flushNone        = iota // 还没发 FLUSHDB
		flushUnconfirmed        // 已随第一批写入发出，但服务器没给出确定结果
		flushDone               // 已确认执行
	)
	flushState := flushNone
	appendErr := func(msg string) {
		// ImportResult 的约定：错误明细最多保留前 20 条
		if len(result.Errors) < mongoImportMaxErrors {
			result.Errors = append(result.Errors, msg)
		}
	}
	// fail 中途失败：带上已清库的说明，不能让「库清了、数据没进去」悄悄过去
	fail := func(cause error) (ImportResult, error) {
		result.DurationMs = time.Since(start).Milliseconds()
		switch flushState {
		case flushDone:
			return result, fmt.Errorf("db %d was flushed with FLUSHDB before this import and now holds only the %d keys written by it: %w",
				p.db, result.Inserted, cause)
		case flushUnconfirmed:
			return result, fmt.Errorf("FLUSHDB was sent to db %d but the server reply was lost, so the database may have been cleared: %w",
				p.db, cause)
		default:
			return result, cause
		}
	}

	batch := make([]redisImportRecord, 0, min(p.batchSize, 1024))
	var batchBytes int64
	processBatch := func() error {
		if len(batch) == 0 {
			return nil
		}
		records := batch
		batch = make([]redisImportRecord, 0, cap(records))
		batchBytes = 0

		first := p.flush && flushState == flushNone
		var exists []bool
		var pttl []int64
		if !first {
			// 清库之后库里是空的，第一批不用探；其余批次探一次存在性（skip 模式与 Modified 计数都要）
			keys := make([]string, len(records))
			for i := range records {
				keys[i] = records[i].key
			}
			exists, err = target.Exists(ctx, keys)
			if err != nil {
				return err
			}
			if p.ttlMode == "keep" {
				if pttl, err = target.PTTL(ctx, keys); err != nil {
					return err
				}
			}
		}

		written := make([]redisImportRecord, 0, len(records))
		earlier := make(map[string]redisExpire, len(records)) // 同一批里排在前面的同名键，及其写入后的过期时间
		for i := range records {
			rec := records[i]
			if exp, dup := earlier[rec.key]; dup {
				// 同一批里的重名键：前一条还没落库，探不到它。按「已存在」处理，keep 沿用前一条写入后的过期时间
				if p.mode == "skip" {
					continue
				}
				rec.existed = true
				rec.expire = resolveRedisImportExpire(p.ttlMode, rec.fileTTL, true, expireAsMillis(exp))
			} else {
				rec.existed = !first && exists[i]
				if p.mode == "skip" && rec.existed {
					continue
				}
				current := int64(-1)
				if rec.existed && p.ttlMode == "keep" {
					current = pttl[i]
				}
				rec.expire = resolveRedisImportExpire(p.ttlMode, rec.fileTTL, rec.existed, current)
			}
			earlier[rec.key] = rec.expire
			written = append(written, rec)
		}
		if len(written) == 0 {
			return nil
		}

		errs, flushed, werr := target.Write(ctx, written, first)
		if first {
			switch {
			case werr != nil:
				flushState = flushUnconfirmed
			case flushed:
				flushState = flushDone
				// 都不是：事务在执行前被整体拒绝（例如 OOM 时命令入队失败），FLUSHDB 也没执行，
				// 下一批继续带着它
			}
		}
		if werr != nil {
			result.Failed += int64(len(written))
			return fmt.Errorf("write batch failed, the final state of these %d keys is unknown: %w", len(written), werr)
		}
		if len(errs) != len(written) {
			return fmt.Errorf("write batch failed: got %d results for %d keys", len(errs), len(written))
		}
		for i, e := range errs {
			if e != nil {
				result.Failed++
				appendErr(fmt.Sprintf("key #%d (%s): %v", written[i].index, safeKeyLabel(written[i].key), e))
				continue
			}
			result.Inserted++
			if written[i].existed {
				result.Modified++
			}
		}
		return nil
	}

	onRaw := func(index int, raw []byte) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		result.Read++
		rec, err := parseRedisImportRecord(index, raw)
		if err != nil {
			result.Failed++
			appendErr(err.Error())
			return nil
		}
		size := rec.size()
		if len(batch) > 0 && (len(batch) >= p.batchSize || batchBytes+size > redisImportBatchBytes) {
			if err := processBatch(); err != nil {
				return err
			}
		}
		batch = append(batch, rec)
		batchBytes += size
		return nil
	}
	if err := streamRedisExportKeys(dec, onRaw); err != nil {
		return fail(err)
	}
	if err := processBatch(); err != nil {
		return fail(err)
	}

	result.DurationMs = time.Since(start).Milliseconds()
	return result, nil
}

func expireAsMillis(e redisExpire) int64 {
	switch e.kind {
	case redisExpireSeconds:
		return e.value * 1000
	case redisExpireMillis:
		return e.value
	}
	return -1
}

// ─── BigKey 分析核心 ───

type redisKeyMeasure struct {
	key      string
	typ      string
	encoding string
	ttl      int64
	elements int64
	bytes    int64
	memory   int64
	memErr   error
	sampled  bool  // 元素太多，bytes 是按抽样外推的
	missing  bool  // SCAN 之后键已过期 / 被删
	err      error // 读取失败
}

// redisBigKeySource BigKey 分析的薄接口。真实实现只发只读命令（经 runRedisReadOnly），测试用内存实现
type redisBigKeySource interface {
	Scan(ctx context.Context, cursor uint64, pattern string, count int64) (keys []string, next uint64, err error)
	// ProbeMemory 探测服务器是否允许 MEMORY USAGE：available=false 时 reason 是服务器的拒绝原因
	ProbeMemory(ctx context.Context) (available bool, reason string, err error)
	// Inspect 取一批键的类型、编码、TTL、元素个数、估算字节数和（useMemory 时）MEMORY USAGE
	Inspect(ctx context.Context, keys []string, useMemory bool) ([]redisKeyMeasure, error)
}

// bigKeySize 「大小」：有 MEMORY USAGE 的结果按 memory，否则按 bytes
func bigKeySize(k *RedisBigKey) int64 {
	if k.Memory > 0 {
		return k.Memory
	}
	return k.Bytes
}

// bigKeyLess TopN 最小堆的比较：小的先被挤出。尺寸相同时元素少的更小，再相同键名字典序大的更小，
// 保证结果确定
func bigKeyLess(a, b *RedisBigKey) bool {
	if sa, sb := bigKeySize(a), bigKeySize(b); sa != sb {
		return sa < sb
	}
	if a.Elements != b.Elements {
		return a.Elements < b.Elements
	}
	return a.Key > b.Key
}

type bigKeyMinHeap []RedisBigKey

func (h bigKeyMinHeap) Len() int           { return len(h) }
func (h bigKeyMinHeap) Less(i, j int) bool { return bigKeyLess(&h[i], &h[j]) }
func (h bigKeyMinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *bigKeyMinHeap) Push(x any)        { *h = append(*h, x.(RedisBigKey)) }
func (h *bigKeyMinHeap) Pop() any {
	old := *h
	item := old[len(old)-1]
	*h = old[:len(old)-1]
	return item
}

func pushTopNBigKey(h *bigKeyMinHeap, topN int, item RedisBigKey) {
	if topN <= 0 {
		return
	}
	if h.Len() < topN {
		heap.Push(h, item)
		return
	}
	if bigKeyLess(&(*h)[0], &item) {
		(*h)[0] = item
		heap.Fix(h, 0)
	}
}

// analyzeRedisBigKeys SCAN 全库（或 pattern），分批取每个键的类型 / 元素个数 / 估算字节数 / MEMORY USAGE，
// 用 TopN 最小堆留下最大的几个。Scanned = 实际统计到的键数 + 跳过的键数（SCAN 之后已消失的键两边都不算）
func analyzeRedisBigKeys(ctx context.Context, src redisBigKeySource, p redisBigKeyParams) (RedisBigKeyResult, error) {
	start := time.Now()
	var notes []string

	useMemory := p.useMemory
	if useMemory {
		available, reason, err := src.ProbeMemory(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return RedisBigKeyResult{}, ctx.Err()
			}
			return RedisBigKeyResult{}, fmt.Errorf("probe MEMORY USAGE failed: %w", err)
		}
		if !available {
			useMemory = false
			notes = append(notes, "MEMORY USAGE 不可用"+reasonSuffix(reason)+"，已按元素大小统计")
		}
	}

	dedupe := newRedisKeyDeduper()
	top := &bigKeyMinHeap{}
	heap.Init(top)
	byType := make(map[string]*RedisBigKeyTypeStat)
	pending := make([]string, 0, redisBigKeyBatchSize)

	var (
		scanned, skipped, memFailed, sampled int64
		truncated                            bool
	)
	inspect := func(keys []string) error {
		if len(keys) == 0 {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		measures, err := src.Inspect(ctx, keys, useMemory)
		if err != nil {
			return err
		}
		for i := range measures {
			m := &measures[i]
			if m.missing {
				continue
			}
			scanned++
			if m.err != nil || !isSupportedRedisType(m.typ) {
				skipped++
				continue
			}
			memory := m.memory
			if m.memErr != nil {
				memFailed++
				memory = 0
			}
			if m.sampled {
				sampled++
			}
			st := byType[m.typ]
			if st == nil {
				st = &RedisBigKeyTypeStat{Type: m.typ}
				byType[m.typ] = st
			}
			st.Count++
			st.Bytes += m.bytes
			st.Memory += memory
			pushTopNBigKey(top, p.topN, RedisBigKey{
				Key:      m.key,
				Type:     m.typ,
				Encoding: m.encoding,
				Elements: m.elements,
				Bytes:    m.bytes,
				Memory:   memory,
				TTL:      m.ttl,
			})
		}
		return nil
	}

	var (
		cursor uint64
		pulled int64 // SCAN 返回并登记过的键数，MaxKeys 按它计
		stop   bool
	)
	for !stop {
		if err := ctx.Err(); err != nil {
			return RedisBigKeyResult{}, err
		}
		prev := cursor
		keys, next, err := src.Scan(ctx, cursor, p.pattern, int64(p.sampleCount))
		if err != nil {
			return RedisBigKeyResult{}, fmt.Errorf("scan keys failed: %w", err)
		}
		for _, k := range keys {
			if dedupe.seen(k) {
				continue
			}
			if p.maxKeys > 0 && pulled >= p.maxKeys {
				truncated = true
				stop = true
				break
			}
			pulled++
			pending = append(pending, k)
			if len(pending) >= redisBigKeyBatchSize {
				if err := inspect(pending); err != nil {
					return RedisBigKeyResult{}, err
				}
				pending = pending[:0]
			}
		}
		cursor = next
		if stop {
			break
		}
		if p.maxKeys > 0 && pulled >= p.maxKeys {
			if cursor != 0 {
				truncated = true
			}
			break
		}
		if cursor == 0 {
			break
		}
		if cursor == prev {
			return RedisBigKeyResult{}, errors.New("scan keys failed: server returned a cursor that does not advance")
		}
	}
	if err := inspect(pending); err != nil {
		return RedisBigKeyResult{}, err
	}

	if useMemory && memFailed > 0 {
		notes = append(notes, fmt.Sprintf("%d 个键的 MEMORY USAGE 获取失败，这些键已按元素大小统计", memFailed))
	}
	if sampled > 0 {
		notes = append(notes, fmt.Sprintf("%d 个键的元素数超过 %d，字节数按抽样的 %d 个元素估算", sampled, redisBigKeySampleElems, redisBigKeySampleElems))
	}

	keys := make([]RedisBigKey, top.Len())
	copy(keys, *top)
	sort.Slice(keys, func(i, j int) bool { return bigKeyLess(&keys[j], &keys[i]) })

	return RedisBigKeyResult{
		Keys:       keys,
		ByType:     summarizeBigKeyTypes(byType),
		Scanned:    scanned,
		Truncated:  truncated,
		Skipped:    skipped,
		DurationMs: time.Since(start).Milliseconds(),
		Note:       strings.Join(notes, "；"),
	}, nil
}

func reasonSuffix(reason string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return ""
	}
	if r := []rune(reason); len(r) > 120 {
		reason = string(r[:120]) + "…"
	}
	return "（" + reason + "）"
}

// summarizeBigKeyTypes 按类型汇总，大小（memory，没有则 bytes）降序
func summarizeBigKeyTypes(stats map[string]*RedisBigKeyTypeStat) []RedisBigKeyTypeStat {
	out := make([]RedisBigKeyTypeStat, 0, len(stats))
	for _, st := range stats {
		out = append(out, *st)
	}
	sort.Slice(out, func(i, j int) bool {
		si, sj := out[i].Memory, out[j].Memory
		if si <= 0 {
			si = out[i].Bytes
		}
		if sj <= 0 {
			sj = out[j].Bytes
		}
		if si != sj {
			return si > sj
		}
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Type < out[j].Type
	})
	return out
}

// extrapolateBytes 抽样得到的字节数按元素个数外推；抽样覆盖了全部元素时就是实测值
func extrapolateBytes(sampleBytes int64, sampled, total int64) (int64, bool) {
	if total <= 0 || sampled <= 0 {
		return 0, false
	}
	if sampled >= total {
		return sampleBytes, false
	}
	return int64(math.Round(float64(sampleBytes) * float64(total) / float64(sampled))), true
}

// ─── 与 Redis 交互的公共小工具 ───

// ttlSeconds TTL 命令的结果换算成秒：-2 = 键不存在，-1 = 永不过期
func ttlSeconds(d time.Duration) int64 {
	if d == -2 {
		return -2
	}
	if d < 0 {
		return -1
	}
	return int64(d / time.Second)
}

// pttlMillis PTTL 命令的结果换算成毫秒：-2 = 键不存在，-1 = 没有过期时间
func pttlMillis(d time.Duration) int64 {
	if d == -2 {
		return -2
	}
	if d < 0 {
		return -1
	}
	return d.Milliseconds()
}

// isRedisReplyError 是不是服务器的错误回复（WRONGTYPE、NOPERM 这类），而不是网络 / 超时 / 取消
func isRedisReplyError(err error) bool {
	var rErr redis.Error
	return errors.As(err, &rErr)
}

// isFatalRedisPipeError pipeline 的汇总错误是不是整体性失败。redis.Nil（命令回了空值）和服务器对单条
// 命令的错误回复都不算——那些逐条看命令自己的 Err() 再区分
func isFatalRedisPipeError(ctx context.Context, err error) bool {
	if err == nil {
		return false
	}
	if ctx.Err() != nil {
		return true
	}
	if errors.Is(err, redis.Nil) {
		return false
	}
	return !isRedisReplyError(err)
}

// safeKeyLabel 把键名变成能放进错误提示的短标签：二进制键转 base64，过长的截断
func safeKeyLabel(key string) string {
	if !redisTextOK(key) {
		return "b64:" + base64.StdEncoding.EncodeToString([]byte(key))
	}
	if len(key) > 80 {
		return key[:80] + "..."
	}
	return key
}

// ─── go-redis 适配层：只读卡点 ───

// runRedisReadOnly 读路径发命令的唯一出口：build 往一条 pipeline 里入队，一次往返发完。
// 发出前逐条按 IsReadOnlyRedisCommand（只读连接拦截、MCP redis_read 用的同一张名单）核对，
// 不是只读命令直接报错，不会到服务器——导出和 BigKey 分析从结构上就发不出写命令。
// 返回值是 go-redis 汇总的第一个命令级错误（含 redis.Nil），调用方逐条看命令的 Err() 再区分
func runRedisReadOnly(ctx context.Context, client *redis.Client, build func(p redis.Pipeliner)) error {
	pipe := client.Pipeline()
	defer pipe.Discard()
	build(pipe)
	for _, cmd := range pipe.Cmds() {
		if err := assertRedisReadOnly(cmd.Args()); err != nil {
			return err
		}
	}
	if pipe.Len() == 0 {
		return nil
	}
	_, err := pipe.Exec(ctx)
	return err
}

func assertRedisReadOnly(args []any) error {
	if len(args) == 0 {
		return errors.New("redis read-only guard: empty command")
	}
	names := make([]string, len(args))
	for i, a := range args {
		switch v := a.(type) {
		case string:
			names[i] = v
		case int:
			names[i] = strconv.Itoa(v)
		case int64:
			names[i] = strconv.FormatInt(v, 10)
		case uint64:
			names[i] = strconv.FormatUint(v, 10)
		default:
			return fmt.Errorf("redis read-only guard: unsupported argument type %T in command %v", a, args[0])
		}
	}
	if !IsReadOnlyRedisCommand(names) {
		return fmt.Errorf("redis read-only guard: refusing to send non-read-only command %q", names[0])
	}
	return nil
}

func scanRedisReadOnly(ctx context.Context, client *redis.Client, cursor uint64, pattern string, count int64) ([]string, uint64, error) {
	var cmd *redis.ScanCmd
	err := runRedisReadOnly(ctx, client, func(p redis.Pipeliner) {
		cmd = p.Scan(ctx, cursor, pattern, count)
	})
	if err != nil {
		return nil, 0, err
	}
	return cmd.Result()
}

// parseRedisStreamReply 解析 XRANGE / XREVRANGE 的原始回复。不用 go-redis 的 XMessage：
// 它把字段对收进 map，丢掉顺序，同一条记录里的重名字段也会被合并。
// 回复里每条记录是两元素的数组：[id, [字段, 值, 字段, 值…]]（RESP2，真实 Redis 7 上核对过）。
// 此前按「id 和字段值平铺在同一个数组里」解析，单测的假服务也是这么回的，两边一起错——
// 真实库里只要有一个 stream 键，导出和 BigKey 分析都会失败
func parseRedisStreamReply(raw any) ([]redisStreamEntry, error) {
	entries, ok := raw.([]any)
	if !ok {
		return nil, fmt.Errorf("unexpected XRANGE reply type %T", raw)
	}
	out := make([]redisStreamEntry, 0, len(entries))
	for _, e := range entries {
		arr, ok := e.([]any)
		if !ok || len(arr) != 2 {
			return nil, fmt.Errorf("unexpected XRANGE entry of type %T with %d items", e, len(arr))
		}
		id, ok := arr[0].(string)
		if !ok {
			return nil, fmt.Errorf("unexpected XRANGE entry id of type %T", arr[0])
		}
		pairs, ok := arr[1].([]any)
		if !ok || len(pairs)%2 != 0 {
			return nil, fmt.Errorf("unexpected XRANGE entry fields of type %T with %d items", arr[1], len(pairs))
		}
		fields := make([][2]string, 0, len(pairs)/2)
		for i := 0; i+1 < len(pairs); i += 2 {
			f, okF := pairs[i].(string)
			v, okV := pairs[i+1].(string)
			if !okF || !okV {
				return nil, fmt.Errorf("unexpected XRANGE field type %T / %T", pairs[i], pairs[i+1])
			}
			fields = append(fields, [2]string{f, v})
		}
		out = append(out, redisStreamEntry{ID: id, Fields: fields})
	}
	return out, nil
}

// applyRedisScanPage 把 SSCAN / HSCAN 的一页并入 dump，返回这一页之后是否取完（取完或已到上限）
func applyRedisScanPage(d *redisKeyDump, page []string, cursor uint64, limit int64) bool {
	if d.Type == "hash" {
		for i := 0; i+1 < len(page); i += 2 {
			d.Hash = append(d.Hash, [2]string{page[i], page[i+1]})
		}
	} else {
		d.Set = append(d.Set, page...)
	}
	n := int64(max(len(d.Set), len(d.Hash)))
	if limit > 0 && n > limit {
		if d.Type == "hash" {
			d.Hash = d.Hash[:limit]
		} else {
			d.Set = d.Set[:limit]
		}
		d.Truncated = true
		return true
	}
	if cursor == 0 {
		return true
	}
	if limit > 0 && n >= limit {
		d.Truncated = true
		return true
	}
	return false
}

// ─── go-redis 适配层：导出 ───

type realRedisExportSource struct {
	client *redis.Client
	// 服务器不认 XRANGE … COUNT（Redis 6.2 以前）时置位，之后带截断的 stream 改成整段取回再截
	noXRangeCount bool
}

func (s *realRedisExportSource) Scan(ctx context.Context, cursor uint64, pattern string, count int64) ([]string, uint64, error) {
	return scanRedisReadOnly(ctx, s.client, cursor, pattern, count)
}

// describe 一条 pipeline 取 TYPE / TTL / OBJECT ENCODING
func (s *realRedisExportSource) describe(ctx context.Context, keys []string, includeTTL bool) ([]redisKeyDump, error) {
	n := len(keys)
	dumps := make([]redisKeyDump, n)
	types := make([]*redis.StatusCmd, n)
	ttls := make([]*redis.DurationCmd, n)
	encs := make([]*redis.StringCmd, n)
	err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		for i, k := range keys {
			types[i] = p.Type(ctx, k)
			if includeTTL {
				ttls[i] = p.TTL(ctx, k)
			}
			encs[i] = p.ObjectEncoding(ctx, k)
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("read key metadata failed: %w", err)
	}
	for i, k := range keys {
		d := &dumps[i]
		d.Key = k
		d.TTL = -1
		// TYPE / TTL 对一个键只会因为连接层面的原因失败：那不是跳过一个键能解决的，整体中止
		if err := types[i].Err(); err != nil {
			return nil, fmt.Errorf("read key metadata failed: %w", err)
		}
		d.Type = types[i].Val()
		if ttls[i] != nil {
			if err := ttls[i].Err(); err != nil {
				return nil, fmt.Errorf("read key metadata failed: %w", err)
			}
			d.TTL = ttlSeconds(ttls[i].Val())
		}
		if encs[i].Err() == nil {
			d.Encoding = encs[i].Val()
		}
		if d.Type == "none" || d.TTL == -2 {
			d.Missing = true
		}
	}
	return dumps, nil
}

func (s *realRedisExportSource) Fetch(ctx context.Context, keys []string, want redisExportWant, emit func(d *redisKeyDump)) error {
	dumps, err := s.describe(ctx, keys, want.includeTTL)
	if err != nil {
		return err
	}
	// 不用取值的键（已消失 / 类型不支持）先交出去；要取值的按自适应大小分批，取一批写一批
	fetchable := make([]int, 0, len(keys))
	for i := range dumps {
		if dumps[i].Missing || !isSupportedRedisType(dumps[i].Type) {
			emit(&dumps[i])
			continue
		}
		fetchable = append(fetchable, i)
	}

	perKey := int64(0) // 上一批实测的每个键平均多少字节，决定下一批放几个键
	for start := 0; start < len(fetchable); {
		n := redisExportFetchKeys
		if perKey > 0 {
			n = int(min(max(redisExportFetchBytes/perKey, 1), redisExportFetchKeys))
		}
		end := min(start+n, len(fetchable))
		window := fetchable[start:end]
		if err := s.fetchValues(ctx, dumps, window, want.maxElementsPerKey); err != nil {
			return err
		}
		var got int64
		for _, i := range window {
			d := &dumps[i]
			got += d.size()
			emit(d)
			*d = redisKeyDump{} // 交出去之后不再占着值
		}
		if avg := got / int64(len(window)); avg > 0 {
			if perKey == 0 {
				perKey = avg
			} else {
				perKey = (3*perKey + avg) / 4 // 命中一批大值后收缩，之后逐步放宽
			}
		}
		start = end
	}
	return nil
}

// fetchValues 一条 pipeline 取一批键的值（每个键一条命令）。带 MaxElementsPerKey 时：
// list / zset / stream 多取一个元素判断后面还有没有；set / hash 走 SSCAN / HSCAN，攒够为止
// （小集合编码成 listpack / intset，一轮就全回来了）。stream 的 COUNT 要 Redis 6.2 起，
// 服务器不认时整段取回再截
func (s *realRedisExportSource) fetchValues(ctx context.Context, dumps []redisKeyDump, idx []int, maxElems int64) error {
	type handle struct {
		i   int
		cmd redis.Cmder
	}
	handles := make([]handle, 0, len(idx))
	err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		for _, i := range idx {
			d := &dumps[i]
			stop := int64(-1)
			if maxElems > 0 {
				stop = maxElems
			}
			var c redis.Cmder
			switch d.Type {
			case "string":
				c = p.Get(ctx, d.Key)
			case "list":
				c = p.LRange(ctx, d.Key, 0, stop)
			case "zset":
				c = p.ZRangeWithScores(ctx, d.Key, 0, stop)
			case "set":
				if maxElems > 0 {
					c = p.SScan(ctx, d.Key, 0, "", scanCountHint(maxElems))
				} else {
					c = p.SMembers(ctx, d.Key)
				}
			case "hash":
				if maxElems > 0 {
					c = p.HScan(ctx, d.Key, 0, "", scanCountHint(maxElems))
				} else {
					c = p.HGetAll(ctx, d.Key)
				}
			case "stream":
				if maxElems > 0 && !s.noXRangeCount {
					c = p.Do(ctx, "xrange", d.Key, "-", "+", "count", maxElems+1)
				} else {
					c = p.Do(ctx, "xrange", d.Key, "-", "+")
				}
			}
			handles = append(handles, handle{i: i, cmd: c})
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return fmt.Errorf("read key values failed: %w", err)
	}

	type scanState struct {
		i      int
		cursor uint64
		count  int64
	}
	var (
		scans  []scanState // 没取够的 set / hash，下一轮继续翻
		retryX []int       // 带了 COUNT 被服务器拒绝的 stream，去掉 COUNT 重取
	)
	for _, h := range handles {
		d := &dumps[h.i]
		missing, rejected, fatal := redisCmdFailure(h.cmd.Err())
		if fatal != nil {
			return fmt.Errorf("read key values failed: %w", fatal)
		}
		if missing {
			d.Missing = true
			continue
		}
		if rejected {
			if _, raw := h.cmd.(*redis.Cmd); raw && maxElems > 0 && !s.noXRangeCount {
				retryX = append(retryX, h.i)
				continue
			}
			d.Err = h.cmd.Err()
			continue
		}

		switch c := h.cmd.(type) {
		case *redis.StringCmd:
			d.Str = c.Val()

		case *redis.StringSliceCmd:
			items := c.Val()
			if len(items) == 0 {
				d.Missing = true // GET 以外的命令取回空集合 = 键在两次命令之间没了
				continue
			}
			cutAt(&items, maxElems, d)
			if d.Type == "list" {
				d.List = items
			} else {
				sort.Strings(items)
				d.Set = items
			}

		case *redis.MapStringStringCmd:
			m := c.Val()
			if len(m) == 0 {
				d.Missing = true
				continue
			}
			fields := make([]string, 0, len(m))
			for f := range m {
				fields = append(fields, f)
			}
			sort.Strings(fields)
			pairs := make([][2]string, len(fields))
			for i, f := range fields {
				pairs[i] = [2]string{f, m[f]}
			}
			cutAt(&pairs, maxElems, d)
			d.Hash = pairs

		case *redis.ZSliceCmd:
			zs := c.Val()
			if len(zs) == 0 {
				d.Missing = true
				continue
			}
			cutAt(&zs, maxElems, d)
			pairs := make([]redisZSetPair, len(zs))
			for i, z := range zs {
				pairs[i] = redisZSetPair{Score: z.Score, Member: zMember(z.Member)}
			}
			d.ZSet = pairs

		case *redis.ScanCmd:
			page, cursor, err := c.Result()
			if err != nil {
				return fmt.Errorf("read key values failed: %w", err)
			}
			if !applyRedisScanPage(d, page, cursor, maxElems) {
				scans = append(scans, scanState{i: h.i, cursor: cursor, count: scanCountHint(maxElems) * 4})
			} else if len(d.Set)+len(d.Hash) == 0 {
				d.Missing = true
			}

		case *redis.Cmd:
			entries, err := parseRedisStreamReply(c.Val())
			if err != nil {
				return fmt.Errorf("read key values failed: %w", err)
			}
			if len(entries) == 0 {
				d.Missing = true
				continue
			}
			cutAt(&entries, maxElems, d)
			d.Stream = entries
		}
	}

	if len(retryX) > 0 {
		s.noXRangeCount = true
		cmds := make([]*redis.Cmd, len(retryX))
		err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
			for j, i := range retryX {
				cmds[j] = p.Do(ctx, "xrange", dumps[i].Key, "-", "+")
			}
		})
		if isFatalRedisPipeError(ctx, err) {
			return fmt.Errorf("read key values failed: %w", err)
		}
		for j, i := range retryX {
			d := &dumps[i]
			missing, rejected, fatal := redisCmdFailure(cmds[j].Err())
			switch {
			case fatal != nil:
				return fmt.Errorf("read key values failed: %w", fatal)
			case missing:
				d.Missing = true
			case rejected:
				d.Err = cmds[j].Err()
				continue
			}
			entries, err := parseRedisStreamReply(cmds[j].Val())
			if err != nil {
				return fmt.Errorf("read key values failed: %w", err)
			}
			if len(entries) == 0 {
				d.Missing = true
				continue
			}
			cutAt(&entries, maxElems, d)
			d.Stream = entries
		}
	}

	// 没取够的 set / hash 继续翻页，一轮一条 pipeline
	for round := 0; len(scans) > 0; round++ {
		if round >= redisScanMaxRounds {
			for _, st := range scans {
				dumps[st.i].Truncated = true
			}
			break
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		cmds := make([]*redis.ScanCmd, len(scans))
		err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
			for j, st := range scans {
				d := &dumps[st.i]
				if d.Type == "hash" {
					cmds[j] = p.HScan(ctx, d.Key, st.cursor, "", st.count)
				} else {
					cmds[j] = p.SScan(ctx, d.Key, st.cursor, "", st.count)
				}
			}
		})
		if isFatalRedisPipeError(ctx, err) {
			return fmt.Errorf("read key values failed: %w", err)
		}
		next := scans[:0]
		for j, st := range scans {
			d := &dumps[st.i]
			page, cursor, err := cmds[j].Result()
			if err != nil {
				missing, rejected, fatal := redisCmdFailure(err)
				switch {
				case fatal != nil:
					return fmt.Errorf("read key values failed: %w", fatal)
				case missing || rejected:
					d.Err = err
				}
				continue
			}
			if !applyRedisScanPage(d, page, cursor, maxElems) {
				// 稀疏的大表一轮只返回很少元素：COUNT 提示逐轮放大，免得翻太多轮
				next = append(next, scanState{i: st.i, cursor: cursor, count: min(st.count*4, 100000)})
			}
		}
		scans = next
	}

	for _, i := range idx {
		d := &dumps[i]
		switch d.Type {
		case "set":
			sort.Strings(d.Set)
		case "hash":
			sort.Slice(d.Hash, func(a, b int) bool { return d.Hash[a][0] < d.Hash[b][0] })
		}
	}
	return nil
}

// redisCmdFailure 把一条命令的错误分三类：键在两次命令之间消失（redis.Nil）、服务器拒绝了这个键的
// 命令（只跳过这一个键）、其它（断线 / 超时 / 取消，整个操作中止）
func redisCmdFailure(err error) (missing, rejected bool, fatal error) {
	switch {
	case err == nil:
	case errors.Is(err, redis.Nil):
		missing = true
	case isRedisReplyError(err):
		rejected = true
	default:
		fatal = err
	}
	return
}

func scanCountHint(limit int64) int64 {
	return max(limit, 100)
}

func zMember(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

// cutAt 把多取了一个元素的 slice 截到 maxElems，并标上截断
func cutAt[T any](items *[]T, maxElems int64, d *redisKeyDump) {
	if maxElems > 0 && int64(len(*items)) > maxElems {
		*items = (*items)[:maxElems]
		d.Truncated = true
	}
}

// ─── go-redis 适配层：导入 ───

type realRedisImportTarget struct {
	client *redis.Client
}

func (t *realRedisImportTarget) Exists(ctx context.Context, keys []string) ([]bool, error) {
	cmds := make([]*redis.IntCmd, len(keys))
	err := runRedisReadOnly(ctx, t.client, func(p redis.Pipeliner) {
		for i, k := range keys {
			cmds[i] = p.Exists(ctx, k)
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("check existing keys failed: %w", err)
	}
	out := make([]bool, len(keys))
	for i, c := range cmds {
		if c.Err() != nil {
			return nil, fmt.Errorf("check existing keys failed: %w", c.Err())
		}
		out[i] = c.Val() > 0
	}
	return out, nil
}

func (t *realRedisImportTarget) PTTL(ctx context.Context, keys []string) ([]int64, error) {
	cmds := make([]*redis.DurationCmd, len(keys))
	err := runRedisReadOnly(ctx, t.client, func(p redis.Pipeliner) {
		for i, k := range keys {
			cmds[i] = p.PTTL(ctx, k)
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("read existing ttl failed: %w", err)
	}
	out := make([]int64, len(keys))
	for i, c := range cmds {
		if c.Err() != nil {
			return nil, fmt.Errorf("read existing ttl failed: %w", c.Err())
		}
		out[i] = pttlMillis(c.Val())
	}
	return out, nil
}

// Write 整批放进一个 MULTI / EXEC：集合类键的 DEL + 写入 + 过期时间之间不会被别的客户端插进来，
// 不会出现「键被删了还没写回去」或「写回去了还没设过期」的窗口。Redis 的事务不回滚：执行阶段
// 某个键的命令被拒，同一个事务里它前面的命令已经生效（比如一个超长 list 只写进去了一部分）
func (t *realRedisImportTarget) Write(ctx context.Context, records []redisImportRecord, flushFirst bool) ([]error, bool, error) {
	pipe := t.client.TxPipeline()
	var flushCmd *redis.StatusCmd
	if flushFirst {
		flushCmd = pipe.FlushDB(ctx)
	}
	perKey := make([][]redis.Cmder, len(records))
	for i := range records {
		rec := &records[i]
		var cmds []redis.Cmder
		switch rec.typ {
		case "string":
			cmds = append(cmds, pipe.Set(ctx, rec.key, rec.str, 0)) // SET 自己会清掉旧键的过期时间
		case "list":
			cmds = append(cmds, pipe.Del(ctx, rec.key))
			for start := 0; start < len(rec.list); start += redisWriteChunkSize {
				cmds = append(cmds, pipe.RPush(ctx, rec.key, toAny(rec.list[start:min(start+redisWriteChunkSize, len(rec.list))])...))
			}
		case "set":
			cmds = append(cmds, pipe.Del(ctx, rec.key))
			for start := 0; start < len(rec.set); start += redisWriteChunkSize {
				cmds = append(cmds, pipe.SAdd(ctx, rec.key, toAny(rec.set[start:min(start+redisWriteChunkSize, len(rec.set))])...))
			}
		case "hash":
			cmds = append(cmds, pipe.Del(ctx, rec.key))
			for start := 0; start < len(rec.hash); start += redisWriteChunkSize / 2 {
				end := min(start+redisWriteChunkSize/2, len(rec.hash))
				args := make([]any, 0, (end-start)*2)
				for _, kv := range rec.hash[start:end] {
					args = append(args, kv[0], kv[1])
				}
				cmds = append(cmds, pipe.HSet(ctx, rec.key, args...))
			}
		case "zset":
			cmds = append(cmds, pipe.Del(ctx, rec.key))
			for start := 0; start < len(rec.zset); start += redisWriteChunkSize / 2 {
				end := min(start+redisWriteChunkSize/2, len(rec.zset))
				zs := make([]redis.Z, 0, end-start)
				for _, z := range rec.zset[start:end] {
					zs = append(zs, redis.Z{Score: z.Score, Member: z.Member})
				}
				cmds = append(cmds, pipe.ZAdd(ctx, rec.key, zs...))
			}
		case "stream":
			cmds = append(cmds, pipe.Del(ctx, rec.key))
			for _, e := range rec.stream {
				vals := make([]any, 0, len(e.Fields)*2)
				for _, kv := range e.Fields {
					vals = append(vals, kv[0], kv[1])
				}
				cmds = append(cmds, pipe.XAdd(ctx, &redis.XAddArgs{Stream: rec.key, ID: e.ID, Values: vals}))
			}
		}
		switch rec.expire.kind {
		case redisExpireSeconds:
			cmds = append(cmds, pipe.Expire(ctx, rec.key, time.Duration(rec.expire.value)*time.Second))
		case redisExpireMillis:
			cmds = append(cmds, pipe.PExpire(ctx, rec.key, time.Duration(rec.expire.value)*time.Millisecond))
		}
		perKey[i] = cmds
	}

	_, err := pipe.Exec(ctx)
	if isFatalRedisPipeError(ctx, err) {
		return nil, false, err
	}
	errs := make([]error, len(records))
	for i, cmds := range perKey {
		for _, c := range cmds {
			if e := c.Err(); e != nil {
				if _, _, fatal := redisCmdFailure(e); fatal != nil {
					return nil, false, fatal
				}
				errs[i] = e
				break
			}
		}
	}
	return errs, flushCmd != nil && flushCmd.Err() == nil, nil
}

func toAny(items []string) []any {
	out := make([]any, len(items))
	for i, s := range items {
		out[i] = s
	}
	return out
}

// ─── go-redis 适配层：BigKey 分析 ───

type realRedisBigKeySource struct {
	client *redis.Client
}

func (s *realRedisBigKeySource) Scan(ctx context.Context, cursor uint64, pattern string, count int64) ([]string, uint64, error) {
	return scanRedisReadOnly(ctx, s.client, cursor, pattern, count)
}

// ProbeMemory 对一个不存在的键发 MEMORY USAGE：命令可用时服务器回空值（redis.Nil），
// 不可用（版本太老、命令被改名、账号没权限）回错误回复。探测不会创建任何键
func (s *realRedisBigKeySource) ProbeMemory(ctx context.Context) (bool, string, error) {
	var cmd *redis.IntCmd
	err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		cmd = p.MemoryUsage(ctx, redisMemoryProbeKey)
	})
	switch {
	case cmd == nil:
		return false, "", err
	case errors.Is(err, redis.Nil):
		return true, "", nil
	case err != nil:
		if isFatalRedisPipeError(ctx, err) {
			return false, "", err
		}
		return false, firstLine(cmd.Err().Error()), nil
	}
	return true, "", nil
}

// Inspect 一个键最多几轮 pipeline，全部经 runRedisReadOnly 发出：
// TYPE / TTL / OBJECT ENCODING / MEMORY USAGE → 按类型取元素个数 → 抽样估算字节数
// （不超过 redisBigKeySampleElems 个元素的集合全量求和，更大的只取前 N 个）→ 大 set / hash 再翻几轮 SSCAN / HSCAN
func (s *realRedisBigKeySource) Inspect(ctx context.Context, keys []string, useMemory bool) ([]redisKeyMeasure, error) {
	n := len(keys)
	out := make([]redisKeyMeasure, n)
	types := make([]*redis.StatusCmd, n)
	ttls := make([]*redis.DurationCmd, n)
	encs := make([]*redis.StringCmd, n)
	mems := make([]*redis.IntCmd, n)
	err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		for i, k := range keys {
			types[i] = p.Type(ctx, k)
			ttls[i] = p.TTL(ctx, k)
			encs[i] = p.ObjectEncoding(ctx, k)
			if useMemory {
				mems[i] = p.MemoryUsage(ctx, k)
			}
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("inspect keys failed: %w", err)
	}
	for i, k := range keys {
		m := &out[i]
		m.key = k
		m.ttl = -1
		if err := types[i].Err(); err != nil {
			return nil, fmt.Errorf("inspect keys failed: %w", err)
		}
		m.typ = types[i].Val()
		if ttls[i].Err() == nil {
			m.ttl = ttlSeconds(ttls[i].Val())
		}
		if encs[i].Err() == nil {
			m.encoding = encs[i].Val()
		}
		if mems[i] != nil {
			m.memory, m.memErr = mems[i].Val(), mems[i].Err()
			if errors.Is(m.memErr, redis.Nil) {
				m.memErr = nil
			}
		}
		if m.typ == "none" || m.ttl == -2 {
			m.missing = true
		}
	}

	// 元素个数：string 用 STRLEN，字节数和元素个数是同一个数
	lens := make([]*redis.IntCmd, n)
	err = runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		for i := range out {
			m := &out[i]
			if m.missing || !isSupportedRedisType(m.typ) {
				continue
			}
			switch m.typ {
			case "string":
				lens[i] = p.StrLen(ctx, m.key)
			case "list":
				lens[i] = p.LLen(ctx, m.key)
			case "set":
				lens[i] = p.SCard(ctx, m.key)
			case "hash":
				lens[i] = p.HLen(ctx, m.key)
			case "zset":
				lens[i] = p.ZCard(ctx, m.key)
			case "stream":
				lens[i] = p.XLen(ctx, m.key)
			}
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("inspect keys failed: %w", err)
	}
	for i := range out {
		m := &out[i]
		if lens[i] == nil {
			continue
		}
		if err := lens[i].Err(); err != nil {
			if _, rejected, fatal := redisCmdFailure(err); fatal == nil && rejected {
				m.err = err // 多半是键在两条命令之间换了类型：跳过这个键
				continue
			}
			return nil, fmt.Errorf("inspect keys failed: %w", err)
		}
		m.elements = lens[i].Val()
		if m.typ == "string" {
			m.bytes = m.elements
		}
	}

	type sample struct {
		i      int
		cmd    redis.Cmder
		isScan bool
	}
	samples := make([]sample, 0, n)
	err = runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
		for i := range out {
			m := &out[i]
			if lens[i] == nil || m.err != nil || m.typ == "string" || m.elements == 0 {
				continue
			}
			full := m.elements <= redisBigKeySampleElems
			last := int64(redisBigKeySampleElems - 1)
			switch m.typ {
			case "list":
				if full {
					samples = append(samples, sample{i: i, cmd: p.LRange(ctx, m.key, 0, -1)})
				} else {
					samples = append(samples, sample{i: i, cmd: p.LRange(ctx, m.key, 0, last)})
				}
			case "set":
				if full {
					samples = append(samples, sample{i: i, cmd: p.SMembers(ctx, m.key)})
				} else {
					samples = append(samples, sample{i: i, isScan: true, cmd: p.SScan(ctx, m.key, 0, "", redisBigKeySampleElems)})
				}
			case "hash":
				if full {
					samples = append(samples, sample{i: i, cmd: p.HGetAll(ctx, m.key)})
				} else {
					samples = append(samples, sample{i: i, isScan: true, cmd: p.HScan(ctx, m.key, 0, "", redisBigKeySampleElems)})
				}
			case "zset":
				if full {
					samples = append(samples, sample{i: i, cmd: p.ZRangeWithScores(ctx, m.key, 0, -1)})
				} else {
					samples = append(samples, sample{i: i, cmd: p.ZRangeWithScores(ctx, m.key, 0, last)})
				}
			case "stream":
				// XREVRANGE 从 5.0 起就支持 COUNT（XRANGE … COUNT 要 6.2 起），条数要写成 COUNT n：
				// 裸数字在真实 Redis 上是语法错误，之前写成那样，stream 键被整类当成读取失败跳过
				samples = append(samples, sample{i: i, cmd: p.Do(ctx, "xrevrange", m.key, "+", "-", "COUNT", redisBigKeySampleElems)})
			}
		}
	})
	if isFatalRedisPipeError(ctx, err) {
		return nil, fmt.Errorf("inspect keys failed: %w", err)
	}

	type scanState struct {
		i      int
		cursor uint64
		count  int64
		sum    int64
		n      int64
	}
	var scans []scanState
	for _, smp := range samples {
		m := &out[smp.i]
		if err := smp.cmd.Err(); err != nil {
			_, rejected, fatal := redisCmdFailure(err)
			if fatal != nil {
				return nil, fmt.Errorf("inspect keys failed: %w", fatal)
			}
			if rejected {
				m.err = err
			}
			continue
		}
		switch c := smp.cmd.(type) {
		case *redis.StringSliceCmd:
			var sum int64
			for _, v := range c.Val() {
				sum += int64(len(v))
			}
			m.bytes, m.sampled = extrapolateBytes(sum, int64(len(c.Val())), m.elements)

		case *redis.MapStringStringCmd:
			var sum int64
			for f, v := range c.Val() {
				sum += int64(len(f)) + int64(len(v))
			}
			m.bytes, m.sampled = extrapolateBytes(sum, int64(len(c.Val())), m.elements)

		case *redis.ZSliceCmd:
			var sum int64
			for _, z := range c.Val() {
				sum += int64(len(zMember(z.Member)))
			}
			m.bytes, m.sampled = extrapolateBytes(sum, int64(len(c.Val())), m.elements)

		case *redis.Cmd:
			entries, err := parseRedisStreamReply(c.Val())
			if err != nil {
				return nil, fmt.Errorf("inspect keys failed: %w", err)
			}
			var sum int64
			for _, e := range entries {
				for _, kv := range e.Fields {
					sum += int64(len(kv[0])) + int64(len(kv[1]))
				}
			}
			m.bytes, m.sampled = extrapolateBytes(sum, int64(len(entries)), m.elements)

		case *redis.ScanCmd:
			st := scanState{i: smp.i, count: redisBigKeySampleElems}
			st.cursor, st.sum, st.n = scanTotals(c, m.typ == "hash")
			scans = append(scans, st)
		}
	}

	// 大 set / hash 没抽够就继续翻，一轮一条 pipeline；抽够或翻完为止
	for round := 0; round < redisScanMaxRounds; round++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		active := make([]int, 0, len(scans)) // 还要翻的在 scans 里的下标
		for j, st := range scans {
			if st.n < redisBigKeySampleElems && st.cursor != 0 && out[st.i].err == nil {
				active = append(active, j)
			}
		}
		if len(active) == 0 {
			break
		}
		cmds := make([]*redis.ScanCmd, len(active))
		counts := make([]int64, len(active))
		err := runRedisReadOnly(ctx, s.client, func(p redis.Pipeliner) {
			for k, j := range active {
				m := &out[scans[j].i]
				// 稀疏的大表一轮只返回很少元素：COUNT 提示逐轮放大，免得翻太多轮
				counts[k] = min(scans[j].count*4, 100000)
				if m.typ == "hash" {
					cmds[k] = p.HScan(ctx, m.key, scans[j].cursor, "", counts[k])
				} else {
					cmds[k] = p.SScan(ctx, m.key, scans[j].cursor, "", counts[k])
				}
			}
		})
		if isFatalRedisPipeError(ctx, err) {
			return nil, fmt.Errorf("inspect keys failed: %w", err)
		}
		for k, j := range active {
			scans[j].count = counts[k]
			if err := cmds[k].Err(); err != nil {
				_, rejected, fatal := redisCmdFailure(err)
				if fatal != nil {
					return nil, fmt.Errorf("inspect keys failed: %w", fatal)
				}
				if rejected {
					out[scans[j].i].err = err
					scans[j].n = redisBigKeySampleElems // 出错的键不再翻
				}
				continue
			}
			cursor, sum, cnt := scanTotals(cmds[k], out[scans[j].i].typ == "hash")
			scans[j].cursor = cursor
			scans[j].sum += sum
			scans[j].n += cnt
		}
	}
	for _, st := range scans {
		m := &out[st.i]
		if m.err == nil {
			m.bytes, m.sampled = extrapolateBytes(st.sum, st.n, m.elements)
		}
	}
	return out, nil
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return s
}

// scanTotals SSCAN / HSCAN 一页的字节数与元素数（HSCAN 的回复是「字段、值」平铺的）
func scanTotals(c *redis.ScanCmd, isHash bool) (cursor uint64, sum, n int64) {
	page, cursor, _ := c.Result()
	if isHash {
		for i := 0; i+1 < len(page); i += 2 {
			sum += int64(len(page[i])) + int64(len(page[i+1]))
			n++
		}
		return cursor, sum, n
	}
	for _, v := range page {
		sum += int64(len(v))
		n++
	}
	return cursor, sum, n
}
