package backend

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

type appFakeRESPServer struct {
	ln         net.Listener
	mu         sync.Mutex
	killCalls  int
	killResult int64
}

func startAppFakeRESP(t *testing.T) (*appFakeRESPServer, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &appFakeRESPServer{ln: ln, killResult: 1}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.serve(c)
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return srv, ln.Addr().(*net.TCPAddr).Port
}

func (s *appFakeRESPServer) serve(c net.Conn) {
	defer c.Close()
	rd := bufio.NewReader(c)
	wr := bufio.NewWriter(c)
	for {
		args, err := readAppRESP(rd)
		if err != nil || len(args) == 0 {
			return
		}
		cmd := strings.ToUpper(args[0])
		switch cmd {
		case "HELLO":
			_, _ = wr.WriteString("-ERR unknown command 'HELLO'\r\n")
		case "PING":
			_, _ = wr.WriteString("+PONG\r\n")
		case "SELECT":
			_, _ = wr.WriteString("+OK\r\n")
		case "INFO":
			info := "# Server\r\nvalkey_version:8.0.1\r\nuptime_in_seconds:120\r\n# Clients\r\nconnected_clients:3\r\nmaxclients:1000\r\n# Memory\r\nused_memory:4096\r\nmaxmemory:8192\r\n# Keyspace\r\ndb0:keys=7,expires=2\r\n"
			_, _ = fmt.Fprintf(wr, "$%d\r\n%s\r\n", len(info), info)
		case "CLIENT":
			if len(args) >= 2 && strings.EqualFold(args[1], "LIST") {
				body := "id=77 addr=127.0.0.1:50000 name=worker cmd=get age=15 idle=0 db=0\n"
				_, _ = fmt.Fprintf(wr, "$%d\r\n%s\r\n", len(body), body)
			} else if len(args) >= 2 && strings.EqualFold(args[1], "KILL") {
				s.mu.Lock()
				s.killCalls++
				res := s.killResult
				s.mu.Unlock()
				_, _ = fmt.Fprintf(wr, ":%d\r\n", res)
			} else {
				_, _ = wr.WriteString("+OK\r\n")
			}
		case "SLOWLOG":
			_, _ = wr.WriteString("*1\r\n*6\r\n:9\r\n:1700000000\r\n:2500\r\n*2\r\n$3\r\nGET\r\n$3\r\nfoo\r\n$15\r\n127.0.0.1:50000\r\n$6\r\nworker\r\n")
		case "CONFIG":
			if len(args) >= 3 && strings.EqualFold(args[2], "slowlog-log-slower-than") {
				_, _ = wr.WriteString("*2\r\n$23\r\nslowlog-log-slower-than\r\n$5\r\n10000\r\n")
			} else if len(args) >= 3 && strings.EqualFold(args[2], "slowlog-max-len") {
				_, _ = wr.WriteString("*2\r\n$15\r\nslowlog-max-len\r\n$3\r\n128\r\n")
			} else {
				_, _ = wr.WriteString("*0\r\n")
			}
		default:
			_, _ = fmt.Fprintf(wr, "-ERR unknown command '%s'\r\n", args[0])
		}
		if err := wr.Flush(); err != nil {
			return
		}
	}
}

func readAppRESP(rd *bufio.Reader) ([]string, error) {
	line, err := rd.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimRight(line, "\r\n")
	if len(line) == 0 || line[0] != '*' {
		return nil, fmt.Errorf("bad RESP header %q", line)
	}
	n, err := strconv.Atoi(line[1:])
	if err != nil {
		return nil, err
	}
	args := make([]string, n)
	for i := range args {
		hdr, err := rd.ReadString('\n')
		if err != nil {
			return nil, err
		}
		hdr = strings.TrimRight(hdr, "\r\n")
		blen, err := strconv.Atoi(hdr[1:])
		if err != nil {
			return nil, err
		}
		buf := make([]byte, blen+2)
		if _, err := io.ReadFull(rd, buf); err != nil {
			return nil, err
		}
		args[i] = string(buf[:blen])
	}
	return args, nil
}

func TestAppMonitorBindings_ReadOnlyAndAudit(t *testing.T) {
	app := newReadOnlyTestApp(t)
	srv, port := startAppFakeRESP(t)

	ro := saveTestConnection(t, app, "valkey-ro", true, func(in *ConnectionInput) {
		in.DbType = "valkey"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	rw := saveTestConnection(t, app, "valkey-rw", false, func(in *ConnectionInput) {
		in.DbType = "valkey"
		in.Host = "127.0.0.1"
		in.Port = port
	})
	dbPath := filepath.Join(t.TempDir(), "mon.db")
	sq := saveTestConnection(t, app, "local-sqlite", false, func(in *ConnectionInput) {
		in.DbType = "sqlite"
		in.Host = "localhost"
		in.Port = 0
		in.Database = &dbPath
	})

	// 1. 只读连接允许采样、活动查询与慢日志
	sample, err := app.GetMonitorSample(ro.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample on read-only: %v", err)
	}
	if !sample.Supported || sample.DbType != "valkey" || len(sample.Gauges) == 0 {
		t.Fatalf("unexpected sample: %+v", sample)
	}

	act, err := app.GetMonitorActivity(ro.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorActivity on read-only: %v", err)
	}
	if !act.Supported || len(act.Rows) != 1 || act.Rows[0][0] != "77" {
		t.Fatalf("unexpected activity: %+v", act)
	}

	slow, err := app.GetRedisSlowLog(ro.ID, 20)
	if err != nil {
		t.Fatalf("GetRedisSlowLog on read-only: %v", err)
	}
	if slow.Disabled || slow.Limit != 128 || len(slow.Entries) != 1 || slow.Entries[0].DurationMs != 2.5 {
		t.Fatalf("unexpected slowlog: %+v", slow)
	}

	// 清空前面的 connect 历史，专注验证取消操作的审计记录
	if err := app.ClearConnectionHistory(); err != nil {
		t.Fatalf("ClearConnectionHistory: %v", err)
	}

	// 2. 只读连接禁止 CancelMonitorOperation：被守卫拦截，不发 CLIENT KILL，且只记 1 条 blocked 审计
	err = app.CancelMonitorOperation(ro.ID, nil, "77")
	mustBlock(t, err, "CancelMonitorOperation on read-only")
	srv.mu.Lock()
	killsAfterRO := srv.killCalls
	srv.mu.Unlock()
	if killsAfterRO != 0 {
		t.Fatalf("read-only block must not send CLIENT KILL, got %d calls", killsAfterRO)
	}
	history, err := app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 1 || history[0]["action"] != "blocked" {
		t.Fatalf("expected exactly 1 blocked audit record, got %+v", history)
	}

	// 3. 可写连接执行 CancelMonitorOperation：记操作审计，且明细仅含操作 id
	if err := app.ConnectDatabase(rw.ID); err != nil {
		t.Fatalf("ConnectDatabase(rw): %v", err)
	}
	if err := app.ClearConnectionHistory(); err != nil {
		t.Fatalf("ClearConnectionHistory: %v", err)
	}

	if err := app.CancelMonitorOperation(rw.ID, nil, " 77 "); err != nil {
		t.Fatalf("CancelMonitorOperation(rw): %v", err)
	}
	history, err = app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 1 || history[0]["action"] != "monitor_cancel" || history[0]["detail"] != "77" || history[0]["success"] != true {
		t.Fatalf("expected monitor_cancel audit with detail='77' and success=true, got %+v", history)
	}

	// 4. 可写连接取消失败也记录失败审计，明细同样仅含操作 id
	srv.mu.Lock()
	srv.killResult = 0
	srv.mu.Unlock()
	if err := app.CancelMonitorOperation(rw.ID, nil, "999"); err == nil {
		t.Fatalf("expected error when CLIENT KILL returns 0")
	}
	history, err = app.GetConnectionHistory(10)
	if err != nil {
		t.Fatalf("GetConnectionHistory: %v", err)
	}
	if len(history) != 2 || history[0]["action"] != "monitor_cancel" || history[0]["detail"] != "999" || history[0]["success"] != false || history[0]["error_message"] == "" {
		t.Fatalf("expected failed monitor_cancel audit with detail='999', got %+v", history[0])
	}

	// 5. SQLite 返回 Supported=false 且切片非 nil
	sqSample, err := app.GetMonitorSample(sq.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorSample(sqlite): %v", err)
	}
	if sqSample.Supported || sqSample.Gauges == nil || sqSample.Counters == nil || sqSample.Info == nil || sqSample.Warnings == nil {
		t.Fatalf("unexpected sqlite sample: %+v", sqSample)
	}
	sqAct, err := app.GetMonitorActivity(sq.ID, nil)
	if err != nil {
		t.Fatalf("GetMonitorActivity(sqlite): %v", err)
	}
	if sqAct.Supported || sqAct.Columns == nil || sqAct.Rows == nil || sqAct.Warnings == nil {
		t.Fatalf("unexpected sqlite activity: %+v", sqAct)
	}
}
