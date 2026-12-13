package db

// IsMySQLFamily 判定是否使用 MySQL 协议与方言家族。
func IsMySQLFamily(dbType string) bool {
	switch dbType {
	case "mysql", "mariadb", "tidb", "oceanbase", "doris", "starrocks":
		return true
	}
	return false
}

// IsPostgresFamily 判定是否使用 PostgreSQL 协议与方言家族。
func IsPostgresFamily(dbType string) bool {
	switch dbType {
	case "postgresql", "kingbase", "highgo", "vastbase", "cockroachdb", "opengauss", "gaussdb", "redshift", "greenplum", "timescaledb":
		return true
	}
	return false
}

// IsRedisFamily 判定是否为 Redis 协议家族（Redis / Valkey）。
func IsRedisFamily(dbType string) bool {
	return dbType == "redis" || dbType == "valkey"
}

// IsMongoDB 判定是否为 MongoDB 连接。
func IsMongoDB(dbType string) bool {
	return dbType == "mongodb"
}

// IsElasticsearch 判定是否为 Elasticsearch / OpenSearch 兼容连接。
func IsElasticsearch(dbType string) bool {
	return dbType == "elasticsearch"
}

// IsInfluxDB 判定是否为 InfluxDB 时序 NoSQL 连接。
func IsInfluxDB(dbType string) bool {
	return dbType == "influxdb"
}

// IsMemcached 判定是否为 Memcached 缓存连接。
func IsMemcached(dbType string) bool {
	return dbType == "memcached"
}

// IsCouchDB 判定是否为 CouchDB 文档数据库连接。
func IsCouchDB(dbType string) bool {
	return dbType == "couchdb"
}

// IsMeilisearch 判定是否为 Meilisearch 搜索引擎连接。
func IsMeilisearch(dbType string) bool {
	return dbType == "meilisearch"
}

// IsNoSQL 判定是否为非关系型（非 database/sql）数据库。
func IsNoSQL(dbType string) bool {
	return IsRedisFamily(dbType) || IsMongoDB(dbType) || IsElasticsearch(dbType) || IsInfluxDB(dbType) ||
		IsMemcached(dbType) || IsCouchDB(dbType) || IsMeilisearch(dbType)
}

// SQLFamily 将各类数据库归并到其协议与 SQL 方言家族，供 switch 统一分派：
//   - "mysql": MySQL 协议家族（MySQL / MariaDB 等）
//   - "postgresql": PostgreSQL 协议家族（PostgreSQL / Kingbase / HighGo / VastBase 等）
//   - 其余类型原样返回
func SQLFamily(dbType string) string {
	if IsMySQLFamily(dbType) {
		return "mysql"
	}
	if IsPostgresFamily(dbType) {
		return "postgresql"
	}
	return dbType
}

// DefaultPort 返回数据库类型的标准默认端口（无端口如 sqlite 返回 0）。
func DefaultPort(dbType string) int {
	switch dbType {
	case "mysql", "mariadb":
		return 3306
	case "tidb":
		return 4000
	case "oceanbase":
		return 2881
	case "doris", "starrocks":
		return 9030
	case "postgresql", "highgo", "vastbase", "opengauss", "greenplum", "timescaledb":
		return 5432
	case "cockroachdb":
		return 26257
	case "gaussdb":
		return 8000
	case "redshift":
		return 5439
	case "kingbase":
		return 54321
	case "oracle":
		return 1521
	case "sqlserver":
		return 1433
	case "dameng":
		return 5236
	case "clickhouse":
		return 8123
	case "tdengine":
		return 6041
	case "redis", "valkey":
		return 6379
	case "mongodb":
		return 27017
	case "elasticsearch":
		return 9200
	case "influxdb":
		return 8086
	case "memcached":
		return 11211
	case "couchdb":
		return 5984
	case "meilisearch":
		return 7700
	default:
		return 0
	}
}
