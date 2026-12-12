package api

import (
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"

	"idblink/backend/db"
	"idblink/backend/models"
)

func TestParseInfluxAnnotatedCSV(t *testing.T) {
	raw := `#group,false,false,true,true,false,false,true,true
#datatype,string,long,dateTime:RFC3339,dateTime:RFC3339,dateTime:RFC3339,double,string,string
#default,_result,,,,,,,
,result,table,_start,_stop,_time,_value,_field,_measurement
,,0,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,2026-01-01T00:10:00Z,64.2,usage,cpu
,,0,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,2026-01-01T00:11:00Z,71.5,usage,cpu
`
	cols, rows := ParseInfluxAnnotatedCSV(raw)
	if len(cols) != 6 || len(rows) != 2 {
		t.Fatalf("unexpected parsed csv: cols=%v rows=%v", cols, rows)
	}
	if rows[0][3] != "64.2" || rows[1][5] != "cpu" {
		t.Fatalf("unexpected row values: %v", rows)
	}
}

func TestIsReadOnlyFluxQuery(t *testing.T) {
	if !IsReadOnlyFluxQuery(`from(bucket: "metrics") |> range(start: -1h) |> limit(n: 10)`) {
		t.Errorf("expected read-only Flux query to pass")
	}
	for _, bad := range []string{
		`from(bucket: "a") |> range(start: -1h) |> to(bucket: "b")`,
		`from(bucket: "a") |> range(start: -1h) |> sql.to(driverName: "pg")`,
		`from(bucket: "a") |> range(start: -1h) |> http.post(url: "http://x")`,
	} {
		if IsReadOnlyFluxQuery(bad) {
			t.Errorf("expected Flux sink query to be rejected: %s", bad)
		}
	}
}

// TestRealInfluxDBEndToEnd 针对真实 InfluxDB 2.7 容器验证全链路：
// Token 鉴权、自动探测 Org、Buckets 列表、Line Protocol 写入、Measurement 列举、Flux 查询与 CSV 表格解析、ServerInfo。
// 运行方式：IDBLINK_SMOKE_INFLUX=1 go test ./backend/api -run TestRealInfluxDBEndToEnd -count=1 -v
func TestRealInfluxDBEndToEnd(t *testing.T) {
	if os.Getenv("IDBLINK_SMOKE_INFLUX") != "1" {
		t.Skip("set IDBLINK_SMOKE_INFLUX=1 with a running InfluxDB 2.x container")
	}

	host := envOrDefault("IDBLINK_INFLUX_HOST", "127.0.0.1")
	port, _ := strconv.Atoi(envOrDefault("IDBLINK_INFLUX_PORT", "18086"))
	org := envOrDefault("IDBLINK_INFLUX_ORG", "idblink-org")
	token := envOrDefault("IDBLINK_INFLUX_TOKEN", "idblink-smoke-token-123456")
	bucket := envOrDefault("IDBLINK_INFLUX_BUCKET", "metrics")

	mgr := db.NewManager()
	mux := http.NewServeMux()
	RegisterRoutes(mux, mgr)

	connID := "influx-real-test"
	defer func() { _ = mgr.Disconnect(connID) }()

	// 1. Connect（Token 鉴权 + 验证 /health 与 /api/v2/buckets）
	rec := postJSON(t, mux, "/connect", models.ConnectRequest{
		ConnectionID: connID,
		DbType:       "influxdb",
		Host:         host,
		Port:         port,
		Username:     org,
		Password:     token,
		Database:     bucket,
	})
	var connResp models.ConnectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &connResp); err != nil || connResp.Error != "" {
		t.Fatalf("Connect influxdb failed: err=%v resp=%+v", err, connResp)
	}

	// 2. ListBuckets + /databases
	rec = postJSON(t, mux, "/influx/buckets", map[string]any{"connection_id": connID})
	var buckets []InfluxBucketInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &buckets); err != nil || len(buckets) == 0 {
		t.Fatalf("InfluxListBuckets failed: err=%v body=%s", err, rec.Body.String())
	}
	rec = postJSON(t, mux, "/databases", MetadataRequest{ConnectionID: connID})
	if !strings.Contains(rec.Body.String(), bucket) {
		t.Fatalf("expected bucket %q in /databases: %s", bucket, rec.Body.String())
	}

	// 3. Write Line Protocol
	rec = postJSON(t, mux, "/influx/write", InfluxWriteRequest{
		ConnectionID: connID,
		Bucket:       bucket,
		LineProtocol: "cpu,host=node-1 usage=64.5,temp=48.2\nmem,host=node-1 used_pct=52.1",
	})
	if strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("InfluxWrite failed: %s", rec.Body.String())
	}

	// 4. ListMeasurements
	rec = postJSON(t, mux, "/influx/measurements", map[string]any{"connection_id": connID, "bucket": bucket})
	var meas []string
	if err := json.Unmarshal(rec.Body.Bytes(), &meas); err != nil || len(meas) < 2 {
		t.Fatalf("InfluxListMeasurements unexpected: err=%v body=%s", err, rec.Body.String())
	}

	// 5. Flux Query
	flux := `from(bucket: "` + bucket + `") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "cpu")`
	rec = postJSON(t, mux, "/influx/query", InfluxQueryRequest{ConnectionID: connID, Query: flux})
	var qResp InfluxQueryResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &qResp); err != nil || qResp.Error != "" || len(qResp.Rows) < 2 {
		t.Fatalf("InfluxQuery unexpected: err=%v resp=%+v", err, qResp)
	}

	// 6. ServerInfo & ServerStatus
	rec = postJSON(t, mux, "/server-info", ServerInfoRequest{ConnectionID: connID})
	var sinfo ServerInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sinfo); err != nil || sinfo.Version == "" {
		t.Fatalf("Influx GetServerInfo unexpected: err=%v resp=%+v", err, sinfo)
	}
	rec = postJSON(t, mux, "/server-status", ServerStatusRequest{ConnectionID: connID})
	var sstat ServerStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &sstat); err != nil || sstat.Version == "" {
		t.Fatalf("Influx GetServerStatus unexpected: err=%v resp=%+v", err, sstat)
	}
}
