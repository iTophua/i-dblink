package db

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	taosErrors "github.com/taosdata/driver-go/v3/errors"
)

// adapterRequest 假 taosAdapter 收到的一次请求
type adapterRequest struct {
	Method        string
	Path          string
	Authorization string
	Body          string
}

// fakeTDengineAdapter 按真实 taosAdapter 的应答格式回应，应答形态取自 2026-12-28 在 TDengine 3.x
// 上的实测：密码错误回 200 + code 0x0357，没带认证信息回 401 + code 0x1105
type fakeTDengineAdapter struct {
	*httptest.Server
	mu       sync.Mutex
	requests []adapterRequest
}

func newFakeTDengineAdapter(t *testing.T, status int, body string) *fakeTDengineAdapter {
	t.Helper()
	fake := &fakeTDengineAdapter{}
	fake.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 4096)
		n, _ := r.Body.Read(buf)
		fake.mu.Lock()
		fake.requests = append(fake.requests, adapterRequest{
			Method:        r.Method,
			Path:          r.URL.Path,
			Authorization: r.Header.Get("Authorization"),
			Body:          string(buf[:n]),
		})
		fake.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(fake.Close)
	return fake
}

func (f *fakeTDengineAdapter) lastRequest(t *testing.T) adapterRequest {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		t.Fatal("the adapter received no request")
	}
	return f.requests[len(f.requests)-1]
}

// tdengineArgs 指向假服务的连接参数
func tdengineArgs(t *testing.T, addr string) ConnectArgs {
	t.Helper()
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatalf("split %q: %v", addr, err)
	}
	args := ConnectArgs{DbType: "tdengine", Host: host, Username: "root", Password: "secret"}
	for _, r := range port {
		args.Port = args.Port*10 + int(r-'0')
	}
	return args
}

// SHOW DATABASES 的成功应答（一列 name、一行 log），字段顺序和真实应答一致
const tdengineShowDatabasesOK = `{"code":0,"column_meta":[["name","VARCHAR",32]],"rows":1,"data":[["log"]]}`

// 连接时要真的发一条查询、带上账号密码：此前 Ping 是空操作，连接「成功」时服务器根本没被问到
func TestConnectTDengineSendsRealQuery(t *testing.T) {
	fake := newFakeTDengineAdapter(t, http.StatusOK, tdengineShowDatabasesOK)
	manager := NewManager()
	t.Cleanup(func() { _ = manager.Disconnect("td") })

	if err := manager.Connect("td", tdengineArgs(t, fake.Listener.Addr().String())); err != nil {
		t.Fatalf("connect: %v", err)
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("root:secret"))
	if got := fake.lastRequest(t); got.Method != http.MethodPost || got.Path != "/rest/sql" ||
		got.Body != "SHOW DATABASES" || got.Authorization != wantAuth {
		t.Fatalf("connect request = %+v, want POST /rest/sql \"SHOW DATABASES\" with %s", got, wantAuth)
	}
	if _, err := manager.GetConnectArgs("td"); err != nil {
		t.Fatalf("the pool must be registered after a successful connect: %v", err)
	}
}

// 密码错误：连接（以及「测试连接」）当场报认证失败，不是连上之后第一条查询才报
func TestConnectTDengineRejectsWrongPassword(t *testing.T) {
	fake := newFakeTDengineAdapter(t, http.StatusOK, `{"code":855,"desc":"Authentication failure"}`)
	manager := NewManager()

	err := manager.Connect("td", tdengineArgs(t, fake.Listener.Addr().String()))
	if err == nil {
		t.Fatal("expected the wrong password to fail the connect")
	}
	for _, want := range []string{"authentication failed", "Authentication failure"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not mention %q", err, want)
		}
	}
	if _, err := manager.GetConnectArgs("td"); err == nil {
		t.Fatal("a connection whose credentials were rejected must not be registered")
	}
}

// 请求里没带认证信息时 taosAdapter 的应答（401）
func TestConnectTDengineRejectsMissingAuthInfo(t *testing.T) {
	fake := newFakeTDengineAdapter(t, http.StatusUnauthorized, `{"code":4357,"desc":"no auth info input"}`)
	manager := NewManager()

	err := manager.Connect("td", tdengineArgs(t, fake.Listener.Addr().String()))
	if err == nil || !strings.Contains(err.Error(), "authentication failed") {
		t.Fatalf("expected an authentication failure, got %v", err)
	}
}

// 认证通过、但语句在服务器上出别的错：原样报出来，不往认证失败上靠
func TestConnectTDengineReportsOtherErrorsAsIs(t *testing.T) {
	fake := newFakeTDengineAdapter(t, http.StatusOK, `{"code":1234,"desc":"database not exist"}`)
	manager := NewManager()

	err := manager.Connect("td", tdengineArgs(t, fake.Listener.Addr().String()))
	if err == nil || !strings.Contains(err.Error(), "database not exist") {
		t.Fatalf("expected the server's own error, got %v", err)
	}
	if strings.Contains(err.Error(), "authentication failed") {
		t.Fatalf("a non-auth error must not be reported as an authentication failure: %v", err)
	}
}

// 服务不在：报网络错误
func TestConnectTDengineReportsUnreachableServer(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	manager := NewManager()

	err = manager.Connect("td", tdengineArgs(t, addr))
	if err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("expected a connection error, got %v", err)
	}
}

func TestIsTDengineAuthError(t *testing.T) {
	cases := map[string]struct {
		err  error
		want bool
	}{
		"wrong password (0x0357)":  {taosErrors.NewError(0x0357, "Authentication failure"), true},
		"no auth info (0x1105)":    {taosErrors.NewError(0x1105, "no auth info input"), true},
		"other wording":            {taosErrors.NewError(0x0350, "Invalid password"), true},
		"wrapped":                  {fmt.Errorf("ping: %w", taosErrors.NewError(0x0357, "Authentication failure")), true},
		"no privilege is not auth": {taosErrors.NewError(0x0352, "User root no privilege"), false},
		"http 401":                 {errors.New(`server response: 401 Unauthorized - {"code":4357}`), true},
		"http 502 from the tunnel": {errors.New(`server response: 502 Bad Gateway - iDBLink SSH tunnel: ...`), false},
		"dial error":               {&net.OpError{Op: "dial", Err: errors.New("connection refused")}, false},
	}
	for name, c := range cases {
		if got := isTDengineAuthError(c.err); got != c.want {
			t.Errorf("%s: isTDengineAuthError = %v, want %v", name, got, c.want)
		}
	}
}
