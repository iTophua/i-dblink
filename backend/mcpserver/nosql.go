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
