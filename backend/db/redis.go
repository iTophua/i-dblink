package db

import (
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// ParseRedisDBIndex 解析 Redis 逻辑库编号：支持 ""、"0"、"db0"、"DB3" 等写法。
func ParseRedisDBIndex(database string) int {
	s := strings.TrimSpace(strings.ToLower(database))
	if s == "" {
		return 0
	}
	s = strings.TrimPrefix(s, "db")
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func openRedis(args ConnectArgs, dbIndex int) (*redis.Client, error) {
	port := args.Port
	if port <= 0 {
		port = 6379
	}
	host := strings.TrimSpace(args.Host)
	if host == "" {
		host = "127.0.0.1"
	}

	opts := &redis.Options{
		Addr:         net.JoinHostPort(host, strconv.Itoa(port)),
		Username:     strings.TrimSpace(args.Username),
		Password:     args.Password,
		DB:           dbIndex,
		DialTimeout:  10 * time.Second,
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 30 * time.Second,
		PoolSize:     8,
		MinIdleConns: 1,
	}

	tlsCfg, err := buildTLSConfig(args.SSL)
	if err != nil {
		return nil, err
	}
	if tlsCfg != nil {
		opts.TLSConfig = tlsCfg
	}

	return redis.NewClient(opts), nil
}

// GetRedis 返回指定连接在指定逻辑库编号上的 *redis.Client（按 dbIndex 惰性建池并缓存，
// 避免在共享连接池上执行 SELECT 造成并发串库）。dbIndex < 0 表示使用连接默认库。
func (m *Manager) GetRedis(connectionID string, dbIndex int) (*redis.Client, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	if !ok {
		m.mu.RUnlock()
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if !IsRedisFamily(info.dbType) || info.redis == nil {
		dbType := info.dbType
		m.mu.RUnlock()
		return nil, fmt.Errorf("connection %s (%s) is not a Redis connection", connectionID, dbType)
	}
	defaultDB := ParseRedisDBIndex(info.args.Database)
	if dbIndex < 0 || dbIndex == defaultDB {
		client := info.redis
		m.mu.RUnlock()
		return client, nil
	}
	if existing, exists := info.redisDBs[dbIndex]; exists {
		m.mu.RUnlock()
		return existing, nil
	}
	args := info.args
	m.mu.RUnlock()

	client, err := openRedis(args, dbIndex)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	cur, ok := m.pools[connectionID]
	if !ok || cur != info {
		_ = client.Close()
		return nil, fmt.Errorf("connection %s closed", connectionID)
	}
	if cur.redisDBs == nil {
		cur.redisDBs = make(map[int]*redis.Client)
	}
	if existing, exists := cur.redisDBs[dbIndex]; exists {
		_ = client.Close()
		return existing, nil
	}
	cur.redisDBs[dbIndex] = client
	return client, nil
}
