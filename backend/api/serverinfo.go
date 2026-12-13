package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"idblink/backend/db"
)

// ServerInfoRequest 服务器信息请求
type ServerInfoRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database,omitempty"`
}

// ServerInfoResponse 服务器信息响应
type ServerInfoResponse struct {
	Version        string  `json:"version,omitempty"`
	ServerType     string  `json:"server_type,omitempty"`
	CharacterSet   string  `json:"character_set,omitempty"`
	Collation      string  `json:"collation,omitempty"`
	Uptime         *string `json:"uptime,omitempty"`
	MaxConnections *int    `json:"max_connections,omitempty"`
	Error          string  `json:"error,omitempty"`
}

// GetServerInfo 获取数据库服务器信息
func (h *Handler) GetServerInfo(w http.ResponseWriter, r *http.Request) {
	var req ServerInfoRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil {
		if db.IsRedisFamily(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.redisGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsMongoDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.mongoGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsElasticsearch(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.esGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsInfluxDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.influxGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsMemcached(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.memcachedGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsCouchDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.couchdbGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
		if db.IsMeilisearch(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			info, err := h.meiliGetServerInfo(ctx, req.ConnectionID)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
			return
		}
	}

	pool, err := h.mgr.GetPool(req.ConnectionID)
	if err != nil {
		writeJSONError(w, fmt.Sprintf("connection not found: %v", err))
		return
	}

	info, err := getServerInfo(pool, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(info)
}

// getServerInfo 根据数据库类型获取服务器信息
func getServerInfo(pool *db.DBPool, database string) (ServerInfoResponse, error) {
	var resp ServerInfoResponse
	resp.ServerType = pool.DbType

	if pool.DbType == "sqlite" {
		resp.Version = "SQLite"
		resp.CharacterSet = "utf-8"
		return resp, nil
	}

	sqlDB := pool.DB()

	if pool.DbType == "kingbase" {
		var version string
		if err := sqlDB.QueryRow("SELECT banner FROM v$version WHERE rownum = 1").Scan(&version); err != nil {
			if err2 := sqlDB.QueryRow("SELECT version()").Scan(&version); err2 != nil {
				return resp, fmt.Errorf("get server info failed: %v", err)
			}
		}
		resp.Version = version
		resp.CharacterSet = "utf-8"
		return resp, nil
	}

	switch db.SQLFamily(pool.DbType) {
	case "mysql":
		var version, charset, collation string
		var maxConns int
		err := sqlDB.QueryRow("SELECT VERSION(), @@character_set_server, @@collation_server, @@global.max_connections").
			Scan(&version, &charset, &collation, &maxConns)
		if err != nil {
			// 部分 MySQL 兼容库（如 Doris / StarRocks / OceanBase 等）缺少个别系统变量，退回基础版本查询
			if err2 := sqlDB.QueryRow("SELECT VERSION()").Scan(&version); err2 != nil {
				return resp, fmt.Errorf("get server info failed: %v", err)
			}
			resp.Version = version
			resp.CharacterSet = "utf8mb4"
			return resp, nil
		}
		resp.Version = version
		resp.CharacterSet = charset
		resp.Collation = collation
		resp.MaxConnections = &maxConns

	case "postgresql":
		var version, charset string
		var maxConns int
		err := sqlDB.QueryRow("SELECT version(), current_setting('client_encoding'), (SELECT setting::int FROM pg_settings WHERE name = 'max_connections')").
			Scan(&version, &charset, &maxConns)
		if err != nil {
			// CockroachDB 等 PG 协议库无 pg_settings.max_connections，退回基础版本查询
			if err2 := sqlDB.QueryRow("SELECT version()").Scan(&version); err2 != nil {
				return resp, fmt.Errorf("get server info failed: %v", err)
			}
			resp.Version = version
			resp.CharacterSet = "UTF8"
			return resp, nil
		}
		resp.Version = version
		resp.CharacterSet = charset
		resp.MaxConnections = &maxConns

	case "dameng":
		var version string
		err := sqlDB.QueryRow("SELECT banner FROM v$version WHERE rownum = 1").
			Scan(&version)
		if err != nil {
			return resp, fmt.Errorf("get server info failed: %v", err)
		}
		resp.Version = version
		resp.CharacterSet = "utf-8"

	case "sqlserver":
		var version string
		err := sqlDB.QueryRow("SELECT @@VERSION").Scan(&version)
		if err != nil {
			return resp, fmt.Errorf("get server info failed: %v", err)
		}
		resp.Version = version
		resp.CharacterSet = "utf-8"

	case "oracle":
		var version string
		err := sqlDB.QueryRow("SELECT banner FROM v$version WHERE rownum = 1").Scan(&version)
		if err != nil {
			return resp, fmt.Errorf("get server info failed: %v", err)
		}
		resp.Version = version
		resp.CharacterSet = "utf-8"

	default:
		resp.Version = "Unknown"
	}

	return resp, nil
}
