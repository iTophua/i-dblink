package mcpserver

import (
	"context"
	"fmt"
	"strings"

	"github.com/mark3labs/mcp-go/mcp"

	"idblink/backend/api"
	"idblink/backend/db"
)

func (s *Server) registerNoSQLTools() {
	// redis_read — 只读 Redis 命令（强制白名单校验）
	s.addTool(
		mcp.NewTool("redis_read",
			mcp.WithDescription("Execute a read-only Redis command (e.g. GET, MGET, HGETALL, LRANGE, SMEMBERS, ZRANGE, XRANGE, SCAN, TTL, TYPE, DBSIZE, INFO, CONFIG GET). "+
				"Write commands (SET, DEL, FLUSHDB, EVAL, etc.) are rejected; use redis_execute for writes."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Redis connection ID, or a unique host/name fragment")),
			mcp.WithString("command", mcp.Required(),
				mcp.Description("Redis command line, e.g. 'GET user:1001' or 'HGETALL session:abc'")),
			mcp.WithNumber("db",
				mcp.Description("Optional Redis logical DB index (0-15). Omit to use the connection's default DB")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleRedisRead,
	)

	// redis_execute — 任意 Redis 命令（含写入/过期/删除等变更操作）
	s.addTool(
		mcp.NewTool("redis_execute",
			mcp.WithDescription("Execute a Redis command including writes (SET, HSET, RPUSH, SADD, ZADD, EXPIRE, DEL, RENAME, etc.). "+
				"Confirm with the user before destructive commands like DEL, FLUSHDB, or FLUSHALL."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Redis connection ID, or a unique host/name fragment")),
			mcp.WithString("command", mcp.Required(),
				mcp.Description("Redis command line, e.g. 'SET mykey \"hello world\" EX 60'")),
			mcp.WithNumber("db",
				mcp.Description("Optional Redis logical DB index (0-15). Omit to use the connection's default DB")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleRedisExecute,
	)

	// mongodb_find — 只读 MongoDB 文档查询或只读聚合（禁止 $out / $merge）
	s.addTool(
		mcp.NewTool("mongodb_find",
			mcp.WithDescription("Query documents from a MongoDB collection (read-only). "+
				"Pass filter/sort/projection as Extended JSON, or pass pipeline (JSON array) to run a read-only aggregation ($out/$merge rejected)."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("MongoDB connection ID, or a unique host/name fragment")),
			mcp.WithString("database", mcp.Required(),
				mcp.Description("Target MongoDB database name")),
			mcp.WithString("collection", mcp.Required(),
				mcp.Description("Target collection name")),
			mcp.WithString("filter",
				mcp.Description("Optional Extended JSON filter document, e.g. '{\"age\":{\"$gte\":18}}'")),
			mcp.WithString("sort",
				mcp.Description("Optional sort JSON, e.g. '{\"created_at\":-1}'")),
			mcp.WithString("projection",
				mcp.Description("Optional projection JSON, e.g. '{\"name\":1,\"email\":1}'")),
			mcp.WithString("pipeline",
				mcp.Description("Optional aggregation pipeline JSON array (when provided, runs read-only aggregate instead of find)")),
			mcp.WithNumber("skip",
				mcp.Description("Optional skip offset for pagination (default 0)")),
			mcp.WithNumber("limit",
				mcp.Description("Max documents to return (default 50, max 200)")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleMongoFind,
	)

	// mongodb_execute — 执行 MongoDB 写/管理命令（JSON 命令或 mongosh 风格命令）
	s.addTool(
		mcp.NewTool("mongodb_execute",
			mcp.WithDescription("Execute a MongoDB command or mongosh-style statement (insertOne, insertMany, updateOne, updateMany, deleteOne, deleteMany, raw JSON runCommand). "+
				"Confirm with the user before destructive writes or drops."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("MongoDB connection ID, or a unique host/name fragment")),
			mcp.WithString("database", mcp.Required(),
				mcp.Description("Target MongoDB database name")),
			mcp.WithString("command", mcp.Required(),
				mcp.Description("MongoDB JSON command (e.g. '{\"collStats\":\"users\"}') or mongosh syntax (e.g. 'db.users.insertOne({\"name\":\"Alice\"})')")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleMongoExecute,
	)

	// es_search — 只读 Elasticsearch 索引检索
	s.addTool(
		mcp.NewTool("es_search",
			mcp.WithDescription("Search documents in an Elasticsearch index (read-only). "+
				"Pass query_json as Query DSL (full search body or just query object); omit for match_all."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Elasticsearch connection ID, or a unique host/name fragment")),
			mcp.WithString("index", mcp.Required(),
				mcp.Description("Target index name or pattern, e.g. 'logs-*'")),
			mcp.WithString("query_json",
				mcp.Description("Optional Query DSL JSON, e.g. '{\"match\":{\"status\":\"error\"}}'")),
			mcp.WithNumber("from", mcp.Description("Optional pagination offset (default 0)")),
			mcp.WithNumber("size", mcp.Description("Max hits to return (default 20, max 200)")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleESSearch,
	)

	// es_request — 通用 Elasticsearch REST / Query DSL 请求
	s.addTool(
		mcp.NewTool("es_request",
			mcp.WithDescription("Send a REST API request to Elasticsearch (GET, POST, PUT, DELETE). "+
				"Confirm with the user before destructive PUT/DELETE/index-modifying requests."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Elasticsearch connection ID, or a unique host/name fragment")),
			mcp.WithString("method", mcp.Required(),
				mcp.Description("HTTP method"),
				mcp.Enum("GET", "POST", "PUT", "DELETE")),
			mcp.WithString("path", mcp.Required(),
				mcp.Description("Endpoint path, e.g. '_cluster/health' or 'articles/_mapping'")),
			mcp.WithString("body", mcp.Description("Optional JSON request body")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleESRequest,
	)

	// influx_query — 只读 InfluxDB Flux 查询（禁止 |> to() 写回）
	s.addTool(
		mcp.NewTool("influx_query",
			mcp.WithDescription("Run a read-only Flux query on InfluxDB v2 and return structured columns/rows. "+
				"Write sinks (|> to(), |> sql.to(), |> http.post()) are rejected; use influx_write to write points."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("InfluxDB connection ID, or a unique host/name fragment")),
			mcp.WithString("query", mcp.Required(),
				mcp.Description("Flux query script, e.g. 'from(bucket:\"metrics\") |> range(start:-1h) |> limit(n:50)'")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleInfluxQuery,
	)

	// influx_write — 写入 InfluxDB Line Protocol 数据点
	s.addTool(
		mcp.NewTool("influx_write",
			mcp.WithDescription("Write time-series data points to an InfluxDB v2 bucket using Line Protocol."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("InfluxDB connection ID, or a unique host/name fragment")),
			mcp.WithString("bucket", mcp.Required(),
				mcp.Description("Target bucket name")),
			mcp.WithString("line_protocol", mcp.Required(),
				mcp.Description("InfluxDB Line Protocol payload, one point per line")),
			mcp.WithString("precision",
				mcp.Description("Optional timestamp precision (ns, us, ms, s; default ns)"),
				mcp.Enum("ns", "us", "ms", "s")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleInfluxWrite,
	)

	// memcached_read — 只读 Memcached 查询（list_keys / get / stats / version / 只读命令）
	s.addTool(
		mcp.NewTool("memcached_read",
			mcp.WithDescription("Inspect a Memcached server in read-only mode. "+
				"Pass action='list_keys' (optional pattern, limit), action='get' (with key), action='stats' (optional subcommand: '', 'slabs', 'items', 'settings'), or action='command' (read-only command like 'version', 'get k', 'stats')."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Memcached connection ID, or a unique host/name fragment")),
			mcp.WithString("action", mcp.Required(),
				mcp.Description("Read-only action to perform"),
				mcp.Enum("list_keys", "get", "stats", "command")),
			mcp.WithString("key", mcp.Description("Cache key name (for action='get')")),
			mcp.WithString("pattern", mcp.Description("Optional substring filter (for action='list_keys')")),
			mcp.WithNumber("limit", mcp.Description("Max keys to return (for action='list_keys', default 200)")),
			mcp.WithString("subcommand", mcp.Description("Optional stats subcommand (for action='stats')")),
			mcp.WithString("command", mcp.Description("Read-only text command (for action='command')")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleMemcachedRead,
	)

	// memcached_execute — Memcached 写操作或任意文本协议命令
	s.addTool(
		mcp.NewTool("memcached_execute",
			mcp.WithDescription("Execute a write or administrative command on Memcached (e.g. 'set k 0 60 hello', 'delete k', 'incr counter 1', 'flush_all')."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Memcached connection ID, or a unique host/name fragment")),
			mcp.WithString("command", mcp.Required(),
				mcp.Description("Memcached text protocol command; set/add/replace accept single-line 'set <key> <flags> <ttl> <value>'")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleMemcachedExecute,
	)

	// couchdb_read — 只读 CouchDB 查询（库列表 / 文档列表 / Mango 查询 / 取单文档 / 只读请求）
	s.addTool(
		mcp.NewTool("couchdb_read",
			mcp.WithDescription("Read from CouchDB: list databases, list documents in a database, run a Mango (_find) query, "+
				"fetch a single document, or issue a read-only HTTP request. Document writes need couchdb_execute."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("CouchDB connection ID, or a unique host/name fragment")),
			mcp.WithString("action", mcp.Required(),
				mcp.Description("Read action to perform"),
				mcp.Enum("list_databases", "list_docs", "find", "get_doc", "request")),
			mcp.WithString("database",
				mcp.Description("Database name (required for list_docs / find / get_doc)")),
			mcp.WithString("doc_id", mcp.Description("Document ID (for action='get_doc')")),
			mcp.WithString("query",
				mcp.Description("Mango selector JSON for action='find', e.g. '{\"selector\":{\"type\":\"user\"},\"limit\":20}' "+
					"(a bare selector like '{\"type\":\"user\"}' is also accepted)")),
			mcp.WithString("prefix", mcp.Description("Only documents whose _id starts with this prefix (for action='list_docs')")),
			mcp.WithNumber("limit", mcp.Description("Max documents to return (default 20, max 500)")),
			mcp.WithNumber("skip", mcp.Description("Documents to skip (for action='list_docs')")),
			mcp.WithString("method", mcp.Description("HTTP method (for action='request'); only GET/HEAD and read-only POST are allowed")),
			mcp.WithString("path", mcp.Description("Endpoint path (for action='request'), e.g. '_all_dbs' or 'db/_design/ddoc/_info'")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleCouchDBRead,
	)

	// couchdb_execute — CouchDB 写操作（建/删库、写入/删除文档、任意 HTTP 请求）
	s.addTool(
		mcp.NewTool("couchdb_execute",
			mcp.WithDescription("Write to CouchDB: create or delete a database, insert/update a document, delete a document, "+
				"or issue an arbitrary HTTP request against the CouchDB API."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("CouchDB connection ID, or a unique host/name fragment")),
			mcp.WithString("action", mcp.Required(),
				mcp.Description("Write action to perform"),
				mcp.Enum("create_database", "delete_database", "put_doc", "delete_doc", "request")),
			mcp.WithString("database", mcp.Description("Database name")),
			mcp.WithString("doc_id",
				mcp.Description("Document ID (put_doc: optional — omit to let CouchDB assign one; delete_doc: required)")),
			mcp.WithString("rev", mcp.Description("Current document revision (delete_doc: required)")),
			mcp.WithString("body",
				mcp.Description("JSON body: the document for put_doc (include _rev to update an existing document); request body for action='request'")),
			mcp.WithString("method", mcp.Description("HTTP method (for action='request'): PUT, POST, DELETE, COPY")),
			mcp.WithString("path", mcp.Description("Endpoint path (for action='request')")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleCouchDBExecute,
	)

	// meilisearch_search — 只读 Meilisearch 检索（全文搜索 / 索引列表 / 索引设置）
	s.addTool(
		mcp.NewTool("meilisearch_search",
			mcp.WithDescription("Search a Meilisearch index (read-only), or list indices / inspect index settings. "+
				"For index/document/settings writes use meilisearch_request."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Meilisearch connection ID, or a unique host/name fragment")),
			mcp.WithString("index",
				mcp.Description("Target index UID (omit when action='list_indices')")),
			mcp.WithString("action",
				mcp.Description("Optional action: 'search' (default), 'list_indices', or 'get_settings'"),
				mcp.Enum("search", "list_indices", "get_settings")),
			mcp.WithString("query", mcp.Description("Full-text search query string (default '')")),
			mcp.WithString("filter", mcp.Description("Optional Meilisearch filter expression, e.g. 'genres = Action AND year > 2020'")),
			mcp.WithString("sort", mcp.Description("Optional comma-separated sort rules, e.g. 'year:desc,rating:desc'")),
			mcp.WithNumber("limit", mcp.Description("Max hits to return (default 20, max 200)")),
			mcp.WithNumber("offset", mcp.Description("Number of hits to skip (default 0)")),
			timeoutParam(),
			mcp.WithReadOnlyHintAnnotation(true),
		),
		s.handleMeiliSearch,
	)

	// meilisearch_request — Meilisearch 写操作或任意 REST API 请求
	s.addTool(
		mcp.NewTool("meilisearch_request",
			mcp.WithDescription("Send a REST API request to Meilisearch (index management, document indexing/deletion, settings updates, tasks)."),
			mcp.WithString("connection_id", mcp.Required(),
				mcp.Description("Meilisearch connection ID, or a unique host/name fragment")),
			mcp.WithString("method", mcp.Required(),
				mcp.Description("HTTP method"),
				mcp.Enum("GET", "POST", "PUT", "PATCH", "DELETE")),
			mcp.WithString("path", mcp.Required(),
				mcp.Description("Endpoint path, e.g. 'indexes', 'indexes/movies/documents', 'indexes/movies/settings'")),
			mcp.WithString("body", mcp.Description("Optional JSON request body")),
			timeoutParam(),
			mcp.WithDestructiveHintAnnotation(true),
		),
		s.handleMeiliRequest,
	)
}

func (s *Server) handleRedisRead(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return s.execRedisTool(ctx, req, true)
}

func (s *Server) handleRedisExecute(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return s.execRedisTool(ctx, req, false)
}

func (s *Server) execRedisTool(ctx context.Context, req mcp.CallToolRequest, readOnly bool) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	command := strings.TrimSpace(argStr(args, "command"))
	if connID == "" || command == "" {
		return mcp.NewToolResultError("connection_id and command are required"), nil
	}

	dbType := s.dbTypeOf(connID)
	if !db.IsRedisFamily(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Redis", connID, dbType)), nil
	}

	parsed, err := api.ParseRedisCommandArgs(command)
	if err != nil {
		return mcp.NewToolResultError("invalid Redis command syntax: " + err.Error()), nil
	}
	if readOnly && !api.IsReadOnlyRedisCommand(parsed) {
		return mcp.NewToolResultError(fmt.Sprintf(
			"redis_read rejected non-read-only command %q; use redis_execute for write or admin operations",
			parsed[0],
		)), nil
	}

	dbIndex := argInt(args, "db", -1)
	callCtx, cancel := callContext(ctx, args)
	defer cancel()

	res, err := s.app.RedisExecuteCommandCtx(callCtx, connID, dbIndex, command)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("Redis command failed", err), nil
	}
	if res.Error != "" {
		return mcp.NewToolResultError("Redis error: " + res.Error), nil
	}
	return jsonResult(res, nil, "Redis command failed")
}

func (s *Server) handleMongoFind(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	database := argStr(args, "database")
	collection := argStr(args, "collection")
	if connID == "" || database == "" || collection == "" {
		return mcp.NewToolResultError("connection_id, database, and collection are required"), nil
	}
	dbType := s.dbTypeOf(connID)
	if !db.IsMongoDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not MongoDB", connID, dbType)), nil
	}

	callCtx, cancel := callContext(ctx, args)
	defer cancel()

	if pipeline := strings.TrimSpace(argStr(args, "pipeline")); pipeline != "" {
		stages, err := api.ParseMongoPipeline(pipeline)
		if err != nil {
			return mcp.NewToolResultError("invalid pipeline: " + err.Error()), nil
		}
		if !api.IsReadOnlyMongoPipeline(stages) {
			return mcp.NewToolResultError("mongodb_find rejects pipelines containing $out or $merge; use mongodb_execute instead"), nil
		}
		res, err := s.app.MongoAggregateCtx(callCtx, connID, database, collection, pipeline)
		return jsonResult(res, err, "MongoDB aggregate failed")
	}

	limit := argInt(args, "limit", 50)
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	skip := argInt(args, "skip", 0)
	if skip < 0 {
		skip = 0
	}

	res, err := s.app.MongoFindDocumentsCtx(callCtx, api.MongoFindRequest{
		ConnectionID: connID,
		Database:     database,
		Collection:   collection,
		Filter:       argStr(args, "filter"),
		Sort:         argStr(args, "sort"),
		Projection:   argStr(args, "projection"),
		Skip:         int64(skip),
		Limit:        int64(limit),
	})
	return jsonResult(res, err, "MongoDB find failed")
}

func (s *Server) handleMongoExecute(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	database := argStr(args, "database")
	command := strings.TrimSpace(argStr(args, "command"))
	if connID == "" || database == "" || command == "" {
		return mcp.NewToolResultError("connection_id, database, and command are required"), nil
	}
	dbType := s.dbTypeOf(connID)
	if !db.IsMongoDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not MongoDB", connID, dbType)), nil
	}

	callCtx, cancel := callContext(ctx, args)
	defer cancel()

	res, err := s.app.MongoRunCommandCtx(callCtx, connID, database, command)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("MongoDB command failed", err), nil
	}
	if res.Error != "" {
		return mcp.NewToolResultError("MongoDB error: " + res.Error), nil
	}
	return jsonResult(res, nil, "MongoDB command failed")
}

func (s *Server) handleESSearch(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	index := argStr(args, "index")
	if connID == "" || index == "" {
		return mcp.NewToolResultError("connection_id and index are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsElasticsearch(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Elasticsearch", connID, dbType)), nil
	}
	size := argInt(args, "size", 20)
	if size <= 0 {
		size = 20
	}
	if size > 200 {
		size = 200
	}
	from := argInt(args, "from", 0)
	if from < 0 {
		from = 0
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	res, err := s.app.ESSearchCtx(callCtx, api.ESSearchRequest{
		ConnectionID: connID,
		Index:        index,
		QueryJSON:    argStr(args, "query_json"),
		From:         from,
		Size:         size,
	})
	return jsonResult(res, err, "Elasticsearch search failed")
}

func (s *Server) handleESRequest(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	method := argStr(args, "method")
	path := argStr(args, "path")
	if connID == "" || method == "" || path == "" {
		return mcp.NewToolResultError("connection_id, method, and path are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsElasticsearch(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Elasticsearch", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	res, err := s.app.ESRequestCtx(callCtx, connID, method, path, argStr(args, "body"))
	if err != nil {
		return mcp.NewToolResultErrorFromErr("Elasticsearch request failed", err), nil
	}
	if res.Error != "" {
		return mcp.NewToolResultError("Elasticsearch error: " + res.Error), nil
	}
	return jsonResult(res, nil, "Elasticsearch request failed")
}

func (s *Server) handleInfluxQuery(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	flux := strings.TrimSpace(argStr(args, "query"))
	if connID == "" || flux == "" {
		return mcp.NewToolResultError("connection_id and query are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsInfluxDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not InfluxDB", connID, dbType)), nil
	}
	if !api.IsReadOnlyFluxQuery(flux) {
		return mcp.NewToolResultError("influx_query rejects write sinks (|> to(), |> sql.to(), |> http.post()); use influx_write instead"), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	res, err := s.app.InfluxQueryCtx(callCtx, connID, flux)
	return jsonResult(res, err, "InfluxDB Flux query failed")
}

func (s *Server) handleInfluxWrite(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	bucket := argStr(args, "bucket")
	lp := strings.TrimSpace(argStr(args, "line_protocol"))
	if connID == "" || bucket == "" || lp == "" {
		return mcp.NewToolResultError("connection_id, bucket, and line_protocol are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsInfluxDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not InfluxDB", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	if err := s.app.InfluxWriteCtx(callCtx, connID, bucket, lp, argStr(args, "precision")); err != nil {
		return mcp.NewToolResultErrorFromErr("InfluxDB write failed", err), nil
	}
	return jsonResult(map[string]any{"status": "ok", "bucket": bucket}, nil, "InfluxDB write failed")
}

func (s *Server) handleMemcachedRead(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	action := strings.ToLower(strings.TrimSpace(argStr(args, "action")))
	if connID == "" || action == "" {
		return mcp.NewToolResultError("connection_id and action are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsMemcached(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Memcached", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()

	switch action {
	case "list_keys":
		limit := argInt(args, "limit", 200)
		res, err := s.app.MemcachedListKeysCtx(callCtx, connID, argStr(args, "pattern"), limit)
		return jsonResult(res, err, "Memcached list_keys failed")
	case "get":
		key := argStr(args, "key")
		if key == "" {
			return mcp.NewToolResultError("key is required for action='get'"), nil
		}
		res, err := s.app.MemcachedGetKeyCtx(callCtx, connID, key)
		return jsonResult(res, err, "Memcached get failed")
	case "stats":
		res, err := s.app.MemcachedStatsCtx(callCtx, connID, argStr(args, "subcommand"))
		return jsonResult(res, err, "Memcached stats failed")
	case "command":
		cmd := strings.TrimSpace(argStr(args, "command"))
		if cmd == "" {
			return mcp.NewToolResultError("command is required for action='command'"), nil
		}
		if !api.IsReadOnlyMemcachedCommand(cmd) {
			return mcp.NewToolResultError("memcached_read only allows read-only commands (get/gets/version/stats/lru_crawler metadump); use memcached_execute for writes"), nil
		}
		res, err := s.app.MemcachedExecuteCommandCtx(callCtx, connID, cmd)
		if err != nil {
			return mcp.NewToolResultErrorFromErr("Memcached command failed", err), nil
		}
		if res.Error != "" {
			return mcp.NewToolResultError("Memcached error: " + res.Error), nil
		}
		return jsonResult(res, nil, "Memcached command failed")
	default:
		return mcp.NewToolResultError(fmt.Sprintf("unsupported action %q; expected list_keys, get, stats, or command", action)), nil
	}
}

func (s *Server) handleMemcachedExecute(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	cmd := strings.TrimSpace(argStr(args, "command"))
	if connID == "" || cmd == "" {
		return mcp.NewToolResultError("connection_id and command are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsMemcached(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Memcached", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	res, err := s.app.MemcachedExecuteCommandCtx(callCtx, connID, cmd)
	if err != nil {
		return mcp.NewToolResultErrorFromErr("Memcached command failed", err), nil
	}
	if res.Error != "" {
		return mcp.NewToolResultError("Memcached error: " + res.Error), nil
	}
	return jsonResult(res, nil, "Memcached command failed")
}

func (s *Server) handleCouchDBRead(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	action := strings.ToLower(strings.TrimSpace(argStr(args, "action")))
	if connID == "" || action == "" {
		return mcp.NewToolResultError("connection_id and action are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsCouchDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not CouchDB", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	database := argStr(args, "database")

	switch action {
	case "list_databases":
		res, err := s.app.CouchDBListDatabases(connID)
		return jsonResult(res, err, "CouchDB list_databases failed")
	case "list_docs":
		if database == "" {
			return mcp.NewToolResultError("database is required for action='list_docs'"), nil
		}
		res, err := s.app.CouchDBListDocsCtx(callCtx, api.CouchDBListDocsRequest{
			ConnectionID: connID,
			Database:     database,
			Prefix:       argStr(args, "prefix"),
			Skip:         argInt(args, "skip", 0),
			Limit:        argInt(args, "limit", 20),
		})
		return jsonResult(res, err, "CouchDB list_docs failed")
	case "find":
		if database == "" {
			return mcp.NewToolResultError("database is required for action='find'"), nil
		}
		query := strings.TrimSpace(argStr(args, "query"))
		if query == "" {
			query = `{"selector":{},"limit":20}`
		}
		res, err := s.app.CouchDBFindCtx(callCtx, connID, database, query)
		return jsonResult(res, err, "CouchDB find failed")
	case "get_doc":
		docID := argStr(args, "doc_id")
		if database == "" || docID == "" {
			return mcp.NewToolResultError("database and doc_id are required for action='get_doc'"), nil
		}
		res, err := s.app.CouchDBRequestCtx(callCtx, connID, "GET", database+"/"+docID, "")
		if err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB get_doc failed", err), nil
		}
		if res.Error != "" {
			return mcp.NewToolResultError("CouchDB error: " + res.Error), nil
		}
		return jsonResult(res, nil, "CouchDB get_doc failed")
	case "request":
		method := strings.ToUpper(strings.TrimSpace(argStr(args, "method")))
		path := strings.TrimSpace(argStr(args, "path"))
		if path == "" {
			return mcp.NewToolResultError("path is required for action='request'"), nil
		}
		if method == "" {
			method = "GET"
		}
		// GET/HEAD 以及 _find / _all_docs / _view 这类只读 POST 才放行
		if !api.IsReadOnlyCouchDBRequest(method, path) {
			return mcp.NewToolResultError("couchdb_read only allows GET/HEAD requests and read-only POST endpoints (_find, _explain, _all_docs, _view); use couchdb_execute for writes"), nil
		}
		res, err := s.app.CouchDBRequestCtx(callCtx, connID, method, path, argStr(args, "body"))
		if err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB request failed", err), nil
		}
		if res.Error != "" {
			return mcp.NewToolResultError("CouchDB error: " + res.Error), nil
		}
		return jsonResult(res, nil, "CouchDB request failed")
	default:
		return mcp.NewToolResultError(fmt.Sprintf("unsupported action %q", action)), nil
	}
}

func (s *Server) handleCouchDBExecute(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	action := strings.ToLower(strings.TrimSpace(argStr(args, "action")))
	if connID == "" || action == "" {
		return mcp.NewToolResultError("connection_id and action are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsCouchDB(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not CouchDB", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	database := argStr(args, "database")

	switch action {
	case "create_database":
		if database == "" {
			return mcp.NewToolResultError("database is required"), nil
		}
		if err := s.app.CouchDBCreateDatabase(connID, database); err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB create_database failed", err), nil
		}
		return jsonResult(map[string]any{"status": "ok", "database": database}, nil, "CouchDB create_database failed")
	case "delete_database":
		if database == "" {
			return mcp.NewToolResultError("database is required"), nil
		}
		if err := s.app.CouchDBDeleteDatabase(connID, database); err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB delete_database failed", err), nil
		}
		return jsonResult(map[string]any{"status": "ok", "database": database}, nil, "CouchDB delete_database failed")
	case "put_doc":
		body := strings.TrimSpace(argStr(args, "body"))
		if database == "" || body == "" {
			return mcp.NewToolResultError("database and body are required for action='put_doc'"), nil
		}
		res, err := s.app.CouchDBPutDoc(connID, database, argStr(args, "doc_id"), body)
		if err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB put_doc failed", err), nil
		}
		return jsonResult(res, nil, "CouchDB put_doc failed")
	case "delete_doc":
		docID, rev := argStr(args, "doc_id"), argStr(args, "rev")
		if database == "" || docID == "" || rev == "" {
			return mcp.NewToolResultError("database, doc_id and rev are required for action='delete_doc'"), nil
		}
		if err := s.app.CouchDBDeleteDoc(connID, database, docID, rev); err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB delete_doc failed", err), nil
		}
		return jsonResult(map[string]any{"status": "ok", "id": docID}, nil, "CouchDB delete_doc failed")
	case "request":
		method := strings.ToUpper(strings.TrimSpace(argStr(args, "method")))
		path := strings.TrimSpace(argStr(args, "path"))
		if path == "" {
			return mcp.NewToolResultError("path is required for action='request'"), nil
		}
		if method == "" {
			method = "GET"
		}
		res, err := s.app.CouchDBRequestCtx(callCtx, connID, method, path, argStr(args, "body"))
		if err != nil {
			return mcp.NewToolResultErrorFromErr("CouchDB request failed", err), nil
		}
		if res.Error != "" {
			return mcp.NewToolResultError("CouchDB error: " + res.Error), nil
		}
		return jsonResult(res, nil, "CouchDB request failed")
	default:
		return mcp.NewToolResultError(fmt.Sprintf("unsupported action %q", action)), nil
	}
}

func (s *Server) handleMeiliSearch(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	if connID == "" {
		return mcp.NewToolResultError("connection_id is required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsMeilisearch(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Meilisearch", connID, dbType)), nil
	}
	action := strings.ToLower(strings.TrimSpace(argStr(args, "action")))
	if action == "" {
		action = "search"
	}
	index := strings.TrimSpace(argStr(args, "index"))
	callCtx, cancel := callContext(ctx, args)
	defer cancel()

	switch action {
	case "list_indices":
		res, err := s.app.MeiliListIndices(connID)
		return jsonResult(res, err, "Meilisearch list_indices failed")
	case "get_settings":
		if index == "" {
			return mcp.NewToolResultError("index is required for action='get_settings'"), nil
		}
		res, err := s.app.MeiliGetSettings(connID, index)
		return jsonResult(map[string]string{"index": index, "settings_json": res}, err, "Meilisearch get_settings failed")
	case "search":
		if index == "" {
			return mcp.NewToolResultError("index is required for action='search'"), nil
		}
		var sortRules []string
		if rawSort := strings.TrimSpace(argStr(args, "sort")); rawSort != "" {
			for _, part := range strings.Split(rawSort, ",") {
				if p := strings.TrimSpace(part); p != "" {
					sortRules = append(sortRules, p)
				}
			}
		}
		res, err := s.app.MeiliSearchCtx(callCtx, api.MeiliSearchRequest{
			ConnectionID: connID,
			Index:        index,
			Query:        argStr(args, "query"),
			Filter:       argStr(args, "filter"),
			Sort:         sortRules,
			Limit:        argInt(args, "limit", 20),
			Offset:       argInt(args, "offset", 0),
		})
		return jsonResult(res, err, "Meilisearch search failed")
	default:
		return mcp.NewToolResultError(fmt.Sprintf("unsupported action %q", action)), nil
	}
}

func (s *Server) handleMeiliRequest(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	connID := argStr(args, "connection_id")
	method := strings.ToUpper(strings.TrimSpace(argStr(args, "method")))
	path := strings.TrimSpace(argStr(args, "path"))
	if connID == "" || method == "" || path == "" {
		return mcp.NewToolResultError("connection_id, method, and path are required"), nil
	}
	if dbType := s.dbTypeOf(connID); !db.IsMeilisearch(dbType) {
		return mcp.NewToolResultError(fmt.Sprintf("connection %s has db_type=%q, not Meilisearch", connID, dbType)), nil
	}
	callCtx, cancel := callContext(ctx, args)
	defer cancel()
	res, err := s.app.MeiliRequestCtx(callCtx, connID, method, path, argStr(args, "body"))
	if err != nil {
		return mcp.NewToolResultErrorFromErr("Meilisearch request failed", err), nil
	}
	if res.Error != "" {
		return mcp.NewToolResultError("Meilisearch error: " + res.Error), nil
	}
	return jsonResult(res, nil, "Meilisearch request failed")
}
