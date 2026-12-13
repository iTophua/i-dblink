package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

// ─── 小工具 ───

func redisBool(v bool) *bool { return &v }

func writeRedisTestFile(t *testing.T, name, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

// fakeRedisError 模拟服务器的错误回复：实现 redis.Error，和 go-redis 收到 "-ERR …" 时给的错误同一口径
type fakeRedisError string

func (e fakeRedisError) Error() string { return string(e) }
func (e fakeRedisError) RedisError()   {}

func strDump(key, val string, ttl int64) redisKeyDump {
	return redisKeyDump{Key: key, Type: "string", TTL: ttl, Str: val}
}

func listDump(key string, ttl int64, items ...string) redisKeyDump {
	return redisKeyDump{Key: key, Type: "list", TTL: ttl, List: items}
}

func setDump(key string, ttl int64, members ...string) redisKeyDump {
	return redisKeyDump{Key: key, Type: "set", TTL: ttl, Set: members}
}

// hashDump 参数是「字段、值」平铺的偶数个
func hashDump(key string, ttl int64, pairs ...string) redisKeyDump {
	d := redisKeyDump{Key: key, Type: "hash", TTL: ttl}
	for i := 0; i+1 < len(pairs); i += 2 {
		d.Hash = append(d.Hash, [2]string{pairs[i], pairs[i+1]})
	}
	return d
}

func zsetDump(key string, ttl int64, pairs ...redisZSetPair) redisKeyDump {
	return redisKeyDump{Key: key, Type: "zset", TTL: ttl, ZSet: pairs}
}

func streamDump(key string, ttl int64, entries ...redisStreamEntry) redisKeyDump {
	return redisKeyDump{Key: key, Type: "stream", TTL: ttl, Stream: entries}
}

// streamEntry 参数是平铺的「字段、值」
func streamEntry(id string, fields ...string) redisStreamEntry {
	e := redisStreamEntry{ID: id}
	for i := 0; i+1 < len(fields); i += 2 {
		e.Fields = append(e.Fields, [2]string{fields[i], fields[i+1]})
	}
	return e
}

func exportDocOf(t *testing.T, path string) struct {
	Version      int              `json:"version"`
	Type         string           `json:"type"`
	DB           int              `json:"db"`
	Keys         []map[string]any `json:"keys"`
	Skipped      []map[string]any `json:"skipped"`
	SkippedCount int64            `json:"skippedCount"`
} {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Version      int              `json:"version"`
		Type         string           `json:"type"`
		DB           int              `json:"db"`
		Keys         []map[string]any `json:"keys"`
		Skipped      []map[string]any `json:"skipped"`
		SkippedCount int64            `json:"skippedCount"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("exported file is not valid JSON: %v\n%s", err, raw)
	}
	return doc
}

// docBytes 把导出文档里的字节串（JSON 字符串或 {"$b64":…}）还原成原始字节
func docBytes(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case map[string]any:
		if enc, ok := x["$b64"].(string); ok && len(x) == 1 {
			b, err := base64.StdEncoding.DecodeString(enc)
			if err != nil {
				panic(err)
			}
			return string(b)
		}
	}
	panic(fmt.Sprintf("not a byte string: %#v", v))
}

// ─── 1. 参数校验与归一化 ───

func TestNormalizeRedisExportOptions(t *testing.T) {
	def, err := normalizeRedisExportOptions(RedisExportOptions{}, "/tmp/out.json")
	if err != nil {
		t.Fatalf("defaults: %v", err)
	}
	if def.format != "json" || def.pattern != "*" || def.path != "/tmp/out.json" || !def.includeTTL || def.keys != nil {
		t.Fatalf("unexpected defaults: %+v", def)
	}

	cases := []struct {
		name string
		opts RedisExportOptions
		want func(p redisExportParams) bool
	}{
		{"includeTtl=false 显式关闭", RedisExportOptions{IncludeTTL: redisBool(false)}, func(p redisExportParams) bool { return !p.includeTTL }},
		{"format 大小写与空格", RedisExportOptions{Format: " Commands "}, func(p redisExportParams) bool { return p.format == "commands" }},
		{"Keys 优先并去重，空 pattern 不补 *", RedisExportOptions{Keys: []string{"b", "a", "b"}}, func(p redisExportParams) bool {
			return len(p.keys) == 2 && p.keys[0] == "b" && p.keys[1] == "a" && p.pattern == ""
		}},
		{"空 pattern 当 *", RedisExportOptions{Pattern: "  "}, func(p redisExportParams) bool { return p.pattern == "*" }},
	}
	for _, tc := range cases {
		got, err := normalizeRedisExportOptions(tc.opts, "/tmp/out.json")
		if err != nil || !tc.want(got) {
			t.Errorf("%s: got %+v err=%v", tc.name, got, err)
		}
	}

	bad := []struct {
		name string
		opts RedisExportOptions
		path string
		want string
	}{
		{"负的库号", RedisExportOptions{DB: -1}, "/tmp/a.json", "invalid db"},
		{"路径为空", RedisExportOptions{}, "   ", "invalid path"},
		{"负的 limit", RedisExportOptions{Limit: -1}, "/tmp/a.json", "invalid limit"},
		{"负的 maxElementsPerKey", RedisExportOptions{MaxElementsPerKey: -5}, "/tmp/a.json", "invalid maxElementsPerKey"},
		{"format 不在白名单", RedisExportOptions{Format: "csv"}, "/tmp/a.json", `invalid format: "csv"`},
	}
	for _, tc := range bad {
		if _, err := normalizeRedisExportOptions(tc.opts, tc.path); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got err=%v, want substring %q", tc.name, err, tc.want)
		}
	}
}

func TestNormalizeRedisImportOptions(t *testing.T) {
	regFile := writeRedisTestFile(t, "in.json", `{}`)
	dir := t.TempDir()

	got, err := normalizeRedisImportOptions(RedisImportOptions{Path: regFile, Mode: " Skip ", TTLMode: "KEEP", BatchSize: 99999})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if got.mode != "skip" || got.ttlMode != "keep" || got.batchSize != 5000 {
		t.Fatalf("unexpected normalized opts: %+v", got)
	}
	def, err := normalizeRedisImportOptions(RedisImportOptions{Path: regFile, BatchSize: -7})
	if err != nil || def.mode != "overwrite" || def.ttlMode != "file" || def.batchSize != 200 {
		t.Fatalf("unexpected defaults: %+v err=%v", def, err)
	}

	bad := []struct {
		name string
		opts RedisImportOptions
		want string
	}{
		{"负的库号", RedisImportOptions{Path: regFile, DB: -1}, "invalid db"},
		{"路径为空", RedisImportOptions{Path: " "}, "invalid path"},
		{"文件不存在", RedisImportOptions{Path: filepath.Join(dir, "missing.json")}, "invalid path"},
		{"路径是目录", RedisImportOptions{Path: dir}, "regular file"},
		{"mode 不在白名单", RedisImportOptions{Path: regFile, Mode: "merge"}, `invalid mode: "merge"`},
		{"ttlMode 不在白名单", RedisImportOptions{Path: regFile, TTLMode: "forever"}, `invalid ttlMode: "forever"`},
	}
	for _, tc := range bad {
		if _, err := normalizeRedisImportOptions(tc.opts); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got err=%v, want substring %q", tc.name, err, tc.want)
		}
	}
}

func TestNormalizeRedisBigKeyOptions(t *testing.T) {
	def, err := normalizeRedisBigKeyOptions(RedisBigKeyOptions{})
	if err != nil {
		t.Fatalf("defaults: %v", err)
	}
	if def.pattern != "*" || def.sampleCount != 1000 || def.topN != 100 || !def.useMemory {
		t.Fatalf("unexpected defaults: %+v", def)
	}

	cases := []struct {
		opts RedisBigKeyOptions
		want redisBigKeyParams
	}{
		{RedisBigKeyOptions{SampleCount: 5, TopN: 5000, UseMemory: redisBool(false), Pattern: ""}, redisBigKeyParams{sampleCount: 10, topN: 1000, useMemory: false, pattern: "*"}},
		{RedisBigKeyOptions{SampleCount: 50000, TopN: 0}, redisBigKeyParams{sampleCount: 10000, topN: 100, useMemory: true, pattern: "*"}},
	}
	for _, tc := range cases {
		got, err := normalizeRedisBigKeyOptions(tc.opts)
		if err != nil || got.sampleCount != tc.want.sampleCount || got.topN != tc.want.topN || got.useMemory != tc.want.useMemory || got.pattern != tc.want.pattern {
			t.Errorf("%+v: got %+v err=%v, want %+v", tc.opts, got, err, tc.want)
		}
	}
	if _, err := normalizeRedisBigKeyOptions(RedisBigKeyOptions{DB: -1}); err == nil || !strings.Contains(err.Error(), "invalid db") {
		t.Errorf("negative db: got %v", err)
	}
	if _, err := normalizeRedisBigKeyOptions(RedisBigKeyOptions{MaxKeys: -1}); err == nil || !strings.Contains(err.Error(), "invalid maxKeys") {
		t.Errorf("negative maxKeys: got %v", err)
	}
}

// ─── 2. 字节串 ↔ JSON ───

func TestAppendRedisBytesJSON(t *testing.T) {
	bin := string([]byte{0x00, 0x01, 0x02, 0x03, 0xff})
	cases := []struct {
		name string
		in   string
		want string
	}{
		{"纯文本", "hello world", `"hello world"`},
		{"空串", "", `""`},
		{"中文与 emoji", "你好🚀", `"你好🚀"`},
		{"不转义 HTML 字符", `<a>&"q"</a>`, `"<a>&\"q\"</a>"`},
		{"控制字符", "a\x00b\nc\rd\te\x1bf\x7f", `"a\u0000b\nc\rd\te\u001bf\u007f"`},
		{"U+2028 转义", "a\u2028b\u2029c", `"a\u2028b\u2029c"`},
		{"内容恰是 $b64 包装的文本", `{"$b64":"x"}`, `"{\"$b64\":\"x\"}"`},
		{"非法 UTF-8", bin, `{"$b64":"AAECA/8="}`},
		{"截断的多字节序列", string([]byte{0xe4, 0xbd}), `{"$b64":"5L0="}`},
		{"含 U+FFFD", "a\ufffdb", `{"$b64":"Ye+/vWI="}`},
	}
	for _, tc := range cases {
		got := string(appendRedisBytesJSON(nil, tc.in))
		if got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.name, got, tc.want)
		}
		// 和 encoding/json 对同一个值的解码结果一致，且编码结果能被标准库原样解回来
		var back redisBytes
		if err := json.Unmarshal([]byte(got), &back); err != nil {
			t.Errorf("%s: standard decoder rejected %s: %v", tc.name, got, err)
			continue
		}
		if string(back) != tc.in {
			t.Errorf("%s: round trip got %x, want %x", tc.name, []byte(back), []byte(tc.in))
		}
	}

	// 随机字节串一律无损往返
	rng := rand.New(rand.NewSource(1))
	for i := 0; i < 3000; i++ {
		raw := make([]byte, rng.Intn(40))
		for j := range raw {
			raw[j] = byte(rng.Intn(256))
		}
		var back redisBytes
		if err := json.Unmarshal(appendRedisBytesJSON(nil, string(raw)), &back); err != nil {
			t.Fatalf("random %x: %v", raw, err)
		}
		if string(back) != string(raw) {
			t.Fatalf("random round trip: got %x want %x", []byte(back), raw)
		}
	}

	invalid := []string{
		`{}`, `{"$b64":"不是base64"}`, `{"$b64":"AA==","extra":1}`, `{"foo":"bar"}`, `123`, `null`, `[]`, `"\ufffd"`,
	}
	for _, raw := range invalid {
		var dst redisBytes
		if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &dst); err == nil {
			t.Errorf("expected error for %s, got %q", raw, string(dst))
		}
	}
}

func TestRedisScoreJSON(t *testing.T) {
	cases := []struct {
		f    float64
		want string
	}{
		{0, `0`}, {1.5, `1.5`}, {-42.25, `-42.25`}, {1e21, `1e+21`}, {1e-7, `1e-07`},
		{math.Inf(1), `"+inf"`}, {math.Inf(-1), `"-inf"`},
	}
	for _, tc := range cases {
		got := string(appendRedisScoreJSON(nil, tc.f))
		if got != tc.want {
			t.Errorf("score %v: got %s, want %s", tc.f, got, tc.want)
		}
		var back redisScore
		if err := json.Unmarshal([]byte(got), &back); err != nil || float64(back) != tc.f {
			t.Errorf("score %v: round trip got %v err=%v", tc.f, back, err)
		}
	}
	for _, raw := range []string{`"abc"`, `"nan"`, `true`, `[]`, `"-inf"`, `"INF"`} {
		var s redisScore
		err := json.Unmarshal([]byte(raw), &s)
		if raw == `"-inf"` {
			if err != nil || !math.IsInf(float64(s), -1) {
				t.Errorf("-inf: got %v err=%v", s, err)
			}
			continue
		}
		if raw == `"INF"` {
			if err != nil || !math.IsInf(float64(s), 1) {
				t.Errorf("INF: got %v err=%v", s, err)
			}
			continue
		}
		if err == nil {
			t.Errorf("expected error for %s, got %v", raw, s)
		}
	}
}

// ─── 3. commands 格式 ───

// splitRedisInlineLine 按 redis-cli 的 sdssplitargs 规则解析一行 inline command（双引号、单引号、反斜杠转义、\xHH），
// 用来独立验证导出的转义
func splitRedisInlineLine(line string) ([]string, bool) {
	var args []string
	var cur []byte
	p := 0
	for {
		for p < len(line) && (line[p] == ' ') {
			p++
		}
		if p >= len(line) {
			return args, true
		}
		cur = cur[:0]
		inq, insq, done := false, false, false
		for !done {
			if inq {
				if p+3 < len(line) && line[p] == '\\' && line[p+1] == 'x' && isHex(line[p+2]) && isHex(line[p+3]) {
					cur = append(cur, hexVal(line[p+2])<<4|hexVal(line[p+3]))
					p += 4
				} else if p+1 < len(line) && line[p] == '\\' {
					p++
					switch line[p] {
					case 'n':
						cur = append(cur, '\n')
					case 'r':
						cur = append(cur, '\r')
					case 't':
						cur = append(cur, '\t')
					case 'b':
						cur = append(cur, '\b')
					case 'a':
						cur = append(cur, '\a')
					default:
						cur = append(cur, line[p])
					}
					p++
				} else if line[p] == '"' {
					if p+1 < len(line) && line[p+1] != ' ' {
						return nil, false // 闭合引号后面必须直接是空白或行尾
					}
					p++
					done = true
				} else {
					cur = append(cur, line[p])
					p++
				}
			} else if insq {
				if p+1 < len(line) && line[p] == '\\' && line[p+1] == '\'' {
					cur = append(cur, '\'')
					p += 2
				} else if line[p] == '\'' {
					if p+1 < len(line) && line[p+1] != ' ' {
						return nil, false
					}
					p++
					done = true
				} else {
					cur = append(cur, line[p])
					p++
				}
			} else {
				if p >= len(line) {
					done = true
					break
				}
				switch line[p] {
				case ' ':
					done = true
				case '"':
					inq = true
					p++
				case '\'':
					insq = true
					p++
				default:
					cur = append(cur, line[p])
					p++
				}
			}
		}
		args = append(args, string(cur))
	}
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func hexVal(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	}
	return c - 'A' + 10
}

func TestAppendRedisInlineArg(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"hello", ` "hello"`},
		{"", ` ""`},
		{`a"b\c`, ` "a\"b\\c"`},
		{"line1\nline2\r\t\x00\x1b\x7f", ` "line1\nline2\r\t\x00\x1b\x7f"`},
		{string([]byte{0x00, 0x01, 0xff, 0xfe}), ` "\x00\x01\xff\xfe"`},
		{"中文 key", ` "中文 key"`},
		{"bad\ufffdchar", ` "bad\xef\xbf\xbdchar"`},
		{"a\u00a0b", ` "a\xc2\xa0b"`},
	}
	for _, tc := range cases {
		if got := string(appendRedisInlineArg(nil, tc.in)); got != tc.want {
			t.Errorf("appendRedisInlineArg(%q) = %s, want %s", tc.in, got, tc.want)
		}
	}
}

func TestAppendRedisDumpCommands(t *testing.T) {
	bin := string([]byte{0x00, 0x01, 0x02, 0x03, 0xff})
	long := make([]string, redisWriteChunkSize+1)
	for i := range long {
		long[i] = strconv.Itoa(i)
	}
	cases := []struct {
		name       string
		dump       redisKeyDump
		includeTTL bool
		want       string
	}{
		{
			"string 带 ttl",
			redisKeyDump{Key: "k:1", Type: "string", TTL: 60, Str: "v\"1\n"},
			true,
			"SET \"k:1\" \"v\\\"1\\n\"\nEXPIRE \"k:1\" 60\n",
		},
		{
			"string 不导出 ttl",
			redisKeyDump{Key: "k:1", Type: "string", TTL: 60, Str: "v"},
			false,
			"SET \"k:1\" \"v\"\n",
		},
		{
			"string 永不过期",
			redisKeyDump{Key: "k", Type: "string", TTL: -1, Str: bin},
			true,
			"SET \"k\" \"\\x00\\x01\\x02\\x03\\xff\"\n",
		},
		{
			"hash 先 DEL",
			redisKeyDump{Key: "cfg", Type: "hash", TTL: -1, Hash: [][2]string{{"a", "1"}, {"b", bin}}},
			true,
			"DEL \"cfg\"\nHSET \"cfg\" \"a\" \"1\" \"b\" \"\\x00\\x01\\x02\\x03\\xff\"\n",
		},
		{
			"list",
			redisKeyDump{Key: "q", Type: "list", TTL: -1, List: []string{"x", "y"}},
			true,
			"DEL \"q\"\nRPUSH \"q\" \"x\" \"y\"\n",
		},
		{
			"set 带 ttl",
			redisKeyDump{Key: "tags", Type: "set", TTL: 15, Set: []string{"go", "redis"}},
			true,
			"DEL \"tags\"\nSADD \"tags\" \"go\" \"redis\"\nEXPIRE \"tags\" 15\n",
		},
		{
			"zset 含 +inf",
			redisKeyDump{Key: "z", Type: "zset", TTL: -1, ZSet: []redisZSetPair{{Score: 1.5, Member: "a"}, {Score: math.Inf(1), Member: "top"}}},
			true,
			"DEL \"z\"\nZADD \"z\" \"1.5\" \"a\" \"+inf\" \"top\"\n",
		},
		{
			"stream 保留 ID 与字段顺序",
			redisKeyDump{Key: "s", Type: "stream", TTL: 30, Stream: []redisStreamEntry{
				{ID: "1700000000000-0", Fields: [][2]string{{"f", "v"}}},
				{ID: "1700000000001-0", Fields: [][2]string{{"b", "2"}, {"a", "1"}}},
			}},
			true,
			"DEL \"s\"\nXADD \"s\" \"1700000000000-0\" \"f\" \"v\"\nXADD \"s\" \"1700000000001-0\" \"b\" \"2\" \"a\" \"1\"\nEXPIRE \"s\" 30\n",
		},
		{
			"超过 1000 个元素拆成多条命令",
			redisKeyDump{Key: "big", Type: "list", TTL: -1, List: long},
			true,
			"DEL \"big\"\n" + fmt.Sprintf("RPUSH \"big\" %s\n", strings.Join(quoteAll(long[:redisWriteChunkSize]), " ")) +
				"RPUSH \"big\" \"1000\"\n",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := string(appendRedisDumpCommands(nil, &tc.dump, tc.includeTTL))
			if got != tc.want {
				t.Fatalf("got:\n%s\nwant:\n%s", got, tc.want)
			}
		})
	}
}

func quoteAll(items []string) []string {
	out := make([]string, len(items))
	for i, s := range items {
		out[i] = strings.TrimPrefix(string(appendRedisInlineArg(nil, s)), " ")
	}
	return out
}

// 生成的命令文本按 redis-cli 的 inline 规则能原样解析回来，二进制也不丢字节
func TestDumpCommandsParseBackWithRedisCliRules(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	randomBytes := func() string {
		b := make([]byte, rng.Intn(30))
		for i := range b {
			// 覆盖控制字符、引号、反斜杠、十六进制字母与非法 UTF-8
			b[i] = byte(rng.Intn(256))
		}
		return string(b)
	}
	values := []string{"plain", `quote"inside`, `back\slash`, "new\nline", "\x00\x01\xff", randomBytes(), randomBytes(), randomBytes()}
	keys := []string{"k", "bin:\xff\x00", randomBytes()}

	for _, key := range keys {
		for _, typ := range []string{"string", "list", "set", "zset", "hash", "stream"} {
			d := redisKeyDump{Key: key, Type: typ, TTL: -1}
			switch typ {
			case "string":
				d.Str = values[0] + values[5]
			case "list":
				d.List = values
			case "set":
				d.Set = values
			case "zset":
				for i, v := range values {
					d.ZSet = append(d.ZSet, redisZSetPair{Score: float64(i) + 0.5, Member: v})
				}
			case "hash":
				for i, v := range values {
					d.Hash = append(d.Hash, [2]string{fmt.Sprintf("f%d", i) + v, v})
				}
			case "stream":
				for i, v := range values {
					d.Stream = append(d.Stream, redisStreamEntry{ID: fmt.Sprintf("170000000000%02d-0", i), Fields: [][2]string{{"f", v}, {"f", v}}})
				}
			}
			for _, line := range strings.Split(strings.TrimSuffix(string(appendRedisDumpCommands(nil, &d, true)), "\n"), "\n") {
				args, ok := splitRedisInlineLine(line)
				if !ok {
					t.Fatalf("redis-cli rules cannot parse line for %s key %x: %q", typ, []byte(key), line)
				}
				if args[1] != key {
					t.Fatalf("%s: key round trip got %x want %x", typ, []byte(args[1]), []byte(key))
				}
				if args[0] == "DEL" {
					continue
				}
				var got []string
				switch args[0] {
				case "SET":
					got = []string{args[2]}
				case "RPUSH", "SADD":
					got = args[2:]
				case "ZADD":
					for i := 2; i+1 < len(args); i += 2 {
						got = append(got, args[i+1])
					}
				case "HSET":
					for i := 2; i+1 < len(args); i += 2 {
						got = append(got, args[i], args[i+1])
					}
				case "XADD":
					got = args[3:]
				}
				want := []string(nil)
				switch typ {
				case "string":
					want = []string{d.Str}
				case "list":
					want = d.List
				case "set":
					want = d.Set
				case "zset":
					for _, z := range d.ZSet {
						want = append(want, z.Member)
					}
				case "hash":
					for _, kv := range d.Hash {
						want = append(want, kv[0], kv[1])
					}
				case "stream":
					for _, e := range d.Stream {
						if e.ID == args[2] {
							for _, kv := range e.Fields {
								want = append(want, kv[0], kv[1])
							}
						}
					}
				}
				if len(got) == 0 && len(want) == 0 {
					continue
				}
				if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
					t.Fatalf("%s key %x: values round trip mismatch\n got %x\nwant %x", typ, []byte(key), got, want)
				}
			}
		}
	}

	// 纯文本的命令行，应用自己的 inline 解析器（ParseRedisCommandArgs）也能读回来
	d := redisKeyDump{Key: "k", Type: "string", TTL: -1, Str: "line1\nline2\ttab \"quoted\""}
	line := strings.TrimSuffix(string(appendRedisDumpCommands(nil, &d, false)), "\n")
	args, err := ParseRedisCommandArgs(line)
	if err != nil || len(args) != 3 || args[2] != d.Str {
		t.Fatalf("ParseRedisCommandArgs(%q) = %#v err=%v", line, args, err)
	}
}

// ─── 4. 导出条目的 JSON ───

func TestAppendRedisExportEntry(t *testing.T) {
	bin := string([]byte{0x00, 0x01, 0x02, 0x03, 0xff})
	cases := []struct {
		name       string
		dump       redisKeyDump
		includeTTL bool
		want       string
	}{
		{
			"string",
			redisKeyDump{Key: "user:1", Type: "string", TTL: -1, Encoding: "embstr", Str: "hello"},
			true,
			`{"key":"user:1","type":"string","ttl":-1,"encoding":"embstr","value":"hello"}`,
		},
		{
			"二进制 string",
			redisKeyDump{Key: "blob", Type: "string", TTL: 100, Str: bin},
			true,
			`{"key":"blob","type":"string","ttl":100,"value":{"$b64":"AAECA/8="}}`,
		},
		{
			"二进制的键名",
			redisKeyDump{Key: bin, Type: "string", TTL: -1, Str: "x"},
			true,
			`{"key":{"$b64":"AAECA/8="},"type":"string","ttl":-1,"value":"x"}`,
		},
		{
			"hash",
			redisKeyDump{Key: "cfg", Type: "hash", TTL: -1, Hash: [][2]string{{"theme", "dark"}, {"secret", bin}}},
			true,
			`{"key":"cfg","type":"hash","ttl":-1,"value":[["theme","dark"],["secret",{"$b64":"AAECA/8="}]]}`,
		},
		{
			"list 截断",
			redisKeyDump{Key: "q", Type: "list", TTL: -1, List: []string{"a", bin}, Truncated: true},
			true,
			`{"key":"q","type":"list","ttl":-1,"value":["a",{"$b64":"AAECA/8="}],"truncated":true}`,
		},
		{
			"zset",
			redisKeyDump{Key: "z", Type: "zset", TTL: -1, ZSet: []redisZSetPair{{Score: 1.5, Member: "a"}, {Score: 2, Member: "b"}}},
			true,
			`{"key":"z","type":"zset","ttl":-1,"value":[[1.5,"a"],[2,"b"]]}`,
		},
		{
			"zset 的 ±inf 写成字符串",
			redisKeyDump{Key: "z", Type: "zset", TTL: -1, ZSet: []redisZSetPair{{Score: math.Inf(1), Member: "a"}, {Score: math.Inf(-1), Member: "b"}}},
			true,
			`{"key":"z","type":"zset","ttl":-1,"value":[["+inf","a"],["-inf","b"]]}`,
		},
		{
			"stream",
			redisKeyDump{Key: "s", Type: "stream", TTL: -1, Stream: []redisStreamEntry{{ID: "1700000000000-0", Fields: [][2]string{{"f", "v"}}}}},
			true,
			`{"key":"s","type":"stream","ttl":-1,"value":[["1700000000000-0",[["f","v"]]]]}`,
		},
		{
			"不导出 ttl 就没有 ttl 字段",
			redisKeyDump{Key: "a", Type: "string", TTL: 60, Str: "x"},
			false,
			`{"key":"a","type":"string","value":"x"}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := string(appendRedisExportEntry(nil, &tc.dump, tc.includeTTL)); got != tc.want {
				t.Fatalf("got  %s\nwant %s", got, tc.want)
			}
		})
	}
}

// ─── 5. 内存假实现（接口层） ───

type memRedisKey struct {
	dump     redisKeyDump
	expireAt time.Time // 零值 = 永不过期
}

// memRedis 同时实现 redisExportSource / redisImportTarget / redisBigKeySource，用来单测编排逻辑
type memRedis struct {
	mu   sync.Mutex
	data map[string]*memRedisKey

	// 故意制造的异常
	scanDup    map[string]bool  // SCAN 每次都把这个键多返回一次（rehash 期间的重复）
	scanErr    error            // SCAN 整体失败
	fetchErr   error            // Fetch 整体失败
	readErr    map[string]error // 服务器拒绝读这个键
	writeErr   error            // 事务整体失败，这批键的最终状态不确定
	txAbort    bool             // 下一次 Write 在执行前被整体拒绝（FLUSHDB 也没执行）
	reject     map[string]error // 服务器拒绝写这个键
	probeErr   error            // 探测 MEMORY USAGE 时的整体性失败
	memoryOK   bool
	inspectErr error

	// 调用记录
	fetchSizes  []int
	writeSizes  []int
	writeFlush  []bool
	existsCalls int
	pttlCalls   int
	flushes     int
	probeCalls  int
	inspectMem  []bool
}

func newMemRedis() *memRedis {
	return &memRedis{
		data:     make(map[string]*memRedisKey),
		scanDup:  make(map[string]bool),
		readErr:  make(map[string]error),
		reject:   make(map[string]error),
		memoryOK: true,
	}
}

func (m *memRedis) put(dumps ...redisKeyDump) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, d := range dumps {
		k := &memRedisKey{dump: d}
		if d.TTL > 0 {
			k.expireAt = time.Now().Add(time.Duration(d.TTL) * time.Second)
		}
		m.data[d.Key] = k
	}
}

// get 调用方持有 m.mu；过期了的键顺手删掉
func (m *memRedis) get(key string) *memRedisKey {
	k, ok := m.data[key]
	if !ok {
		return nil
	}
	if !k.expireAt.IsZero() && !time.Now().Before(k.expireAt) {
		delete(m.data, key)
		return nil
	}
	return k
}

func (m *memRedis) liveSorted() []string {
	keys := make([]string, 0, len(m.data))
	for k := range m.data {
		if m.get(k) != nil {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return keys
}

// ttlOf 剩余秒数，按 Redis 的口径四舍五入；-1 = 永不过期，-2 = 不存在
func (m *memRedis) ttlOf(key string) int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	k, ok := m.data[key]
	if !ok || m.get(key) == nil {
		return -2
	}
	if k.expireAt.IsZero() {
		return -1
	}
	return int64((time.Until(k.expireAt) + 500*time.Millisecond) / time.Second)
}

func (m *memRedis) dumpOf(key string) redisKeyDump {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := m.get(key)
	if k == nil {
		return redisKeyDump{Key: key, Missing: true}
	}
	return k.dump
}

// ---- redisExportSource ----

func (m *memRedis) Scan(_ context.Context, cursor uint64, pattern string, count int64) ([]string, uint64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.scanErr != nil {
		return nil, 0, m.scanErr
	}
	var keys []string
	for _, k := range m.liveSorted() {
		if redisGlobMatch(pattern, k) {
			keys = append(keys, k)
		}
	}
	page := int64(3)
	if count > 0 {
		page = count
	}
	start := int64(cursor)
	if start >= int64(len(keys)) {
		return nil, 0, nil
	}
	end := min(start+page, int64(len(keys)))
	out := append([]string(nil), keys[start:end]...)
	for k, dup := range m.scanDup {
		if dup && m.get(k) != nil && start == 0 {
			out = append(out, k) // 每轮 SCAN 的第一页多带一个重复键
		}
	}
	var next uint64
	if end < int64(len(keys)) {
		next = uint64(end)
	}
	return out, next, nil
}

func (m *memRedis) Fetch(_ context.Context, keys []string, want redisExportWant, emit func(d *redisKeyDump)) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchSizes = append(m.fetchSizes, len(keys))
	if m.fetchErr != nil {
		return m.fetchErr
	}
	for _, k := range keys {
		d := redisKeyDump{Key: k, TTL: -1}
		live := m.get(k)
		if err := m.readErr[k]; err != nil {
			if live != nil {
				d.Type = live.dump.Type
			}
			d.Err = err
			emit(&d)
			continue
		}
		if live == nil {
			d.Missing = true
			emit(&d)
			continue
		}
		d = live.dump
		d.TTL = -1
		if want.includeTTL {
			d.TTL = m.ttlLocked(k, live)
		}
		if n := want.maxElementsPerKey; n > 0 {
			switch d.Type {
			case "list":
				if int64(len(d.List)) > n {
					d.List, d.Truncated = d.List[:n], true
				}
			case "set":
				if int64(len(d.Set)) > n {
					d.Set, d.Truncated = d.Set[:n], true
				}
			case "hash":
				if int64(len(d.Hash)) > n {
					d.Hash, d.Truncated = d.Hash[:n], true
				}
			case "zset":
				if int64(len(d.ZSet)) > n {
					d.ZSet, d.Truncated = d.ZSet[:n], true
				}
			case "stream":
				if int64(len(d.Stream)) > n {
					d.Stream, d.Truncated = d.Stream[:n], true
				}
			}
		}
		emit(&d)
	}
	return nil
}

func (m *memRedis) ttlLocked(key string, k *memRedisKey) int64 {
	if k.expireAt.IsZero() {
		return -1
	}
	if !time.Now().Before(k.expireAt) {
		return -2
	}
	return int64((time.Until(k.expireAt) + 500*time.Millisecond) / time.Second)
}

// ---- redisImportTarget ----

func (m *memRedis) Exists(_ context.Context, keys []string) ([]bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.existsCalls++
	out := make([]bool, len(keys))
	for i, k := range keys {
		out[i] = m.get(k) != nil
	}
	return out, nil
}

func (m *memRedis) PTTL(_ context.Context, keys []string) ([]int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pttlCalls++
	out := make([]int64, len(keys))
	for i, k := range keys {
		live := m.get(k)
		switch {
		case live == nil:
			out[i] = -2
		case live.expireAt.IsZero():
			out[i] = -1
		default:
			out[i] = time.Until(live.expireAt).Milliseconds()
		}
	}
	return out, nil
}

func (m *memRedis) Write(_ context.Context, records []redisImportRecord, flushFirst bool) ([]error, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.writeSizes = append(m.writeSizes, len(records))
	m.writeFlush = append(m.writeFlush, flushFirst)
	if m.writeErr != nil {
		return nil, false, m.writeErr
	}
	if m.txAbort {
		m.txAbort = false
		errs := make([]error, len(records))
		for i := range errs {
			errs[i] = fakeRedisError("EXECABORT Transaction discarded because of previous errors.")
		}
		return errs, false, nil
	}
	flushed := false
	if flushFirst {
		m.flushes++
		m.data = make(map[string]*memRedisKey)
		flushed = true
	}
	errs := make([]error, len(records))
	for i, rec := range records {
		if e := m.reject[rec.key]; e != nil {
			errs[i] = e
			continue
		}
		k := &memRedisKey{dump: redisKeyDump{
			Key: rec.key, Type: rec.typ, TTL: rec.fileTTL,
			Str: rec.str, List: rec.list, Set: rec.set, Hash: rec.hash, ZSet: rec.zset, Stream: rec.stream,
		}}
		switch rec.expire.kind {
		case redisExpireSeconds:
			k.expireAt = time.Now().Add(time.Duration(rec.expire.value) * time.Second)
		case redisExpireMillis:
			k.expireAt = time.Now().Add(time.Duration(rec.expire.value) * time.Millisecond)
		}
		m.data[rec.key] = k
	}
	return errs, flushed, nil
}

// ---- redisBigKeySource ----

func (m *memRedis) ProbeMemory(context.Context) (bool, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.probeCalls++
	if m.probeErr != nil {
		return false, "", m.probeErr
	}
	if !m.memoryOK {
		return false, "NOPERM no permissions to access the 'memory|usage' command", nil
	}
	return true, "", nil
}

func (m *memRedis) Inspect(_ context.Context, keys []string, useMemory bool) ([]redisKeyMeasure, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.inspectMem = append(m.inspectMem, useMemory)
	if m.inspectErr != nil {
		return nil, m.inspectErr
	}
	out := make([]redisKeyMeasure, len(keys))
	for i, k := range keys {
		me := redisKeyMeasure{key: k, ttl: -1}
		live := m.get(k)
		if live == nil {
			me.missing = true
			out[i] = me
			continue
		}
		me.typ, me.encoding = live.dump.Type, "mock"
		me.ttl = m.ttlLocked(k, live)
		me.elements = redisDumpElements(&live.dump)
		me.bytes = live.dump.size()
		if useMemory {
			me.memory = 64 + me.bytes + me.elements*16
		}
		out[i] = me
	}
	return out, nil
}

func redisDumpElements(d *redisKeyDump) int64 {
	switch d.Type {
	case "string":
		return int64(len(d.Str))
	case "list":
		return int64(len(d.List))
	case "set":
		return int64(len(d.Set))
	case "hash":
		return int64(len(d.Hash))
	case "zset":
		return int64(len(d.ZSet))
	case "stream":
		return int64(len(d.Stream))
	}
	return 0
}

// ─── 6. 导出 / 导入编排（接口层） ───

// XRANGE 的回复形状按真实 Redis 7（RESP2）来的：每条记录 [id, [字段, 值…]]，字段值在里层。
// 此前解析和假服务都按「平铺」写的，两边一起错、单测一直绿，真实库上一有 stream 键就导出失败
func TestParseRedisStreamReply(t *testing.T) {
	raw := []any{
		[]any{"1700000000000-0", []any{"z", "1", "a", "2", "z", "3"}},
		[]any{"1700000000001-0", []any{"k", "\x00\xff"}},
	}
	got, err := parseRedisStreamReply(raw)
	if err != nil {
		t.Fatalf("parseRedisStreamReply: %v", err)
	}
	want := []redisStreamEntry{
		{ID: "1700000000000-0", Fields: [][2]string{{"z", "1"}, {"a", "2"}, {"z", "3"}}},
		{ID: "1700000000001-0", Fields: [][2]string{{"k", "\x00\xff"}}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("stream entries mismatch (field order / duplicate fields must survive): %+v", got)
	}
	if got, err := parseRedisStreamReply([]any{}); err != nil || len(got) != 0 {
		t.Fatalf("empty range should parse to no entries, got %+v err=%v", got, err)
	}

	for name, bad := range map[string]any{
		"flat entry":            []any{[]any{"1700000000000-0", "f", "v"}},
		"odd field count":       []any{[]any{"1700000000000-0", []any{"f", "v", "f2"}}},
		"flat entry with pairs": []any{[]any{"1700000000000-0", "f", "v", "f2", "v2", "x"}},
		"non-string field":      []any{[]any{"1700000000000-0", []any{int64(1), "v"}}},
		"non-string id":         []any{[]any{int64(7), []any{"f", "v"}}},
		"reply not array":       "x",
		"entry not array":       []any{"x"},
		"outer nil entry":       []any{nil},
		"missing field val":     []any{[]any{"1-0", []any{"f"}}},
	} {
		if _, err := parseRedisStreamReply(bad); err == nil {
			t.Errorf("%s: expected an error, got none", name)
		}
	}
}

func TestRedisExportImportRoundTrip(t *testing.T) {
	bin := string([]byte{0x00, 0x01, 0x02, 0x03, 0xff})
	binKey := "bin:\xff\x00key"
	src := newMemRedis()
	src.put(
		strDump("user:1", "hello", -1),
		strDump("literal", `{"$b64":"x"}`, 120),
		strDump(binKey, bin, 100),
		hashDump("cfg", -1, "theme", "dark", "secret", bin),
		listDump("q", -1, "a", bin, "c"),
		setDump("tags", 50, "go", "redis", bin),
		zsetDump("z", -1, redisZSetPair{Score: 1.5, Member: "a"}, redisZSetPair{Score: math.Inf(1), Member: "b"}, redisZSetPair{Score: -2.5, Member: bin}),
		streamDump("s", -1, streamEntry("1700000000000-0", "f", "v", "f", "dup"), streamEntry("1700000000001-0", "k", bin)),
		redisKeyDump{Key: "doc:1", Type: "ReJSON-RL", TTL: -1}, // 模块自定义类型
	)
	src.scanDup["user:1"] = true // SCAN 把它多返回一次

	out := filepath.Join(t.TempDir(), "export.json")
	res, err := exportRedisKeys(context.Background(), src, redisExportParams{db: 1, pattern: "*", format: "json", includeTTL: true, path: out})
	if err != nil {
		t.Fatalf("exportRedisKeys: %v", err)
	}
	if res.Rows != 8 || !res.Truncated || res.Path != out || res.Bytes <= 0 {
		t.Fatalf("unexpected export result (8 keys + 1 skipped => Truncated): %+v", res)
	}
	if info, err := os.Stat(out); err != nil || info.Size() != res.Bytes {
		t.Fatalf("Bytes should be the file size: res=%+v stat err=%v", res, err)
	}

	doc := exportDocOf(t, out)
	if doc.Version != 1 || doc.Type != "idblink-redis-export" || doc.DB != 1 || len(doc.Keys) != 8 {
		t.Fatalf("unexpected document header: %+v", doc)
	}
	if doc.SkippedCount != 1 || len(doc.Skipped) != 1 || docBytes(doc.Skipped[0]["key"]) != "doc:1" || doc.Skipped[0]["type"] != "ReJSON-RL" || doc.Skipped[0]["reason"] != "unsupported key type" {
		t.Fatalf("unexpected skipped: %+v", doc.Skipped)
	}

	dst := newMemRedis()
	imp, err := importRedisKeys(context.Background(), dst, redisImportParams{path: out, mode: "overwrite", ttlMode: "file", batchSize: 3})
	if err != nil {
		t.Fatalf("importRedisKeys: %v", err)
	}
	if imp.Read != 8 || imp.Inserted != 8 || imp.Modified != 0 || imp.Failed != 0 || imp.Path != out {
		t.Fatalf("unexpected import result: %+v", imp)
	}
	if fmt.Sprint(dst.writeSizes) != "[3 3 2]" {
		t.Fatalf("expected batches of 3/3/2, got %v", dst.writeSizes)
	}

	// 逐个键核对：类型、内容、字节、TTL
	if got := dst.dumpOf("user:1"); got.Type != "string" || got.Str != "hello" {
		t.Fatalf("user:1: %+v", got)
	}
	if got := dst.dumpOf("literal"); got.Str != `{"$b64":"x"}` {
		t.Fatalf("literal $b64 text must stay a string: %+v", got)
	}
	if got := dst.dumpOf(binKey); got.Str != bin || dst.ttlOf(binKey) < 99 || dst.ttlOf(binKey) > 100 {
		t.Fatalf("binary key/value mismatch: %+v ttl=%d", got, dst.ttlOf(binKey))
	}
	if got := dst.dumpOf("cfg"); len(got.Hash) != 2 || got.Hash[0] != [2]string{"secret", bin} && got.Hash[1] != [2]string{"secret", bin} {
		t.Fatalf("hash mismatch: %+v", got.Hash)
	}
	if got := dst.dumpOf("q"); len(got.List) != 3 || got.List[1] != bin {
		t.Fatalf("list mismatch: %+v", got.List)
	}
	if got := dst.dumpOf("tags"); len(got.Set) != 3 || dst.ttlOf("tags") < 49 || dst.ttlOf("tags") > 50 {
		t.Fatalf("set mismatch: %+v ttl=%d", got.Set, dst.ttlOf("tags"))
	}
	if got := dst.dumpOf("z"); len(got.ZSet) != 3 || got.ZSet[0].Score != 1.5 || !math.IsInf(got.ZSet[1].Score, 1) || got.ZSet[2].Score != -2.5 || got.ZSet[2].Member != bin {
		t.Fatalf("zset mismatch: %+v", got.ZSet)
	}
	if got := dst.dumpOf("s"); len(got.Stream) != 2 || len(got.Stream[0].Fields) != 2 || got.Stream[0].Fields[1] != [2]string{"f", "dup"} || got.Stream[1].Fields[0][1] != bin {
		t.Fatalf("stream mismatch (field order / duplicate field names must survive): %+v", got.Stream)
	}
	if _, ok := dst.data["doc:1"]; ok {
		t.Fatal("unsupported type must not be imported")
	}
	if dst.ttlOf("user:1") != -1 || dst.ttlOf("literal") < 119 || dst.ttlOf("literal") > 120 {
		t.Fatalf("unexpected ttls: user:1=%d literal=%d", dst.ttlOf("user:1"), dst.ttlOf("literal"))
	}
}

func TestRedisExportLimitKeysAndTruncation(t *testing.T) {
	src := newMemRedis()
	src.put(
		listDump("k1", 30, "1", "2", "3", "4"),
		strDump("k2", "v2", -1),
		strDump("k3", "v3", -1),
		strDump("k4", "v4", -1),
	)

	// SCAN + Limit=2：只取 2 个键就停，Truncated
	res, err := exportRedisKeys(context.Background(), src, redisExportParams{format: "json", pattern: "*", limit: 2, includeTTL: true, path: filepath.Join(t.TempDir(), "a.json")})
	if err != nil || res.Rows != 2 || !res.Truncated {
		t.Fatalf("limit=2: %+v err=%v", res, err)
	}
	totalFetched := 0
	for _, n := range src.fetchSizes {
		totalFetched += n
	}
	if totalFetched != 2 {
		t.Fatalf("Limit 之外的键不该再去取值: fetchSizes=%v", src.fetchSizes)
	}

	// Limit 不小于键数：完整导出，不算截断
	res, err = exportRedisKeys(context.Background(), src, redisExportParams{format: "json", pattern: "*", limit: 10, includeTTL: true, path: filepath.Join(t.TempDir(), "b.json")})
	if err != nil || res.Rows != 4 || res.Truncated {
		t.Fatalf("limit=10: %+v err=%v", res, err)
	}

	// 指定 Keys + Limit
	res, err = exportRedisKeys(context.Background(), src, redisExportParams{format: "json", keys: []string{"k1", "k2", "k3"}, limit: 2, includeTTL: true, path: filepath.Join(t.TempDir(), "c.json")})
	if err != nil || res.Rows != 2 || !res.Truncated || src.existsCalls != 0 {
		t.Fatalf("keys+limit: %+v err=%v", res, err)
	}

	// 指定 Keys + MaxElementsPerKey=2 + 不导出 TTL
	path := filepath.Join(t.TempDir(), "d.json")
	res, err = exportRedisKeys(context.Background(), src, redisExportParams{format: "json", keys: []string{"k1", "k2"}, maxElementsPerKey: 2, includeTTL: false, path: path})
	if err != nil || res.Rows != 2 || res.Truncated {
		t.Fatalf("keys+maxElements: %+v err=%v", res, err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), `"ttl"`) || strings.Contains(string(raw), "EXPIRE") {
		t.Fatalf("IncludeTTL=false must omit ttl: %s", raw)
	}
	if !strings.Contains(string(raw), `"key":"k1","type":"list","value":["1","2"],"truncated":true`) {
		t.Fatalf("k1 should be cut to 2 elements and flagged truncated: %s", raw)
	}
	if strings.Contains(string(raw), `"key":"k2","type":"string","value":"v2","truncated"`) {
		t.Fatalf("string keys are never truncated: %s", raw)
	}

	// commands 格式
	cmdPath := filepath.Join(t.TempDir(), "dump.redis")
	res, err = exportRedisKeys(context.Background(), src, redisExportParams{format: "commands", keys: []string{"k1", "k2"}, maxElementsPerKey: 2, includeTTL: true, path: cmdPath})
	if err != nil || res.Rows != 2 {
		t.Fatalf("commands: %+v err=%v", res, err)
	}
	cmdRaw, _ := os.ReadFile(cmdPath)
	want := "DEL \"k1\"\nRPUSH \"k1\" \"1\" \"2\"\nEXPIRE \"k1\" 30\nSET \"k2\" \"v2\"\n"
	if string(cmdRaw) != want {
		t.Fatalf("commands output:\ngot  %q\nwant %q", string(cmdRaw), want)
	}
}

func TestRedisExportSkippedMissingAndFailures(t *testing.T) {
	src := newMemRedis()
	src.put(strDump("ok", "v", -1), strDump("denied", "v", -1), strDump("gone", "v", -1))
	src.readErr["denied"] = fakeRedisError("NOPERM no permissions to access the 'get' command")
	src.readErr["gone"] = fakeRedisError("WRONGTYPE Operation against a key holding the wrong kind of value")

	path := filepath.Join(t.TempDir(), "skip.json")
	res, err := exportRedisKeys(context.Background(), src, redisExportParams{format: "json", pattern: "*", includeTTL: true, path: path})
	if err != nil {
		t.Fatal(err)
	}
	if res.Rows != 1 || !res.Truncated {
		t.Fatalf("two skipped keys => Rows=1 and Truncated: %+v", res)
	}
	doc := exportDocOf(t, path)
	if doc.SkippedCount != 2 || len(doc.Skipped) != 2 || !strings.Contains(doc.Skipped[0]["reason"].(string), "NOPERM") {
		t.Fatalf("unexpected skipped: %+v", doc.Skipped)
	}

	// SCAN 之后消失的键：不导出、不计入跳过、不占用 Limit
	many := newMemRedis()
	for i := 0; i < 60; i++ {
		many.put(redisKeyDump{Key: fmt.Sprintf("mod:%02d", i), Type: "MBbloom--", TTL: -1})
	}
	skipPath := filepath.Join(t.TempDir(), "many.json")
	res, err = exportRedisKeys(context.Background(), many, redisExportParams{format: "json", pattern: "*", includeTTL: true, path: skipPath})
	if err != nil || res.Rows != 0 {
		t.Fatalf("all skipped: %+v err=%v", res, err)
	}
	doc = exportDocOf(t, skipPath)
	if doc.SkippedCount != 60 || len(doc.Skipped) != redisExportMaxSkipped || len(doc.Keys) != 0 {
		t.Fatalf("skipped details capped at %d: count=%d len=%d", redisExportMaxSkipped, doc.SkippedCount, len(doc.Skipped))
	}

	// Missing：过期了的键不会写进文件、也不算跳过
	expired := newMemRedis()
	expired.put(strDump("a", "1", -1))
	expired.data["gone"] = &memRedisKey{dump: strDump("gone", "v", 1), expireAt: time.Now().Add(-time.Second)}
	expPath := filepath.Join(t.TempDir(), "exp.json")
	res, err = exportRedisKeys(context.Background(), expired, redisExportParams{format: "json", keys: []string{"gone", "a"}, includeTTL: true, path: expPath})
	if err != nil || res.Rows != 1 || res.Truncated {
		t.Fatalf("missing key should not mark truncated: %+v err=%v", res, err)
	}
	doc = exportDocOf(t, expPath)
	if doc.SkippedCount != 0 || len(doc.Keys) != 1 {
		t.Fatalf("missing key should not appear in skipped: %+v", doc)
	}
}

func TestRedisExportAbortsAndCleansUp(t *testing.T) {
	// SCAN 失败、取值整体失败、取消：都不留下目标文件和临时文件
	for name, setup := range map[string]func(src *memRedis) (context.Context, context.CancelFunc){
		"scan": func(src *memRedis) (context.Context, context.CancelFunc) {
			src.scanErr = fakeRedisError("LOADING Redis is loading the dataset in memory")
			return context.Background(), func() {}
		},
		"fetch": func(src *memRedis) (context.Context, context.CancelFunc) {
			src.fetchErr = errors.New("simulated connection reset")
			return context.Background(), func() {}
		},
		"cancel": func(src *memRedis) (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			out := filepath.Join(dir, "out.json")
			src := newMemRedis()
			src.put(strDump("a", "1", -1))
			ctx, cancel := setup(src)
			defer cancel()
			if _, err := exportRedisKeys(ctx, src, redisExportParams{format: "json", pattern: "*", includeTTL: true, path: out}); err == nil {
				t.Fatal("expected error")
			}
			if entries, _ := os.ReadDir(dir); len(entries) != 0 {
				t.Fatalf("temp file must be removed on error, remaining=%v", entries)
			}
		})
	}
}

// ─── 7. 导入：模式、TTL、格式校验、清库、错误处理 ───

func TestRedisImportModesAndTTLModes(t *testing.T) {
	// 带 UTF-8 BOM，而且 keys 放在 type / version 前面：验证单遍跳过再回退定位
	content := "\xEF\xBB\xBF" + `{
  "keys": [
    {"key":"exist","type":"string","ttl":500,"value":"new-val"},
    {"key":"persist","type":"string","ttl":500,"value":"new-persist"},
    {"key":"fresh","type":"string","ttl":300,"value":"fresh-val"}
  ],
  "db": 0,
  "type": "idblink-redis-export",
  "version": 1
}`
	in := writeRedisTestFile(t, "reordered.json", content)

	// 1. skip：已存在的跳过，新的按文件 TTL 写入
	dstSkip := newMemRedis()
	dstSkip.put(strDump("exist", "old", 42), strDump("persist", "old-p", -1))
	res, err := importRedisKeys(context.Background(), dstSkip, redisImportParams{path: in, mode: "skip", ttlMode: "file", batchSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if res.Read != 3 || res.Inserted != 1 || res.Modified != 0 || res.Failed != 0 {
		t.Fatalf("skip result: %+v", res)
	}
	if dstSkip.dumpOf("exist").Str != "old" || dstSkip.dumpOf("fresh").Str != "fresh-val" || dstSkip.ttlOf("fresh") < 299 {
		t.Fatalf("skip data: exist=%+v fresh=%+v ttl=%d", dstSkip.dumpOf("exist"), dstSkip.dumpOf("fresh"), dstSkip.ttlOf("fresh"))
	}

	// 2. overwrite + ttlMode=keep：已有键沿用原来的 TTL（42s / 永不过期），目标里没有的键按文件还原（300s）
	dstKeep := newMemRedis()
	dstKeep.put(strDump("exist", "old", 42), strDump("persist", "old-p", -1))
	res, err = importRedisKeys(context.Background(), dstKeep, redisImportParams{path: in, mode: "overwrite", ttlMode: "keep", batchSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if res.Read != 3 || res.Inserted != 3 || res.Modified != 2 || res.Failed != 0 {
		t.Fatalf("keep result: %+v", res)
	}
	if dstKeep.dumpOf("exist").Str != "new-val" || dstKeep.ttlOf("exist") < 41 || dstKeep.ttlOf("exist") > 42 {
		t.Fatalf("exist should keep 42s ttl, got ttl=%d", dstKeep.ttlOf("exist"))
	}
	if dstKeep.dumpOf("persist").Str != "new-persist" || dstKeep.ttlOf("persist") != -1 {
		t.Fatalf("persist had no ttl, keep should keep no ttl: got ttl=%d", dstKeep.ttlOf("persist"))
	}
	if dstKeep.ttlOf("fresh") < 299 || dstKeep.ttlOf("fresh") > 300 {
		t.Fatalf("fresh did not exist in target, keep should fall back to file ttl 300s: got %d", dstKeep.ttlOf("fresh"))
	}

	// 3. overwrite + ttlMode=none：一律不设 TTL
	dstNone := newMemRedis()
	dstNone.put(strDump("exist", "old", 42))
	res, err = importRedisKeys(context.Background(), dstNone, redisImportParams{path: in, mode: "overwrite", ttlMode: "none", batchSize: 10})
	if err != nil || res.Inserted != 3 || res.Modified != 1 {
		t.Fatalf("none result: %+v err=%v", res, err)
	}
	for _, k := range []string{"exist", "persist", "fresh"} {
		if dstNone.ttlOf(k) != -1 {
			t.Errorf("none mode: key %s got ttl=%d, want -1", k, dstNone.ttlOf(k))
		}
	}

	// 4. 同一批里出现重名键
	dupIn := writeRedisTestFile(t, "dup.json", `{"version":1,"type":"idblink-redis-export","db":0,"keys":[
  {"key":"k","type":"string","ttl":100,"value":"v1"},
  {"key":"k","type":"string","ttl":200,"value":"v2"}
]}`)
	dstDupSkip := newMemRedis()
	res, err = importRedisKeys(context.Background(), dstDupSkip, redisImportParams{path: dupIn, mode: "skip", ttlMode: "file", batchSize: 10})
	if err != nil || res.Inserted != 1 || res.Modified != 0 || dstDupSkip.dumpOf("k").Str != "v1" {
		t.Fatalf("intra-batch dup under skip: res=%+v val=%+v err=%v", res, dstDupSkip.dumpOf("k"), err)
	}
	dstDupKeep := newMemRedis()
	res, err = importRedisKeys(context.Background(), dstDupKeep, redisImportParams{path: dupIn, mode: "overwrite", ttlMode: "keep", batchSize: 10})
	if err != nil || res.Inserted != 2 || res.Modified != 1 || dstDupKeep.dumpOf("k").Str != "v2" || dstDupKeep.ttlOf("k") < 99 || dstDupKeep.ttlOf("k") > 100 {
		t.Fatalf("intra-batch dup under overwrite+keep should keep v1's 100s ttl: res=%+v val=%+v ttl=%d err=%v", res, dstDupKeep.dumpOf("k"), dstDupKeep.ttlOf("k"), err)
	}
}

func TestRedisImportRejectsBadFilesBeforeFlushDB(t *testing.T) {
	cases := []struct {
		name, content, want string
	}{
		{"空文件", "", "empty"},
		{"不是对象", `[]`, "JSON object"},
		{"type 不对", `{"version":1,"type":"other","keys":[{"key":"a","type":"string","value":"1"}]}`, "unsupported type"},
		{"缺 type", `{"version":1,"keys":[{"key":"a","type":"string","value":"1"}]}`, `missing "type"`},
		{"version 不对", `{"version":2,"type":"idblink-redis-export","keys":[{"key":"a","type":"string","value":"1"}]}`, "unsupported version"},
		{"缺 version", `{"type":"idblink-redis-export","keys":[{"key":"a","type":"string","value":"1"}]}`, `missing "version"`},
		{"缺 keys", `{"version":1,"type":"idblink-redis-export"}`, `missing "keys"`},
		{"keys 不是数组", `{"version":1,"type":"idblink-redis-export","keys":{}}`, "JSON array"},
		{"keys 排前面但 version 不对", `{"keys":[{"key":"a","type":"string","value":"1"}],"type":"idblink-redis-export","version":9}`, "unsupported version"},
		{"FlushDB 时文件空 keys 拒绝清库", `{"version":1,"type":"idblink-redis-export","keys":[]}`, "refusing to flush"},
		{"FlushDB 时第二条键格式不对拒绝清库", `{"version":1,"type":"idblink-redis-export","keys":[{"key":"a","type":"string","value":"1"},{"key":"b","type":"bad","value":"2"}]}`, "unsupported key type"},
		{"FlushDB 时文件尾部截断拒绝清库", `{"version":1,"type":"idblink-redis-export","keys":[{"key":"a","type":"string","value":"1"}`, "malformed JSON"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := writeRedisTestFile(t, tc.name+".json", tc.content)
			dst := newMemRedis()
			dst.put(strDump("keep", "safe", -1))
			_, err := importRedisKeys(context.Background(), dst, redisImportParams{path: p, flush: true, mode: "overwrite", ttlMode: "file", batchSize: 10})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got err=%v, want substring %q", err, tc.want)
			}
			if dst.flushes != 0 || dst.dumpOf("keep").Str != "safe" {
				t.Fatalf("FlushDB must not run when pre-validation fails (flushes=%d)", dst.flushes)
			}
		})
	}
}

func TestRedisImportFlushDBFailureScenariosAndErrorCap(t *testing.T) {
	// 1. 第一批 FLUSHDB 成功，第二批写入失败 -> 错误必须写明库已清空且目前只有第一批的数据
	p := writeRedisTestFile(t, "two.json", `{"version":1,"type":"idblink-redis-export","db":3,"keys":[
  {"key":"k1","type":"string","value":"1"},
  {"key":"k2","type":"string","value":"2"}
]}`)
	dst := newMemRedis()
	dst.put(strDump("old", "gone", -1))
	failOnSecond := &countingWriteTarget{memRedis: dst, failBatch: 2}
	res, err := importRedisKeys(context.Background(), failOnSecond, redisImportParams{db: 3, path: p, flush: true, mode: "overwrite", ttlMode: "file", batchSize: 1})
	if err == nil || !strings.Contains(err.Error(), "db 3 was flushed with FLUSHDB") || !strings.Contains(err.Error(), "1 keys") {
		t.Fatalf("expected clear flushed notice, got err=%v", err)
	}
	if res.Inserted != 1 || res.Failed != 1 || dst.flushes != 1 || !dst.dumpOf("old").Missing {
		t.Fatalf("unexpected state after second-batch failure: res=%+v flushes=%d", res, dst.flushes)
	}
	if dst.existsCalls != 1 {
		t.Fatalf("first batch after FLUSHDB should skip EXISTS (only batch 2 calls it), got %d", dst.existsCalls)
	}

	// 2. 第一批连着 FLUSHDB 发出去但没拿到回包 -> 错误说明库可能已被清空
	dstLost := newMemRedis()
	dstLost.writeErr = io.ErrUnexpectedEOF
	_, err = importRedisKeys(context.Background(), dstLost, redisImportParams{db: 2, path: p, flush: true, mode: "overwrite", ttlMode: "file", batchSize: 10})
	if err == nil || !strings.Contains(err.Error(), "FLUSHDB was sent to db 2") || !strings.Contains(err.Error(), "may have been cleared") {
		t.Fatalf("expected unconfirmed flush notice, got err=%v", err)
	}

	// 3. 非清库导入，超过 20 条非法键 + 1 条合法键 + 1 条服务器拒绝写：Errors 封顶 20 条，合法键照常落库
	var sb strings.Builder
	sb.WriteString(`{"version":1,"type":"idblink-redis-export","db":0,"keys":[`)
	for i := 0; i < 25; i++ {
		fmt.Fprintf(&sb, `{"key":"bad:%d","type":"list","value":[]},`, i)
	}
	sb.WriteString(`{"key":"rejected","type":"string","value":"x"},{"key":"good","type":"string","value":"ok"}]}`)
	mixed := writeRedisTestFile(t, "mixed.json", sb.String())
	dstMix := newMemRedis()
	dstMix.reject["rejected"] = fakeRedisError("OOM command not allowed")
	res, err = importRedisKeys(context.Background(), dstMix, redisImportParams{path: mixed, mode: "overwrite", ttlMode: "file", batchSize: 100})
	if err != nil {
		t.Fatal(err)
	}
	if res.Read != 27 || res.Inserted != 1 || res.Failed != 26 || len(res.Errors) != 20 || dstMix.dumpOf("good").Str != "ok" {
		t.Fatalf("mixed import: %+v", res)
	}
}

type countingWriteTarget struct {
	*memRedis
	n         int
	failBatch int
}

func (c *countingWriteTarget) Write(ctx context.Context, records []redisImportRecord, flushFirst bool) ([]error, bool, error) {
	c.n++
	if c.n == c.failBatch {
		return nil, false, errors.New("broken pipe")
	}
	return c.memRedis.Write(ctx, records, flushFirst)
}

// ─── 8. BigKey 分析（纯逻辑 + 编排） ───

func TestBigKeyHeapAndSummarize(t *testing.T) {
	h := &bigKeyMinHeap{}
	for _, k := range []RedisBigKey{
		{Key: "small", Type: "string", Bytes: 10, Memory: 64, Elements: 10},
		{Key: "big1", Type: "hash", Bytes: 500, Memory: 1024, Elements: 20},
		{Key: "big2", Type: "list", Bytes: 400, Memory: 2048, Elements: 50},
		{Key: "tieB", Type: "string", Bytes: 300, Memory: 1024, Elements: 20},
		{Key: "tieA", Type: "string", Bytes: 300, Memory: 1024, Elements: 20},
		{Key: "moreElem", Type: "string", Bytes: 300, Memory: 1024, Elements: 30},
	} {
		pushTopNBigKey(h, 4, k)
	}
	got := make([]RedisBigKey, h.Len())
	copy(got, *h)
	sort.Slice(got, func(i, j int) bool { return bigKeyLess(&got[j], &got[i]) })
	want := []string{"big2", "moreElem", "big1", "tieA"}
	for i, w := range want {
		if got[i].Key != w {
			t.Fatalf("top[%d] = %s, want %s (full=%+v)", i, got[i].Key, w, got)
		}
	}

	b, sampled := extrapolateBytes(1000, 100, 1000)
	if b != 10000 || !sampled {
		t.Fatalf("extrapolateBytes(1000,100,1000) = %d, %v", b, sampled)
	}
	b, sampled = extrapolateBytes(1000, 100, 100)
	if b != 1000 || sampled {
		t.Fatalf("full sample must not be flagged sampled: %d, %v", b, sampled)
	}
}

func TestAnalyzeRedisBigKeys(t *testing.T) {
	src := newMemRedis()
	src.put(
		strDump("s:small", "1234567890", -1),                                                 // 10B
		hashDump("h:big", 300, "a", strings.Repeat("x", 100), "b", strings.Repeat("y", 100)), // 202B
		listDump("l:med", -1, strings.Repeat("z", 300)),                                      // 300B
		redisKeyDump{Key: "mod:1", Type: "ReJSON-RL", TTL: -1},                               // 不支持
	)
	src.scanDup["s:small"] = true

	// 1. 启用 Memory：mem = 64 + bytes + elems*16 => l:med(380), h:big(298), s:small(234)
	res, err := analyzeRedisBigKeys(context.Background(), src, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 2, useMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	if res.Scanned != 4 || res.Skipped != 1 || res.Truncated || res.Note != "" || src.probeCalls != 1 {
		t.Fatalf("unexpected result: %+v probeCalls=%d", res, src.probeCalls)
	}
	if len(res.Keys) != 2 || res.Keys[0].Key != "l:med" || res.Keys[1].Key != "h:big" || res.Keys[0].Memory == 0 {
		t.Fatalf("unexpected TopN: %+v", res.Keys)
	}
	if len(res.ByType) != 3 || res.ByType[0].Type != "list" {
		t.Fatalf("unexpected ByType: %+v", res.ByType)
	}

	// 2. UseMemory=false：不探测 MEMORY USAGE，Memory 为 0，按 Bytes 排
	src.probeCalls = 0
	src.inspectMem = nil
	resNoMem, err := analyzeRedisBigKeys(context.Background(), src, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: false})
	if err != nil || src.probeCalls != 0 || resNoMem.Note != "" {
		t.Fatalf("useMemory=false: res=%+v probeCalls=%d err=%v", resNoMem, src.probeCalls, err)
	}
	for _, k := range resNoMem.Keys {
		if k.Memory != 0 {
			t.Errorf("useMemory=false must leave Memory=0, got %+v", k)
		}
	}

	// 3. MEMORY USAGE 不可用：探测一次后降级，Inspect 不再传 useMemory=true，Note 说明原因
	src.memoryOK = false
	src.inspectMem = nil
	resFB, err := analyzeRedisBigKeys(context.Background(), src, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(resFB.Note, "MEMORY USAGE 不可用") || !strings.Contains(resFB.Note, "NOPERM") {
		t.Fatalf("expected fallback note with server reason, got %q", resFB.Note)
	}
	for _, used := range src.inspectMem {
		if used {
			t.Fatalf("Inspect should not ask for MEMORY USAGE after probe failed: %v", src.inspectMem)
		}
	}

	// 4. MaxKeys 提前停
	src.memoryOK = true
	resMax, err := analyzeRedisBigKeys(context.Background(), src, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: true, maxKeys: 2})
	if err != nil || resMax.Scanned != 2 || !resMax.Truncated {
		t.Fatalf("maxKeys=2: %+v err=%v", resMax, err)
	}

	// 5. 取消
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := analyzeRedisBigKeys(ctx, src, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: false}); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

// ─── 9. 只读卡点单测 ───

func TestAssertRedisReadOnlyGuard(t *testing.T) {
	for _, allowed := range [][]any{
		{"scan", uint64(0), "match", "*", "count", int64(100)},
		{"type", "k"},
		{"ttl", "k"},
		{"pttl", "k"},
		{"exists", "k"},
		{"object", "encoding", "k"},
		{"memory", "usage", "k"},
		{"get", "k"},
		{"strlen", "k"},
		{"lrange", "k", int64(0), int64(-1)},
		{"smembers", "k"},
		{"sscan", "k", uint64(0), "count", int64(100)},
		{"hgetall", "k"},
		{"hscan", "k", uint64(0), "count", int64(100)},
		{"zrange", "k", int64(0), int64(-1), "withscores"},
		{"xrange", "k", "-", "+", "count", int64(10)},
		{"xrevrange", "k", "+", "-", 100},
	} {
		if err := assertRedisReadOnly(allowed); err != nil {
			t.Errorf("read-only command %v rejected: %v", allowed, err)
		}
	}
	for _, blocked := range [][]any{
		{"set", "k", "v"},
		{"del", "k"},
		{"flushdb"},
		{"expire", "k", int64(10)},
		{"eval", "return 1", 0},
		{"memory", "purge"},
		{"xadd", "s", "*", "f", "v"},
		{},
	} {
		if err := assertRedisReadOnly(blocked); err == nil {
			t.Errorf("non-read-only command %v was not blocked", blocked)
		}
	}
}

// ─── 10. 真实 go-redis 适配层（内存 RESP2 假服务器，无外部依赖） ───
//
// 验证 realRedisExportSource / realRedisImportTarget / realRedisBigKeySource 真正走 go-redis 的
// pipeline、TxPipeline（MULTI/EXEC）、SSCAN/HSCAN 翻页、XRANGE 字段保序、旧服务器 XRANGE COUNT 降级、
// MEMORY USAGE 探测与降级、以及只读命令约束

type miniRESPServer struct {
	ln               net.Listener
	mu               sync.Mutex
	store            map[string]*miniRESPVal
	commands         [][]string // 除连接握手外服务器收到的每一条命令
	disableMemory    bool
	noXRangeCount    bool
	scanStep         int               // >0 时 SCAN / SSCAN / HSCAN 每次最多返回这么多元素，测多轮翻页
	rejectCmd        map[string]string // key -> 在执行阶段返回错误
	dropAfterTxBatch int               // >0 时第 N 次 EXEC 直接关连接（模拟回包丢失）
	txCount          int
}

type miniRESPVal struct {
	typ      string
	encoding string
	expireAt time.Time
	str      string
	list     []string
	set      map[string]struct{}
	hash     map[string]string
	zset     map[string]float64
	stream   []redisStreamEntry
}

func startMiniRESPServer(t *testing.T) (*miniRESPServer, *redis.Client) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &miniRESPServer{ln: ln, store: make(map[string]*miniRESPVal), rejectCmd: make(map[string]string)}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.serveConn(c)
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })

	// Protocol: 2 与真实连接池在不支持 RESP3 的服务器上协商后的行为一致，握手时不额外走 maintnotifications
	cli := redis.NewClient(&redis.Options{Addr: ln.Addr().String(), Protocol: 2, PoolSize: 2, MaxRetries: 0})
	t.Cleanup(func() { _ = cli.Close() })
	return srv, cli
}

func (s *miniRESPServer) serveConn(c net.Conn) {
	defer c.Close()
	rd := bufio.NewReader(c)
	wr := bufio.NewWriter(c)
	inTx := false
	var queued [][]string

	for {
		args, err := readRESPCommand(rd)
		if err != nil {
			return
		}
		if len(args) == 0 {
			continue
		}
		cmd := strings.ToUpper(args[0])
		if inTx && cmd != "EXEC" && cmd != "DISCARD" {
			queued = append(queued, args)
			_, _ = wr.WriteString("+QUEUED\r\n")
			if err := wr.Flush(); err != nil {
				return
			}
			continue
		}
		switch cmd {
		case "MULTI":
			inTx = true
			queued = queued[:0]
			s.record(args)
			_, _ = wr.WriteString("+OK\r\n")
		case "DISCARD":
			inTx = false
			queued = queued[:0]
			_, _ = wr.WriteString("+OK\r\n")
		case "EXEC":
			inTx = false
			s.mu.Lock()
			s.txCount++
			drop := s.dropAfterTxBatch > 0 && s.txCount == s.dropAfterTxBatch
			s.mu.Unlock()
			if drop {
				return // 直接断连，不发回包
			}
			s.record(args)
			var buf bytes.Buffer
			bw := bufio.NewWriter(&buf)
			_, _ = fmt.Fprintf(bw, "*%d\r\n", len(queued))
			for _, q := range queued {
				s.exec(q, bw)
			}
			_ = bw.Flush()
			_, _ = wr.Write(buf.Bytes())
			queued = queued[:0]
		default:
			s.exec(args, wr)
		}
		if err := wr.Flush(); err != nil {
			return
		}
	}
}

func (s *miniRESPServer) record(args []string) {
	cmd := strings.ToUpper(args[0])
	if cmd == "HELLO" || cmd == "CLIENT" || cmd == "SELECT" || cmd == "PING" {
		return
	}
	s.mu.Lock()
	s.commands = append(s.commands, append([]string(nil), args...))
	s.mu.Unlock()
}

func readRESPCommand(rd *bufio.Reader) ([]string, error) {
	line, err := rd.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimRight(line, "\r\n")
	if len(line) == 0 || line[0] != '*' {
		return nil, fmt.Errorf("expected array header, got %q", line)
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
		if len(hdr) == 0 || hdr[0] != '$' {
			return nil, fmt.Errorf("expected bulk header, got %q", hdr)
		}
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

func respSimple(w *bufio.Writer, s string) { _, _ = w.WriteString("+" + s + "\r\n") }
func respErr(w *bufio.Writer, s string)    { _, _ = w.WriteString("-" + s + "\r\n") }
func respInt(w *bufio.Writer, n int64)     { _, _ = fmt.Fprintf(w, ":%d\r\n", n) }
func respBulk(w *bufio.Writer, s string)   { _, _ = fmt.Fprintf(w, "$%d\r\n%s\r\n", len(s), s) }
func respNil(w *bufio.Writer)              { _, _ = w.WriteString("$-1\r\n") }

func (s *miniRESPServer) exec(args []string, w *bufio.Writer) {
	s.record(args)
	cmd := strings.ToUpper(args[0])
	s.mu.Lock()
	defer s.mu.Unlock()

	live := func(k string) *miniRESPVal {
		v, ok := s.store[k]
		if !ok {
			return nil
		}
		if !v.expireAt.IsZero() && !time.Now().Before(v.expireAt) {
			delete(s.store, k)
			return nil
		}
		return v
	}
	if len(args) > 1 {
		if msg, bad := s.rejectCmd[args[1]]; bad && cmd != "TYPE" && cmd != "TTL" && cmd != "PTTL" && cmd != "EXISTS" && cmd != "OBJECT" && cmd != "MEMORY" {
			respErr(w, msg)
			return
		}
	}

	switch cmd {
	case "HELLO":
		respErr(w, "ERR unknown command 'HELLO'")
	case "CLIENT", "SELECT":
		respSimple(w, "OK")
	case "PING":
		respSimple(w, "PONG")
	case "FLUSHDB":
		s.store = make(map[string]*miniRESPVal)
		respSimple(w, "OK")
	case "EXISTS":
		var n int64
		for _, k := range args[1:] {
			if live(k) != nil {
				n++
			}
		}
		respInt(w, n)
	case "TYPE":
		if v := live(args[1]); v == nil {
			respSimple(w, "none")
		} else {
			respSimple(w, v.typ)
		}
	case "TTL", "PTTL":
		v := live(args[1])
		switch {
		case v == nil:
			respInt(w, -2)
		case v.expireAt.IsZero():
			respInt(w, -1)
		case cmd == "TTL":
			respInt(w, int64((time.Until(v.expireAt)+500*time.Millisecond)/time.Second))
		default:
			respInt(w, time.Until(v.expireAt).Milliseconds())
		}
	case "EXPIRE", "PEXPIRE":
		n, _ := strconv.ParseInt(args[2], 10, 64)
		v := live(args[1])
		if v == nil {
			respInt(w, 0)
			return
		}
		if cmd == "EXPIRE" {
			v.expireAt = time.Now().Add(time.Duration(n) * time.Second)
		} else {
			v.expireAt = time.Now().Add(time.Duration(n) * time.Millisecond)
		}
		respInt(w, 1)
	case "OBJECT":
		if len(args) >= 3 && strings.EqualFold(args[1], "ENCODING") {
			if v := live(args[2]); v != nil {
				enc := v.encoding
				if enc == "" {
					enc = "mock-" + v.typ
				}
				respBulk(w, enc)
				return
			}
		}
		respNil(w)
	case "MEMORY":
		if s.disableMemory {
			respErr(w, "ERR unknown command 'memory'")
			return
		}
		if len(args) >= 3 && strings.EqualFold(args[1], "USAGE") {
			if v := live(args[2]); v != nil {
				respInt(w, int64(64+len(v.str)+len(v.list)*24+len(v.set)*24+len(v.hash)*48+len(v.zset)*40+len(v.stream)*64))
				return
			}
			respNil(w)
			return
		}
		respErr(w, "ERR syntax error")
	case "DEL":
		var n int64
		for _, k := range args[1:] {
			if live(k) != nil {
				delete(s.store, k)
				n++
			}
		}
		respInt(w, n)
	case "SET":
		s.store[args[1]] = &miniRESPVal{typ: "string", str: args[2]}
		respSimple(w, "OK")
	case "GET":
		if v := live(args[1]); v != nil && v.typ == "string" {
			respBulk(w, v.str)
		} else {
			respNil(w)
		}
	case "STRLEN":
		if v := live(args[1]); v != nil && v.typ == "string" {
			respInt(w, int64(len(v.str)))
		} else {
			respInt(w, 0)
		}
	case "RPUSH":
		v := live(args[1])
		if v == nil {
			v = &miniRESPVal{typ: "list"}
			s.store[args[1]] = v
		}
		v.list = append(v.list, args[2:]...)
		respInt(w, int64(len(v.list)))
	case "LLEN":
		if v := live(args[1]); v != nil && v.typ == "list" {
			respInt(w, int64(len(v.list)))
		} else {
			respInt(w, 0)
		}
	case "LRANGE":
		v := live(args[1])
		if v == nil || v.typ != "list" {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		a, _ := strconv.Atoi(args[2])
		b, _ := strconv.Atoi(args[3])
		if b < 0 || b >= len(v.list) {
			b = len(v.list) - 1
		}
		if a < 0 || a > b {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		sl := v.list[a : b+1]
		_, _ = fmt.Fprintf(w, "*%d\r\n", len(sl))
		for _, it := range sl {
			respBulk(w, it)
		}
	case "SADD":
		v := live(args[1])
		if v == nil {
			v = &miniRESPVal{typ: "set", set: make(map[string]struct{})}
			s.store[args[1]] = v
		}
		var added int64
		for _, m := range args[2:] {
			if _, ok := v.set[m]; !ok {
				v.set[m] = struct{}{}
				added++
			}
		}
		respInt(w, added)
	case "SCARD":
		if v := live(args[1]); v != nil && v.typ == "set" {
			respInt(w, int64(len(v.set)))
		} else {
			respInt(w, 0)
		}
	case "SMEMBERS":
		v := live(args[1])
		if v == nil || v.typ != "set" {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		ms := sortedKeys(v.set)
		_, _ = fmt.Fprintf(w, "*%d\r\n", len(ms))
		for _, m := range ms {
			respBulk(w, m)
		}
	case "HSET":
		v := live(args[1])
		if v == nil {
			v = &miniRESPVal{typ: "hash", hash: make(map[string]string)}
			s.store[args[1]] = v
		}
		var added int64
		for i := 2; i+1 < len(args); i += 2 {
			if _, ok := v.hash[args[i]]; !ok {
				added++
			}
			v.hash[args[i]] = args[i+1]
		}
		respInt(w, added)
	case "HLEN":
		if v := live(args[1]); v != nil && v.typ == "hash" {
			respInt(w, int64(len(v.hash)))
		} else {
			respInt(w, 0)
		}
	case "HGETALL":
		v := live(args[1])
		if v == nil || v.typ != "hash" {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		fs := sortedKeys(v.hash)
		_, _ = fmt.Fprintf(w, "*%d\r\n", len(fs)*2)
		for _, fk := range fs {
			respBulk(w, fk)
			respBulk(w, v.hash[fk])
		}
	case "ZADD":
		v := live(args[1])
		if v == nil {
			v = &miniRESPVal{typ: "zset", zset: make(map[string]float64)}
			s.store[args[1]] = v
		}
		var added int64
		for i := 2; i+1 < len(args); i += 2 {
			sc, _ := strconv.ParseFloat(args[i], 64)
			if _, ok := v.zset[args[i+1]]; !ok {
				added++
			}
			v.zset[args[i+1]] = sc
		}
		respInt(w, added)
	case "ZCARD":
		if v := live(args[1]); v != nil && v.typ == "zset" {
			respInt(w, int64(len(v.zset)))
		} else {
			respInt(w, 0)
		}
	case "ZRANGE":
		v := live(args[1])
		if v == nil || v.typ != "zset" {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		ps := make([]redisZSetPair, 0, len(v.zset))
		for m, sc := range v.zset {
			ps = append(ps, redisZSetPair{Score: sc, Member: m})
		}
		sort.Slice(ps, func(i, j int) bool {
			if ps[i].Score != ps[j].Score {
				return ps[i].Score < ps[j].Score
			}
			return ps[i].Member < ps[j].Member
		})
		a, _ := strconv.Atoi(args[2])
		b, _ := strconv.Atoi(args[3])
		if b < 0 || b >= len(ps) {
			b = len(ps) - 1
		}
		if a < 0 || a > b {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		sl := ps[a : b+1]
		_, _ = fmt.Fprintf(w, "*%d\r\n", len(sl)*2)
		for _, p := range sl {
			respBulk(w, p.Member)
			respBulk(w, strconv.FormatFloat(p.Score, 'g', -1, 64))
		}
	case "XADD":
		v := live(args[1])
		if v == nil {
			v = &miniRESPVal{typ: "stream"}
			s.store[args[1]] = v
		}
		e := redisStreamEntry{ID: args[2]}
		for i := 3; i+1 < len(args); i += 2 {
			e.Fields = append(e.Fields, [2]string{args[i], args[i+1]})
		}
		v.stream = append(v.stream, e)
		respBulk(w, e.ID)
	case "XLEN":
		if v := live(args[1]); v != nil && v.typ == "stream" {
			respInt(w, int64(len(v.stream)))
		} else {
			respInt(w, 0)
		}
	case "XRANGE", "XREVRANGE":
		v := live(args[1])
		if v == nil || v.typ != "stream" {
			_, _ = w.WriteString("*0\r\n")
			return
		}
		entries := append([]redisStreamEntry(nil), v.stream...)
		if cmd == "XREVRANGE" {
			for i, j := 0, len(entries)-1; i < j; i, j = i+1, j-1 {
				entries[i], entries[j] = entries[j], entries[i]
			}
		}
		limit := len(entries)
		if cmd == "XRANGE" && len(args) >= 6 && strings.EqualFold(args[4], "COUNT") {
			if s.noXRangeCount {
				respErr(w, "ERR syntax error")
				return
			}
			if c, err := strconv.Atoi(args[5]); err == nil && c < limit {
				limit = c
			}
		} else if cmd == "XREVRANGE" && len(args) >= 5 {
			// 和真实 Redis 一致：条数必须写成 COUNT n，裸数字是语法错误
			if len(args) != 6 || !strings.EqualFold(args[4], "COUNT") {
				respErr(w, "ERR syntax error")
				return
			}
			if c, err := strconv.Atoi(args[5]); err == nil && c < limit {
				limit = c
			}
		}
		entries = entries[:limit]
		_, _ = fmt.Fprintf(w, "*%d\r\n", len(entries))
		// 和真实 Redis 一致：每条记录是 [id, [字段, 值…]] 两元素的数组，字段值在里层
		for _, e := range entries {
			_, _ = w.WriteString("*2\r\n")
			respBulk(w, e.ID)
			_, _ = fmt.Fprintf(w, "*%d\r\n", len(e.Fields)*2)
			for _, kv := range e.Fields {
				respBulk(w, kv[0])
				respBulk(w, kv[1])
			}
		}
	case "SCAN":
		cursor, _ := strconv.Atoi(args[1])
		pattern := "*"
		for i := 2; i+1 < len(args); i += 2 {
			if strings.EqualFold(args[i], "MATCH") {
				pattern = args[i+1]
			}
		}
		var all []string
		for k := range s.store {
			if live(k) != nil && redisGlobMatch(pattern, k) {
				all = append(all, k)
			}
		}
		sort.Strings(all)
		writeScanPage(w, all, cursor, s.scanStep)
	case "SSCAN":
		cursor, _ := strconv.Atoi(args[2])
		var all []string
		if v := live(args[1]); v != nil && v.typ == "set" {
			all = sortedKeys(v.set)
		}
		writeScanPage(w, all, cursor, s.scanStep)
	case "HSCAN":
		cursor, _ := strconv.Atoi(args[2])
		var flat []string
		if v := live(args[1]); v != nil && v.typ == "hash" {
			for _, fk := range sortedKeys(v.hash) {
				flat = append(flat, fk, v.hash[fk])
			}
		}
		step := s.scanStep * 2
		writeScanPage(w, flat, cursor, step)
	default:
		respErr(w, "ERR unknown command '"+cmd+"'")
	}
}

func writeScanPage(w *bufio.Writer, items []string, cursor, step int) {
	if cursor >= len(items) {
		_, _ = w.WriteString("*2\r\n$1\r\n0\r\n*0\r\n")
		return
	}
	end := len(items)
	if step > 0 && cursor+step < end {
		end = cursor + step
	}
	next := 0
	if end < len(items) {
		next = end
	}
	_, _ = w.WriteString("*2\r\n")
	respBulk(w, strconv.Itoa(next))
	sl := items[cursor:end]
	_, _ = fmt.Fprintf(w, "*%d\r\n", len(sl))
	for _, it := range sl {
		respBulk(w, it)
	}
}

func sortedKeys[V any](m map[string]V) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// redisGlobMatch 支持测试用到的 * / ? 通配
func redisGlobMatch(pattern, s string) bool {
	if pattern == "" || pattern == "*" {
		return true
	}
	pi, si, star, match := 0, 0, -1, 0
	for si < len(s) {
		switch {
		case pi < len(pattern) && (pattern[pi] == '?' || pattern[pi] == s[si]):
			pi++
			si++
		case pi < len(pattern) && pattern[pi] == '*':
			star, match = pi, si
			pi++
		case star >= 0:
			pi = star + 1
			match++
			si = match
		default:
			return false
		}
	}
	for pi < len(pattern) && pattern[pi] == '*' {
		pi++
	}
	return pi == len(pattern)
}

func TestRealRedisAdaptersEndToEnd(t *testing.T) {
	ctx := context.Background()
	srv1, cli1 := startMiniRESPServer(t)
	srv1.scanStep = 2 // 迫使 SCAN / SSCAN / HSCAN 走多轮翻页

	bin := string([]byte{0x00, 0xfe, 0xff})
	srv1.mu.Lock()
	srv1.store["s:1"] = &miniRESPVal{typ: "string", encoding: "embstr", expireAt: time.Now().Add(120 * time.Second), str: "hello-" + bin}
	srv1.store["h:1"] = &miniRESPVal{typ: "hash", hash: map[string]string{"f1": "v1", "f2": "v2", "bin": bin}}
	srv1.store["l:1"] = &miniRESPVal{typ: "list", expireAt: time.Now().Add(60 * time.Second), list: []string{"a", "b", "c"}}
	srv1.store["set:1"] = &miniRESPVal{typ: "set", set: map[string]struct{}{"m1": {}, "m2": {}, "m3": {}, "m4": {}}}
	srv1.store["z:1"] = &miniRESPVal{typ: "zset", zset: map[string]float64{"alice": 10.5, "bob": math.Inf(1)}}
	// stream 故意带重名字段与非字母序字段，验证导出不走 map、原样保序
	srv1.store["st:1"] = &miniRESPVal{typ: "stream", stream: []redisStreamEntry{
		streamEntry("1700000000000-0", "z", "1", "a", "2", "z", "3"),
		streamEntry("1700000000001-0", "k", bin),
	}}
	srv1.mu.Unlock()

	// 1. 导出（含全部 6 种类型 + 二进制 + TTL + 多轮 SCAN），并确认只发过只读命令
	out := filepath.Join(t.TempDir(), "real.json")
	exp, err := exportRedisKeys(ctx, &realRedisExportSource{client: cli1}, redisExportParams{format: "json", pattern: "*", includeTTL: true, path: out})
	if err != nil || exp.Rows != 6 || exp.Truncated {
		t.Fatalf("real export: %+v err=%v", exp, err)
	}
	assertOnlyReadOnlyCommands(t, srv1, "export")

	// 2. 导入到第二个服务器（带 FlushDB + 走 MULTI/EXEC）
	srv2, cli2 := startMiniRESPServer(t)
	srv2.mu.Lock()
	srv2.store["stale"] = &miniRESPVal{typ: "string", str: "gone"}
	srv2.mu.Unlock()

	imp, err := importRedisKeys(ctx, &realRedisImportTarget{client: cli2}, redisImportParams{path: out, mode: "overwrite", ttlMode: "file", flush: true, batchSize: 2})
	if err != nil || imp.Read != 6 || imp.Inserted != 6 || imp.Modified != 0 || imp.Failed != 0 {
		t.Fatalf("real import: %+v err=%v", imp, err)
	}
	// 确认写入确实进了 MULTI / EXEC 且 FLUSHDB 在第一批事务里
	srv2.mu.Lock()
	if _, still := srv2.store["stale"]; still {
		t.Fatal("stale key was not flushed")
	}
	if got := srv2.store["s:1"]; got == nil || got.str != "hello-"+bin || time.Until(got.expireAt) < 115*time.Second {
		t.Fatalf("s:1 round trip: %+v", got)
	}
	if got := srv2.store["h:1"]; got == nil || got.hash["bin"] != bin || len(got.hash) != 3 {
		t.Fatalf("h:1 round trip: %+v", got)
	}
	if got := srv2.store["l:1"]; got == nil || strings.Join(got.list, ",") != "a,b,c" {
		t.Fatalf("l:1 round trip: %+v", got)
	}
	if got := srv2.store["z:1"]; got == nil || got.zset["alice"] != 10.5 || !math.IsInf(got.zset["bob"], 1) {
		t.Fatalf("z:1 round trip: %+v", got)
	}
	if got := srv2.store["st:1"]; got == nil || len(got.stream) != 2 || len(got.stream[0].Fields) != 3 || got.stream[0].Fields[0] != [2]string{"z", "1"} || got.stream[0].Fields[2] != [2]string{"z", "3"} {
		t.Fatalf("st:1 stream field order / duplicate fields lost: %+v", got)
	}
	sawMulti := false
	for _, c := range srv2.commands {
		if strings.EqualFold(c[0], "MULTI") {
			sawMulti = true
		}
	}
	srv2.mu.Unlock()
	if !sawMulti {
		t.Fatal("import writes must run inside MULTI / EXEC")
	}

	// 3. MaxElementsPerKey + 服务器不认 XRANGE … COUNT（旧 Redis 降级路径）+ SSCAN/HSCAN 多轮翻页
	srv1.mu.Lock()
	srv1.noXRangeCount = true
	srv1.commands = nil
	srv1.mu.Unlock()
	truncOut := filepath.Join(t.TempDir(), "trunc.json")
	expT, err := exportRedisKeys(ctx, &realRedisExportSource{client: cli1}, redisExportParams{
		format: "json", keys: []string{"set:1", "h:1", "l:1", "st:1"}, includeTTL: true, maxElementsPerKey: 2, path: truncOut,
	})
	if err != nil || expT.Rows != 4 {
		t.Fatalf("truncated export: %+v err=%v", expT, err)
	}
	docT := exportDocOf(t, truncOut)
	for _, entry := range docT.Keys {
		k := docBytes(entry["key"])
		valLen := len(entry["value"].([]any))
		if k == "st:1" {
			// st:1 只有 2 条记录：不截断
			if valLen != 2 || entry["truncated"] == true {
				t.Errorf("st:1 has 2 entries == limit, should not be truncated: %+v", entry)
			}
			continue
		}
		if valLen != 2 || entry["truncated"] != true {
			t.Errorf("%s should be cut to 2 elements and marked truncated: %+v", k, entry)
		}
	}

	// 4. BigKey 分析（开启 Memory）+ 确认只发过只读命令
	srv1.mu.Lock()
	srv1.commands = nil
	srv1.mu.Unlock()
	bk, err := analyzeRedisBigKeys(ctx, &realRedisBigKeySource{client: cli1}, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: true})
	if err != nil || bk.Scanned != 6 || bk.Skipped != 0 || bk.Note != "" || len(bk.Keys) != 6 {
		t.Fatalf("real bigkey: %+v err=%v", bk, err)
	}
	assertOnlyReadOnlyCommands(t, srv1, "bigkey")

	// 5. BigKey 在服务器不支持 MEMORY USAGE 时探测即降级
	srv1.mu.Lock()
	srv1.disableMemory = true
	srv1.commands = nil
	srv1.mu.Unlock()
	bkFB, err := analyzeRedisBigKeys(ctx, &realRedisBigKeySource{client: cli1}, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: true})
	if err != nil || !strings.Contains(bkFB.Note, "MEMORY USAGE 不可用") || bkFB.Keys[0].Memory != 0 {
		t.Fatalf("real bigkey fallback: %+v err=%v", bkFB, err)
	}
	srv1.mu.Lock()
	memCalls := 0
	for _, c := range srv1.commands {
		if strings.EqualFold(c[0], "MEMORY") {
			memCalls++
		}
	}
	srv1.mu.Unlock()
	if memCalls != 1 {
		t.Fatalf("MEMORY USAGE should only be probed once when unavailable, got %d calls", memCalls)
	}

	// 6. BigKey 大集合抽样估算（>100 元素触发抽样，Note 里说明抽样件数）
	srv3, cli3 := startMiniRESPServer(t)
	srv3.scanStep = 30 // 迫使 SSCAN / HSCAN 翻多轮再凑齐 100 个样本
	srv3.mu.Lock()
	bigList := make([]string, 250)
	bigSet := make(map[string]struct{}, 250)
	bigHash := make(map[string]string, 250)
	for i := 0; i < 250; i++ {
		item := fmt.Sprintf("item-%05d", i) // 10 字节
		bigList[i] = item
		bigSet[item] = struct{}{}
		bigHash[fmt.Sprintf("f-%03d", i)] = item // 5 + 10 = 15 字节
	}
	srv3.store["big:list"] = &miniRESPVal{typ: "list", list: bigList}
	srv3.store["big:set"] = &miniRESPVal{typ: "set", set: bigSet}
	srv3.store["big:hash"] = &miniRESPVal{typ: "hash", hash: bigHash}
	srv3.mu.Unlock()

	bkS, err := analyzeRedisBigKeys(ctx, &realRedisBigKeySource{client: cli3}, redisBigKeyParams{pattern: "*", sampleCount: 100, topN: 10, useMemory: false})
	if err != nil {
		t.Fatalf("sampling bigkey: %v", err)
	}
	if bkS.Scanned != 3 || !strings.Contains(bkS.Note, "3 个键的元素数超过") {
		t.Fatalf("expected sampling note for 3 keys: %+v", bkS)
	}
	// big:hash = 250*15 = 3750B, big:list = 250*10 = 2500B, big:set = 250*10 = 2500B
	if bkS.Keys[0].Key != "big:hash" || bkS.Keys[0].Bytes != 3750 || bkS.Keys[0].Elements != 250 {
		t.Fatalf("big:hash sampled estimate mismatch: %+v", bkS.Keys[0])
	}
	if bkS.Keys[1].Bytes != 2500 || bkS.Keys[2].Bytes != 2500 {
		t.Fatalf("big:list / big:set sampled estimate mismatch: %+v", bkS.Keys)
	}

	// 7. 事务 EXEC 丢回包（断连）-> 导入立即中止，不悄悄重试把 FLUSHDB 再发一遍
	srv4, cli4 := startMiniRESPServer(t)
	srv4.dropAfterTxBatch = 1
	_, err = importRedisKeys(ctx, &realRedisImportTarget{client: cli4}, redisImportParams{path: out, mode: "overwrite", ttlMode: "file", flush: true, batchSize: 10})
	if err == nil || !strings.Contains(err.Error(), "FLUSHDB was sent") {
		t.Fatalf("dropped EXEC reply must report unconfirmed flush, got %v", err)
	}
}

func assertOnlyReadOnlyCommands(t *testing.T, srv *miniRESPServer, label string) {
	t.Helper()
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if len(srv.commands) == 0 {
		t.Fatalf("%s: expected commands to reach the server", label)
	}
	for _, cmd := range srv.commands {
		if !IsReadOnlyRedisCommand(cmd) {
			t.Errorf("%s issued non-read-only command: %v", label, cmd)
		}
	}
}
