package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"idblink/backend/db"
)

// BackupToolCheckRequest 检测备份工具请求
type BackupToolCheckRequest struct {
	DbType string `json:"db_type"`
}

// BackupToolCheckResponse 检测备份与恢复能力响应。
// 内置纯 Go 引擎对全部 SQL 数据库与 MongoDB 均开箱可用；同时探测系统 CLI（mysqldump / pg_dump / mysql / pg_restore / psql）。
type BackupToolCheckResponse struct {
	Available           bool   `json:"available"`
	Path                string `json:"path,omitempty"`
	BuiltinSupported    bool   `json:"builtin_supported"`
	CLIAvailable        bool   `json:"cli_available"`
	CLIPath             string `json:"cli_path,omitempty"`
	CLIToolName         string `json:"cli_tool_name,omitempty"`
	RestoreCLIAvailable bool   `json:"restore_cli_available"`
	RestoreCLIPath      string `json:"restore_cli_path,omitempty"`
	RestoreCLIToolName  string `json:"restore_cli_tool_name,omitempty"`
	DefaultExt          string `json:"default_ext,omitempty"`
	Error               string `json:"error,omitempty"`
}

// BackupRequest 旧 HTTP 备份请求（兼容现有接口）
type BackupRequest struct {
	ConnectionID     string   `json:"connection_id"`
	Database         string   `json:"database"`
	Tables           []string `json:"tables,omitempty"`
	IncludeStructure bool     `json:"include_structure"`
	IncludeData      bool     `json:"include_data"`
	IncludeDrop      bool     `json:"include_drop,omitempty"`
	Compress         bool     `json:"compress,omitempty"`
	Engine           string   `json:"engine,omitempty"` // auto | builtin | cli
	FilePath         string   `json:"file_path"`
}

// BackupOptions 增强备份参数（支持进度事件、取消、gzip 压缩、内置/CLI 双引擎）
type BackupOptions struct {
	ConnectionID     string   `json:"connection_id"`
	Database         string   `json:"database"`
	Tables           []string `json:"tables,omitempty"`
	IncludeStructure bool     `json:"include_structure"`
	IncludeData      bool     `json:"include_data"`
	IncludeDrop      bool     `json:"include_drop"`
	IncludeViews     bool     `json:"include_views"`
	Compress         bool     `json:"compress"`
	Engine           string   `json:"engine,omitempty"` // auto | builtin | cli
	FilePath         string   `json:"file_path"`
}

// BackupProgress 备份实时进度事件
type BackupProgress struct {
	Phase         string `json:"phase"` // preparing | running | done
	Current       int    `json:"current"`
	Total         int    `json:"total"`
	CurrentObject string `json:"current_object,omitempty"`
	RowsProcessed int64  `json:"rows_processed"`
	BytesWritten  int64  `json:"bytes_written"`
}

// BackupResult 备份完成结果摘要
type BackupResult struct {
	FilePath       string   `json:"file_path"`
	EngineUsed     string   `json:"engine_used"`
	TablesBackedUp int      `json:"tables_backed_up"`
	RowsWritten    int64    `json:"rows_written"`
	BytesWritten   int64    `json:"bytes_written"`
	ElapsedMs      int64    `json:"elapsed_ms"`
	Compressed     bool     `json:"compressed"`
	Warnings       []string `json:"warnings,omitempty"`
}

// RestoreRequest 旧 HTTP 恢复请求（兼容现有接口）
type RestoreRequest struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	FilePath     string `json:"file_path"`
	Engine       string `json:"engine,omitempty"`
	StopOnError  bool   `json:"stop_on_error,omitempty"`
	DropExisting bool   `json:"drop_existing,omitempty"`
}

// RestoreOptions 增强恢复参数
type RestoreOptions struct {
	ConnectionID string `json:"connection_id"`
	Database     string `json:"database"`
	FilePath     string `json:"file_path"`
	Engine       string `json:"engine,omitempty"` // auto | builtin | cli
	StopOnError  bool   `json:"stop_on_error"`
	DropExisting bool   `json:"drop_existing"`
}

// RestoreProgress 恢复实时进度事件
type RestoreProgress struct {
	Phase              string `json:"phase"` // preparing | running | done
	BytesRead          int64  `json:"bytes_read"`
	TotalBytes         int64  `json:"total_bytes"`
	StatementsExecuted int64  `json:"statements_executed"`
	StatementsFailed   int64  `json:"statements_failed"`
	CurrentObject      string `json:"current_object,omitempty"`
}

// RestoreResult 恢复完成结果摘要
type RestoreResult struct {
	EngineUsed         string   `json:"engine_used"`
	StatementsExecuted int64    `json:"statements_executed"`
	StatementsFailed   int64    `json:"statements_failed"`
	DocumentsRestored  int64    `json:"documents_restored,omitempty"`
	ElapsedMs          int64    `json:"elapsed_ms"`
	Warnings           []string `json:"warnings,omitempty"`
	Errors             []string `json:"errors,omitempty"`
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	k, err := c.r.Read(p)
	c.n += int64(k)
	return k, err
}

// isBackupSupportedType 判定数据库类型是否支持数据库级备份与恢复（全部 SQL 数据库 + MongoDB）。
func isBackupSupportedType(dbType string) bool {
	if db.IsMongoDB(dbType) {
		return true
	}
	if db.IsNoSQL(dbType) {
		return false
	}
	return dbType != ""
}

// findToolExecutable 在 PATH 及桌面打包版常见的 Homebrew / 系统安装目录中查找 CLI 工具。
// macOS 双击打开 .app 时默认 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，找不到 Homebrew 安装的工具。
func findToolExecutable(name string) string {
	if p, err := exec.LookPath(name); err == nil && p != "" {
		return p
	}
	var searchDirs []string
	switch runtime.GOOS {
	case "darwin":
		searchDirs = []string{
			"/opt/homebrew/bin",
			"/usr/local/bin",
			"/opt/homebrew/opt/mysql-client/bin",
			"/opt/homebrew/opt/mysql/bin",
			"/opt/homebrew/opt/mariadb/bin",
			"/opt/homebrew/opt/libpq/bin",
			"/opt/homebrew/opt/postgresql@17/bin",
			"/opt/homebrew/opt/postgresql@16/bin",
			"/opt/homebrew/opt/postgresql@15/bin",
			"/usr/local/opt/mysql-client/bin",
			"/usr/local/opt/libpq/bin",
			"/usr/local/mysql/bin",
			"/Applications/Postgres.app/Contents/Versions/latest/bin",
		}
	case "linux":
		searchDirs = []string{
			"/usr/local/bin",
			"/usr/bin",
			"/usr/lib/postgresql/17/bin",
			"/usr/lib/postgresql/16/bin",
			"/usr/lib/postgresql/15/bin",
		}
	case "windows":
		name = name + ".exe"
		searchDirs = []string{
			`C:\Program Files\MySQL\MySQL Server 8.4\bin`,
			`C:\Program Files\MySQL\MySQL Server 8.0\bin`,
			`C:\Program Files\PostgreSQL\17\bin`,
			`C:\Program Files\PostgreSQL\16\bin`,
			`C:\Program Files\PostgreSQL\15\bin`,
		}
	}
	for _, dir := range searchDirs {
		cand := filepath.Join(dir, name)
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	return ""
}

// inspectBackupCapability 检测某数据库类型的内置引擎与系统 CLI 可用情况。
func inspectBackupCapability(dbType string) BackupToolCheckResponse {
	if !isBackupSupportedType(dbType) {
		return BackupToolCheckResponse{
			Available:        false,
			BuiltinSupported: false,
			Error:            fmt.Sprintf("当前数据库类型 %s 暂不支持整库备份与恢复", dbType),
		}
	}

	resp := BackupToolCheckResponse{
		Available:        true,
		BuiltinSupported: true,
		DefaultExt:       ".sql",
	}
	if db.IsMongoDB(dbType) {
		resp.DefaultExt = ".json.gz"
		return resp
	}
	if dbType == "sqlite" {
		resp.DefaultExt = ".db"
		return resp
	}

	switch db.SQLFamily(dbType) {
	case "mysql":
		resp.CLIToolName = "mysqldump"
		resp.RestoreCLIToolName = "mysql"
		if p := findToolExecutable("mysqldump"); p != "" {
			resp.CLIAvailable = true
			resp.CLIPath = p
			resp.Path = p
		}
		if p := findToolExecutable("mysql"); p != "" {
			resp.RestoreCLIAvailable = true
			resp.RestoreCLIPath = p
		}
	case "postgresql":
		resp.CLIToolName = "pg_dump"
		resp.RestoreCLIToolName = "pg_restore"
		if p := findToolExecutable("pg_dump"); p != "" {
			resp.CLIAvailable = true
			resp.CLIPath = p
			resp.Path = p
		}
		if p := findToolExecutable("pg_restore"); p != "" {
			resp.RestoreCLIAvailable = true
			resp.RestoreCLIPath = p
		} else if p := findToolExecutable("psql"); p != "" {
			resp.RestoreCLIAvailable = true
			resp.RestoreCLIPath = p
			resp.RestoreCLIToolName = "psql"
		}
	}
	return resp
}

// CheckBackupTool 检测备份工具 HTTP handler
func (h *Handler) CheckBackupTool(w http.ResponseWriter, r *http.Request) {
	var req BackupToolCheckRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}

	resp := inspectBackupCapability(req.DbType)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func readFileMagic(path string, n int) []byte {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	buf := make([]byte, n)
	k, _ := io.ReadFull(f, buf)
	return buf[:k]
}

func isGzipFile(path string) bool {
	magic := readFileMagic(path, 2)
	return len(magic) == 2 && magic[0] == 0x1f && magic[1] == 0x8b
}

func isPGCustomDump(path string) bool {
	magic := readFileMagic(path, 5)
	return bytes.Equal(magic, []byte("PGDMP"))
}

func isSQLiteBinaryFile(path string) bool {
	magic := readFileMagic(path, 16)
	return bytes.Equal(magic, []byte("SQLite format 3\x00"))
}

// BackupToFile 执行数据库备份：支持内置纯 Go 引擎（全 SQL 家族 / SQLite / MongoDB，零外部依赖）
// 与可选的系统 CLI 引擎（mysqldump / pg_dump），统一使用 .part 临时文件原子落盘并支持取消。
func BackupToFile(
	ctx context.Context,
	mgr *db.Manager,
	opts BackupOptions,
	onProgress func(BackupProgress),
) (BackupResult, error) {
	if strings.TrimSpace(opts.FilePath) == "" {
		return BackupResult{}, errors.New("备份文件路径不能为空")
	}
	if !opts.IncludeStructure && !opts.IncludeData {
		return BackupResult{}, errors.New("请至少勾选「包含结构」或「包含数据」")
	}

	args, err := mgr.GetConnectArgs(opts.ConnectionID)
	if err != nil {
		return BackupResult{}, fmt.Errorf("connection not found: %w", err)
	}
	dbType := args.DbType
	if !isBackupSupportedType(dbType) {
		return BackupResult{}, fmt.Errorf("当前数据库类型 %s 不支持整库备份", dbType)
	}

	// 1. MongoDB 走内置 Extended JSON 无损归档引擎
	if db.IsMongoDB(dbType) {
		return backupMongoToFile(ctx, mgr, opts, onProgress)
	}

	// 2. SQLite 输出 .db / .sqlite / .sqlite3 时直接在线热备（VACUUM INTO）
	lowerPath := strings.ToLower(opts.FilePath)
	if dbType == "sqlite" && (strings.HasSuffix(lowerPath, ".db") || strings.HasSuffix(lowerPath, ".sqlite") || strings.HasSuffix(lowerPath, ".sqlite3")) {
		return backupSQLiteBinary(ctx, mgr, args, opts, onProgress)
	}

	// 3. 决定是否使用系统 CLI（仅显式选 cli，或 PG 输出 .dump/.backup 二进制格式时使用）
	engine := strings.ToLower(strings.TrimSpace(opts.Engine))
	if engine == "" {
		engine = "auto"
	}
	wantPGCustom := db.IsPostgresFamily(dbType) && (strings.HasSuffix(lowerPath, ".dump") || strings.HasSuffix(lowerPath, ".backup"))
	if engine == "cli" || (engine == "auto" && wantPGCustom) {
		return backupWithCLI(ctx, args, opts, wantPGCustom, onProgress)
	}

	// 4. 默认走内置纯 Go 流式 SQL 备份引擎（支持全部 SQL 家族 + Gzip 压缩 + 进度回调 + 取消）
	dumpOpts := DumpSQLOptions{
		ConnectionID:    opts.ConnectionID,
		Database:        opts.Database,
		Tables:          opts.Tables,
		IncludeDrop:     opts.IncludeDrop && opts.IncludeStructure,
		IncludeCreate:   opts.IncludeStructure,
		IncludeData:     opts.IncludeData,
		IncludeViews:    opts.IncludeViews && opts.IncludeStructure,
		BatchInsertSize: 100,
		Compress:        opts.Compress || strings.HasSuffix(lowerPath, ".gz"),
		Path:            opts.FilePath,
	}
	dumpRes, err := DumpDatabaseToFile(ctx, mgr, dumpOpts, func(p DumpSQLProgress) {
		if onProgress == nil {
			return
		}
		phase := p.Phase
		if phase == "dumping" {
			phase = "running"
		}
		onProgress(BackupProgress{
			Phase:         phase,
			Current:       p.TableIndex,
			Total:         p.TotalTables,
			CurrentObject: p.CurrentTable,
			RowsProcessed: p.RowsWritten,
			BytesWritten:  p.BytesWritten,
		})
	})
	if err != nil {
		return BackupResult{}, err
	}
	return BackupResult{
		FilePath:       dumpRes.Path,
		EngineUsed:     "builtin",
		TablesBackedUp: dumpRes.TablesDumped,
		RowsWritten:    dumpRes.RowsWritten,
		BytesWritten:   dumpRes.BytesWritten,
		ElapsedMs:      dumpRes.ElapsedMs,
		Compressed:     dumpOpts.Compress,
		Warnings:       dumpRes.Warnings,
	}, nil
}

func backupSQLiteBinary(
	ctx context.Context,
	mgr *db.Manager,
	args db.ConnectArgs,
	opts BackupOptions,
	onProgress func(BackupProgress),
) (BackupResult, error) {
	start := time.Now()
	if onProgress != nil {
		onProgress(BackupProgress{Phase: "preparing", CurrentObject: filepath.Base(opts.FilePath)})
	}
	if dir := filepath.Dir(opts.FilePath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return BackupResult{}, fmt.Errorf("创建目录失败: %w", err)
		}
	}
	tmpPath := opts.FilePath + ".part"
	_ = os.Remove(tmpPath)

	pool, err := mgr.GetPool(opts.ConnectionID)
	if err != nil {
		return BackupResult{}, err
	}

	// SQLite 3.27+ 支持 VACUUM INTO 生成事务一致性热备快照
	escaped := strings.ReplaceAll(tmpPath, "'", "''")
	if _, err := pool.DB().ExecContext(ctx, fmt.Sprintf("VACUUM INTO '%s'", escaped)); err != nil {
		// 退化为直接复制数据库文件（排除内存库）
		srcPath := args.Database
		if srcPath == "" {
			srcPath = args.Host
		}
		if srcPath == "" || srcPath == ":memory:" {
			return BackupResult{}, fmt.Errorf("SQLite 备份失败: %w", err)
		}
		if copyErr := copyFileAtomic(srcPath, tmpPath); copyErr != nil {
			_ = os.Remove(tmpPath)
			return BackupResult{}, fmt.Errorf("SQLite 备份失败: %v (fallback: %w)", err, copyErr)
		}
	}

	if err := os.Rename(tmpPath, opts.FilePath); err != nil {
		_ = os.Remove(tmpPath)
		return BackupResult{}, fmt.Errorf("保存备份文件失败: %w", err)
	}

	var size int64
	if st, err := os.Stat(opts.FilePath); err == nil {
		size = st.Size()
	}
	if onProgress != nil {
		onProgress(BackupProgress{Phase: "done", Current: 1, Total: 1, BytesWritten: size})
	}
	return BackupResult{
		FilePath:       opts.FilePath,
		EngineUsed:     "builtin",
		TablesBackedUp: 1,
		BytesWritten:   size,
		ElapsedMs:      time.Since(start).Milliseconds(),
		Compressed:     false,
	}, nil
}

func copyFileAtomic(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}

func backupWithCLI(
	ctx context.Context,
	args db.ConnectArgs,
	opts BackupOptions,
	pgCustom bool,
	onProgress func(BackupProgress),
) (BackupResult, error) {
	cap := inspectBackupCapability(args.DbType)
	if !cap.CLIAvailable || cap.CLIPath == "" {
		return BackupResult{}, fmt.Errorf("未找到系统备份工具 %s，请安装后重试或改用「内置纯 Go 引擎」", cap.CLIToolName)
	}
	if dir := filepath.Dir(opts.FilePath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return BackupResult{}, fmt.Errorf("创建目录失败: %w", err)
		}
	}

	start := time.Now()
	if onProgress != nil {
		onProgress(BackupProgress{Phase: "preparing", CurrentObject: cap.CLIToolName})
	}

	var cmd *exec.Cmd
	compressed := !pgCustom && (opts.Compress || strings.HasSuffix(strings.ToLower(opts.FilePath), ".gz"))

	switch db.SQLFamily(args.DbType) {
	case "mysql":
		cmdArgs := []string{
			fmt.Sprintf("-h%s", args.Host),
			fmt.Sprintf("-P%d", args.Port),
			fmt.Sprintf("-u%s", args.Username),
			"--single-transaction",
			"--quick",
		}
		if !opts.IncludeData {
			cmdArgs = append(cmdArgs, "--no-data")
		}
		if !opts.IncludeStructure {
			cmdArgs = append(cmdArgs, "--no-create-info")
		}
		if opts.IncludeDrop && opts.IncludeStructure {
			cmdArgs = append(cmdArgs, "--add-drop-table")
		}
		cmdArgs = append(cmdArgs, opts.Database)
		cmdArgs = append(cmdArgs, opts.Tables...)
		cmd = exec.CommandContext(ctx, cap.CLIPath, cmdArgs...)
		if args.Password != "" {
			cmd.Env = append(os.Environ(), "MYSQL_PWD="+args.Password)
		}
	case "postgresql":
		cmdArgs := []string{
			fmt.Sprintf("-h%s", args.Host),
			fmt.Sprintf("-p%d", args.Port),
			fmt.Sprintf("-U%s", args.Username),
			fmt.Sprintf("-d%s", opts.Database),
		}
		if pgCustom {
			cmdArgs = append(cmdArgs, "-Fc")
		} else {
			cmdArgs = append(cmdArgs, "-Fp")
			if opts.IncludeDrop && opts.IncludeStructure {
				cmdArgs = append(cmdArgs, "--clean", "--if-exists")
			}
		}
		if !opts.IncludeData {
			cmdArgs = append(cmdArgs, "--schema-only")
		}
		if !opts.IncludeStructure {
			cmdArgs = append(cmdArgs, "--data-only")
		}
		for _, t := range opts.Tables {
			cmdArgs = append(cmdArgs, "-t", t)
		}
		cmd = exec.CommandContext(ctx, cap.CLIPath, cmdArgs...)
		if args.Password != "" {
			cmd.Env = append(os.Environ(), "PGPASSWORD="+args.Password)
		}
	default:
		return BackupResult{}, fmt.Errorf("数据库 %s 不支持系统 CLI 备份，请使用内置引擎", args.DbType)
	}

	tmpPath := opts.FilePath + ".part"
	outFile, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return BackupResult{}, fmt.Errorf("创建备份文件失败: %w", err)
	}
	var gz *gzip.Writer
	var dest io.Writer = outFile
	if compressed {
		gz = gzip.NewWriter(outFile)
		dest = gz
	}
	succeeded := false
	defer func() {
		if !succeeded {
			if gz != nil {
				_ = gz.Close()
			}
			_ = outFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	cmd.Stdout = dest
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if onProgress != nil {
		onProgress(BackupProgress{Phase: "running", Current: 0, Total: 1, CurrentObject: opts.Database})
	}
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return BackupResult{}, errors.New("备份已取消")
		}
		return BackupResult{}, fmt.Errorf("CLI 备份失败: %v %s", err, strings.TrimSpace(stderrBuf.String()))
	}

	if gz != nil {
		if err := gz.Close(); err != nil {
			return BackupResult{}, err
		}
	}
	if err := outFile.Close(); err != nil {
		return BackupResult{}, err
	}
	if err := os.Rename(tmpPath, opts.FilePath); err != nil {
		return BackupResult{}, err
	}
	succeeded = true

	var size int64
	if st, err := os.Stat(opts.FilePath); err == nil {
		size = st.Size()
	}
	if onProgress != nil {
		onProgress(BackupProgress{Phase: "done", Current: 1, Total: 1, BytesWritten: size})
	}
	return BackupResult{
		FilePath:       opts.FilePath,
		EngineUsed:     "cli",
		TablesBackedUp: len(opts.Tables),
		BytesWritten:   size,
		ElapsedMs:      time.Since(start).Milliseconds(),
		Compressed:     compressed || pgCustom,
	}, nil
}

// RestoreFromFile 执行数据库恢复：自动识别 .sql / .sql.gz / PG .dump / SQLite .db / MongoDB .json(.gz)，
// 支持内置纯 Go 引擎（单连接粘滞会话执行，保障 USE / SET FOREIGN_KEY_CHECKS 生效）与系统 CLI。
func RestoreFromFile(
	ctx context.Context,
	mgr *db.Manager,
	opts RestoreOptions,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	if strings.TrimSpace(opts.FilePath) == "" {
		return RestoreResult{}, errors.New("备份文件路径不能为空")
	}
	stat, err := os.Stat(opts.FilePath)
	if err != nil {
		return RestoreResult{}, fmt.Errorf("备份文件不存在: %w", err)
	}
	if stat.IsDir() {
		return RestoreResult{}, errors.New("所选路径是目录而非备份文件")
	}

	args, err := mgr.GetConnectArgs(opts.ConnectionID)
	if err != nil {
		return RestoreResult{}, fmt.Errorf("connection not found: %w", err)
	}
	dbType := args.DbType
	if !isBackupSupportedType(dbType) {
		return RestoreResult{}, fmt.Errorf("当前数据库类型 %s 不支持恢复", dbType)
	}

	// 1. MongoDB 归档恢复
	if db.IsMongoDB(dbType) {
		return restoreMongoFromFile(ctx, mgr, opts, onProgress)
	}

	// 2. SQLite 二进制数据库文件直接恢复
	if dbType == "sqlite" && isSQLiteBinaryFile(opts.FilePath) {
		return restoreSQLiteBinary(ctx, mgr, args, opts, stat.Size(), onProgress)
	}

	// 3. PostgreSQL custom 二进制归档（魔数 PGDMP）必须用 pg_restore
	if db.IsPostgresFamily(dbType) && isPGCustomDump(opts.FilePath) {
		return restorePGCustomCLI(ctx, args, opts, stat.Size(), onProgress)
	}

	// 4. 显式要求系统 CLI 时使用 mysql / psql
	engine := strings.ToLower(strings.TrimSpace(opts.Engine))
	if engine == "cli" {
		return restoreSQLWithCLI(ctx, args, opts, stat.Size(), onProgress)
	}

	// 5. 默认使用内置纯 Go 流式 SQL 恢复引擎（支持 .sql 与 .sql.gz，跨平台零依赖）
	return restoreSQLBuiltin(ctx, mgr, dbType, opts, stat.Size(), onProgress)
}

func restoreSQLiteBinary(
	ctx context.Context,
	mgr *db.Manager,
	args db.ConnectArgs,
	opts RestoreOptions,
	totalBytes int64,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	start := time.Now()
	targetPath := args.Database
	if targetPath == "" {
		targetPath = args.Host
	}
	if targetPath == "" || targetPath == ":memory:" {
		return RestoreResult{}, errors.New("内存 SQLite 数据库不支持二进制文件恢复，请使用 .sql 脚本恢复")
	}
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "preparing", TotalBytes: totalBytes, CurrentObject: filepath.Base(targetPath)})
	}

	// 先断开连接释放文件句柄，安全替换后再重连
	_ = mgr.Disconnect(opts.ConnectionID)

	bakPath := targetPath + ".restore.bak"
	hadOrig := false
	if _, err := os.Stat(targetPath); err == nil {
		if err := os.Rename(targetPath, bakPath); err != nil {
			_ = mgr.Connect(opts.ConnectionID, args)
			return RestoreResult{}, fmt.Errorf("备份原 SQLite 文件失败: %w", err)
		}
		hadOrig = true
		_ = os.Remove(targetPath + "-wal")
		_ = os.Remove(targetPath + "-shm")
	}

	if err := copyFileAtomic(opts.FilePath, targetPath); err != nil {
		if hadOrig {
			_ = os.Rename(bakPath, targetPath)
		}
		_ = mgr.Connect(opts.ConnectionID, args)
		return RestoreResult{}, fmt.Errorf("写入 SQLite 文件失败: %w", err)
	}
	if hadOrig {
		_ = os.Remove(bakPath)
	}

	if err := mgr.Connect(opts.ConnectionID, args); err != nil {
		return RestoreResult{}, fmt.Errorf("恢复后重新连接 SQLite 失败: %w", err)
	}
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "done", BytesRead: totalBytes, TotalBytes: totalBytes, StatementsExecuted: 1})
	}
	return RestoreResult{
		EngineUsed:         "builtin",
		StatementsExecuted: 1,
		ElapsedMs:          time.Since(start).Milliseconds(),
	}, nil
}

func restoreSQLBuiltin(
	ctx context.Context,
	mgr *db.Manager,
	dbType string,
	opts RestoreOptions,
	totalBytes int64,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	pool, err := mgr.GetPool(opts.ConnectionID)
	if err != nil {
		return RestoreResult{}, err
	}
	sqlDB := pool.DB()
	if db.IsPostgresFamily(dbType) && opts.Database != "" {
		sqlDB, err = mgr.GetWithDatabase(opts.ConnectionID, opts.Database)
		if err != nil {
			return RestoreResult{}, err
		}
	}

	// 独占一条物理连接：确保 USE db、SET FOREIGN_KEY_CHECKS=0、SET search_path 等会话状态在整份脚本内持续生效
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return RestoreResult{}, fmt.Errorf("获取数据库连接失败: %w", err)
	}
	defer conn.Close()

	if db.IsMySQLFamily(dbType) && opts.Database != "" {
		if _, err := conn.ExecContext(ctx, "USE "+quoteIdent(opts.Database, dbType)); err != nil {
			return RestoreResult{}, fmt.Errorf("切换目标库 %s 失败: %w", opts.Database, err)
		}
	}

	f, err := os.Open(opts.FilePath)
	if err != nil {
		return RestoreResult{}, err
	}
	defer f.Close()

	cr := &countingReader{r: f}
	var src io.Reader = cr
	if isGzipFile(opts.FilePath) {
		gz, err := gzip.NewReader(cr)
		if err != nil {
			return RestoreResult{}, fmt.Errorf("解压 gzip 备份文件失败: %w", err)
		}
		defer gz.Close()
		src = gz
	}

	start := time.Now()
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "preparing", TotalBytes: totalBytes})
	}

	var executed int64
	var failed int64
	var errList []string
	var lastEmit time.Time

	execStmt := func(conn *sql.Conn, stmt string) error {
		_, err := conn.ExecContext(ctx, stmt)
		return err
	}

	streamErr := streamSQLStatements(src, dbType, func(stmt string, _ int64) error {
		if err := ctx.Err(); err != nil {
			return errors.New("恢复已取消")
		}
		if err := execStmt(conn, stmt); err != nil {
			failed++
			snippet := strings.ReplaceAll(stmt, "\n", " ")
			if len(snippet) > 80 {
				snippet = snippet[:80] + "..."
			}
			errMsg := fmt.Sprintf("#%d (%s): %v", executed+failed, snippet, err)
			if len(errList) < 20 {
				errList = append(errList, errMsg)
			}
			if opts.StopOnError {
				return fmt.Errorf("执行第 %d 条语句失败: %w", executed+failed, err)
			}
		} else {
			executed++
		}
		if onProgress != nil && time.Since(lastEmit) >= 120*time.Millisecond {
			lastEmit = time.Now()
			onProgress(RestoreProgress{
				Phase:              "running",
				BytesRead:          cr.n,
				TotalBytes:         totalBytes,
				StatementsExecuted: executed,
				StatementsFailed:   failed,
			})
		}
		return nil
	})
	if streamErr != nil {
		return RestoreResult{
			EngineUsed:         "builtin",
			StatementsExecuted: executed,
			StatementsFailed:   failed,
			ElapsedMs:          time.Since(start).Milliseconds(),
			Errors:             errList,
		}, streamErr
	}

	if onProgress != nil {
		onProgress(RestoreProgress{
			Phase:              "done",
			BytesRead:          totalBytes,
			TotalBytes:         totalBytes,
			StatementsExecuted: executed,
			StatementsFailed:   failed,
		})
	}
	return RestoreResult{
		EngineUsed:         "builtin",
		StatementsExecuted: executed,
		StatementsFailed:   failed,
		ElapsedMs:          time.Since(start).Milliseconds(),
		Errors:             errList,
	}, nil
}

func restorePGCustomCLI(
	ctx context.Context,
	args db.ConnectArgs,
	opts RestoreOptions,
	totalBytes int64,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	toolPath := findToolExecutable("pg_restore")
	if toolPath == "" {
		return RestoreResult{}, errors.New("该文件为 PostgreSQL Custom 二进制归档（PGDMP），需要安装 pg_restore 才能恢复")
	}
	start := time.Now()
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "running", TotalBytes: totalBytes, CurrentObject: "pg_restore"})
	}
	cmdArgs := []string{
		fmt.Sprintf("-h%s", args.Host),
		fmt.Sprintf("-p%d", args.Port),
		fmt.Sprintf("-U%s", args.Username),
		fmt.Sprintf("-d%s", opts.Database),
		"--no-owner",
		"--no-privileges",
	}
	if opts.DropExisting {
		cmdArgs = append(cmdArgs, "--clean", "--if-exists")
	}
	if opts.StopOnError {
		cmdArgs = append(cmdArgs, "--exit-on-error")
	}
	cmdArgs = append(cmdArgs, opts.FilePath)
	cmd := exec.CommandContext(ctx, toolPath, cmdArgs...)
	if args.Password != "" {
		cmd.Env = append(os.Environ(), "PGPASSWORD="+args.Password)
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return RestoreResult{}, errors.New("恢复已取消")
		}
		return RestoreResult{}, fmt.Errorf("pg_restore 失败: %v %s", err, strings.TrimSpace(stderrBuf.String()))
	}
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "done", BytesRead: totalBytes, TotalBytes: totalBytes, StatementsExecuted: 1})
	}
	return RestoreResult{
		EngineUsed:         "cli",
		StatementsExecuted: 1,
		ElapsedMs:          time.Since(start).Milliseconds(),
	}, nil
}

func restoreSQLWithCLI(
	ctx context.Context,
	args db.ConnectArgs,
	opts RestoreOptions,
	totalBytes int64,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	var toolName string
	switch db.SQLFamily(args.DbType) {
	case "mysql":
		toolName = "mysql"
	case "postgresql":
		toolName = "psql"
	default:
		return RestoreResult{}, fmt.Errorf("数据库 %s 不支持系统 CLI 恢复，请使用内置引擎", args.DbType)
	}
	toolPath := findToolExecutable(toolName)
	if toolPath == "" {
		return RestoreResult{}, fmt.Errorf("未找到系统恢复工具 %s，请安装后重试或改用「内置纯 Go 引擎」", toolName)
	}

	f, err := os.Open(opts.FilePath)
	if err != nil {
		return RestoreResult{}, err
	}
	defer f.Close()

	var src io.Reader = f
	if isGzipFile(opts.FilePath) {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return RestoreResult{}, fmt.Errorf("解压 gzip 备份文件失败: %w", err)
		}
		defer gz.Close()
		src = gz
	}

	start := time.Now()
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "running", TotalBytes: totalBytes, CurrentObject: toolName})
	}

	var cmd *exec.Cmd
	switch db.SQLFamily(args.DbType) {
	case "mysql":
		cmdArgs := []string{
			fmt.Sprintf("-h%s", args.Host),
			fmt.Sprintf("-P%d", args.Port),
			fmt.Sprintf("-u%s", args.Username),
		}
		if !opts.StopOnError {
			cmdArgs = append(cmdArgs, "--force")
		}
		cmdArgs = append(cmdArgs, opts.Database)
		cmd = exec.CommandContext(ctx, toolPath, cmdArgs...)
		if args.Password != "" {
			cmd.Env = append(os.Environ(), "MYSQL_PWD="+args.Password)
		}
	case "postgresql":
		cmdArgs := []string{
			fmt.Sprintf("-h%s", args.Host),
			fmt.Sprintf("-p%d", args.Port),
			fmt.Sprintf("-U%s", args.Username),
			fmt.Sprintf("-d%s", opts.Database),
		}
		if opts.StopOnError {
			cmdArgs = append(cmdArgs, "-v", "ON_ERROR_STOP=1")
		}
		cmd = exec.CommandContext(ctx, toolPath, cmdArgs...)
		if args.Password != "" {
			cmd.Env = append(os.Environ(), "PGPASSWORD="+args.Password)
		}
	}
	cmd.Stdin = src
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return RestoreResult{}, errors.New("恢复已取消")
		}
		return RestoreResult{}, fmt.Errorf("%s 恢复失败: %v %s", toolName, err, strings.TrimSpace(stderrBuf.String()))
	}
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "done", BytesRead: totalBytes, TotalBytes: totalBytes, StatementsExecuted: 1})
	}
	return RestoreResult{
		EngineUsed:         "cli",
		StatementsExecuted: 1,
		ElapsedMs:          time.Since(start).Milliseconds(),
	}, nil
}

// Backup 执行备份 HTTP handler（兼容旧调用路径，默认走内置/自动引擎）
func (h *Handler) Backup(w http.ResponseWriter, r *http.Request) {
	var req BackupRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	res, err := BackupToFile(r.Context(), h.mgr, BackupOptions{
		ConnectionID:     req.ConnectionID,
		Database:         req.Database,
		Tables:           req.Tables,
		IncludeStructure: req.IncludeStructure,
		IncludeData:      req.IncludeData,
		IncludeDrop:      req.IncludeDrop,
		IncludeViews:     req.IncludeStructure,
		Compress:         req.Compress,
		Engine:           req.Engine,
		FilePath:         req.FilePath,
	}, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

// Restore 执行恢复 HTTP handler（兼容旧调用路径）
func (h *Handler) Restore(w http.ResponseWriter, r *http.Request) {
	var req RestoreRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, "invalid request body")
		return
	}
	res, err := RestoreFromFile(r.Context(), h.mgr, RestoreOptions{
		ConnectionID: req.ConnectionID,
		Database:     req.Database,
		FilePath:     req.FilePath,
		Engine:       req.Engine,
		StopOnError:  req.StopOnError,
		DropExisting: req.DropExisting,
	}, nil)
	if err != nil {
		writeJSONError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}
