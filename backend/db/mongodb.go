package db

import (
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

func openMongoDB(args ConnectArgs, authSourceOverride string) (*mongo.Client, error) {
	host := strings.TrimSpace(args.Host)
	opts := options.Client().
		SetAppName("iDBLink").
		SetConnectTimeout(10 * time.Second).
		SetServerSelectionTimeout(15 * time.Second)

	if strings.HasPrefix(host, "mongodb://") || strings.HasPrefix(host, "mongodb+srv://") {
		opts.ApplyURI(host)
	} else {
		if host == "" {
			host = "127.0.0.1"
		}
		port := args.Port
		if port <= 0 {
			port = 27017
		}
		opts.SetHosts([]string{net.JoinHostPort(host, strconv.Itoa(port))})
		// 单节点/Docker/SSH 隧道场景启用直连，避免副本集广播容器内网 hostname 导致连不上
		opts.SetDirect(true)
	}

	if strings.TrimSpace(args.Username) != "" {
		authSource := authSourceOverride
		if authSource == "" {
			authSource = "admin"
		}
		opts.SetAuth(options.Credential{
			Username:   strings.TrimSpace(args.Username),
			Password:   args.Password,
			AuthSource: authSource,
		})
	}

	tlsCfg, err := buildTLSConfig(args.SSL)
	if err != nil {
		return nil, err
	}
	if tlsCfg != nil {
		opts.SetTLSConfig(tlsCfg)
	}

	return mongo.Connect(opts)
}

// GetMongo 返回指定 MongoDB 连接的活跃 *mongo.Client。
func (m *Manager) GetMongo(connectionID string) (*mongo.Client, error) {
	m.mu.RLock()
	info, ok := m.pools[connectionID]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connection %s not found", connectionID)
	}
	if !IsMongoDB(info.dbType) || info.mongo == nil {
		return nil, fmt.Errorf("connection %s (%s) is not a MongoDB connection", connectionID, info.dbType)
	}
	return info.mongo, nil
}
