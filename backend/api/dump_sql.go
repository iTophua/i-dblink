package api

import (
	"bufio"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"idblink/backend/db"
	"idblink/backend/models"
)

// DumpSQLOptions 数据库 / 单表转储 SQL 文件的参数（仅前端 Wails 绑定调用，不暴露给 MCP）。
type DumpSQLOptions struct {
	ConnectionID    string   `json:"connection_id"`
	Database        string   `json:"database"`
	Tables          []string `json:"tables"`             // 为空时转储整个数据库的全部表
	IncludeDrop     bool     `json:"include_drop"`       // 是否生成 DROP TABLE/VIEW IF EXISTS
	IncludeCreate   bool     `json:"include_create"`     // 是否生成 CREATE TABLE/VIEW 语句
	IncludeData     bool     `json:"include_data"`       // 是否生成 INSERT 数据语句
	IncludeViews    bool     `json:"include_views"`      // 是否包含视图定义
	BatchInsertSize int      `json:"batch_insert_size"`  // 每条 INSERT 合并的行数（默认 100）
	MaxRowsPerTable int64    `json:"max_rows_per_table"` // 单表最大导出行数（0 表示不限制）
	Compress        bool     `json:"compress,omitempty"` // 是否启用 Gzip 压缩（.gz 后缀也会自动压缩）
	Path            string   `json:"path"`               // 输出 .sql / .sql.gz 文件路径
}

// DumpSQLProgress SQL 转储进度事件负载。
type DumpSQLProgress struct {
	Phase        string `json:"phase"`         // preparing | dumping | done
	TableIndex   int    `json:"table_index"`   // 当前对象序号（1-based）
	TotalTables  int    `json:"total_tables"`  // 总对象数（表 + 视图）
	CurrentTable string `json:"current_table"` // 当前处理的表 / 视图名
	RowsWritten  int64  `json:"rows_written"`  // 已写入数据总行数
	BytesWritten int64  `json:"bytes_written"` // 已写入字节数
}

// DumpSQLResult SQL 转储完成结果。
type DumpSQLResult struct {
	Path         string   `json:"path"`
	TablesDumped int      `json:"tables_dumped"`
	ViewsDumped  int      `json:"views_dumped"`
	RowsWritten  int64    `json:"rows_written"`
	BytesWritten int64    `json:"bytes_written"`
	ElapsedMs    int64    `json:"elapsed_ms"`
	Warnings     []string `json:"warnings,omitempty"`
}

type countingWriter struct {
	w *bufio.Writer
	n int64
}

func (c *countingWriter) WriteString(s string) error {
	k, err := c.w.WriteString(s)
	c.n += int64(k)
	return err
}

func (c *countingWriter) Flush() error {
	return c.w.Flush()
}

// isNumericColumnType 判断列元数据是否为纯数值类型，便于把驱动返回的 []byte 数字写成不带引号的 SQL 字面量。
func isNumericColumnType(typeName string) bool {
	upper := strings.ToUpper(strings.TrimSpace(typeName))
	for _, kw := range []string{"INT", "DECIMAL", "NUMERIC", "FLOAT", "DOUBLE", "REAL", "NUMBER", "MONEY"} {
		if strings.Contains(upper, kw) {
			return true
		}
	}
	return false
}

// dumpValueLiteral 格式化导出 SQL 的单元格字面量。
func dumpValueLiteral(v any, dbType string, colTypeName string) string {
	if v == nil {
		return "NULL"
	}
	if b, ok := v.([]byte); ok && isNumericColumnType(colTypeName) {
		s := strings.TrimSpace(string(b))
		if dcNumberText.MatchString(s) {
			return s
		}
	}
	return dcLiteral(v, dbType)
}

func dumpTableRefName(info models.TableInfo, dbType string) string {
	if schemaQualifiedType(dbType) {
		if info.Schema != "" && !strings.Contains(info.TableName, ".") {
			return info.Schema + "." + info.TableName
		}
	}
	return info.TableName
}

func listObjectsForDump(ctx context.Context, exec db.Executor, dbType string, database string) (models.TablesResult, error) {
	var dbPtr *string
	if database != "" {
		dbCopy := database
		dbPtr = &dbCopy
	}
	switch db.SQLFamily(dbType) {
	case "mysql":
		return mysqlGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "postgresql":
		return postgresGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "sqlite":
		return sqliteGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "dameng":
		return damengGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "sqlserver":
		return sqlserverGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "clickhouse":
		return clickhouseGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "tdengine":
		return tdengineGetTablesCategorized(ctx, exec, dbPtr, nil)
	case "oracle":
		return oracleGetTablesCategorized(ctx, exec, dbPtr, nil)
	default:
		return models.TablesResult{}, fmt.Errorf("unsupported db type for SQL dump: %s", dbType)
	}
}

func ensureTrailingSemicolon(stmt string) string {
	trimmed := strings.TrimSpace(stmt)
	if trimmed == "" {
		return ""
	}
	if strings.HasSuffix(trimmed, ";") {
		return trimmed
	}
	return trimmed + ";"
}

func supportsMultiRowInsert(dbType string) bool {
	switch dbType {
	case "oracle", "dameng":
		return false
	default:
		return true
	}
}

// DumpDatabaseToFile 将指定数据库（全部表或选中表，含可选视图）流式转储为本地 .sql 文件。
// 使用临时 .part 文件 + 缓冲写入，成功后再原子重命名；出错或取消时自动清理半成品文件。
func DumpDatabaseToFile(
	ctx context.Context,
	mgr *db.Manager,
	opts DumpSQLOptions,
	onProgress func(DumpSQLProgress),
) (DumpSQLResult, error) {
	if strings.TrimSpace(opts.Path) == "" {
		return DumpSQLResult{}, errors.New("output file path is required")
	}
	if !opts.IncludeDrop && !opts.IncludeCreate && !opts.IncludeData && !opts.IncludeViews {
		return DumpSQLResult{}, errors.New("at least one dump option must be enabled")
	}

	pool, err := mgr.GetPool(opts.ConnectionID)
	if err != nil {
		return DumpSQLResult{}, fmt.Errorf("connection not found: %w", err)
	}
	dbType := pool.DbType
	sqlDB := pool.DB()
	if db.IsPostgresFamily(dbType) {
		if opts.Database != "" {
			sqlDB, err = mgr.GetWithDatabase(opts.ConnectionID, opts.Database)
			if err != nil {
				return DumpSQLResult{}, err
			}
		}
	}

	var exec db.Executor = sqlDB

	if onProgress != nil {
		onProgress(DumpSQLProgress{Phase: "preparing"})
	}

	// 决定待转储的表与视图清单
	tables := make([]string, 0, len(opts.Tables))
	views := make([]string, 0)
	if len(opts.Tables) > 0 {
		for _, t := range opts.Tables {
			if trimmed := strings.TrimSpace(t); trimmed != "" {
				tables = append(tables, trimmed)
			}
		}
		if opts.IncludeViews {
			if listed, listErr := listObjectsForDump(ctx, exec, dbType, opts.Database); listErr == nil {
				for _, v := range listed.Views {
					views = append(views, dumpTableRefName(v, dbType))
				}
			}
		}
	} else {
		listed, listErr := listObjectsForDump(ctx, exec, dbType, opts.Database)
		if listErr != nil {
			return DumpSQLResult{}, fmt.Errorf("failed to list tables: %w", listErr)
		}
		for _, t := range listed.Tables {
			tables = append(tables, dumpTableRefName(t, dbType))
		}
		if opts.IncludeViews {
			for _, v := range listed.Views {
				views = append(views, dumpTableRefName(v, dbType))
			}
		}
	}

	totalObjects := len(tables) + len(views)
	if totalObjects == 0 {
		return DumpSQLResult{}, errors.New("no tables or views found to dump")
	}

	batchSize := opts.BatchInsertSize
	if batchSize <= 0 {
		batchSize = 100
	}
	if !supportsMultiRowInsert(dbType) {
		batchSize = 1
	}

	// 确保目标目录存在并写入临时文件
	if dir := filepath.Dir(opts.Path); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return DumpSQLResult{}, fmt.Errorf("failed to create output directory: %w", err)
		}
	}
	tmpPath := opts.Path + ".part"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return DumpSQLResult{}, fmt.Errorf("failed to open output file: %w", err)
	}
	succeeded := false
	var gzWriter *gzip.Writer
	var dest io.Writer = f
	if opts.Compress || strings.HasSuffix(strings.ToLower(opts.Path), ".gz") {
		gzWriter = gzip.NewWriter(f)
		dest = gzWriter
	}
	defer func() {
		if !succeeded {
			if gzWriter != nil {
				_ = gzWriter.Close()
			}
			_ = f.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	cw := &countingWriter{w: bufio.NewWriterSize(dest, 64*1024)}
	start := time.Now()
	var totalRows int64
	var warnings []string

	// 文件头注释与方言前导设置
	modeText := "Structure Only"
	if opts.IncludeData && (opts.IncludeCreate || opts.IncludeDrop) {
		modeText = "Structure & Data"
	} else if opts.IncludeData {
		modeText = "Data Only"
	}
	header := fmt.Sprintf(
		"-- iDBLink SQL Dump\n-- Database: %s\n-- Dialect: %s\n-- Mode: %s\n-- Generated: %s\n\n",
		opts.Database, dbType, modeText, time.Now().Format(time.RFC3339),
	)
	if err := cw.WriteString(header); err != nil {
		return DumpSQLResult{}, err
	}
	if db.IsMySQLFamily(dbType) {
		if err := cw.WriteString("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n"); err != nil {
			return DumpSQLResult{}, err
		}
	}

	tablesDumped := 0
	for idx, rawTable := range tables {
		if err := ctx.Err(); err != nil {
			return DumpSQLResult{}, err
		}
		if onProgress != nil {
			onProgress(DumpSQLProgress{
				Phase:        "dumping",
				TableIndex:   idx + 1,
				TotalTables:  totalObjects,
				CurrentTable: rawTable,
				RowsWritten:  totalRows,
				BytesWritten: cw.n,
			})
		}

		plainTable, schema := tableQualifier(dbType, rawTable, nil)
		// 仅使用表名（PG/SQLServer 保留 schema.table），不硬编码库名以便恢复到其他同名/异名库
		refInDump := quoteIdent(plainTable, dbType)
		if schema != "" && schemaQualifiedType(dbType) {
			refInDump = fmt.Sprintf("%s.%s", quoteIdent(schema, dbType), quoteIdent(plainTable, dbType))
		}
		refForQuery := buildTableRef(rawTable, opts.Database, dbType)

		if err := cw.WriteString(fmt.Sprintf(
			"-- ----------------------------\n-- Table: %s\n-- ----------------------------\n",
			rawTable,
		)); err != nil {
			return DumpSQLResult{}, err
		}

		if opts.IncludeDrop {
			if err := cw.WriteString(fmt.Sprintf("DROP TABLE IF EXISTS %s;\n", refInDump)); err != nil {
				return DumpSQLResult{}, err
			}
		}

		if opts.IncludeCreate {
			ddls, ddlErr := getTableDDL(sqlDB, dbType, plainTable, opts.Database, schema)
			if ddlErr != nil {
				if len(tables) == 1 && !opts.IncludeViews {
					return DumpSQLResult{}, fmt.Errorf("failed to get DDL for %s: %w", rawTable, ddlErr)
				}
				msg := fmt.Sprintf("%s DDL: %v", rawTable, ddlErr)
				warnings = append(warnings, msg)
				_ = cw.WriteString(fmt.Sprintf("-- [WARNING] %s\n\n", strings.ReplaceAll(msg, "\n", " ")))
			} else {
				for _, stmt := range ddls {
					if s := ensureTrailingSemicolon(stmt); s != "" {
						if err := cw.WriteString(s + "\n"); err != nil {
							return DumpSQLResult{}, err
						}
					}
				}
				if err := cw.WriteString("\n"); err != nil {
					return DumpSQLResult{}, err
				}
			}
		}

		if opts.IncludeData {
			tableRows, dataErr := dumpTableDataToWriter(
				ctx, exec, cw, dbType, refForQuery, refInDump,
				batchSize, opts.MaxRowsPerTable,
				func(written int64) {
					if onProgress != nil {
						onProgress(DumpSQLProgress{
							Phase:        "dumping",
							TableIndex:   idx + 1,
							TotalTables:  totalObjects,
							CurrentTable: rawTable,
							RowsWritten:  totalRows + written,
							BytesWritten: cw.n,
						})
					}
				},
			)
			if dataErr != nil {
				if errors.Is(dataErr, context.Canceled) || errors.Is(dataErr, context.DeadlineExceeded) {
					return DumpSQLResult{}, dataErr
				}
				if len(tables) == 1 && !opts.IncludeViews {
					return DumpSQLResult{}, fmt.Errorf("failed to export data for %s: %w", rawTable, dataErr)
				}
				msg := fmt.Sprintf("%s data: %v", rawTable, dataErr)
				warnings = append(warnings, msg)
				_ = cw.WriteString(fmt.Sprintf("-- [WARNING] %s\n\n", strings.ReplaceAll(msg, "\n", " ")))
			} else {
				totalRows += tableRows
				if tableRows > 0 {
					if err := cw.WriteString("\n"); err != nil {
						return DumpSQLResult{}, err
					}
				}
			}
		}
		tablesDumped++
	}

	viewsDumped := 0
	for vIdx, rawView := range views {
		if err := ctx.Err(); err != nil {
			return DumpSQLResult{}, err
		}
		if onProgress != nil {
			onProgress(DumpSQLProgress{
				Phase:        "dumping",
				TableIndex:   len(tables) + vIdx + 1,
				TotalTables:  totalObjects,
				CurrentTable: rawView,
				RowsWritten:  totalRows,
				BytesWritten: cw.n,
			})
		}

		plainView, schema := tableQualifier(dbType, rawView, nil)
		refInDump := quoteIdent(plainView, dbType)
		if schema != "" && schemaQualifiedType(dbType) {
			refInDump = fmt.Sprintf("%s.%s", quoteIdent(schema, dbType), quoteIdent(plainView, dbType))
		}

		ddls, ddlErr := getTableDDL(sqlDB, dbType, plainView, opts.Database, schema)
		if ddlErr != nil {
			msg := fmt.Sprintf("view %s DDL: %v", rawView, ddlErr)
			warnings = append(warnings, msg)
			_ = cw.WriteString(fmt.Sprintf("-- [WARNING] %s\n\n", strings.ReplaceAll(msg, "\n", " ")))
			continue
		}
		if err := cw.WriteString(fmt.Sprintf(
			"-- ----------------------------\n-- View: %s\n-- ----------------------------\n",
			rawView,
		)); err != nil {
			return DumpSQLResult{}, err
		}
		if opts.IncludeDrop {
			if err := cw.WriteString(fmt.Sprintf("DROP VIEW IF EXISTS %s;\n", refInDump)); err != nil {
				return DumpSQLResult{}, err
			}
		}
		for _, stmt := range ddls {
			if s := ensureTrailingSemicolon(stmt); s != "" {
				if err := cw.WriteString(s + "\n"); err != nil {
					return DumpSQLResult{}, err
				}
			}
		}
		if err := cw.WriteString("\n"); err != nil {
			return DumpSQLResult{}, err
		}
		viewsDumped++
	}

	if db.IsMySQLFamily(dbType) {
		if err := cw.WriteString("SET FOREIGN_KEY_CHECKS = 1;\n"); err != nil {
			return DumpSQLResult{}, err
		}
	}

	if err := cw.Flush(); err != nil {
		return DumpSQLResult{}, fmt.Errorf("failed to flush output file: %w", err)
	}
	if gzWriter != nil {
		if err := gzWriter.Close(); err != nil {
			return DumpSQLResult{}, fmt.Errorf("failed to close gzip stream: %w", err)
		}
	}
	if err := f.Close(); err != nil {
		return DumpSQLResult{}, fmt.Errorf("failed to close output file: %w", err)
	}
	if err := os.Rename(tmpPath, opts.Path); err != nil {
		_ = os.Remove(tmpPath)
		return DumpSQLResult{}, fmt.Errorf("failed to finalize output file: %w", err)
	}
	succeeded = true

	finalBytes := cw.n
	if st, statErr := os.Stat(opts.Path); statErr == nil {
		finalBytes = st.Size()
	}

	if onProgress != nil {
		onProgress(DumpSQLProgress{
			Phase:        "done",
			TableIndex:   totalObjects,
			TotalTables:  totalObjects,
			RowsWritten:  totalRows,
			BytesWritten: finalBytes,
		})
	}

	return DumpSQLResult{
		Path:         opts.Path,
		TablesDumped: tablesDumped,
		ViewsDumped:  viewsDumped,
		RowsWritten:  totalRows,
		BytesWritten: finalBytes,
		ElapsedMs:    time.Since(start).Milliseconds(),
		Warnings:     warnings,
	}, nil
}

func dumpTableDataToWriter(
	ctx context.Context,
	exec db.Executor,
	cw *countingWriter,
	dbType string,
	refForQuery string,
	refInDump string,
	batchSize int,
	maxRows int64,
	onRowProgress func(written int64),
) (int64, error) {
	querySQL := fmt.Sprintf("SELECT * FROM %s", refForQuery)
	if maxRows > 0 {
		switch dbType {
		case "sqlserver":
			querySQL = fmt.Sprintf("SELECT TOP %d * FROM %s", maxRows, refForQuery)
		case "oracle":
			querySQL = fmt.Sprintf("SELECT * FROM %s FETCH FIRST %d ROWS ONLY", refForQuery, maxRows)
		default:
			querySQL = fmt.Sprintf("SELECT * FROM %s LIMIT %d", refForQuery, maxRows)
		}
	}

	rows, err := exec.QueryContext(ctx, querySQL)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return 0, err
	}
	if len(cols) == 0 {
		return 0, nil
	}
	colTypes, _ := rows.ColumnTypes()
	colTypeNames := make([]string, len(cols))
	for i := range cols {
		if i < len(colTypes) && colTypes[i] != nil {
			colTypeNames[i] = colTypes[i].DatabaseTypeName()
		}
	}

	colList := joinColumnNames(cols, dbType)
	insertPrefix := fmt.Sprintf("INSERT INTO %s (%s) VALUES ", refInDump, colList)

	var written int64
	batchTuples := make([]string, 0, batchSize)
	flushBatch := func() error {
		if len(batchTuples) == 0 {
			return nil
		}
		var sb strings.Builder
		sb.WriteString(insertPrefix)
		if len(batchTuples) == 1 {
			sb.WriteString(batchTuples[0])
		} else {
			sb.WriteString("\n  ")
			sb.WriteString(strings.Join(batchTuples, ",\n  "))
		}
		sb.WriteString(";\n")
		batchTuples = batchTuples[:0]
		return cw.WriteString(sb.String())
	}

	values := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range values {
		ptrs[i] = &values[i]
	}

	var tupleBuf strings.Builder
	for rows.Next() {
		if written%200 == 0 {
			if err := ctx.Err(); err != nil {
				return written, err
			}
		}
		for i := range values {
			values[i] = nil
		}
		if err := rows.Scan(ptrs...); err != nil {
			return written, err
		}

		tupleBuf.Reset()
		tupleBuf.WriteByte('(')
		for i, val := range values {
			if i > 0 {
				tupleBuf.WriteString(", ")
			}
			tupleBuf.WriteString(dumpValueLiteral(val, dbType, colTypeNames[i]))
		}
		tupleBuf.WriteByte(')')
		batchTuples = append(batchTuples, tupleBuf.String())
		written++

		if len(batchTuples) >= batchSize {
			if err := flushBatch(); err != nil {
				return written, err
			}
			if onRowProgress != nil {
				onRowProgress(written)
			}
		}
		if maxRows > 0 && written >= maxRows {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return written, err
	}
	if err := flushBatch(); err != nil {
		return written, err
	}
	return written, nil
}
