package api

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"strconv"
	"strings"

	"idblink/backend/db"
	"idblink/backend/models"
)

func mysqlGetDatabases(ctx context.Context, dbConn db.Executor) ([]string, error) {
	rows, err := dbConn.QueryContext(ctx, "SHOW DATABASES")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		if name != "information_schema" && name != "mysql" && name != "performance_schema" && name != "sys" && name != "__internal_schema" {
			result = append(result, name)
		}
	}
	if result == nil {
		result = []string{}
	}
	return result, rows.Err()
}

func mysqlGetTables(ctx context.Context, dbConn db.Executor, database *string) ([]models.TableInfo, error) {
	query := `
		SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS,
			COALESCE(TABLE_COMMENT, '') AS TABLE_COMMENT,
			COALESCE(ENGINE, '') AS ENGINE,
			DATA_LENGTH, INDEX_LENGTH,
			COALESCE(DATE_FORMAT(CREATE_TIME, '%%Y-%%m-%%d %%H:%%i:%%s'), '') AS CREATE_TIME,
			COALESCE(DATE_FORMAT(UPDATE_TIME, '%%Y-%%m-%%d %%H:%%i:%%s'), '') AS UPDATE_TIME,
			COALESCE(TABLE_COLLATION, '') AS TABLE_COLLATION
		FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE != 'SYSTEM VIEW'
		ORDER BY TABLE_NAME
	`
	var args []any
	if database != nil && *database != "" {
		query = `
			SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS,
				COALESCE(TABLE_COMMENT, '') AS TABLE_COMMENT,
				COALESCE(ENGINE, '') AS ENGINE,
				DATA_LENGTH, INDEX_LENGTH,
				COALESCE(DATE_FORMAT(CREATE_TIME, '%%Y-%%m-%%d %%H:%%i:%%s'), '') AS CREATE_TIME,
				COALESCE(DATE_FORMAT(UPDATE_TIME, '%%Y-%%m-%%d %%H:%%i:%%s'), '') AS UPDATE_TIME,
				COALESCE(TABLE_COLLATION, '') AS TABLE_COLLATION
			FROM information_schema.TABLES
			WHERE TABLE_SCHEMA = ? AND TABLE_TYPE != 'SYSTEM VIEW'
			ORDER BY TABLE_NAME
		`
		args = append(args, *database)
	}

	rows, err := dbConn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []models.TableInfo
	for rows.Next() {
		var t models.TableInfo
		var comment, engine, createTime, updateTime, collation string
		var dataLen, idxLen sql.NullInt64
		var rowCount sql.NullInt64
		if err := rows.Scan(&t.TableName, &t.TableType, &rowCount, &comment, &engine, &dataLen, &idxLen, &createTime, &updateTime, &collation); err != nil {
			return nil, err
		}
		t.RowCount = nullInt64ToUInt64(rowCount)
		t.Comment = strPtr(comment)
		t.Engine = strPtr(engine)
		t.DataSize = formatBytes(dataLen)
		t.IndexSize = formatBytes(idxLen)
		t.CreateTime = strPtr(createTime)
		t.UpdateTime = strPtr(updateTime)
		t.Collation = strPtr(collation)
		result = append(result, t)
	}
	return result, rows.Err()
}

func mysqlGetTablesCategorized(ctx context.Context, dbConn db.Executor, database *string, search *string) (models.TablesResult, error) {
	result := models.TablesResult{
		Tables: []models.TableInfo{},
		Views:  []models.TableInfo{},
	}
	if database == nil || *database == "" {
		return result, fmt.Errorf("database name is required")
	}

	safeDb := strings.ReplaceAll(*database, "`", "``")
	query := fmt.Sprintf("SHOW TABLE STATUS FROM `%s`", safeDb)

	rows, err := dbConn.QueryContext(ctx, query)
	if err != nil {
		// 部分 MySQL 协议兼容库（如 Doris / StarRocks / 受限账号）对 SHOW TABLE STATUS
		// 支持不完整，退回 information_schema.TABLES 仍可完整列出表和视图。
		tables, fbErr := mysqlGetTables(ctx, dbConn, database)
		if fbErr != nil {
			return result, err
		}
		return categorizeTablesWithSearch(tables, search), nil
	}
	defer rows.Close()

	// 按列名映射扫描：MySQL 返回 18 列，MariaDB 10.6+ 多出 Max_index_length/Temporary
	// 共 19 列，TiDB/OceanBase/Doris 等列数也可能不同；硬编码 18 列在 MariaDB 11 会逐行失败。
	cols, colErr := rows.Columns()
	if colErr != nil || len(cols) == 0 {
		tables, fbErr := mysqlGetTables(ctx, dbConn, database)
		if fbErr != nil {
			return result, colErr
		}
		return categorizeTablesWithSearch(tables, search), nil
	}
	colIdx := make(map[string]int, len(cols))
	for i, c := range cols {
		colIdx[strings.ToLower(c)] = i
	}
	nameIdx, hasName := colIdx["name"]
	if !hasName {
		tables, fbErr := mysqlGetTables(ctx, dbConn, database)
		if fbErr != nil {
			return result, fmt.Errorf("unexpected SHOW TABLE STATUS columns: %v", cols)
		}
		return categorizeTablesWithSearch(tables, search), nil
	}

	rawStr := func(vals []sql.RawBytes, key string) sql.NullString {
		idx, ok := colIdx[key]
		if !ok || idx >= len(vals) || vals[idx] == nil {
			return sql.NullString{}
		}
		return sql.NullString{String: string(vals[idx]), Valid: true}
	}
	rawInt64 := func(vals []sql.RawBytes, key string) sql.NullInt64 {
		idx, ok := colIdx[key]
		if !ok || idx >= len(vals) || len(vals[idx]) == 0 {
			return sql.NullInt64{}
		}
		n, parseErr := strconv.ParseInt(string(vals[idx]), 10, 64)
		if parseErr != nil {
			return sql.NullInt64{}
		}
		return sql.NullInt64{Int64: n, Valid: true}
	}

	for rows.Next() {
		vals := make([]sql.RawBytes, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			slog.Warn("mysqlGetTablesCategorized: skip row due to scan error", "error", err)
			continue
		}
		name := string(vals[nameIdx])
		engine := rawStr(vals, "engine")
		rowCount := rawInt64(vals, "rows")
		dataLen := rawInt64(vals, "data_length")
		idxLen := rawInt64(vals, "index_length")
		createTime := rawStr(vals, "create_time")
		updateTime := rawStr(vals, "update_time")
		collation := rawStr(vals, "collation")
		comment := rawStr(vals, "comment")

		isView := comment.Valid && strings.Contains(comment.String, "VIEW")
		info := models.TableInfo{
			TableName:  name,
			TableType:  map[bool]string{true: "VIEW", false: "BASE TABLE"}[isView],
			RowCount:   nullInt64ToUInt64(rowCount),
			Comment:    nullStr(comment),
			Engine:     nullStr(engine),
			DataSize:   formatBytes(dataLen),
			IndexSize:  formatBytes(idxLen),
			CreateTime: nullStr(createTime),
			UpdateTime: nullStr(updateTime),
			Collation:  nullStr(collation),
		}

		if isView {
			result.Views = append(result.Views, info)
		} else {
			result.Tables = append(result.Tables, info)
		}
	}

	if search != nil && *search != "" {
		s := strings.ToLower(*search)
		filteredTables := result.Tables[:0]
		for _, t := range result.Tables {
			if strings.Contains(strings.ToLower(t.TableName), s) {
				filteredTables = append(filteredTables, t)
			}
		}
		result.Tables = filteredTables

		filteredViews := result.Views[:0]
		for _, v := range result.Views {
			if strings.Contains(strings.ToLower(v.TableName), s) {
				filteredViews = append(filteredViews, v)
			}
		}
		result.Views = filteredViews
	}

	return result, rows.Err()
}

func categorizeTablesWithSearch(tables []models.TableInfo, search *string) models.TablesResult {
	result := models.TablesResult{
		Tables: []models.TableInfo{},
		Views:  []models.TableInfo{},
	}
	needle := ""
	if search != nil {
		needle = strings.ToLower(*search)
	}
	for _, t := range tables {
		if needle != "" && !strings.Contains(strings.ToLower(t.TableName), needle) {
			continue
		}
		if strings.Contains(strings.ToUpper(t.TableType), "VIEW") {
			result.Views = append(result.Views, t)
		} else {
			result.Tables = append(result.Tables, t)
		}
	}
	return result
}

func mysqlGetAllColumns(ctx context.Context, dbConn db.Executor, database *string) (models.AllColumnsResult, error) {
	query := `
		SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY,
			COLUMN_DEFAULT, EXTRA, COALESCE(COLUMN_COMMENT, '') AS COLUMN_COMMENT
		FROM information_schema.COLUMNS
		WHERE TABLE_SCHEMA = DATABASE()
		ORDER BY TABLE_NAME, ORDINAL_POSITION
	`
	var args []any
	if database != nil && *database != "" {
		query = `
			SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY,
				COLUMN_DEFAULT, EXTRA, COALESCE(COLUMN_COMMENT, '') AS COLUMN_COMMENT
			FROM information_schema.COLUMNS
			WHERE TABLE_SCHEMA = ?
			ORDER BY TABLE_NAME, ORDINAL_POSITION
		`
		args = append(args, *database)
	}

	rows, err := dbConn.QueryContext(ctx, query, args...)
	if err != nil {
		return models.AllColumnsResult{}, err
	}
	defer rows.Close()

	result := models.AllColumnsResult{Tables: make(map[string][]models.ColumnInfo)}
	for rows.Next() {
		var c models.ColumnInfo
		var tableName string
		var key, extra, comment string
		var def sql.NullString
		if err := rows.Scan(&tableName, &c.ColumnName, &c.DataType, &c.IsNullable, &key, &def, &extra, &comment); err != nil {
			continue
		}
		c.ColumnKey = strPtr(key)
		c.ColumnDefault = nullStrEmpty(def)
		c.Extra = strPtr(extra)
		c.Comment = strPtr(comment)
		result.Tables[tableName] = append(result.Tables[tableName], c)
	}
	return result, rows.Err()
}

func mysqlGetColumns(ctx context.Context, dbConn db.Executor, tableName string, database *string) ([]models.ColumnInfo, error) {
	query := `
		SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY,
			COLUMN_DEFAULT, EXTRA, COALESCE(COLUMN_COMMENT, '') AS COLUMN_COMMENT
		FROM information_schema.COLUMNS
		WHERE TABLE_NAME = ? AND TABLE_SCHEMA = DATABASE()
		ORDER BY ORDINAL_POSITION
	`
	var args []any
	if database != nil && *database != "" {
		query = `
			SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY,
				COLUMN_DEFAULT, EXTRA, COALESCE(COLUMN_COMMENT, '') AS COLUMN_COMMENT
			FROM information_schema.COLUMNS
			WHERE TABLE_NAME = ? AND TABLE_SCHEMA = ?
			ORDER BY ORDINAL_POSITION
		`
		args = append(args, tableName)
		args = append(args, *database)
	} else {
		args = append(args, tableName)
	}

	rows, err := dbConn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []models.ColumnInfo
	for rows.Next() {
		var c models.ColumnInfo
		var key, extra, comment string
		var def sql.NullString
		if err := rows.Scan(&c.ColumnName, &c.DataType, &c.IsNullable, &key, &def, &extra, &comment); err != nil {
			return nil, err
		}
		c.ColumnKey = strPtr(key)
		c.ColumnDefault = nullStrEmpty(def)
		c.Extra = strPtr(extra)
		c.Comment = strPtr(comment)
		result = append(result, c)
	}
	return result, rows.Err()
}

func mysqlGetIndexes(ctx context.Context, dbConn db.Executor, tableName string, database *string) ([]models.IndexInfo, error) {
	safeTable := strings.ReplaceAll(tableName, "`", "``")
	var query string
	if database != nil && *database != "" {
		safeDb := strings.ReplaceAll(*database, "`", "``")
		query = fmt.Sprintf("SHOW INDEX FROM `%s`.`%s`", safeDb, safeTable)
	} else {
		query = fmt.Sprintf("SHOW INDEX FROM `%s`", safeTable)
	}

	rows, err := dbConn.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	// SHOW INDEX 的列数随版本变过（8.0 起多了 Visible、Expression）。此前按 11 个固定位置取值，
	// 在 8.0 上每一行都扫描失败并被跳过，索引列表永远是空的。这里按实际列数取、按位置读前 5 列：
	// Table, Non_unique, Key_name, Seq_in_index, Column_name
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	if len(columns) < 5 {
		return nil, fmt.Errorf("unexpected SHOW INDEX columns: %v", columns)
	}

	var result []models.IndexInfo
	for rows.Next() {
		values := make([]sql.RawBytes, len(columns))
		targets := make([]any, len(columns))
		for i := range values {
			targets[i] = &values[i]
		}
		if err := rows.Scan(targets...); err != nil {
			return nil, err
		}
		idx := models.IndexInfo{
			IndexName:  string(values[2]),
			ColumnName: string(values[4]),
			IsUnique:   string(values[1]) == "0",
			IsPrimary:  string(values[2]) == "PRIMARY",
		}
		if seq, err := strconv.ParseInt(string(values[3]), 10, 64); err == nil {
			idx.SeqInIndex = seq
		}
		result = append(result, idx)
	}
	return result, rows.Err()
}

func mysqlGetForeignKeys(ctx context.Context, dbConn db.Executor, tableName string, database *string) ([]models.ForeignKeyInfo, error) {
	query := `
		SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
		FROM information_schema.KEY_COLUMN_USAGE
		WHERE TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_SCHEMA = DATABASE()
		ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION
	`
	var args []any
	if database != nil && *database != "" {
		query = `
			SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
			FROM information_schema.KEY_COLUMN_USAGE
			WHERE TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_SCHEMA = ?
			ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION
		`
		// 占位符顺序是 TABLE_NAME、TABLE_SCHEMA：先表名后库名。
		// 此前写成先库名后表名，带 database 调用时永远查不到外键（表结构页外键标签为空）。
		args = append(args, tableName, *database)
	} else {
		args = append(args, tableName)
	}

	rows, err := dbConn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []models.ForeignKeyInfo
	for rows.Next() {
		var fk models.ForeignKeyInfo
		if err := rows.Scan(&fk.ConstraintName, &fk.ColumnName, &fk.ReferencedTable, &fk.ReferencedColumn); err != nil {
			return nil, err
		}
		result = append(result, fk)
	}
	return result, rows.Err()
}

func mysqlGetTableStructure(ctx context.Context, dbConn db.Executor, tableName string, database *string) (models.TableStructure, error) {
	var result models.TableStructure
	var err error
	result.Columns, err = mysqlGetColumns(ctx, dbConn, tableName, database)
	if err != nil {
		return result, err
	}
	result.Indexes, err = mysqlGetIndexes(ctx, dbConn, tableName, database)
	if err != nil {
		// 部分 MySQL 协议 OLAP（如 Doris / StarRocks）对 SHOW INDEX 支持不完整，不因索引查询阻塞表列展示
		result.Indexes = []models.IndexInfo{}
	}
	result.ForeignKeys, err = mysqlGetForeignKeys(ctx, dbConn, tableName, database)
	if err != nil {
		result.ForeignKeys = []models.ForeignKeyInfo{}
	}
	if result.Columns == nil {
		result.Columns = []models.ColumnInfo{}
	}
	if result.Indexes == nil {
		result.Indexes = []models.IndexInfo{}
	}
	if result.ForeignKeys == nil {
		result.ForeignKeys = []models.ForeignKeyInfo{}
	}
	return result, nil
}

func mysqlGetRoutines(ctx context.Context, dbConn db.Executor, database *string) (models.RoutinesResult, error) {
	var result models.RoutinesResult

	dbFilter := "DATABASE()"
	var procArgs []any
	if database != nil && *database != "" {
		dbFilter = "?"
		procArgs = append(procArgs, *database)
	}

	// Procedures
	procQuery := fmt.Sprintf(`
		SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION, ROUTINE_COMMENT
		FROM information_schema.ROUTINES
		WHERE ROUTINE_SCHEMA = %s AND ROUTINE_TYPE = 'PROCEDURE'
		ORDER BY ROUTINE_NAME
	`, dbFilter)
	procRows, err := dbConn.QueryContext(ctx, procQuery, procArgs...)
	if err != nil {
		return result, nil
	}
	defer procRows.Close()
	for procRows.Next() {
		var r models.RoutineInfo
		var def, comment sql.NullString
		if err := procRows.Scan(&r.RoutineName, &r.RoutineType, &def, &comment); err == nil {
			r.Definition = nullStr(def)
			r.Comment = nullStr(comment)
			result.Procedures = append(result.Procedures, r)
		}
	}

	// Functions
	funcQuery := fmt.Sprintf(`
		SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION, ROUTINE_COMMENT
		FROM information_schema.ROUTINES
		WHERE ROUTINE_SCHEMA = %s AND ROUTINE_TYPE = 'FUNCTION'
		ORDER BY ROUTINE_NAME
	`, dbFilter)
	funcRows, err := dbConn.QueryContext(ctx, funcQuery, procArgs...)
	if err != nil {
		return result, nil
	}
	defer funcRows.Close()
	for funcRows.Next() {
		var r models.RoutineInfo
		var def, comment sql.NullString
		if err := funcRows.Scan(&r.RoutineName, &r.RoutineType, &def, &comment); err == nil {
			r.Definition = nullStr(def)
			r.Comment = nullStr(comment)
			result.Functions = append(result.Functions, r)
		}
	}

	return result, nil
}

func mysqlGetRoutineBody(ctx context.Context, dbConn db.Executor, database, routineName, routineType string) (string, error) {
	var def sql.NullString
	query := `SELECT ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ? AND ROUTINE_TYPE = ?`
	err := dbConn.QueryRowContext(ctx, query, database, routineName, routineType).Scan(&def)
	if err != nil {
		return "", err
	}
	if !def.Valid {
		return "", nil
	}
	return def.String, nil
}

func formatNullTime(t sql.NullTime) *string {
	if t.Valid {
		s := t.Time.Format("2006-01-02 15:04:05")
		return &s
	}
	return nil
}

func mysqlGetCheckConstraints(ctx context.Context, dbConn db.Executor, tableName string, database *string) ([]models.CheckConstraintInfo, error) {
	dbName := ""
	if database != nil {
		dbName = *database
	}
	query := `SELECT cc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
		FROM information_schema.CHECK_CONSTRAINTS cc
		JOIN information_schema.TABLE_CONSTRAINTS tc
		  ON cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
		WHERE tc.TABLE_NAME = ? AND tc.CONSTRAINT_SCHEMA = ?
		ORDER BY cc.CONSTRAINT_NAME`
	rows, err := dbConn.QueryContext(ctx, query, tableName, dbName)
	if err != nil {
		return nil, fmt.Errorf("mysqlGetCheckConstraints query failed: %w", err)
	}
	defer rows.Close()

	var result []models.CheckConstraintInfo
	for rows.Next() {
		var c models.CheckConstraintInfo
		if err := rows.Scan(&c.ConstraintName, &c.CheckClause); err != nil {
			return nil, fmt.Errorf("mysqlGetCheckConstraints scan failed: %w", err)
		}
		result = append(result, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("mysqlGetCheckConstraints rows error: %w", err)
	}
	if result == nil {
		result = []models.CheckConstraintInfo{}
	}
	return result, nil
}
