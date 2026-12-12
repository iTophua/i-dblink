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
