package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"idblink/backend/models"
)

// MongoDocument 单个 MongoDB 文档（保留无损 _id 扩展 JSON + 易读 JSON + 表格对象视图）
type MongoDocument struct {
	IDJSON string         `json:"id_json"`
	JSON   string         `json:"json"`
	Doc    map[string]any `json:"doc"`
}

// MongoFindRequest 集合文档查询请求
type MongoFindRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Collection   string `json:"collection"`
	Filter       string `json:"filter,omitempty"`
	Sort         string `json:"sort,omitempty"`
	Projection   string `json:"projection,omitempty"`
	Skip         int64  `json:"skip"`
	Limit        int64  `json:"limit"`
}

// MongoFindResponse 集合文档查询响应
type MongoFindResponse struct {
	Documents       []MongoDocument `json:"documents"`
	Columns         []string        `json:"columns"`
	Total           int64           `json:"total"`
	ExecutionTimeMs int64           `json:"execution_time_ms"`
	Error           string          `json:"error,omitempty"`
}

// MongoInsertRequest 插入单条或批量文档请求
type MongoInsertRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Collection   string `json:"collection"`
	Document     string `json:"document"`
}

// MongoInsertResponse 插入文档响应
type MongoInsertResponse struct {
	InsertedCount int      `json:"inserted_count"`
	InsertedIDs   []string `json:"inserted_ids,omitempty"`
	Error         string   `json:"error,omitempty"`
}

// MongoUpdateRequest 按 _id 替换更新文档请求
type MongoUpdateRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Collection   string `json:"collection"`
	IDJSON       string `json:"id_json"`
	Document     string `json:"document"`
}

// MongoDeleteRequest 按 _id 列表批量删除文档请求
type MongoDeleteRequest struct {
	ConnectionID string   `json:"connection_id"`
	Database     string   `json:"database"`
	Collection   string   `json:"collection"`
	IDJSONs      []string `json:"id_jsons"`
}

// MongoAggregateRequest 聚合管道请求
type MongoAggregateRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Collection   string `json:"collection"`
	Pipeline     string `json:"pipeline"`
}

// MongoCommandRequest MongoDB 控制台命令请求
type MongoCommandRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	Command      string `json:"command"`
}

// MongoCommandResponse MongoDB 命令执行响应
type MongoCommandResponse struct {
	Output          string          `json:"output"`
	Documents       []MongoDocument `json:"documents,omitempty"`
	Columns         []string        `json:"columns,omitempty"`
	ExecutionTimeMs int64           `json:"execution_time_ms"`
	Error           string          `json:"error,omitempty"`
}

// ─── HTTP Handlers ───

func (h *Handler) MongoFindDocuments(w http.ResponseWriter, r *http.Request) {
	var req MongoFindRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	resp := h.mongoFindDocuments(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) MongoInsertDocument(w http.ResponseWriter, r *http.Request) {
	var req MongoInsertRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	resp := h.mongoInsertDocument(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) MongoUpdateDocument(w http.ResponseWriter, r *http.Request) {
	var req MongoUpdateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	if err := h.mongoUpdateDocument(ctx, req); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) MongoDeleteDocuments(w http.ResponseWriter, r *http.Request) {
	var req MongoDeleteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	deleted, err := h.mongoDeleteDocuments(ctx, req)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"deleted_count": deleted})
}

func (h *Handler) MongoAggregate(w http.ResponseWriter, r *http.Request) {
	var req MongoAggregateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	resp := h.mongoAggregate(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *Handler) MongoCreateCollection(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Database     string `json:"database"`
		Collection   string `json:"collection"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	if req.Database == "" || req.Collection == "" {
		writeJSONError(w, "database and collection are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if err := client.Database(req.Database).CreateCollection(ctx, req.Collection); err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(models.GenericResponse{})
}

func (h *Handler) MongoRunCommand(w http.ResponseWriter, r *http.Request) {
	var req MongoCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	resp := h.mongoRunCommand(ctx, req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// ─── Core MongoDB Operations ───

func parseExtJSONDoc(raw string) (bson.D, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return bson.D{}, nil
	}
	var doc bson.D
	if err := bson.UnmarshalExtJSON([]byte(trimmed), false, &doc); err != nil {
		return nil, err
	}
	return doc, nil
}

func parseExtJSONID(idJSON string) (any, error) {
	wrapped := fmt.Sprintf(`{"_id":%s}`, strings.TrimSpace(idJSON))
	var doc bson.D
	if err := bson.UnmarshalExtJSON([]byte(wrapped), false, &doc); err != nil {
		return nil, fmt.Errorf("invalid _id JSON %q: %w", idJSON, err)
	}
	for _, elem := range doc {
		if elem.Key == "_id" {
			return elem.Value, nil
		}
	}
	return nil, fmt.Errorf("missing _id value")
}

func encodeMongoDocument(rawDoc bson.D) (MongoDocument, error) {
	pretty, err := bson.MarshalExtJSONIndent(rawDoc, false, false, "", "  ")
	if err != nil {
		return MongoDocument{}, err
	}
	var parsed map[string]any
	_ = json.Unmarshal(pretty, &parsed)
	if parsed == nil {
		parsed = map[string]any{}
	}

	var idJSON string
	for _, elem := range rawDoc {
		if elem.Key == "_id" {
			// 用规范模式编码 _id（$oid / $numberInt / $numberLong 等），确保更新/删除按原 BSON 类型精准匹配
			if b, err := bson.MarshalExtJSON(bson.D{{Key: "_id", Value: elem.Value}}, true, false); err == nil {
				var wrapper map[string]json.RawMessage
				if json.Unmarshal(b, &wrapper) == nil {
					idJSON = string(wrapper["_id"])
				}
			}
			break
		}
	}

	return MongoDocument{
		IDJSON: idJSON,
		JSON:   string(pretty),
		Doc:    parsed,
	}, nil
}

func collectMongoColumns(docs []MongoDocument) []string {
	seen := make(map[string]struct{})
	var cols []string
	hasID := false
	for _, d := range docs {
		for k := range d.Doc {
			if k == "_id" {
				hasID = true
				continue
			}
			if _, ok := seen[k]; !ok {
				seen[k] = struct{}{}
				cols = append(cols, k)
			}
		}
	}
	sort.Strings(cols)
	if hasID {
		return append([]string{"_id"}, cols...)
	}
	return cols
}

func (h *Handler) mongoFindDocuments(ctx context.Context, req MongoFindRequest) MongoFindResponse {
	start := time.Now()
	if req.Database == "" || req.Collection == "" {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: "database and collection are required"}
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: err.Error()}
	}

	filterDoc, err := parseExtJSONDoc(req.Filter)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: "invalid filter JSON: " + err.Error()}
	}
	sortDoc, err := parseExtJSONDoc(req.Sort)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: "invalid sort JSON: " + err.Error()}
	}
	projDoc, err := parseExtJSONDoc(req.Projection)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: "invalid projection JSON: " + err.Error()}
	}

	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 1000 {
		limit = 1000
	}
	skip := req.Skip
	if skip < 0 {
		skip = 0
	}

	coll := client.Database(req.Database).Collection(req.Collection)

	var total int64
	if len(filterDoc) == 0 {
		total, err = coll.EstimatedDocumentCount(ctx)
		if err != nil {
			total, _ = coll.CountDocuments(ctx, filterDoc)
		}
	} else {
		total, _ = coll.CountDocuments(ctx, filterDoc)
	}

	findOpts := options.Find().SetLimit(limit).SetSkip(skip)
	if len(sortDoc) > 0 {
		findOpts.SetSort(sortDoc)
	}
	if len(projDoc) > 0 {
		findOpts.SetProjection(projDoc)
	}

	cur, err := coll.Find(ctx, filterDoc, findOpts)
	if err != nil {
		return MongoFindResponse{
			Documents:       []MongoDocument{},
			Columns:         []string{},
			ExecutionTimeMs: time.Since(start).Milliseconds(),
			Error:           err.Error(),
		}
	}
	defer cur.Close(ctx)

	docs := make([]MongoDocument, 0)
	for cur.Next(ctx) {
		var raw bson.D
		if err := cur.Decode(&raw); err != nil {
			continue
		}
		if encoded, err := encodeMongoDocument(raw); err == nil {
			docs = append(docs, encoded)
		}
	}
	if err := cur.Err(); err != nil {
		return MongoFindResponse{
			Documents:       docs,
			Columns:         collectMongoColumns(docs),
			Total:           total,
			ExecutionTimeMs: time.Since(start).Milliseconds(),
			Error:           err.Error(),
		}
	}

	return MongoFindResponse{
		Documents:       docs,
		Columns:         collectMongoColumns(docs),
		Total:           total,
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	}
}

func (h *Handler) mongoInsertDocument(ctx context.Context, req MongoInsertRequest) MongoInsertResponse {
	if req.Database == "" || req.Collection == "" {
		return MongoInsertResponse{Error: "database and collection are required"}
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return MongoInsertResponse{Error: err.Error()}
	}

	trimmed := strings.TrimSpace(req.Document)
	if trimmed == "" {
		return MongoInsertResponse{Error: "document JSON is required"}
	}
	coll := client.Database(req.Database).Collection(req.Collection)

	// 支持数组批量插入（InsertMany）与单文档插入（InsertOne）
	if strings.HasPrefix(trimmed, "[") {
		var rawList []json.RawMessage
		if err := json.Unmarshal([]byte(trimmed), &rawList); err != nil {
			return MongoInsertResponse{Error: "invalid JSON array: " + err.Error()}
		}
		docs := make([]any, 0, len(rawList))
		for i, item := range rawList {
			var doc bson.D
			if err := bson.UnmarshalExtJSON(item, false, &doc); err != nil {
				return MongoInsertResponse{Error: fmt.Sprintf("invalid document at index %d: %v", i, err)}
			}
			docs = append(docs, doc)
		}
		res, err := coll.InsertMany(ctx, docs)
		if err != nil {
			return MongoInsertResponse{Error: err.Error()}
		}
		ids := make([]string, 0, len(res.InsertedIDs))
		for _, id := range res.InsertedIDs {
			ids = append(ids, fmt.Sprint(id))
		}
		return MongoInsertResponse{InsertedCount: len(ids), InsertedIDs: ids}
	}

	var doc bson.D
	if err := bson.UnmarshalExtJSON([]byte(trimmed), false, &doc); err != nil {
		return MongoInsertResponse{Error: "invalid document JSON: " + err.Error()}
	}
	res, err := coll.InsertOne(ctx, doc)
	if err != nil {
		return MongoInsertResponse{Error: err.Error()}
	}
	return MongoInsertResponse{
		InsertedCount: 1,
		InsertedIDs:   []string{fmt.Sprint(res.InsertedID)},
	}
}

func (h *Handler) mongoUpdateDocument(ctx context.Context, req MongoUpdateRequest) error {
	if req.Database == "" || req.Collection == "" || req.IDJSON == "" {
		return fmt.Errorf("database, collection, and id_json are required")
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return err
	}
	idVal, err := parseExtJSONID(req.IDJSON)
	if err != nil {
		return err
	}
	var replacement bson.D
	if err := bson.UnmarshalExtJSON([]byte(strings.TrimSpace(req.Document)), false, &replacement); err != nil {
		return fmt.Errorf("invalid document JSON: %w", err)
	}
	// 移除或统一 _id，避免 ReplaceOne 报不可修改 _id 错误
	filtered := make(bson.D, 0, len(replacement))
	for _, elem := range replacement {
		if elem.Key == "_id" {
			continue
		}
		filtered = append(filtered, elem)
	}
	res, err := client.Database(req.Database).Collection(req.Collection).ReplaceOne(
		ctx,
		bson.D{{Key: "_id", Value: idVal}},
		filtered,
	)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return fmt.Errorf("no document matched _id %s", req.IDJSON)
	}
	return nil
}

func (h *Handler) mongoDeleteDocuments(ctx context.Context, req MongoDeleteRequest) (int64, error) {
	if req.Database == "" || req.Collection == "" {
		return 0, fmt.Errorf("database and collection are required")
	}
	if len(req.IDJSONs) == 0 {
		return 0, nil
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return 0, err
	}
	ids := make(bson.A, 0, len(req.IDJSONs))
	for _, rawID := range req.IDJSONs {
		val, err := parseExtJSONID(rawID)
		if err != nil {
			return 0, err
		}
		ids = append(ids, val)
	}
	res, err := client.Database(req.Database).Collection(req.Collection).DeleteMany(
		ctx,
		bson.D{{Key: "_id", Value: bson.D{{Key: "$in", Value: ids}}}},
	)
	if err != nil {
		return 0, err
	}
	return res.DeletedCount, nil
}

// ParseMongoPipeline 解析聚合管道 JSON 数组（[{ "$match": ... }, ...]）。
func ParseMongoPipeline(pipelineJSON string) ([]bson.D, error) {
	trimmed := strings.TrimSpace(pipelineJSON)
	if trimmed == "" {
		return []bson.D{}, nil
	}
	var rawStages []json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &rawStages); err != nil {
		return nil, fmt.Errorf("pipeline must be a JSON array of stage objects: %w", err)
	}
	stages := make([]bson.D, 0, len(rawStages))
	for i, raw := range rawStages {
		var stage bson.D
		if err := bson.UnmarshalExtJSON(raw, false, &stage); err != nil {
			return nil, fmt.Errorf("invalid stage %d: %w", i, err)
		}
		stages = append(stages, stage)
	}
	return stages, nil
}

// IsReadOnlyMongoPipeline 判定聚合管道是否严格只读（禁止 $out / $merge 写集合阶段）。
func IsReadOnlyMongoPipeline(stages []bson.D) bool {
	for _, stage := range stages {
		for _, elem := range stage {
			if elem.Key == "$out" || elem.Key == "$merge" {
				return false
			}
		}
	}
	return true
}

// mongoReadOnlyCommands RunCommand 原生 JSON 命令里只读的命令名。Mongo 以命令文档的首个 key
// 作为命令名，所以只认首个 key；不在这张表里的一律按写命令处理
// （insert / update / delete / create / drop / createIndexes / findAndModify / mapReduce /
// renameCollection / collMod / setParameter / shutdown / killOp …）。
var mongoReadOnlyCommands = map[string]bool{
	"find": true, "count": true, "distinct": true, "aggregate": true,
	"listCollections": true, "listIndexes": true, "listDatabases": true,
	"collStats": true, "dbStats": true, "serverStatus": true, "buildInfo": true,
	"hostInfo": true, "ping": true, "connectionStatus": true, "getCmdLineOpts": true,
	"getParameter": true, "hello": true, "isMaster": true, "whatsmyuri": true,
	"currentOp": true, "dbHash": true, "connPoolStats": true, "listCommands": true,
}

// mongoShellCommand mongosh 风格命令（db.coll.method(...)）拆开后的各部分。
type mongoShellCommand struct {
	collection string
	method     string
	args       []string
	limit      int64
	skip       int64
}

// splitMongoShellCommand 拆 mongosh 风格命令；不符合支持的形式时 ok=false。
func splitMongoShellCommand(cmdText string) (mongoShellCommand, bool) {
	parsed := mongoShellCommand{limit: 100}
	baseCmd := cmdText
	if m := mongoLimitRe.FindStringSubmatch(baseCmd); len(m) == 2 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n > 0 {
			parsed.limit = n
		}
		baseCmd = mongoLimitRe.ReplaceAllString(baseCmd, "")
	}
	if m := mongoSkipRe.FindStringSubmatch(baseCmd); len(m) == 2 {
		if n, err := strconv.ParseInt(m[1], 10, 64); err == nil && n >= 0 {
			parsed.skip = n
		}
		baseCmd = mongoSkipRe.ReplaceAllString(baseCmd, "")
	}

	m := mongoShellRe.FindStringSubmatch(strings.TrimSpace(baseCmd))
	if len(m) != 5 {
		return parsed, false
	}
	parsed.collection = m[1]
	if parsed.collection == "" {
		parsed.collection = m[2]
	}
	parsed.method = m[3]
	parsed.args = splitTopLevelArgs(m[4])
	return parsed, true
}

// IsReadOnlyMongoCommand 判定提交给 MongoRunCommand 的命令输入是否只读。解析方式与 mongoRunCommand
// 一致：原生 JSON 命令看首个 key（aggregate 另查管道里有没有 $out / $merge），mongosh 风格只放行
// 查询方法。解析不了的一律按非只读处理。
func IsReadOnlyMongoCommand(command string) bool {
	cmdText := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(command), ";"))
	if cmdText == "" {
		return false
	}
	if strings.HasPrefix(cmdText, "{") {
		var cmdDoc bson.D
		if err := bson.UnmarshalExtJSON([]byte(cmdText), false, &cmdDoc); err != nil {
			return false
		}
		if len(cmdDoc) == 0 || !mongoReadOnlyCommands[cmdDoc[0].Key] {
			return false
		}
		if cmdDoc[0].Key != "aggregate" {
			return true
		}
		for _, elem := range cmdDoc {
			if elem.Key != "pipeline" {
				continue
			}
			rawStages, ok := elem.Value.(bson.A)
			if !ok {
				return false
			}
			stages := make([]bson.D, 0, len(rawStages))
			for _, s := range rawStages {
				stage, ok := s.(bson.D)
				if !ok {
					return false
				}
				stages = append(stages, stage)
			}
			return IsReadOnlyMongoPipeline(stages)
		}
		return false
	}

	sh, ok := splitMongoShellCommand(cmdText)
	if !ok {
		return false
	}
	switch sh.method {
	case "find", "countDocuments", "getIndexes":
		return true
	case "aggregate":
		pipeStr := "[]"
		if len(sh.args) >= 1 && sh.args[0] != "" {
			pipeStr = sh.args[0]
		}
		stages, err := ParseMongoPipeline(pipeStr)
		if err != nil {
			return false
		}
		return IsReadOnlyMongoPipeline(stages)
	}
	return false
}

func (h *Handler) mongoAggregate(ctx context.Context, req MongoAggregateRequest) MongoFindResponse {
	start := time.Now()
	if req.Database == "" || req.Collection == "" {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: "database and collection are required"}
	}
	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: err.Error()}
	}
	stages, err := ParseMongoPipeline(req.Pipeline)
	if err != nil {
		return MongoFindResponse{Documents: []MongoDocument{}, Columns: []string{}, Error: err.Error()}
	}

	cur, err := client.Database(req.Database).Collection(req.Collection).Aggregate(ctx, stages)
	if err != nil {
		return MongoFindResponse{
			Documents:       []MongoDocument{},
			Columns:         []string{},
			ExecutionTimeMs: time.Since(start).Milliseconds(),
			Error:           err.Error(),
		}
	}
	defer cur.Close(ctx)

	docs := make([]MongoDocument, 0)
	for cur.Next(ctx) {
		var raw bson.D
		if err := cur.Decode(&raw); err != nil {
			continue
		}
		if encoded, err := encodeMongoDocument(raw); err == nil {
			docs = append(docs, encoded)
		}
		if len(docs) >= 1000 {
			break
		}
	}
	return MongoFindResponse{
		Documents:       docs,
		Columns:         collectMongoColumns(docs),
		Total:           int64(len(docs)),
		ExecutionTimeMs: time.Since(start).Milliseconds(),
	}
}

var (
	mongoShellRe = regexp.MustCompile(`(?s)^db\.(?:getCollection\(['"]([^'"]+)['"]\)|([A-Za-z0-9_.\-$]+))\.([A-Za-z]+)\((.*)\)$`)
	mongoLimitRe = regexp.MustCompile(`\.limit\(\s*(\d+)\s*\)`)
	mongoSkipRe  = regexp.MustCompile(`\.skip\(\s*(\d+)\s*\)`)
)

func splitTopLevelArgs(argStr string) []string {
	var parts []string
	var cur strings.Builder
	depth := 0
	inStr := byte(0)
	escaped := false

	for i := 0; i < len(argStr); i++ {
		c := argStr[i]
		if inStr != 0 {
			cur.WriteByte(c)
			if escaped {
				escaped = false
				continue
			}
			if c == '\\' {
				escaped = true
			} else if c == inStr {
				inStr = 0
			}
			continue
		}
		switch c {
		case '"', '\'':
			inStr = c
			cur.WriteByte(c)
		case '{', '[', '(':
			depth++
			cur.WriteByte(c)
		case '}', ']', ')':
			if depth > 0 {
				depth--
			}
			cur.WriteByte(c)
		case ',':
			if depth == 0 {
				parts = append(parts, strings.TrimSpace(cur.String()))
				cur.Reset()
				continue
			}
			cur.WriteByte(c)
		default:
			cur.WriteByte(c)
		}
	}
	if tail := strings.TrimSpace(cur.String()); tail != "" {
		parts = append(parts, tail)
	}
	return parts
}

func (h *Handler) mongoRunCommand(ctx context.Context, req MongoCommandRequest) MongoCommandResponse {
	start := time.Now()
	cmdText := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(req.Command), ";"))
	if cmdText == "" {
		return MongoCommandResponse{Error: "command is empty"}
	}
	dbName := strings.TrimSpace(req.Database)
	if dbName == "" {
		dbName = "admin"
	}

	client, err := h.mgr.GetMongo(req.ConnectionID)
	if err != nil {
		return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
	}

	// 1. 原生 JSON 命令：{ "ping": 1 } / { "collStats": "users" } / { "listCollections": 1 }
	if strings.HasPrefix(cmdText, "{") {
		var cmdDoc bson.D
		if err := bson.UnmarshalExtJSON([]byte(cmdText), false, &cmdDoc); err != nil {
			return MongoCommandResponse{Error: "invalid JSON command: " + err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		var result bson.D
		if err := client.Database(dbName).RunCommand(ctx, cmdDoc).Decode(&result); err != nil {
			return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		pretty, _ := bson.MarshalExtJSONIndent(result, false, false, "", "  ")
		return MongoCommandResponse{
			Output:          string(pretty),
			ExecutionTimeMs: time.Since(start).Milliseconds(),
		}
	}

	// 2. 兼容常见 mongosh 风格：db.coll.find({...}).limit(20) / aggregate([...]) / countDocuments({...}) / CRUD
	sh, ok := splitMongoShellCommand(cmdText)
	if !ok {
		return MongoCommandResponse{
			Error:           "unsupported command format; use raw JSON command (e.g. {\"ping\": 1}) or db.<collection>.<find|aggregate|countDocuments|insertOne|updateMany|deleteMany|getIndexes>(...)",
			ExecutionTimeMs: time.Since(start).Milliseconds(),
		}
	}
	collName := sh.collection
	method := sh.method
	limitVal := sh.limit
	skipVal := sh.skip
	args := sh.args
	coll := client.Database(dbName).Collection(collName)

	switch method {
	case "find":
		filterStr := "{}"
		projStr := ""
		if len(args) >= 1 && args[0] != "" {
			filterStr = args[0]
		}
		if len(args) >= 2 && args[1] != "" {
			projStr = args[1]
		}
		res := h.mongoFindDocuments(ctx, MongoFindRequest{
			ConnectionID: req.ConnectionID,
			Database:     dbName,
			Collection:   collName,
			Filter:       filterStr,
			Projection:   projStr,
			Skip:         skipVal,
			Limit:        limitVal,
		})
		if res.Error != "" {
			return MongoCommandResponse{Error: res.Error, ExecutionTimeMs: res.ExecutionTimeMs}
		}
		rawList := make([]map[string]any, len(res.Documents))
		for i, d := range res.Documents {
			rawList[i] = d.Doc
		}
		outBytes, _ := json.MarshalIndent(rawList, "", "  ")
		return MongoCommandResponse{
			Output:          string(outBytes),
			Documents:       res.Documents,
			Columns:         res.Columns,
			ExecutionTimeMs: res.ExecutionTimeMs,
		}

	case "aggregate":
		pipeStr := "[]"
		if len(args) >= 1 && args[0] != "" {
			pipeStr = args[0]
		}
		res := h.mongoAggregate(ctx, MongoAggregateRequest{
			ConnectionID: req.ConnectionID,
			Database:     dbName,
			Collection:   collName,
			Pipeline:     pipeStr,
		})
		if res.Error != "" {
			return MongoCommandResponse{Error: res.Error, ExecutionTimeMs: res.ExecutionTimeMs}
		}
		rawList := make([]map[string]any, len(res.Documents))
		for i, d := range res.Documents {
			rawList[i] = d.Doc
		}
		outBytes, _ := json.MarshalIndent(rawList, "", "  ")
		return MongoCommandResponse{
			Output:          string(outBytes),
			Documents:       res.Documents,
			Columns:         res.Columns,
			ExecutionTimeMs: res.ExecutionTimeMs,
		}

	case "countDocuments", "count":
		filterStr := "{}"
		if len(args) >= 1 && args[0] != "" {
			filterStr = args[0]
		}
		filterDoc, err := parseExtJSONDoc(filterStr)
		if err != nil {
			return MongoCommandResponse{Error: "invalid filter JSON: " + err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		cnt, err := coll.CountDocuments(ctx, filterDoc)
		if err != nil {
			return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		return MongoCommandResponse{
			Output:          fmt.Sprintf("%d", cnt),
			ExecutionTimeMs: time.Since(start).Milliseconds(),
		}

	case "insertOne", "insertMany":
		if len(args) < 1 {
			return MongoCommandResponse{Error: method + " requires a document argument", ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		res := h.mongoInsertDocument(ctx, MongoInsertRequest{
			ConnectionID: req.ConnectionID,
			Database:     dbName,
			Collection:   collName,
			Document:     args[0],
		})
		if res.Error != "" {
			return MongoCommandResponse{Error: res.Error, ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		outBytes, _ := json.MarshalIndent(res, "", "  ")
		return MongoCommandResponse{Output: string(outBytes), ExecutionTimeMs: time.Since(start).Milliseconds()}

	case "updateOne", "updateMany":
		if len(args) < 2 {
			return MongoCommandResponse{Error: method + " requires filter and update arguments", ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		filterDoc, err := parseExtJSONDoc(args[0])
		if err != nil {
			return MongoCommandResponse{Error: "invalid filter JSON: " + err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		updateDoc, err := parseExtJSONDoc(args[1])
		if err != nil {
			return MongoCommandResponse{Error: "invalid update JSON: " + err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		var uRes *mongo.UpdateResult
		if method == "updateOne" {
			uRes, err = coll.UpdateOne(ctx, filterDoc, updateDoc)
		} else {
			uRes, err = coll.UpdateMany(ctx, filterDoc, updateDoc)
		}
		if err != nil {
			return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		outBytes, _ := json.MarshalIndent(map[string]any{
			"matched_count":  uRes.MatchedCount,
			"modified_count": uRes.ModifiedCount,
			"upserted_count": uRes.UpsertedCount,
		}, "", "  ")
		return MongoCommandResponse{Output: string(outBytes), ExecutionTimeMs: time.Since(start).Milliseconds()}

	case "deleteOne", "deleteMany":
		filterStr := "{}"
		if len(args) >= 1 && args[0] != "" {
			filterStr = args[0]
		}
		filterDoc, err := parseExtJSONDoc(filterStr)
		if err != nil {
			return MongoCommandResponse{Error: "invalid filter JSON: " + err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		var dRes *mongo.DeleteResult
		if method == "deleteOne" {
			dRes, err = coll.DeleteOne(ctx, filterDoc)
		} else {
			dRes, err = coll.DeleteMany(ctx, filterDoc)
		}
		if err != nil {
			return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		outBytes, _ := json.MarshalIndent(map[string]any{"deleted_count": dRes.DeletedCount}, "", "  ")
		return MongoCommandResponse{Output: string(outBytes), ExecutionTimeMs: time.Since(start).Milliseconds()}

	case "getIndexes":
		idxs, err := h.mongoGetIndexes(ctx, req.ConnectionID, dbName, collName)
		if err != nil {
			return MongoCommandResponse{Error: err.Error(), ExecutionTimeMs: time.Since(start).Milliseconds()}
		}
		outBytes, _ := json.MarshalIndent(idxs, "", "  ")
		return MongoCommandResponse{Output: string(outBytes), ExecutionTimeMs: time.Since(start).Milliseconds()}

	default:
		return MongoCommandResponse{
			Error:           fmt.Sprintf("unsupported shell method %q; use find, aggregate, countDocuments, insertOne, insertMany, updateOne, updateMany, deleteOne, deleteMany, getIndexes, or raw JSON command", method),
			ExecutionTimeMs: time.Since(start).Milliseconds(),
		}
	}
}

// ─── 兼容标准 metadata / ddl / serverinfo / server_status ───

func (h *Handler) mongoGetDatabases(ctx context.Context, connectionID string) ([]string, error) {
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return nil, err
	}
	names, err := client.ListDatabaseNames(ctx, bson.D{})
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	if names == nil {
		names = []string{}
	}
	return names, nil
}

func (h *Handler) mongoGetCollections(ctx context.Context, connectionID string, database *string, search *string) (models.TablesResult, error) {
	result := models.TablesResult{Tables: []models.TableInfo{}, Views: []models.TableInfo{}}
	if database == nil || *database == "" {
		return result, nil
	}
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return result, err
	}
	mdb := client.Database(*database)
	cur, err := mdb.ListCollections(ctx, bson.D{})
	if err != nil {
		return result, err
	}
	defer cur.Close(ctx)

	needle := ""
	if search != nil {
		needle = strings.ToLower(strings.TrimSpace(*search))
	}

	type collSpec struct {
		Name string `bson:"name"`
		Type string `bson:"type"`
	}
	for cur.Next(ctx) {
		var spec collSpec
		if err := cur.Decode(&spec); err != nil {
			continue
		}
		if strings.HasPrefix(spec.Name, "system.") {
			continue
		}
		if needle != "" && !strings.Contains(strings.ToLower(spec.Name), needle) {
			continue
		}
		isView := strings.EqualFold(spec.Type, "view")
		info := models.TableInfo{
			TableName: spec.Name,
			TableType: map[bool]string{true: "VIEW", false: "COLLECTION"}[isView],
		}
		if !isView {
			if cnt, err := mdb.Collection(spec.Name).EstimatedDocumentCount(ctx); err == nil {
				u := uint64(cnt)
				info.RowCount = &u
			}
		}
		if isView {
			result.Views = append(result.Views, info)
		} else {
			result.Tables = append(result.Tables, info)
		}
	}
	sort.Slice(result.Tables, func(i, j int) bool { return result.Tables[i].TableName < result.Tables[j].TableName })
	sort.Slice(result.Views, func(i, j int) bool { return result.Views[i].TableName < result.Views[j].TableName })
	return result, cur.Err()
}

func bsonValueTypeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case bson.ObjectID:
		return "ObjectId"
	case string:
		return "string"
	case int32:
		return "int32"
	case int64:
		return "int64"
	case float64:
		return "double"
	case bool:
		return "bool"
	case bson.DateTime:
		return "date"
	case bson.Decimal128:
		return "decimal128"
	case bson.Binary:
		return "binary"
	case bson.D, bson.M:
		return "object"
	case bson.A:
		return "array"
	default:
		return fmt.Sprintf("%T", v)
	}
}

func (h *Handler) mongoInferColumns(ctx context.Context, connectionID, database, collection string) ([]models.ColumnInfo, error) {
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return nil, err
	}
	cur, err := client.Database(database).Collection(collection).Find(ctx, bson.D{}, options.Find().SetLimit(50))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)

	fieldTypes := make(map[string]map[string]struct{})
	for cur.Next(ctx) {
		var raw bson.D
		if err := cur.Decode(&raw); err != nil {
			continue
		}
		for _, elem := range raw {
			if _, ok := fieldTypes[elem.Key]; !ok {
				fieldTypes[elem.Key] = make(map[string]struct{})
			}
			fieldTypes[elem.Key][bsonValueTypeName(elem.Value)] = struct{}{}
		}
	}
	names := make([]string, 0, len(fieldTypes))
	for name := range fieldTypes {
		if name != "_id" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if _, hasID := fieldTypes["_id"]; hasID {
		names = append([]string{"_id"}, names...)
	}

	cols := make([]models.ColumnInfo, 0, len(names))
	for _, name := range names {
		ts := make([]string, 0, len(fieldTypes[name]))
		for t := range fieldTypes[name] {
			ts = append(ts, t)
		}
		sort.Strings(ts)
		key := ""
		nullable := "YES"
		if name == "_id" {
			key = "PRI"
			nullable = "NO"
		}
		cols = append(cols, models.ColumnInfo{
			ColumnName: name,
			DataType:   strings.Join(ts, " | "),
			IsNullable: nullable,
			ColumnKey:  strPtr(key),
		})
	}
	return cols, nil
}

func (h *Handler) mongoGetIndexes(ctx context.Context, connectionID, database, collection string) ([]models.IndexInfo, error) {
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return nil, err
	}
	cur, err := client.Database(database).Collection(collection).Indexes().List(ctx)
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)

	indexes := make([]models.IndexInfo, 0)
	for cur.Next(ctx) {
		var raw bson.D
		if err := cur.Decode(&raw); err != nil {
			continue
		}
		var idxName string
		var keyDoc bson.D
		isUnique := false
		for _, elem := range raw {
			switch elem.Key {
			case "name":
				idxName = fmt.Sprint(elem.Value)
			case "unique":
				if b, ok := elem.Value.(bool); ok {
					isUnique = b
				}
			case "key":
				if d, ok := elem.Value.(bson.D); ok {
					keyDoc = d
				}
			}
		}
		isPrimary := idxName == "_id_"
		if isPrimary {
			isUnique = true
		}
		for seq, k := range keyDoc {
			indexes = append(indexes, models.IndexInfo{
				IndexName:  idxName,
				ColumnName: fmt.Sprintf("%s (%v)", k.Key, k.Value),
				IsUnique:   isUnique,
				IsPrimary:  isPrimary,
				SeqInIndex: int64(seq + 1),
			})
		}
	}
	return indexes, cur.Err()
}

func (h *Handler) mongoGetServerInfo(ctx context.Context, connectionID string) (ServerInfoResponse, error) {
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return ServerInfoResponse{}, err
	}
	var buildInfo bson.M
	if err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "buildInfo", Value: 1}}).Decode(&buildInfo); err != nil {
		return ServerInfoResponse{}, err
	}
	resp := ServerInfoResponse{
		ServerType:   "mongodb",
		Version:      fmt.Sprint(buildInfo["version"]),
		CharacterSet: "UTF-8",
	}
	var srvStatus bson.M
	if err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "serverStatus", Value: 1}}).Decode(&srvStatus); err == nil {
		if up, ok := asInt64(srvStatus["uptime"]); ok {
			s := formatDurationSeconds(up)
			resp.Uptime = &s
		}
		if conns, ok := srvStatus["connections"].(bson.M); ok {
			if cur, ok1 := asInt64(conns["current"]); ok1 {
				if avail, ok2 := asInt64(conns["available"]); ok2 {
					mc := int(cur + avail)
					resp.MaxConnections = &mc
				}
			}
		}
	}
	return resp, nil
}

func (h *Handler) mongoGetServerStatus(ctx context.Context, connectionID string) (ServerStatus, error) {
	client, err := h.mgr.GetMongo(connectionID)
	if err != nil {
		return ServerStatus{}, err
	}
	var buildInfo bson.M
	_ = client.Database("admin").RunCommand(ctx, bson.D{{Key: "buildInfo", Value: 1}}).Decode(&buildInfo)

	var srvStatus bson.M
	if err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "serverStatus", Value: 1}}).Decode(&srvStatus); err != nil {
		return ServerStatus{Version: fmt.Sprint(buildInfo["version"])}, nil
	}

	var status ServerStatus
	status.Version = fmt.Sprint(srvStatus["version"])
	if status.Version == "" || status.Version == "<nil>" {
		status.Version = fmt.Sprint(buildInfo["version"])
	}
	if up, ok := asInt64(srvStatus["uptime"]); ok {
		status.Uptime = formatDurationSeconds(up)
	}
	if conns, ok := srvStatus["connections"].(bson.M); ok {
		cur, _ := asInt64(conns["current"])
		avail, _ := asInt64(conns["available"])
		active, _ := asInt64(conns["active"])
		status.Connections = ConnectionStats{
			Current: int(cur),
			Max:     int(cur + avail),
			Active:  int(active),
			Idle:    int(cur - active),
		}
	}
	if mem, ok := srvStatus["mem"].(bson.M); ok {
		if resMB, ok := asInt64(mem["resident"]); ok {
			status.Memory.Used = fmt.Sprintf("%d MB", resMB)
		}
		if virtMB, ok := asInt64(mem["virtual"]); ok {
			status.Memory.Total = fmt.Sprintf("%d MB (virtual)", virtMB)
		}
	}
	status.Variables = map[string]string{
		"host":    fmt.Sprint(srvStatus["host"]),
		"process": fmt.Sprint(srvStatus["process"]),
	}
	if se, ok := srvStatus["storageEngine"].(bson.M); ok {
		status.Variables["storage_engine"] = fmt.Sprint(se["name"])
	}
	return status, nil
}

func asInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int32:
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case float64:
		return int64(n), true
	default:
		return 0, false
	}
}
