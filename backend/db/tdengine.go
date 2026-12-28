package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"

	taosErrors "github.com/taosdata/driver-go/v3/errors"
	_ "github.com/taosdata/driver-go/v3/taosRestful"
)

// openTDengine 连接 TDengine，走 taosAdapter 的 REST 接口（taosRestful
// 驱动，纯 Go）。不用 Native taosSql：那需要随包分发 libtaos 客户端库
// （CGO），会给 macOS/多平台打包引入额外负担；REST 功能覆盖 SQL
// 查询/写入/DDL 足够。taosAdapter 默认端口 6041。
// DSN 格式：user:password@http(host:port)/database（用户名/密码需转义，
// 驱动侧 tryUnescape 还原）。
func openTDengine(args ConnectArgs) (*sql.DB, error) {
	username := args.Username
	if username == "" {
		username = "root"
	}
	dsn := fmt.Sprintf("%s:%s@http(%s:%d)/%s",
		url.QueryEscape(username),
		url.QueryEscape(args.Password),
		args.Host,
		args.Port,
		args.Database,
	)
	return sql.Open("taosRestful", dsn)
}

// pingTDengine 向 taosAdapter 发一条真实查询，确认服务和账号密码都可用。
// taosRestful 的 Ping 是空操作，建连也不走网络（它只在本地拼好 URL 和认证头），所以只靠
// Ping 的话「测试连接」和「连接」无条件成功，密码错误要到连接后的第一条查询才报出来
// （2026-12-28 西南铝 TDengine 实锤：测试连接通过，连上后报 Authentication failure）。
// 用 SHOW DATABASES：各版本都支持，也是展开连接时发的第一条语句
func pingTDengine(ctx context.Context, database *sql.DB) error {
	rows, err := database.QueryContext(ctx, "SHOW DATABASES")
	if err != nil {
		if isTDengineAuthError(err) {
			return fmt.Errorf("authentication failed, TDengine rejected the user name or password: %w", err)
		}
		return err
	}
	_ = rows.Close()
	return nil
}

// isTDengineAuthError 认证没通过：密码错误时 taosAdapter 回 200 + code 0x0357
// （Authentication failure），请求里没带认证信息回 401 + code 0x1105（no auth info input），
// 两个都是 TDengine 3.x 的实测值；别的版本、别的说法靠描述文本兜底。
// 只认明确的认证用语——权限不足（no privilege）不是认证失败，不能把能登录的账号挡在外面
func isTDengineAuthError(err error) bool {
	var taosErr *taosErrors.TaosError
	if errors.As(err, &taosErr) {
		switch taosErr.Code {
		case 0x0357, 0x1105:
			return true
		}
	}
	msg := strings.ToLower(err.Error())
	for _, mark := range []string{
		"authentication failure",
		"no auth info",
		"invalid password",
		"wrong password",
		"invalid user",
		"server response: 401",
		"server response: 403",
	} {
		if strings.Contains(msg, mark) {
			return true
		}
	}
	return false
}
