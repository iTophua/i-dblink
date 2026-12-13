package backend

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"idblink/backend/api"
)

// ==================== 实时监控与 Redis 慢日志 ====================

func emptyMonitorSample() api.MonitorSample {
	return api.MonitorSample{
		Gauges:   []api.MonitorMetric{},
		Counters: []api.MonitorMetric{},
		Info:     []api.MonitorInfoRow{},
		Warnings: []string{},
	}
}

func emptyMonitorActivity() api.MonitorActivity {
	return api.MonitorActivity{
		Columns:  []string{},
		Rows:     [][]string{},
		Warnings: []string{},
	}
}

// GetMonitorSample 一次调用取齐当前连接的一份实时监控采样（只读、带超时，超时返回已取到的部分 + warnings）。
func (a *App) GetMonitorSample(connectionID string, database *string) (api.MonitorSample, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return emptyMonitorSample(), err
	}

	respBytes, err := callHandler(a.handler.GetMonitorSample, api.MonitorSampleRequest{
		ConnectionID: connectionID,
		Database:     strVal(database),
	})
	if err != nil {
		return emptyMonitorSample(), err
	}

	var result api.MonitorSample
	if err := json.Unmarshal(respBytes, &result); err != nil {
		return emptyMonitorSample(), err
	}
	if result.Gauges == nil {
		result.Gauges = []api.MonitorMetric{}
	}
	if result.Counters == nil {
		result.Counters = []api.MonitorMetric{}
	}
	if result.Info == nil {
		result.Info = []api.MonitorInfoRow{}
	}
	if result.Warnings == nil {
		result.Warnings = []string{}
	}
	return result, nil
}

// GetMonitorActivity 获取当前在跑的操作 / 会话列表（Redis CLIENT LIST / MongoDB currentOp / ClickHouse system.processes）。
// PG 系 / MySQL 系已有 GetProcessList，此处返回 Supported=false。
func (a *App) GetMonitorActivity(connectionID string, database *string) (api.MonitorActivity, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return emptyMonitorActivity(), err
	}

	respBytes, err := callHandler(a.handler.GetMonitorActivity, api.MonitorActivityRequest{
		ConnectionID: connectionID,
		Database:     strVal(database),
	})
	if err != nil {
		return emptyMonitorActivity(), err
	}

	var result api.MonitorActivity
	if err := json.Unmarshal(respBytes, &result); err != nil {
		return emptyMonitorActivity(), err
	}
	if result.Columns == nil {
		result.Columns = []string{}
	}
	if result.Rows == nil {
		result.Rows = [][]string{}
	}
	if result.Warnings == nil {
		result.Warnings = []string{}
	}
	return result, nil
}

// CancelMonitorOperation 取消一条正在运行的监控操作（ClickHouse KILL QUERY / MongoDB killOp / Redis CLIENT KILL）。
// 属于写操作：只读连接上由只读守卫默认拒绝；执行结果记入操作审计（明细仅含操作 id）。
func (a *App) CancelMonitorOperation(connectionID string, database *string, operationID string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}

	dbName := strVal(database)
	opID := strings.TrimSpace(operationID)
	start := time.Now()
	_, err := callHandler(a.handler.CancelMonitorOperation, api.CancelMonitorOperationRequest{
		ConnectionID: connectionID,
		Database:     dbName,
		OperationID:  opID,
	})
	if err != nil {
		// 只读拦截已记录一条 blocked 审计，不再重复记录
		if !errors.Is(err, errReadOnly) {
			a.recordOpHistory(connectionID, dbName, "monitor_cancel", opID, time.Since(start).Milliseconds(), 0, false, err.Error())
		}
		return err
	}
	a.recordOpHistory(connectionID, dbName, "monitor_cancel", opID, time.Since(start).Milliseconds(), 0, true, "")
	return nil
}

// GetRedisSlowLog 获取 Redis/Valkey 慢日志（limit 夹到 1..200，<=0 取默认 128）。
func (a *App) GetRedisSlowLog(connectionID string, limit int) (api.RedisSlowLogResult, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return api.RedisSlowLogResult{Entries: []api.RedisSlowLogEntry{}}, err
	}

	respBytes, err := callHandler(a.handler.GetRedisSlowLog, api.RedisSlowLogRequest{
		ConnectionID: connectionID,
		Limit:        limit,
	})
	if err != nil {
		return api.RedisSlowLogResult{Entries: []api.RedisSlowLogEntry{}}, err
	}

	var result api.RedisSlowLogResult
	if err := json.Unmarshal(respBytes, &result); err != nil {
		return api.RedisSlowLogResult{Entries: []api.RedisSlowLogEntry{}}, err
	}
	if result.Entries == nil {
		result.Entries = []api.RedisSlowLogEntry{}
	}
	return result, nil
}
