package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"time"

	"idblink/backend/api"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// ==================== 备份恢复 ====================

type BackupOptions = api.BackupOptions
type BackupResult = api.BackupResult
type RestoreOptions = api.RestoreOptions
type RestoreResult = api.RestoreResult

// CheckBackupTool 检测数据库类型的内置引擎与系统 CLI 可用性。
func (a *App) CheckBackupTool(dbType string) (map[string]interface{}, error) {
	req := api.BackupToolCheckRequest{DbType: dbType}
	respBytes, err := callHandler(a.handler.CheckBackupTool, req)
	if err != nil {
		return nil, err
	}

	var result map[string]interface{}
	if err := json.Unmarshal(respBytes, &result); err != nil {
		return nil, err
	}
	return result, nil
}

// BackupDatabase 备份数据库（保留旧签名兼容）
func (a *App) BackupDatabase(connectionID string, database string, tables []string, includeStructure bool, includeData bool, filePath string) (map[string]interface{}, error) {
	res, err := a.BackupDatabaseWithOptions(BackupOptions{
		ConnectionID:     connectionID,
		Database:         database,
		Tables:           tables,
		IncludeStructure: includeStructure,
		IncludeData:      includeData,
		IncludeDrop:      true,
		IncludeViews:     includeStructure,
		FilePath:         filePath,
	})
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(res)
	var out map[string]interface{}
	_ = json.Unmarshal(b, &out)
	return out, nil
}

// BackupDatabaseWithOptions 增强版备份：支持内置纯 Go 引擎/系统 CLI、gzip 压缩、实时进度事件（backup-progress）与中途取消。
func (a *App) BackupDatabaseWithOptions(opts BackupOptions) (BackupResult, error) {
	if err := a.ensureConnected(opts.ConnectionID); err != nil {
		return BackupResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	a.backupMu.Lock()
	if a.backupCancel != nil {
		a.backupCancel()
	}
	a.backupCancel = cancel
	a.backupMu.Unlock()
	defer func() {
		cancel()
		a.backupMu.Lock()
		a.backupCancel = nil
		a.backupMu.Unlock()
	}()

	var lastEmit time.Time
	emit := func(p api.BackupProgress) {
		now := time.Now()
		if p.Phase == "running" && now.Sub(lastEmit) < 120*time.Millisecond {
			return
		}
		lastEmit = now
		if wApp := application.Get(); wApp != nil {
			wApp.Event.Emit("backup-progress", p)
		}
	}
	start := time.Now()
	res, err := api.BackupToFile(ctx, a.dbManager, opts, emit)
	errMsg := ""
	if err != nil {
		errMsg = err.Error()
	}
	a.recordOpHistory(
		opts.ConnectionID,
		opts.Database,
		"backup",
		fmt.Sprintf("%s (%s)", filepath.Base(opts.FilePath), res.EngineUsed),
		time.Since(start).Milliseconds(),
		res.RowsWritten,
		err == nil,
		errMsg,
	)
	return res, err
}

// RestoreDatabase 恢复数据库（保留旧签名兼容）
func (a *App) RestoreDatabase(connectionID string, database string, filePath string) (map[string]interface{}, error) {
	res, err := a.RestoreDatabaseWithOptions(RestoreOptions{
		ConnectionID: connectionID,
		Database:     database,
		FilePath:     filePath,
		StopOnError:  true,
	})
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(res)
	var out map[string]interface{}
	_ = json.Unmarshal(b, &out)
	return out, nil
}

// RestoreDatabaseWithOptions 增强版恢复：支持 .sql/.sql.gz/PG .dump/SQLite .db/MongoDB .json(.gz)、实时进度事件（restore-progress）与中途取消。
func (a *App) RestoreDatabaseWithOptions(opts RestoreOptions) (RestoreResult, error) {
	if err := a.ensureConnected(opts.ConnectionID); err != nil {
		return RestoreResult{}, err
	}
	// 恢复不经 handler，只读保护要在这里单独拦
	if err := a.guardReadOnlyWrite(opts.ConnectionID, "restore"); err != nil {
		return RestoreResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	a.backupMu.Lock()
	if a.backupCancel != nil {
		a.backupCancel()
	}
	a.backupCancel = cancel
	a.backupMu.Unlock()
	defer func() {
		cancel()
		a.backupMu.Lock()
		a.backupCancel = nil
		a.backupMu.Unlock()
	}()

	var lastEmit time.Time
	emit := func(p api.RestoreProgress) {
		now := time.Now()
		if p.Phase == "running" && now.Sub(lastEmit) < 120*time.Millisecond {
			return
		}
		lastEmit = now
		if wApp := application.Get(); wApp != nil {
			wApp.Event.Emit("restore-progress", p)
		}
	}
	start := time.Now()
	res, err := api.RestoreFromFile(ctx, a.dbManager, opts, emit)
	errMsg := ""
	if err != nil {
		errMsg = err.Error()
	}
	affected := res.StatementsExecuted
	if res.DocumentsRestored > 0 {
		affected = res.DocumentsRestored
	}
	a.recordOpHistory(
		opts.ConnectionID,
		opts.Database,
		"restore",
		fmt.Sprintf("%s (%s)", filepath.Base(opts.FilePath), res.EngineUsed),
		time.Since(start).Milliseconds(),
		affected,
		err == nil,
		errMsg,
	)
	return res, err
}

// CancelBackupRestore 取消当前正在进行的备份或恢复任务。
func (a *App) CancelBackupRestore() {
	a.backupMu.Lock()
	cancel := a.backupCancel
	a.backupMu.Unlock()
	if cancel != nil {
		cancel()
	}
}
