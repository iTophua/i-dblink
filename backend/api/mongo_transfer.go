package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

// ─── MongoDB 导入导出类型定义 ───

// MongoExportOptions MongoDB 集合导出选项
type MongoExportOptions struct {
	Filter     string `json:"filter"`     // JSON / Extended JSON 查询文档，空 = 全部
	Projection string `json:"projection"` // JSON 投影，空 = 全部字段
	Sort       string `json:"sort"`       // 可选 JSON 排序文档，如 {"createdAt":-1}
	Limit      int64  `json:"limit"`      // 0 = 不限
	Format     string `json:"format"`     // "jsonl"(默认) | "json" | "csv"
}

// TransferResult 文件导出结果（MongoDB 与 Elasticsearch 共用）
type TransferResult struct {
	Path       string `json:"path"`
	Rows       int64  `json:"rows"` // 导出的文档 / 命中条数
	Bytes      int64  `json:"bytes"`
	DurationMs int64  `json:"duration_ms"`
	Truncated  bool   `json:"truncated"` // 因 Limit / MaxDocs 截断
}

// MongoImportOptions MongoDB 从文件导入选项
type MongoImportOptions struct {
	Path        string   `json:"path"`
	Format      string   `json:"format"`      // "" 自动识别 | "jsonl" | "json" | "csv"
	Mode        string   `json:"mode"`        // "insert"(默认) | "upsert"
	UpsertKeys  []string `json:"upsertKeys"`  // 默认 ["_id"]
	StopOnError bool     `json:"stopOnError"` // 默认 false：出错跳过继续，统计失败数
	// DropFirst 默认 false；true 时导入完成后用导入的数据替换整个集合。
	// 做法是先导进一个临时集合，全部写完再对调：导入中途出错、或有文档失败时原集合原封不动
	DropFirst bool `json:"dropFirst"`
	BatchSize int  `json:"batchSize"` // 默认 500，夹到 1..5000
}

// ImportResult 文件导入结果
type ImportResult struct {
	Path       string   `json:"path"`
	Read       int64    `json:"read"` // 文件里的记录数
	Inserted   int64    `json:"inserted"`
	Modified   int64    `json:"modified"` // upsert 命中并更新的条数
	Failed     int64    `json:"failed"`
	DurationMs int64    `json:"duration_ms"`
	Errors     []string `json:"errors"` // 最多保留前 20 条，带行号；nil 也序列化成 []
	// 导入被中止、目标集合保持原样：只在 dropFirst 时出现（有文档导入失败时不对调集合）。
	// 出现致命错误时函数同时返回 error，这里仍是 true
	Aborted bool `json:"aborted"`
}

// MongoExportFileRequest HTTP handler 请求体
type MongoExportFileRequest struct {
	ConnectionID string             `json:"connection_id"`
	Database     string             `json:"database"`
	Collection   string             `json:"collection"`
	Options      MongoExportOptions `json:"options"`
	Path         string             `json:"path"`
}

// MongoImportFileRequest HTTP handler 请求体
type MongoImportFileRequest struct {
	ConnectionID string             `json:"connection_id"`
	Database     string             `json:"database"`
	Collection   string             `json:"collection"`
	Options      MongoImportOptions `json:"options"`
}

const (
	// mongoCSVHeaderSampleSize 导出 CSV 时用于采样表头键并集的最大前置文档数。
	// 取前 200 条文档出现过的键的并集（按首次出现顺序），兼顾内存占用与字段覆盖度。
	mongoCSVHeaderSampleSize = 200
	// mongoCSVMaxFlattenDepth 嵌套文档按点路径展开的最大层级，超过后序列化为 Extended JSON 字符串。
	mongoCSVMaxFlattenDepth = 8
	// mongoImportMaxErrors 导入结果中最多保留的错误详情条数。
	mongoImportMaxErrors = 20
	// mongoTransferTimeout 导入导出长操作超时上限（对齐全量导出 30 分钟约定）。
	mongoTransferTimeout = 30 * time.Minute
)

// ─── HTTP Handlers ───

func (h *Handler) MongoExportCollectionToFile(w http.ResponseWriter, r *http.Request) {
	var req MongoExportFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), mongoTransferTimeout)
	defer cancel()

	res, err := h.mongoExportCollectionToFile(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) MongoImportFile(w http.ResponseWriter, r *http.Request) {
	var req MongoImportFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), mongoTransferTimeout)
	defer cancel()

	res, err := h.mongoImportFile(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

// ─── 抽象薄接口（便于单测） ───

type mongoDocCursor interface {
	Next(ctx context.Context) bool
	Decode(val any) error
	Err() error
	Close(ctx context.Context) error
}

type mongoImportItem struct {
	line int
	doc  bson.D
}

type mongoBatchOutcome struct {
	inserted int64
	modified int64
	failed   int64
	errors   []string
}

type mongoImportTarget interface {
	Drop(ctx context.Context) error
	WriteBatch(ctx context.Context, items []mongoImportItem, mode string, upsertKeys []string, stopOnError bool) (mongoBatchOutcome, error)
}

// ─── 导出实现 ───

func validateMongoExportRequest(req MongoExportFileRequest) (filterDoc, projDoc, sortDoc bson.D, format string, err error) {
	if strings.TrimSpace(req.Database) == "" {
		return nil, nil, nil, "", errors.New("invalid database: database name is required")
	}
	if strings.TrimSpace(req.Collection) == "" {
		return nil, nil, nil, "", errors.New("invalid collection: collection name is required")
	}
	if strings.TrimSpace(req.Path) == "" {
		return nil, nil, nil, "", errors.New("invalid path: output file path is required")
	}
	if req.Options.Limit < 0 {
		return nil, nil, nil, "", errors.New("invalid limit: must be >= 0")
	}
	format = strings.ToLower(strings.TrimSpace(req.Options.Format))
	if format == "" {
		format = "jsonl"
	}
	switch format {
	case "jsonl", "json", "csv":
	default:
		return nil, nil, nil, "", fmt.Errorf("invalid format: %q (supported: jsonl, json, csv)", req.Options.Format)
	}
	if filterDoc, err = parseExtJSONDoc(req.Options.Filter); err != nil {
		return nil, nil, nil, "", fmt.Errorf("invalid filter: %w", err)
	}
	if projDoc, err = parseExtJSONDoc(req.Options.Projection); err != nil {
		return nil, nil, nil, "", fmt.Errorf("invalid projection: %w", err)
	}
	if sortDoc, err = parseExtJSONDoc(req.Options.Sort); err != nil {
		return nil, nil, nil, "", fmt.Errorf("invalid sort: %w", err)
	}
	return filterDoc, projDoc, sortDoc, format, nil
}

func (h *Handler) mongoExportCollectionToFile(ctx context.Context, req MongoExportFileRequest) (TransferResult, error) {
	filterDoc, projDoc, sortDoc, format, err := validateMongoExportRequest(req)
	if err != nil {
		return TransferResult{}, err
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return TransferResult{}, err
	}

	findOpts := options.Find().SetBatchSize(500)
	if len(projDoc) > 0 {
		findOpts.SetProjection(projDoc)
	}
	if len(sortDoc) > 0 {
		findOpts.SetSort(sortDoc)
	}
	if req.Options.Limit > 0 {
		// 多取 1 条以准确判断是否因 Limit 截断
		findOpts.SetLimit(req.Options.Limit + 1)
	}

	coll := client.Database(strings.TrimSpace(req.Database)).Collection(strings.TrimSpace(req.Collection))
	cursor, err := coll.Find(ctx, filterDoc, findOpts)
	if err != nil {
		return TransferResult{}, fmt.Errorf("query failed: %w", err)
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = cursor.Close(closeCtx)
	}()

	opts := req.Options
	opts.Format = format
	return exportMongoCursorToFile(ctx, cursor, opts, req.Path)
}

// exportMongoCursorToFile 从游标流式写入目标文件（原子写：同目录临时文件 -> rename）。
// 导出使用 Relaxed Extended JSON（canonical=false），保留 $oid/$date/$numberDecimal/$binary 等特殊类型。
func exportMongoCursorToFile(ctx context.Context, cursor mongoDocCursor, opts MongoExportOptions, targetPath string) (TransferResult, error) {
	start := time.Now()
	format := strings.ToLower(strings.TrimSpace(opts.Format))
	if format == "" {
		format = "jsonl"
	}

	tmpFile, tmpPath, err := createAtomicTempFile(targetPath)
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
	var rows int64
	var truncated bool

	switch format {
	case "jsonl":
		rows, truncated, err = writeMongoJSONL(ctx, cursor, opts.Limit, bw)
	case "json":
		rows, truncated, err = writeMongoJSONArray(ctx, cursor, opts.Limit, bw)
	case "csv":
		rows, truncated, err = writeMongoCSV(ctx, cursor, opts.Limit, bw)
	default:
		return TransferResult{}, fmt.Errorf("invalid format: %q", format)
	}
	if err != nil {
		return TransferResult{}, err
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
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return TransferResult{}, fmt.Errorf("commit output file failed: %w", err)
	}
	committed = true

	return TransferResult{
		Path:       targetPath,
		Rows:       rows,
		Bytes:      info.Size(),
		DurationMs: time.Since(start).Milliseconds(),
		Truncated:  truncated,
	}, nil
}

func writeMongoJSONL(ctx context.Context, cursor mongoDocCursor, limit int64, w *bufio.Writer) (int64, bool, error) {
	var rows int64
	for cursor.Next(ctx) {
		if err := ctx.Err(); err != nil {
			return rows, false, err
		}
		if limit > 0 && rows >= limit {
			return rows, true, nil
		}
		var doc bson.D
		if err := cursor.Decode(&doc); err != nil {
			return rows, false, fmt.Errorf("decode document failed: %w", err)
		}
		raw, err := bson.MarshalExtJSON(doc, false, false)
		if err != nil {
			return rows, false, fmt.Errorf("encode document failed: %w", err)
		}
		if _, err := w.Write(raw); err != nil {
			return rows, false, err
		}
		if err := w.WriteByte('\n'); err != nil {
			return rows, false, err
		}
		rows++
	}
	if err := cursor.Err(); err != nil {
		return rows, false, err
	}
	return rows, false, nil
}

func writeMongoJSONArray(ctx context.Context, cursor mongoDocCursor, limit int64, w *bufio.Writer) (int64, bool, error) {
	if err := w.WriteByte('['); err != nil {
		return 0, false, err
	}
	var rows int64
	var truncated bool
	for cursor.Next(ctx) {
		if err := ctx.Err(); err != nil {
			return rows, false, err
		}
		if limit > 0 && rows >= limit {
			truncated = true
			break
		}
		var doc bson.D
		if err := cursor.Decode(&doc); err != nil {
			return rows, false, fmt.Errorf("decode document failed: %w", err)
		}
		raw, err := bson.MarshalExtJSON(doc, false, false)
		if err != nil {
			return rows, false, fmt.Errorf("encode document failed: %w", err)
		}
		if rows > 0 {
			if _, err := w.WriteString(",\n"); err != nil {
				return rows, false, err
			}
		} else {
			if err := w.WriteByte('\n'); err != nil {
				return rows, false, err
			}
		}
		if _, err := w.Write(raw); err != nil {
			return rows, false, err
		}
		rows++
	}
	if !truncated {
		if err := cursor.Err(); err != nil {
			return rows, false, err
		}
	}
	if rows > 0 {
		if err := w.WriteByte('\n'); err != nil {
			return rows, truncated, err
		}
	}
	if _, err := w.WriteString("]\n"); err != nil {
		return rows, truncated, err
	}
	return rows, truncated, nil
}

func writeMongoCSV(ctx context.Context, cursor mongoDocCursor, limit int64, w *bufio.Writer) (int64, bool, error) {
	cw := csv.NewWriter(w)
	var headers []string
	headerSet := make(map[string]struct{})
	buffered := make([]map[string]string, 0, mongoCSVHeaderSampleSize)
	headerWritten := false

	var rows int64
	var truncated bool

	flushHeaderAndBuffer := func() error {
		if headerWritten {
			return nil
		}
		headerWritten = true
		if len(headers) == 0 {
			return nil
		}
		if err := cw.Write(headers); err != nil {
			return err
		}
		row := make([]string, len(headers))
		for _, flat := range buffered {
			for i, h := range headers {
				row[i] = flat[h]
			}
			if err := cw.Write(row); err != nil {
				return err
			}
		}
		buffered = nil
		return nil
	}

	for cursor.Next(ctx) {
		if err := ctx.Err(); err != nil {
			return rows, false, err
		}
		if limit > 0 && rows >= limit {
			truncated = true
			break
		}
		var doc bson.D
		if err := cursor.Decode(&doc); err != nil {
			return rows, false, fmt.Errorf("decode document failed: %w", err)
		}
		flat := make(map[string]string)
		keys := make([]string, 0, len(doc))
		flattenBsonDoc("", doc, 0, flat, &keys)

		if !headerWritten {
			for _, k := range keys {
				if _, ok := headerSet[k]; !ok {
					headerSet[k] = struct{}{}
					headers = append(headers, k)
				}
			}
			buffered = append(buffered, flat)
			rows++
			if len(buffered) >= mongoCSVHeaderSampleSize {
				if err := flushHeaderAndBuffer(); err != nil {
					return rows, false, err
				}
			}
			continue
		}

		row := make([]string, len(headers))
		for i, h := range headers {
			row[i] = flat[h]
		}
		if err := cw.Write(row); err != nil {
			return rows, false, err
		}
		rows++
	}
	if !truncated {
		if err := cursor.Err(); err != nil {
			return rows, false, err
		}
	}
	if !headerWritten && len(buffered) > 0 {
		if err := flushHeaderAndBuffer(); err != nil {
			return rows, truncated, err
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return rows, truncated, err
	}
	return rows, truncated, nil
}

// flattenBsonDoc 将 bson.D 按点路径展开为扁平字符串映射，同时记录键的首次出现顺序。
func flattenBsonDoc(prefix string, doc bson.D, depth int, out map[string]string, order *[]string) {
	for _, elem := range doc {
		key := elem.Key
		if prefix != "" {
			key = prefix + "." + elem.Key
		}
		if sub, ok := elem.Value.(bson.D); ok && depth < mongoCSVMaxFlattenDepth {
			if len(sub) == 0 {
				out[key] = "{}"
				*order = append(*order, key)
			} else {
				flattenBsonDoc(key, sub, depth+1, out, order)
			}
			continue
		}
		out[key] = formatBsonCSVValue(elem.Value)
		*order = append(*order, key)
	}
}

// formatBsonCSVValue 将单个 BSON 值格式化为 CSV 单元格字符串。
// 普通标量直接输出；特殊 BSON 类型与数组/深层对象输出为 Extended JSON，便于导入时无损还原。
func formatBsonCSVValue(v any) string {
	if v == nil {
		return ""
	}
	switch val := v.(type) {
	case string:
		return val
	case bool:
		if val {
			return "true"
		}
		return "false"
	case int32:
		return strconv.FormatInt(int64(val), 10)
	case int64:
		return strconv.FormatInt(val, 10)
	case float64:
		return strconv.FormatFloat(val, 'f', -1, 64)
	default:
		// 特殊 BSON 类型（ObjectID / DateTime / Decimal128 / Binary / Timestamp / Regex 等）
		// 以及数组 / 嵌套对象统一用 Relaxed Extended JSON 表示
		b, err := bson.MarshalExtJSON(bson.D{{Key: "v", Value: v}}, false, false)
		if err != nil {
			return fmt.Sprint(v)
		}
		var wrapper map[string]json.RawMessage
		if json.Unmarshal(b, &wrapper) == nil {
			if raw, ok := wrapper["v"]; ok {
				return string(raw)
			}
		}
		return fmt.Sprint(v)
	}
}

// ─── 导入实现 ───

func validateAndNormalizeMongoImport(req MongoImportFileRequest) (MongoImportOptions, error) {
	if strings.TrimSpace(req.Database) == "" {
		return MongoImportOptions{}, errors.New("invalid database: database name is required")
	}
	if strings.TrimSpace(req.Collection) == "" {
		return MongoImportOptions{}, errors.New("invalid collection: collection name is required")
	}
	opts := req.Options
	opts.Path = strings.TrimSpace(opts.Path)
	if opts.Path == "" {
		return MongoImportOptions{}, errors.New("invalid path: input file path is required")
	}
	opts.Format = strings.ToLower(strings.TrimSpace(opts.Format))
	switch opts.Format {
	case "", "jsonl", "json", "csv":
	default:
		return MongoImportOptions{}, fmt.Errorf("invalid format: %q (supported: jsonl, json, csv)", req.Options.Format)
	}
	opts.Mode = strings.ToLower(strings.TrimSpace(opts.Mode))
	if opts.Mode == "" {
		opts.Mode = "insert"
	}
	switch opts.Mode {
	case "insert", "upsert":
	default:
		return MongoImportOptions{}, fmt.Errorf("invalid mode: %q (supported: insert, upsert)", req.Options.Mode)
	}
	if opts.Mode == "upsert" {
		cleaned := make([]string, 0, len(opts.UpsertKeys))
		for _, k := range opts.UpsertKeys {
			if t := strings.TrimSpace(k); t != "" {
				cleaned = append(cleaned, t)
			}
		}
		if len(cleaned) == 0 {
			cleaned = []string{"_id"}
		}
		opts.UpsertKeys = cleaned
	}
	if opts.BatchSize <= 0 {
		opts.BatchSize = 500
	} else if opts.BatchSize > 5000 {
		opts.BatchSize = 5000
	}

	info, err := os.Stat(opts.Path)
	if err != nil {
		return MongoImportOptions{}, fmt.Errorf("invalid path: %w", err)
	}
	if !info.Mode().IsRegular() {
		return MongoImportOptions{}, errors.New("invalid path: must be a regular file")
	}
	return opts, nil
}

func (h *Handler) mongoImportFile(ctx context.Context, req MongoImportFileRequest) (ImportResult, error) {
	opts, err := validateAndNormalizeMongoImport(req)
	if err != nil {
		return ImportResult{}, err
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return ImportResult{}, err
	}
	dbName := strings.TrimSpace(req.Database)
	collName := strings.TrimSpace(req.Collection)
	if !opts.DropFirst {
		target := &realMongoImportTarget{coll: client.Database(dbName).Collection(collName)}
		return importMongoFromFile(ctx, target, opts)
	}

	stagingName := mongoStagingName(dbName, collName, time.Now().UnixNano())
	if stagingName == "" {
		return ImportResult{}, errors.New("database name is too long to create a staging collection; unset dropFirst")
	}
	// 临时集合一上来就是空的，交给 importMongoFromFile 之前把这个选项去掉
	stagingOpts := opts
	stagingOpts.DropFirst = false
	db := client.Database(dbName)
	ops := mongoSwapOps{
		drop: func(ctx context.Context, name string) error {
			return db.Collection(name).Drop(ctx)
		},
		rename: func(ctx context.Context, from, to string) error {
			// dropTarget=true：删掉原集合和改名是服务端的一条命令，没有「原集合已删、新集合还没改名」的空档
			return client.Database("admin").RunCommand(ctx, bson.D{
				{Key: "renameCollection", Value: dbName + "." + from},
				{Key: "to", Value: dbName + "." + to},
				{Key: "dropTarget", Value: true},
			}).Err()
		},
		importInto: func(ctx context.Context, name string) (ImportResult, error) {
			return importMongoFromFile(ctx, &realMongoImportTarget{coll: db.Collection(name)}, stagingOpts)
		},
	}
	return importMongoReplacingCollection(ctx, collName, stagingName, ops)
}

// mongoImportMaxNamespaceBytes MongoDB 的 <库>.<集合> 命名空间长度上限（字节）
const mongoImportMaxNamespaceBytes = 255

/**
 * DropFirst 用的临时集合名：<集合名>__idblink_import_<纳秒时间戳>。
 * 临时集合和原集合在同一个库里才能对调；库名加集合名超过命名空间上限时截短原集合名的前缀，
 * 库名本身就太长（连后缀都放不下）时返回空串——这种情况没法用临时集合，调用方直接报错。
 */
func mongoStagingName(dbName, collName string, nonce int64) string {
	suffix := fmt.Sprintf("__idblink_import_%d", nonce)
	room := mongoImportMaxNamespaceBytes - len(dbName) - 1 - len(suffix)
	if room < 1 {
		return ""
	}
	base := collName
	if len(base) > room {
		// 别把一个 UTF-8 字符切成两半
		base = base[:room]
		for len(base) > 0 && !utf8.ValidString(base) {
			base = base[:len(base)-1]
		}
	}
	return base + suffix
}

// mongoSwapOps 对调集合要用的几个操作。真实实现包 mongo.Database；测试给假实现
type mongoSwapOps struct {
	drop       func(ctx context.Context, name string) error
	rename     func(ctx context.Context, from, to string) error
	importInto func(ctx context.Context, name string) (ImportResult, error)
}

/**
 * DropFirst 的安全做法：文档全部导进临时集合，写完再和原集合对调。
 * - 导入中途出错、或者有文档导入失败：原集合原封不动，临时集合删掉，结果里 Aborted=true
 *   （「出错继续」时有失败也不对调——对调等于把失败的文档连原集合里的数据一起丢掉）
 * - 全部成功：一条 renameCollection(dropTarget) 用临时集合替换原集合
 */
func importMongoReplacingCollection(ctx context.Context, collName, stagingName string, ops mongoSwapOps) (ImportResult, error) {
	abort := func(res ImportResult, cause error) (ImportResult, error) {
		// 这里的 ctx 可能已经超时 / 取消，清理临时集合另给一小段时间
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = ops.drop(cleanupCtx, stagingName)
		if res.Errors == nil {
			res.Errors = []string{}
		}
		res.Aborted = true
		if cause != nil {
			return res, fmt.Errorf("%s (import aborted: the original collection %q was left untouched)", cause, collName)
		}
		res.Errors = append([]string{fmt.Sprintf("import aborted: %d document(s) failed; the original collection %q was left untouched, fix the file or turn off dropFirst and retry", res.Failed, collName)}, res.Errors...)
		return res, nil
	}

	if err := ops.drop(ctx, stagingName); err != nil {
		return ImportResult{Errors: []string{}}, fmt.Errorf("prepare staging collection failed: %w", err)
	}
	res, err := ops.importInto(ctx, stagingName)
	if err != nil || res.Failed > 0 {
		return abort(res, err)
	}
	if err := ops.rename(ctx, stagingName, collName); err != nil {
		// 走到这里原集合还在（renameCollection 失败不会动任何一边），导入的数据都在临时集合里
		return res, fmt.Errorf("all documents were imported into staging collection %q but replacing %q failed; the original collection is unchanged: %w", stagingName, collName, err)
	}
	return res, nil
}

type realMongoImportTarget struct {
	coll *mongo.Collection
}

func (t *realMongoImportTarget) Drop(ctx context.Context) error {
	return t.coll.Drop(ctx)
}

func (t *realMongoImportTarget) WriteBatch(
	ctx context.Context,
	items []mongoImportItem,
	mode string,
	upsertKeys []string,
	stopOnError bool,
) (mongoBatchOutcome, error) {
	var out mongoBatchOutcome
	models := make([]mongo.WriteModel, 0, len(items))
	modelLines := make([]int, 0, len(items))

	for _, item := range items {
		if mode == "upsert" {
			filter, err := buildMongoUpsertFilter(item.doc, upsertKeys)
			if err != nil {
				out.failed++
				out.errors = append(out.errors, fmt.Sprintf("line %d: %v", item.line, err))
				if stopOnError {
					return out, fmt.Errorf("line %d: %w", item.line, err)
				}
				continue
			}
			models = append(models, mongo.NewUpdateOneModel().
				SetFilter(filter).
				SetUpdate(bson.D{{Key: "$set", Value: item.doc}}).
				SetUpsert(true))
		} else {
			models = append(models, mongo.NewInsertOneModel().SetDocument(item.doc))
		}
		modelLines = append(modelLines, item.line)
	}

	if len(models) == 0 {
		return out, nil
	}

	res, err := t.coll.BulkWrite(ctx, models, options.BulkWrite().SetOrdered(stopOnError))
	if res != nil {
		out.inserted += res.InsertedCount + res.UpsertedCount
		out.modified += res.ModifiedCount
	}
	if err != nil {
		var bwe mongo.BulkWriteException
		if errors.As(err, &bwe) {
			for _, we := range bwe.WriteErrors {
				out.failed++
				line := 0
				if we.Index >= 0 && we.Index < len(modelLines) {
					line = modelLines[we.Index]
				}
				if line > 0 {
					out.errors = append(out.errors, fmt.Sprintf("line %d: %s", line, we.Message))
				} else {
					out.errors = append(out.errors, we.Message)
				}
			}
			if stopOnError {
				return out, err
			}
			return out, nil
		}
		return out, err
	}
	return out, nil
}

// buildMongoUpsertFilter 按 upsertKeys（支持点路径）从文档中提取过滤条件。
func buildMongoUpsertFilter(doc bson.D, keys []string) (bson.D, error) {
	filter := make(bson.D, 0, len(keys))
	for _, k := range keys {
		val, ok := lookupBsonPath(doc, k)
		if !ok {
			return nil, fmt.Errorf("missing upsert key %q", k)
		}
		filter = append(filter, bson.E{Key: k, Value: val})
	}
	return filter, nil
}

func lookupBsonPath(doc bson.D, path string) (any, bool) {
	parts := strings.Split(path, ".")
	cur := doc
	for i, p := range parts {
		found := false
		for _, elem := range cur {
			if elem.Key == p {
				if i == len(parts)-1 {
					return elem.Value, true
				}
				sub, ok := elem.Value.(bson.D)
				if !ok {
					return nil, false
				}
				cur = sub
				found = true
				break
			}
		}
		if !found {
			return nil, false
		}
	}
	return nil, false
}

// importMongoFromFile 流式读取文件并分批写入 target。
func importMongoFromFile(ctx context.Context, target mongoImportTarget, opts MongoImportOptions) (ImportResult, error) {
	start := time.Now()
	result := ImportResult{
		Path:   opts.Path,
		Errors: []string{},
	}

	f, err := os.Open(opts.Path)
	if err != nil {
		return result, fmt.Errorf("open input file failed: %w", err)
	}
	defer f.Close()

	br := bufio.NewReaderSize(f, 64*1024)
	stripUTF8BOM(br)

	format := opts.Format
	if format == "" {
		format, err = detectMongoImportFormat(br)
		if err != nil {
			return result, err
		}
	}

	// 所有校验通过且文件已打开可读后，才执行 DropFirst
	if opts.DropFirst {
		if err := target.Drop(ctx); err != nil {
			return result, fmt.Errorf("drop collection failed: %w", err)
		}
	}

	appendErr := func(msg string) {
		if len(result.Errors) < mongoImportMaxErrors {
			result.Errors = append(result.Errors, msg)
		}
	}

	batch := make([]mongoImportItem, 0, opts.BatchSize)
	flushBatch := func() error {
		if len(batch) == 0 {
			return nil
		}
		out, writeErr := target.WriteBatch(ctx, batch, opts.Mode, opts.UpsertKeys, opts.StopOnError)
		result.Inserted += out.inserted
		result.Modified += out.modified
		result.Failed += out.failed
		for _, e := range out.errors {
			appendErr(e)
		}
		batch = batch[:0]
		return writeErr
	}

	pushDoc := func(line int, doc bson.D, parseErr error) error {
		result.Read++
		if parseErr != nil {
			result.Failed++
			appendErr(fmt.Sprintf("line %d: %v", line, parseErr))
			if opts.StopOnError {
				return fmt.Errorf("line %d: %w", line, parseErr)
			}
			return nil
		}
		batch = append(batch, mongoImportItem{line: line, doc: doc})
		if len(batch) >= opts.BatchSize {
			return flushBatch()
		}
		return nil
	}

	switch format {
	case "jsonl":
		err = streamReadMongoJSONL(ctx, br, pushDoc)
	case "json":
		err = streamReadMongoJSONArray(ctx, br, pushDoc)
	case "csv":
		err = streamReadMongoCSV(ctx, br, pushDoc)
	default:
		err = fmt.Errorf("invalid format: %q", format)
	}
	if err != nil {
		result.DurationMs = time.Since(start).Milliseconds()
		return result, err
	}
	if err := flushBatch(); err != nil {
		result.DurationMs = time.Since(start).Milliseconds()
		return result, err
	}

	result.DurationMs = time.Since(start).Milliseconds()
	return result, nil
}

// stripUTF8BOM 如果流开头有 UTF-8 BOM（EF BB BF）则跳过。
func stripUTF8BOM(br *bufio.Reader) {
	b, err := br.Peek(3)
	if err == nil && len(b) == 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		_, _ = br.Discard(3)
	}
}

// detectMongoImportFormat 通过偷看前导非空白字节自动识别格式：
// '[' -> json 数组，'{' -> jsonl，其余 -> csv。
func detectMongoImportFormat(br *bufio.Reader) (string, error) {
	peek, err := br.Peek(4096)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, bufio.ErrBufferFull) {
		return "", fmt.Errorf("read input file failed: %w", err)
	}
	trimmed := bytes.TrimSpace(peek)
	if len(trimmed) == 0 {
		return "jsonl", nil
	}
	switch trimmed[0] {
	case '[':
		return "json", nil
	case '{':
		return "jsonl", nil
	default:
		return "csv", nil
	}
}

func streamReadMongoJSONL(ctx context.Context, br *bufio.Reader, onDoc func(line int, doc bson.D, err error) error) error {
	lineNum := 0
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		line, err := br.ReadBytes('\n')
		if len(line) > 0 {
			lineNum++
			trimmed := bytes.TrimSpace(line)
			if len(trimmed) > 0 {
				var doc bson.D
				// canonical=false 同时兼容 Canonical 与 Relaxed Extended JSON
				uErr := bson.UnmarshalExtJSON(trimmed, false, &doc)
				if cbErr := onDoc(lineNum, doc, uErr); cbErr != nil {
					return cbErr
				}
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("read jsonl failed: %w", err)
		}
	}
}

func streamReadMongoJSONArray(ctx context.Context, br *bufio.Reader, onDoc func(line int, doc bson.D, err error) error) error {
	dec := json.NewDecoder(br)
	tok, err := dec.Token()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return fmt.Errorf("invalid json array: %w", err)
	}
	if delim, ok := tok.(json.Delim); !ok || delim != '[' {
		return errors.New("invalid json array: expected '['")
	}
	idx := 0
	for dec.More() {
		if err := ctx.Err(); err != nil {
			return err
		}
		idx++
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return fmt.Errorf("invalid json array element %d: %w", idx, err)
		}
		var doc bson.D
		uErr := bson.UnmarshalExtJSON(raw, false, &doc)
		if cbErr := onDoc(idx, doc, uErr); cbErr != nil {
			return cbErr
		}
	}
	// 消费结尾 ']'
	if _, err := dec.Token(); err != nil {
		return fmt.Errorf("invalid json array closing: %w", err)
	}
	return nil
}

func streamReadMongoCSV(ctx context.Context, br *bufio.Reader, onDoc func(line int, doc bson.D, err error) error) error {
	cr := csv.NewReader(br)
	cr.LazyQuotes = true
	cr.FieldsPerRecord = -1

	headers, err := cr.Read()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return fmt.Errorf("read csv header failed: %w", err)
	}
	for i := range headers {
		headers[i] = strings.TrimSpace(headers[i])
	}

	lineNum := 1
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		record, err := cr.Read()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("read csv line %d failed: %w", lineNum+1, err)
		}
		lineNum++
		doc := csvRecordToBsonDoc(headers, record)
		if cbErr := onDoc(lineNum, doc, nil); cbErr != nil {
			return cbErr
		}
	}
}

// csvRecordToBsonDoc 将一行 CSV 转为 bson.D：
// 字段数多于表头时丢弃多余列，少于表头时缺失列按 nil 填充；
// 点路径表头（如 address.city）还原为嵌套文档。
func csvRecordToBsonDoc(headers, record []string) bson.D {
	var doc bson.D
	for i, h := range headers {
		if h == "" {
			continue
		}
		var val any
		if i < len(record) {
			val = inferCSVCellValue(record[i])
		} else {
			val = nil
		}
		setBsonPath(&doc, strings.Split(h, "."), val)
	}
	return doc
}

func setBsonPath(doc *bson.D, parts []string, val any) {
	if len(parts) == 0 {
		return
	}
	key := parts[0]
	if len(parts) == 1 {
		for i := range *doc {
			if (*doc)[i].Key == key {
				(*doc)[i].Value = val
				return
			}
		}
		*doc = append(*doc, bson.E{Key: key, Value: val})
		return
	}
	for i := range *doc {
		if (*doc)[i].Key == key {
			sub, ok := (*doc)[i].Value.(bson.D)
			if !ok {
				sub = bson.D{}
			}
			setBsonPath(&sub, parts[1:], val)
			(*doc)[i].Value = sub
			return
		}
	}
	var sub bson.D
	setBsonPath(&sub, parts[1:], val)
	*doc = append(*doc, bson.E{Key: key, Value: sub})
}

// inferCSVCellValue 推断 CSV 单元格的 BSON 类型：
//  1. 空串或 "null"/"NULL" -> nil
//  2. 以 '{' 或 '[' 开头且为合法 Extended JSON -> 还原对应 BSON 类型（$oid/$date/$numberDecimal 等）或数组/对象
//  3. "true"/"false"（忽略大小写）-> bool
//  4. 整数 -> int64；浮点数 -> float64
//  5. RFC3339 / RFC3339Nano 日期时间 -> bson.DateTime
//  6. 其余一律 string
func inferCSVCellValue(raw string) any {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.EqualFold(trimmed, "null") {
		return nil
	}
	if (strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}")) ||
		(strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]")) {
		wrapped := `{"v":` + trimmed + `}`
		var doc bson.D
		if err := bson.UnmarshalExtJSON([]byte(wrapped), false, &doc); err == nil && len(doc) == 1 {
			return doc[0].Value
		}
	}
	if strings.EqualFold(trimmed, "true") {
		return true
	}
	if strings.EqualFold(trimmed, "false") {
		return false
	}
	if i, err := strconv.ParseInt(trimmed, 10, 64); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(trimmed, 64); err == nil {
		return f
	}
	if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return bson.NewDateTimeFromTime(t)
	}
	return raw
}

// createAtomicTempFile 在目标文件同目录创建临时文件，供原子写入后 rename。
func createAtomicTempFile(targetPath string) (*os.File, string, error) {
	dir := filepath.Dir(targetPath)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, "", fmt.Errorf("create output directory failed: %w", err)
		}
	}
	base := filepath.Base(targetPath)
	f, err := os.CreateTemp(dir, base+".*.part")
	if err != nil {
		return nil, "", fmt.Errorf("create temp output file failed: %w", err)
	}
	return f, f.Name(), nil
}
