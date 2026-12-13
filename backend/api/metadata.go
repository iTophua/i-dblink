package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"idblink/backend/db"
	"idblink/backend/models"
)

// MetadataRequest 元数据通用请求
type MetadataRequest struct {
	ConnectionID string  `json:"connection_id"`
	Database     *string `json:"database,omitempty"`
	TableName    *string `json:"table_name,omitempty"`
	Search       *string `json:"search,omitempty"`
	Schema       *string `json:"schema,omitempty"`
}

// GetDatabases 获取数据库列表
func (h *Handler) GetDatabases(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil {
		if db.IsRedisFamily(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			databases, err := h.redisListDatabaseNames(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(databases)
			return
		}
		if db.IsMongoDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			databases, err := h.mongoGetDatabases(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(databases)
			return
		}
		if db.IsElasticsearch(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			defer cancel()
			indices, err := h.esListIndexNames(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(indices)
			return
		}
		if db.IsInfluxDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			defer cancel()
			buckets, err := h.influxListBucketNames(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(buckets)
			return
		}
		if db.IsMemcached(dbType) {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode([]string{"default"})
			return
		}
		if db.IsCouchDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			defer cancel()
			names, err := h.couchdbListDatabaseNames(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(names)
			return
		}
		if db.IsMeilisearch(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			defer cancel()
			names, err := h.meiliListIndexNames(ctx, req.ConnectionID)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(names)
			return
		}
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var databases []string
	switch db.SQLFamily(dbType) {
	case "mysql":
		databases, err = mysqlGetDatabases(ctx, exec)
	case "postgresql":
		databases, err = postgresGetDatabases(ctx, exec)
	case "sqlite":
		databases = []string{"main"}
	case "dameng":
		databases, err = damengGetDatabases(ctx, exec)
	case "sqlserver":
		databases, err = sqlserverGetDatabases(ctx, exec)
	case "clickhouse":
		databases, err = clickhouseGetDatabases(ctx, exec)
	case "tdengine":
		databases, err = tdengineGetDatabases(ctx, exec)
	case "oracle":
		databases, err = oracleGetDatabases(ctx, exec)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(databases)
}

// GetTables 获取表列表
func (h *Handler) GetTables(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil {
		if db.IsRedisFamily(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			tables, err := h.redisGetTables(ctx, req.ConnectionID, req.Database, nil)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(tables)
			return
		}
		if db.IsMongoDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			res, err := h.mongoGetCollections(ctx, req.ConnectionID, req.Database, nil)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			tables := append(res.Tables, res.Views...)
			json.NewEncoder(w).Encode(tables)
			return
		}
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var tables []models.TableInfo
	switch db.SQLFamily(dbType) {
	case "mysql":
		tables, err = mysqlGetTables(ctx, exec, req.Database)
	case "postgresql":
		tables, err = postgresGetTables(ctx, exec, req.Database)
	case "sqlite":
		tables, err = sqliteGetTables(ctx, exec, req.Database)
	case "dameng":
		tables, err = damengGetTables(ctx, exec, req.Database)
	case "sqlserver":
		tables, err = sqlserverGetTables(ctx, exec, req.Database)
	case "clickhouse", "tdengine":
		var r models.TablesResult
		if dbType == "clickhouse" {
			r, err = clickhouseGetTablesCategorized(ctx, exec, req.Database, nil)
		} else {
			r, err = tdengineGetTablesCategorized(ctx, exec, req.Database, nil)
		}
		tables = append(r.Tables, r.Views...)
	case "oracle":
		tables, err = oracleGetTables(ctx, exec, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(tables)
}

// GetTablesCategorized 获取分类的表和视图
func (h *Handler) GetTablesCategorized(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil {
		if db.IsRedisFamily(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			tables, err := h.redisGetTables(ctx, req.ConnectionID, req.Database, req.Search)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(models.TablesResult{Tables: tables, Views: []models.TableInfo{}})
			return
		}
		if db.IsMongoDB(dbType) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			res, err := h.mongoGetCollections(ctx, req.ConnectionID, req.Database, req.Search)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
			json.NewEncoder(w).Encode(res)
			return
		}
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	result := models.TablesResult{
		Tables: []models.TableInfo{},
		Views:  []models.TableInfo{},
	}
	switch db.SQLFamily(dbType) {
	case "mysql":
		result, err = mysqlGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "postgresql":
		result, err = postgresGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "sqlite":
		result, err = sqliteGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "dameng":
		result, err = damengGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "sqlserver":
		result, err = sqlserverGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "clickhouse":
		result, err = clickhouseGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "tdengine":
		result, err = tdengineGetTablesCategorized(ctx, exec, req.Database, req.Search)
	case "oracle":
		result, err = oracleGetTablesCategorized(ctx, exec, req.Database, req.Search)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(result)
}

// GetColumns 获取列信息
func (h *Handler) GetColumns(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if req.TableName == nil {
		writeJSONError(w, "table_name is required")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		dbName := ""
		if req.Database != nil {
			dbName = *req.Database
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		cols, err := h.mongoInferColumns(ctx, req.ConnectionID, dbName, *req.TableName)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		json.NewEncoder(w).Encode(cols)
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 限定部分：MySQL 是库名，PG 系 / SQL Server 是 schema（取自「schema.表」或请求的 schema）
	table, qualifier := tableQualifier(dbType, *req.TableName, req.Schema)
	getColumns := func(name string, qualifier string) ([]models.ColumnInfo, error) {
		switch db.SQLFamily(dbType) {
		case "mysql":
			return mysqlGetColumns(ctx, exec, name, mysqlDatabaseArg(req.Database, qualifier))
		case "postgresql":
			return postgresGetColumns(ctx, exec, name, req.Database, strPtr(qualifier))
		case "sqlite":
			return sqliteGetColumns(ctx, exec, name, req.Database)
		case "dameng":
			return damengGetColumns(ctx, exec, name, req.Database)
		case "sqlserver":
			return sqlserverGetColumns(ctx, exec, name, req.Database, strPtr(qualifier))
		case "clickhouse":
			return clickhouseGetColumns(ctx, exec, name, req.Database)
		case "tdengine":
			return tdengineGetColumns(ctx, exec, name, req.Database)
		case "oracle":
			return oracleGetColumns(ctx, exec, name, req.Database)
		default:
			return nil, fmt.Errorf("unsupported db type: %s", dbType)
		}
	}

	// 只拿表名去查会张冠李戴：MySQL 在当前库里找同名表，PG 把各个 schema 里的同名表
	// 混在一起，主键错了之后 UPDATE / DELETE 就写到别的表上去了
	columns, err := getColumns(table, qualifier)

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if columns == nil {
		columns = []models.ColumnInfo{}
	}
	json.NewEncoder(w).Encode(columns)
}

// GetAllColumns 批量获取数据库中所有表的列信息（一次请求，减少 IPC 开销）
func (h *Handler) GetAllColumns(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	var result models.AllColumnsResult
	switch db.SQLFamily(dbType) {
	case "mysql":
		result, err = mysqlGetAllColumns(ctx, exec, req.Database)
	case "postgresql":
		result, err = postgresGetAllColumns(ctx, exec, req.Database)
	case "sqlite":
		result, err = sqliteGetAllColumns(ctx, exec, req.Database)
	case "dameng":
		result, err = damengGetAllColumns(ctx, exec, req.Database)
	case "sqlserver":
		result, err = sqlserverGetAllColumns(ctx, exec, req.Database)
	case "clickhouse":
		result, err = clickhouseGetAllColumns(ctx, exec, req.Database)
	case "tdengine":
		result, err = tdengineGetAllColumns(ctx, exec, req.Database)
	case "oracle":
		result, err = oracleGetAllColumns(ctx, exec, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if result.Tables == nil {
		result.Tables = make(map[string][]models.ColumnInfo)
	}
	json.NewEncoder(w).Encode(result)
}

// GetIndexes 获取索引信息
func (h *Handler) GetIndexes(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if req.TableName == nil {
		writeJSONError(w, "table_name is required")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		dbName := ""
		if req.Database != nil {
			dbName = *req.Database
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		idxs, err := h.mongoGetIndexes(ctx, req.ConnectionID, dbName, *req.TableName)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			writeJSONError(w, err.Error())
			return
		}
		json.NewEncoder(w).Encode(idxs)
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	table, qualifier := tableQualifier(dbType, *req.TableName, req.Schema)

	var indexes []models.IndexInfo
	switch db.SQLFamily(dbType) {
	case "mysql":
		indexes, err = mysqlGetIndexes(ctx, exec, table, mysqlDatabaseArg(req.Database, qualifier))
	case "postgresql":
		indexes, err = postgresGetIndexes(ctx, exec, table, req.Database, strPtr(qualifier))
	case "sqlite":
		indexes, err = sqliteGetIndexes(ctx, exec, table, req.Database)
	case "dameng":
		indexes, err = damengGetIndexes(ctx, exec, table, req.Database)
	case "sqlserver":
		indexes, err = sqlserverGetIndexes(ctx, exec, table, req.Database, strPtr(qualifier))
	case "clickhouse", "tdengine":
		indexes = []models.IndexInfo{} // 无传统二级索引
	case "oracle":
		indexes, err = oracleGetIndexes(ctx, exec, *req.TableName, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(indexes)
}

// GetForeignKeys 获取外键信息
func (h *Handler) GetForeignKeys(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if req.TableName == nil {
		writeJSONError(w, "table_name is required")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	table, qualifier := tableQualifier(dbType, *req.TableName, req.Schema)

	var fks []models.ForeignKeyInfo
	switch db.SQLFamily(dbType) {
	case "mysql":
		fks, err = mysqlGetForeignKeys(ctx, exec, table, mysqlDatabaseArg(req.Database, qualifier))
	case "postgresql":
		fks, err = postgresGetForeignKeys(ctx, exec, table, req.Database, strPtr(qualifier))
	case "sqlite":
		fks, err = sqliteGetForeignKeys(ctx, exec, table, req.Database)
	case "dameng":
		fks, err = damengGetForeignKeys(ctx, exec, table, req.Database)
	case "sqlserver":
		fks, err = sqlserverGetForeignKeys(ctx, exec, table, req.Database, strPtr(qualifier))
	case "clickhouse", "tdengine":
		fks = []models.ForeignKeyInfo{} // 无外键
	case "oracle":
		fks, err = oracleGetForeignKeys(ctx, exec, *req.TableName, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(fks)
}

// GetTableStructure 获取完整表结构
func (h *Handler) GetTableStructure(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if req.TableName == nil {
		writeJSONError(w, "table_name is required")
		return
	}

	if dbType, err := h.mgr.GetDBType(req.ConnectionID); err == nil && db.IsMongoDB(dbType) {
		dbName := ""
		if req.Database != nil {
			dbName = *req.Database
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		cols, cErr := h.mongoInferColumns(ctx, req.ConnectionID, dbName, *req.TableName)
		idxs, iErr := h.mongoGetIndexes(ctx, req.ConnectionID, dbName, *req.TableName)
		w.Header().Set("Content-Type", "application/json")
		if cErr != nil {
			json.NewEncoder(w).Encode(models.TableStructure{Columns: []models.ColumnInfo{}, Indexes: []models.IndexInfo{}, ForeignKeys: []models.ForeignKeyInfo{}, Error: cErr.Error()})
			return
		}
		if iErr != nil {
			idxs = []models.IndexInfo{}
		}
		json.NewEncoder(w).Encode(models.TableStructure{
			Columns:     cols,
			Indexes:     idxs,
			ForeignKeys: []models.ForeignKeyInfo{},
		})
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	table, qualifier := tableQualifier(dbType, *req.TableName, req.Schema)

	var structure models.TableStructure
	switch db.SQLFamily(dbType) {
	case "mysql":
		structure, err = mysqlGetTableStructure(ctx, exec, table, mysqlDatabaseArg(req.Database, qualifier))
	case "postgresql":
		structure, err = postgresGetTableStructure(ctx, exec, table, req.Database, strPtr(qualifier))
	case "sqlite":
		structure, err = sqliteGetTableStructure(ctx, exec, table, req.Database)
	case "dameng":
		structure, err = damengGetTableStructure(ctx, exec, table, req.Database)
	case "sqlserver":
		structure, err = sqlserverGetTableStructure(ctx, exec, table, req.Database, strPtr(qualifier))
	case "clickhouse":
		structure, err = clickhouseGetTableStructure(ctx, exec, *req.TableName, req.Database)
	case "tdengine":
		structure, err = tdengineGetTableStructure(ctx, exec, *req.TableName, req.Database)
	case "oracle":
		structure, err = oracleGetTableStructure(ctx, exec, *req.TableName, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		json.NewEncoder(w).Encode(models.TableStructure{
			Columns:     []models.ColumnInfo{},
			Indexes:     []models.IndexInfo{},
			ForeignKeys: []models.ForeignKeyInfo{},
			Error:       err.Error(),
		})
		return
	}
	if structure.Indexes == nil {
		structure.Indexes = []models.IndexInfo{}
	}
	if structure.ForeignKeys == nil {
		structure.ForeignKeys = []models.ForeignKeyInfo{}
	}
	json.NewEncoder(w).Encode(structure)
}

// uniqueRoutines 例程列表按名字去重，同名只留第一条。PG 的重载、不同 schema 里的同名例程
// 在系统视图里各占一行，而列表只按名字用（取定义也是按名字取一条）；名字重复还会让连接树的
// 节点 key 撞车——展开再收起后，重名的行会留在树上收不掉
func uniqueRoutines(list []models.RoutineInfo) []models.RoutineInfo {
	if len(list) < 2 {
		return list
	}
	seen := make(map[string]struct{}, len(list))
	out := make([]models.RoutineInfo, 0, len(list))
	for _, r := range list {
		if _, dup := seen[r.RoutineName]; dup {
			continue
		}
		seen[r.RoutineName] = struct{}{}
		out = append(out, r)
	}
	return out
}

// GetRoutines 获取存储过程和函数
func (h *Handler) GetRoutines(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var result models.RoutinesResult
	switch db.SQLFamily(dbType) {
	case "mysql":
		result, err = mysqlGetRoutines(ctx, exec, req.Database)
	case "postgresql":
		result, err = postgresGetRoutines(ctx, exec, req.Database)
	case "sqlite":
		result = models.RoutinesResult{Procedures: []models.RoutineInfo{}, Functions: []models.RoutineInfo{}}
	case "dameng":
		result, err = damengGetRoutines(ctx, exec, req.Database)
	case "sqlserver":
		result, err = sqlserverGetRoutines(ctx, exec, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(result)
}

// GetProcedures 获取存储过程列表（仅名称）
func (h *Handler) GetProcedures(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var result models.RoutinesResult
	switch db.SQLFamily(dbType) {
	case "mysql":
		result, err = mysqlGetRoutines(ctx, exec, req.Database)
	case "postgresql":
		result, err = postgresGetRoutines(ctx, exec, req.Database)
	case "sqlite":
		result = models.RoutinesResult{Procedures: []models.RoutineInfo{}, Functions: []models.RoutineInfo{}}
	case "dameng":
		result, err = damengGetRoutines(ctx, exec, req.Database)
	case "sqlserver":
		result, err = sqlserverGetRoutines(ctx, exec, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	names := make([]string, len(result.Procedures))
	for i, p := range result.Procedures {
		names[i] = p.RoutineName
	}
	json.NewEncoder(w).Encode(names)
}

// GetFunctions 获取函数列表（仅名称）
func (h *Handler) GetFunctions(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var result models.RoutinesResult
	switch db.SQLFamily(dbType) {
	case "mysql":
		result, err = mysqlGetRoutines(ctx, exec, req.Database)
	case "postgresql":
		result, err = postgresGetRoutines(ctx, exec, req.Database)
	case "sqlite":
		result = models.RoutinesResult{Procedures: []models.RoutineInfo{}, Functions: []models.RoutineInfo{}}
	case "dameng":
		result, err = damengGetRoutines(ctx, exec, req.Database)
	case "sqlserver":
		result, err = sqlserverGetRoutines(ctx, exec, req.Database)
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	names := make([]string, len(result.Functions))
	for i, f := range result.Functions {
		names[i] = f.RoutineName
	}
	json.NewEncoder(w).Encode(names)
}

// GetProcedureBody 获取存储过程定义
func (h *Handler) GetProcedureBody(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID  string `json:"connection_id"`
		ProcedureName string `json:"procedure_name"`
		Database      string `json:"database"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.Database != "" {
		switch db.SQLFamily(dbType) {
		case "postgresql":
			exec, err = h.mgr.GetExecutor(req.ConnectionID, req.Database)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var body string
	switch db.SQLFamily(dbType) {
	case "mysql":
		body, err = mysqlGetRoutineBody(ctx, exec, req.Database, req.ProcedureName, "PROCEDURE")
	case "postgresql":
		body, err = postgresGetRoutineBody(ctx, exec, req.ProcedureName, "PROCEDURE")
	case "dameng":
		body, err = damengGetRoutineBody(ctx, exec, req.Database, req.ProcedureName, "PROCEDURE")
	case "sqlserver":
		body, err = sqlserverGetRoutineBody(ctx, exec, req.Database, req.ProcedureName, "PROCEDURE")
	case "oracle":
		body, err = oracleGetRoutineBody(ctx, exec, req.Database, req.ProcedureName, "PROCEDURE")
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"body": body})
}

// GetFunctionBody 获取函数定义
func (h *Handler) GetFunctionBody(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		FunctionName string `json:"function_name"`
		Database     string `json:"database"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.Database != "" {
		switch db.SQLFamily(dbType) {
		case "postgresql":
			exec, err = h.mgr.GetExecutor(req.ConnectionID, req.Database)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var body string
	switch db.SQLFamily(dbType) {
	case "mysql":
		body, err = mysqlGetRoutineBody(ctx, exec, req.Database, req.FunctionName, "FUNCTION")
	case "postgresql":
		body, err = postgresGetRoutineBody(ctx, exec, req.FunctionName, "FUNCTION")
	case "dameng":
		body, err = damengGetRoutineBody(ctx, exec, req.Database, req.FunctionName, "FUNCTION")
	case "sqlserver":
		body, err = sqlserverGetRoutineBody(ctx, exec, req.Database, req.FunctionName, "FUNCTION")
	case "oracle":
		body, err = oracleGetRoutineBody(ctx, exec, req.Database, req.FunctionName, "FUNCTION")
	default:
		err = fmt.Errorf("unsupported db type: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"body": body})
}

// resolvePGExec 为 PG 系数据库解析带 database 的执行器，其他类型原样返回
func (h *Handler) resolvePGExec(exec db.Executor, connectionID string, dbType string, database *string) (db.Executor, error) {
	switch db.SQLFamily(dbType) {
	case "postgresql":
		if database != nil && *database != "" {
			return h.mgr.GetExecutor(connectionID, *database)
		}
	}
	return exec, nil
}

// GetSequences 获取序列列表
func (h *Handler) GetSequences(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var sequences []models.SequenceInfo
	switch db.SQLFamily(dbType) {
	case "postgresql":
		sequences, err = postgresGetSequences(ctx, exec, req.Database)
	default:
		sequences = []models.SequenceInfo{}
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(sequences)
}

// ResetSequence 重置序列值
func (h *Handler) ResetSequence(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Database     string `json:"database,omitempty"`
		SequenceName string `json:"sequence_name"`
		Value        int64  `json:"value"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.Database != "" {
		switch db.SQLFamily(dbType) {
		case "postgresql":
			exec, err = h.mgr.GetExecutor(req.ConnectionID, req.Database)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch db.SQLFamily(dbType) {
	case "postgresql":
		err = postgresResetSequence(ctx, exec, req.SequenceName, req.Value)
	default:
		err = fmt.Errorf("unsupported db type for sequence reset: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// GetSchemas 获取 Schema 列表
func (h *Handler) GetSchemas(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var schemas []string
	switch db.SQLFamily(dbType) {
	case "postgresql":
		schemas, err = postgresGetSchemas(ctx, exec, req.Database)
	default:
		schemas = []string{}
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(schemas)
}

// CreateSchema 创建 Schema
func (h *Handler) CreateSchema(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Database     string `json:"database,omitempty"`
		SchemaName   string `json:"schema_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.Database != "" {
		switch db.SQLFamily(dbType) {
		case "postgresql":
			exec, err = h.mgr.GetExecutor(req.ConnectionID, req.Database)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch db.SQLFamily(dbType) {
	case "postgresql":
		err = postgresCreateSchema(ctx, exec, req.SchemaName)
	default:
		err = fmt.Errorf("unsupported db type for schema creation: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// DropSchema 删除 Schema
func (h *Handler) DropSchema(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string `json:"connection_id"`
		Database     string `json:"database,omitempty"`
		SchemaName   string `json:"schema_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	if req.Database != "" {
		switch db.SQLFamily(dbType) {
		case "postgresql":
			exec, err = h.mgr.GetExecutor(req.ConnectionID, req.Database)
			if err != nil {
				writeJSONError(w, err.Error())
				return
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch db.SQLFamily(dbType) {
	case "postgresql":
		err = postgresDropSchema(ctx, exec, req.SchemaName)
	default:
		err = fmt.Errorf("unsupported db type for schema drop: %s", dbType)
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// GetCheckConstraints 获取 CHECK 约束列表
func (h *Handler) GetCheckConstraints(w http.ResponseWriter, r *http.Request) {
	var req MetadataRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	if req.TableName == nil {
		writeJSONError(w, "table_name is required")
		return
	}

	exec, dbType, err := h.getConnAndType(req.ConnectionID)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	exec, err = h.resolvePGExec(exec, req.ConnectionID, dbType, req.Database)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	table, qualifier := tableQualifier(dbType, *req.TableName, req.Schema)

	var constraints []models.CheckConstraintInfo
	switch db.SQLFamily(dbType) {
	case "mysql":
		constraints, err = mysqlGetCheckConstraints(ctx, exec, table, mysqlDatabaseArg(req.Database, qualifier))
	case "postgresql":
		constraints, err = postgresGetCheckConstraints(ctx, exec, table, req.Database, strPtr(qualifier))
	default:
		constraints = []models.CheckConstraintInfo{}
	}

	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	json.NewEncoder(w).Encode(constraints)
}
