package backend

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// ==================== 诊断日志 ====================
//
// 打包版没有终端，slog / 标准库 log 的输出原本全部丢失，出问题只能靠截图猜。
// 这里把两路输出同时写到 stderr 和数据目录下的滚动文件：
//
//	<数据目录>/logs/idblink-2006-01-02.log   当天日志；单文件超过 maxLogBytes 切到 .1/.2…
//
// 约定：不记录连接密码、API Key、对话内容；请求体一律不落盘。
// 保留 maxLogFiles 个文件、keepLogDays 天，先到者为准。
// IDBLINK_LOG_LEVEL=debug 可打开 debug 级别（逐次接口调用、事务操作）。

const (
	logBaseName  = "idblink"
	maxLogBytes  = 8 << 20 // 单文件 8MB
	maxLogFiles  = 10
	maxLogSeq    = 1000 // 当天文件序号的上限，到顶后覆盖最后一个文件
	keepLogDays  = 14
	slowAPIMilli = 3000 // 超过 3 秒的接口调用单独记一条 Info
	// 只为取 error 字段而整体解析响应时的体积上限：失败的响应都很小，
	// 全库列清单这类大响应（都是成功的）不必再解析一遍
	maxLoggedErrorBody = 64 << 10

	maxAppLogBatch   = 200  // 前端单次上报条数上限
	maxAppLogMessage = 4000 // 单条前端消息字符上限
	maxAppLogStack   = 8000 // 单条前端堆栈字符上限
)

// rollingWriter 按天 + 按大小滚动的日志文件写入器。
type rollingWriter struct {
	dir      string
	maxBytes int64
	maxFiles int
	keepDays int
	// 当天文件序号的上限（测试会调小）
	maxSeq int

	mu   sync.Mutex
	f    *os.File
	day  string
	seq  int
	size int64
}

func newRollingWriter(dir string, maxBytes int64, maxFiles, keepDays int) (*rollingWriter, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create log dir: %w", err)
	}
	return &rollingWriter{dir: dir, maxBytes: maxBytes, maxFiles: maxFiles, keepDays: keepDays, maxSeq: maxLogSeq}, nil
}

func (w *rollingWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	day := time.Now().Format("2006-01-02")
	if w.f == nil || w.day != day || w.size+int64(len(p)) > w.maxBytes {
		if err := w.openLocked(day, len(p)); err != nil {
			return 0, err
		}
	}
	n, err := w.f.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *rollingWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.f == nil {
		return nil
	}
	err := w.f.Close()
	w.f = nil
	return err
}

// openLocked 打开当天第 seq 个文件。同一天内重启时沿用已有文件（追加）；
// 候选文件已存在且装不下本次写入时顺延到下一个序号。
func (w *rollingWriter) openLocked(day string, next int) error {
	if day != w.day {
		w.day = day
		w.seq = 0
	}
	if w.f != nil {
		_ = w.f.Close()
		w.f = nil
	}
	for {
		name := filepath.Join(w.dir, fmt.Sprintf("%s-%s.log", logBaseName, day))
		if w.seq > 0 {
			name = filepath.Join(w.dir, fmt.Sprintf("%s-%s.%d.log", logBaseName, day, w.seq))
		}
		size := int64(0)
		if info, err := os.Stat(name); err == nil {
			size = info.Size()
		}
		flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
		switch {
		case size == 0, size+int64(next) <= w.maxBytes:
			// 装得下（空文件总是先收下第一条，哪怕这一条比上限还大）
		case w.seq >= w.maxSeq:
			// 序号已经封顶还装不下：覆盖这个文件。不能再顺延——那样会在这里原地打转，
			// 还一直占着锁，之后所有写日志的调用都会卡住
			flags = os.O_CREATE | os.O_WRONLY | os.O_TRUNC
			size = 0
		default:
			w.seq++
			continue
		}
		f, err := os.OpenFile(name, flags, 0o644)
		if err != nil {
			return fmt.Errorf("open log file: %w", err)
		}
		w.f = f
		w.size = size
		w.cleanupLocked()
		return nil
	}
}

// cleanupLocked 清理过期/超量的旧日志（当前打开的文件除外）。
func (w *rollingWriter) cleanupLocked() {
	entries, err := os.ReadDir(w.dir)
	if err != nil {
		return
	}
	type oldFile struct {
		path    string
		modTime time.Time
	}
	var olds []oldFile
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), logBaseName+"-") || !strings.HasSuffix(e.Name(), ".log") {
			continue
		}
		if w.f != nil && e.Name() == filepath.Base(w.f.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		olds = append(olds, oldFile{filepath.Join(w.dir, e.Name()), info.ModTime()})
	}
	// 新的在前
	sort.SliceStable(olds, func(i, j int) bool { return olds[i].modTime.After(olds[j].modTime) })
	cutoff := time.Now().AddDate(0, 0, -w.keepDays)
	// 当前文件占 1 个名额
	keep := w.maxFiles - 1
	for i, o := range olds {
		if o.modTime.Before(cutoff) || i >= keep {
			_ = os.Remove(o.path)
		}
	}
}

// appLogLevel 动态诊断日志级别（默认 Info，支持运行时切换为 Debug 且无需重启）。
var appLogLevel = new(slog.LevelVar)

// InitAppLogging 在创建 Wails 应用之前调用一次（GUI 模式）。
// 初始化诊断日志并返回应交给 application.Options.Logger 的 logger。
// 任何失败都只降级为「仅 stderr」，绝不阻塞启动。
func InitAppLogging(dataDir string) *slog.Logger {
	if strings.EqualFold(os.Getenv("IDBLINK_LOG_LEVEL"), "debug") {
		appLogLevel.Set(slog.LevelDebug)
	} else {
		appLogLevel.Set(slog.LevelInfo)
	}
	out := io.Writer(os.Stderr)
	logDir := LogDirFor(dataDir)
	sink, err := newRollingWriter(logDir, maxLogBytes, maxLogFiles, keepLogDays)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[log] 诊断日志未启用（%v），仅输出到标准错误\n", err)
	} else {
		out = io.MultiWriter(os.Stderr, sink)
	}
	logger := slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: appLogLevel}))
	slog.SetDefault(logger)
	// 标准库 log（net/http 等运行时组件的错误走这里）同样落盘，保持原始行格式
	log.SetOutput(out)
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	appLogSink = sink

	mode := "prod"
	if isDevMode() {
		mode = "dev"
	}
	slog.Info("iDBLink starting",
		"version", AppVersion, "mode", mode, "os", runtime.GOOS, "arch", runtime.GOARCH,
		"go", runtime.Version(), "pid", os.Getpid(), "data_dir", dataDir, "log_dir", logDir)
	return logger
}

// applyStoredLogLevel 启动打开存储后恢复用户持久化的日志级别（环境变量优先）。
func applyStoredLogLevel(storage *Storage) {
	if storage == nil || os.Getenv("IDBLINK_LOG_LEVEL") != "" {
		return
	}
	val, found, err := storage.GetAppConfig("log_level")
	if err != nil || !found {
		return
	}
	if strings.EqualFold(strings.TrimSpace(val), "debug") {
		appLogLevel.Set(slog.LevelDebug)
	} else {
		appLogLevel.Set(slog.LevelInfo)
	}
}

// GetLogLevel 返回当前诊断日志级别（"info" 或 "debug"）。
func (a *App) GetLogLevel() string {
	if appLogLevel.Level() <= slog.LevelDebug {
		return "debug"
	}
	return "info"
}

// SetLogLevel 运行时动态切换诊断日志级别并持久化。
func (a *App) SetLogLevel(level string) error {
	normalized := strings.ToLower(strings.TrimSpace(level))
	switch normalized {
	case "debug":
		appLogLevel.Set(slog.LevelDebug)
	case "info", "":
		normalized = "info"
		appLogLevel.Set(slog.LevelInfo)
	default:
		return fmt.Errorf("unsupported log level: %s", level)
	}
	if a.storage != nil {
		if err := a.storage.SetAppConfig("log_level", normalized); err != nil {
			return err
		}
	}
	slog.Info("diagnostic log level changed", "level", normalized)
	return nil
}

// LogFileInfo 日志目录中的单个日志文件元信息。
type LogFileInfo struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime string `json:"mod_time"`
	Active  bool   `json:"active"`
}

// ReadLogFileRequest 读取诊断日志文件的筛选参数。
type ReadLogFileRequest struct {
	Filename string `json:"filename,omitempty"`
	Level    string `json:"level,omitempty"`   // all | ERROR | WARN | INFO | DEBUG
	Keyword  string `json:"keyword,omitempty"` // 不区分大小写关键字
	Limit    int    `json:"limit,omitempty"`   // 返回最新匹配条数（默认 300，上限 2000）
}

// LogLineEntry 解析后的单行诊断日志。
type LogLineEntry struct {
	LineNo    int    `json:"line_no"`
	Timestamp string `json:"timestamp"`
	Level     string `json:"level"`
	Message   string `json:"message"`
	Raw       string `json:"raw"`
}

// ReadLogFileResult 读取诊断日志文件的响应。
type ReadLogFileResult struct {
	Filename     string         `json:"filename"`
	FileSize     int64          `json:"file_size"`
	TotalLines   int            `json:"total_lines"`
	MatchedLines int            `json:"matched_lines"`
	Truncated    bool           `json:"truncated"`
	Entries      []LogLineEntry `json:"entries"`
}

func isValidLogFilename(name string) bool {
	if name == "" || strings.ContainsAny(name, `/\`) || strings.Contains(name, "..") {
		return false
	}
	if filepath.Base(name) != name {
		return false
	}
	return strings.HasPrefix(name, logBaseName+"-") && strings.HasSuffix(name, ".log")
}

func activeLogFileName() string {
	sink := appLogSink
	if sink == nil {
		return ""
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	if sink.f == nil {
		return ""
	}
	return filepath.Base(sink.f.Name())
}

// ListLogFiles 列出诊断日志目录中全部日志文件（最新在前）。仅限前端 Wails 绑定。
func (a *App) ListLogFiles() ([]LogFileInfo, error) {
	dir := a.GetLogFolderPath()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []LogFileInfo{}, nil
		}
		return nil, err
	}
	activeName := activeLogFileName()
	type item struct {
		info    LogFileInfo
		modTime time.Time
	}
	var items []item
	for _, e := range entries {
		if e.IsDir() || !isValidLogFilename(e.Name()) {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, item{
			info: LogFileInfo{
				Name:    e.Name(),
				Size:    fi.Size(),
				ModTime: fi.ModTime().UTC().Format(time.RFC3339),
				Active:  e.Name() == activeName,
			},
			modTime: fi.ModTime(),
		})
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].info.Active != items[j].info.Active {
			return items[i].info.Active
		}
		return items[i].modTime.After(items[j].modTime)
	})
	out := make([]LogFileInfo, 0, len(items))
	for _, it := range items {
		out = append(out, it.info)
	}
	return out, nil
}

// ReadLogFile 按级别与关键字筛选读取诊断日志文件尾部记录。仅限前端 Wails 绑定（严禁暴露给 MCP）。
func (a *App) ReadLogFile(req ReadLogFileRequest) (ReadLogFileResult, error) {
	dir := a.GetLogFolderPath()
	filename := strings.TrimSpace(req.Filename)
	if filename == "" {
		files, err := a.ListLogFiles()
		if err != nil {
			return ReadLogFileResult{}, err
		}
		if len(files) == 0 {
			return ReadLogFileResult{Entries: []LogLineEntry{}}, nil
		}
		filename = files[0].Name
	}
	if !isValidLogFilename(filename) {
		return ReadLogFileResult{}, fmt.Errorf("invalid log filename: %q", filename)
	}
	fullPath := filepath.Join(dir, filename)
	fi, err := os.Stat(fullPath)
	if err != nil {
		return ReadLogFileResult{}, err
	}

	limit := req.Limit
	if limit <= 0 {
		limit = 300
	}
	if limit > 2000 {
		limit = 2000
	}
	levelFilter := strings.ToUpper(strings.TrimSpace(req.Level))
	if levelFilter == "ALL" {
		levelFilter = ""
	}
	keyword := strings.ToLower(strings.TrimSpace(req.Keyword))

	f, err := os.Open(fullPath)
	if err != nil {
		return ReadLogFileResult{}, err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	// 单行诊断日志可能携带前端堆栈（上限 8KB+），提高 scanner 缓冲区避免 ErrTooLong
	scanner.Buffer(make([]byte, 64*1024), 512*1024)

	ring := make([]LogLineEntry, 0, limit)
	totalLines := 0
	matchedLines := 0
	for scanner.Scan() {
		raw := scanner.Text()
		totalLines++
		if strings.TrimSpace(raw) == "" {
			continue
		}
		entry := parseLogLine(totalLines, raw)
		if levelFilter != "" && entry.Level != levelFilter {
			continue
		}
		if keyword != "" && !strings.Contains(strings.ToLower(raw), keyword) {
			continue
		}
		matchedLines++
		if len(ring) < limit {
			ring = append(ring, entry)
		} else {
			copy(ring, ring[1:])
			ring[limit-1] = entry
		}
	}
	if err := scanner.Err(); err != nil {
		return ReadLogFileResult{}, err
	}
	return ReadLogFileResult{
		Filename:     filename,
		FileSize:     fi.Size(),
		TotalLines:   totalLines,
		MatchedLines: matchedLines,
		Truncated:    matchedLines > limit,
		Entries:      ring,
	}, nil
}

// ClearOldLogFiles 清理除当前活跃文件外的历史诊断日志文件，返回清理数量。
func (a *App) ClearOldLogFiles() (int, error) {
	dir := a.GetLogFolderPath()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	activeName := activeLogFileName()
	removed := 0
	for _, e := range entries {
		if e.IsDir() || !isValidLogFilename(e.Name()) || e.Name() == activeName {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err == nil {
			removed++
		}
	}
	return removed, nil
}

// parseLogLine 解析 slog TextHandler（time=... level=... msg=...）和标准库 log 行。
func parseLogLine(lineNo int, raw string) LogLineEntry {
	entry := LogLineEntry{
		LineNo:  lineNo,
		Level:   "INFO",
		Message: raw,
		Raw:     raw,
	}
	if strings.HasPrefix(raw, "time=") {
		if ts, rest, ok := cutSlogValue(raw[len("time="):]); ok {
			entry.Timestamp = ts
			if strings.HasPrefix(rest, "level=") {
				if lv, rest2, ok2 := cutSlogValue(rest[len("level="):]); ok2 {
					entry.Level = normalizeParsedLevel(lv)
					if strings.HasPrefix(rest2, "msg=") {
						if msg, attrs, ok3 := cutSlogValue(rest2[len("msg="):]); ok3 {
							if attrs != "" {
								entry.Message = msg + "  " + attrs
							} else {
								entry.Message = msg
							}
							return entry
						}
					}
					entry.Message = rest2
					return entry
				}
			}
		}
	}
	// 标准库 log 格式：2006/01/02 15:04:05.000000 message
	if len(raw) >= 19 && raw[4] == '/' && raw[7] == '/' && raw[10] == ' ' {
		parts := strings.SplitN(raw, " ", 3)
		if len(parts) == 3 {
			entry.Timestamp = parts[0] + " " + parts[1]
			entry.Message = parts[2]
		}
	}
	upper := strings.ToUpper(raw)
	switch {
	case strings.Contains(upper, "ERROR") || strings.Contains(upper, "FATAL") || strings.Contains(upper, "PANIC"):
		entry.Level = "ERROR"
	case strings.Contains(upper, "WARN"):
		entry.Level = "WARN"
	case strings.Contains(upper, "DEBUG"):
		entry.Level = "DEBUG"
	}
	return entry
}

func normalizeParsedLevel(lv string) string {
	switch strings.ToUpper(strings.TrimSpace(lv)) {
	case "ERROR":
		return "ERROR"
	case "WARN", "WARNING":
		return "WARN"
	case "DEBUG":
		return "DEBUG"
	default:
		return "INFO"
	}
}

// cutSlogValue 提取 slog TextHandler 的单个字段值（支持双引号转义与普通非空白值）。
func cutSlogValue(s string) (val string, rest string, ok bool) {
	if s == "" {
		return "", "", false
	}
	if s[0] == '"' {
		var b strings.Builder
		escaped := false
		for i := 1; i < len(s); i++ {
			c := s[i]
			if escaped {
				switch c {
				case 'n':
					b.WriteByte('\n')
				case 't':
					b.WriteByte('\t')
				case 'r':
					b.WriteByte('\r')
				default:
					b.WriteByte(c)
				}
				escaped = false
				continue
			}
			if c == '\\' {
				escaped = true
				continue
			}
			if c == '"' {
				return b.String(), strings.TrimLeft(s[i+1:], " "), true
			}
			b.WriteByte(c)
		}
		return b.String(), "", true
	}
	if idx := strings.IndexByte(s, ' '); idx >= 0 {
		return s[:idx], strings.TrimLeft(s[idx+1:], " "), true
	}
	return s, "", true
}

// appLogSink 当前滚动文件（nil = 文件日志未启用）
var appLogSink *rollingWriter

// CloseAppLogging 应用退出时刷新并关闭日志文件。
func CloseAppLogging() {
	if sink := appLogSink; sink != nil {
		_ = sink.Close()
	}
}

// LogDirFor 数据目录下的日志子目录。
func LogDirFor(dataDir string) string {
	return filepath.Join(dataDir, "logs")
}

// GetLogFolderPath 返回诊断日志目录（设置页展示用）。
func (a *App) GetLogFolderPath() string {
	return LogDirFor(a.getDataDir())
}

// OpenLogFolder 在系统文件管理器中打开诊断日志目录。
func (a *App) OpenLogFolder() error {
	dir := a.GetLogFolderPath()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("无法创建日志目录：%w", err)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", dir)
	case "windows":
		cmd = exec.Command("explorer", dir)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	return cmd.Start()
}

// AppLogEntry 前端上报的一条诊断日志。
type AppLogEntry struct {
	Level   string `json:"level"`           // error | warn | info
	Source  string `json:"source"`          // window / promise / console / react …
	Message string `json:"message"`         // 已限长的消息正文
	Stack   string `json:"stack,omitempty"` // 堆栈（可选）
	Page    string `json:"page,omitempty"`  // location.hash，区分主窗口/结果弹窗/托盘面板
	Count   int    `json:"count"`           // 上报窗口内的重复次数（前端已合并）
	Time    int64  `json:"time"`            // 前端时间戳（毫秒）
}

// WriteAppLog 接收前端上报的异常（未捕获错误、未处理的 Promise 拒绝、console.error、
// React 错误边界），写入诊断日志。前端已按内容合并去重并限长，这里再做一次上限保护。
func (a *App) WriteAppLog(entries []AppLogEntry) error {
	if len(entries) > maxAppLogBatch {
		entries = entries[:maxAppLogBatch]
	}
	for _, e := range entries {
		level := slog.LevelWarn
		switch e.Level {
		case "error":
			level = slog.LevelError
		case "info":
			level = slog.LevelInfo
		}
		attrs := []any{
			"source", "frontend." + e.Source,
			"page", e.Page,
			"count", e.Count,
		}
		if e.Stack != "" {
			attrs = append(attrs, "stack", truncateRunes(e.Stack, maxAppLogStack))
		}
		slog.Log(context.Background(), level, "frontend: "+truncateRunes(e.Message, maxAppLogMessage), attrs...)
	}
	return nil
}

// logAPICall 把一次 handler 调用记入诊断日志：失败记 Warn，慢调用记 Info，
// 其余只在 debug 级别留痕。不记录请求体。
func logAPICall(name string, d time.Duration, errMsg string) {
	ms := d.Milliseconds()
	switch {
	case errMsg != "":
		slog.Warn("api handler failed", "handler", name, "duration_ms", ms,
			"error", logSafeError(errMsg))
	case ms >= slowAPIMilli:
		slog.Info("api handler slow", "handler", name, "duration_ms", ms)
	default:
		slog.Debug("api call", "handler", name, "duration_ms", ms)
	}
}

// logSafeError 错误文本进日志前先去掉可能带着用户数据的部分，只留第一行的错误码和通用描述：
//   - 只留第一行：PG 的 DETAIL / HINT 行会原样带出违反约束的值（Key (email)=(x@y.com) …）；
//   - 截到第一个引号为止：MySQL 的 Duplicate entry '…' 、near '…'，PG 的 … type integer: "abc"，
//     值和出错的 SQL 片段都在引号里（PG 的值有时在双引号里，所以两种引号都截）。
//
// 代价是错误里的标识符（表名、约束名）也一并没了；配合接口名和界面上的完整报错足够定位
func logSafeError(errMsg string) string {
	if i := strings.IndexByte(errMsg, '\n'); i >= 0 {
		errMsg = errMsg[:i]
	}
	if i := strings.IndexAny(errMsg, `'"`); i >= 0 {
		errMsg = errMsg[:i]
	}
	return strings.TrimRight(truncateRunes(errMsg, 300), " ")
}

// truncateRunes 按字符数截断（多字节安全），超长时追加省略标记。
func truncateRunes(s string, max int) string {
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max]) + "…(truncated)"
}
