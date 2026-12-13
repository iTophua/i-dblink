package api

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"go.mongodb.org/mongo-driver/v2/bson"
)

// fakeMongoCursor 用于单测导出逻辑的内存游标
type fakeMongoCursor struct {
	docs   []bson.D
	idx    int
	failAt int // >=0 时在该下标返回错误
	err    error
	closed bool
}

func (c *fakeMongoCursor) Next(_ context.Context) bool {
	if c.err != nil {
		return false
	}
	if c.failAt >= 0 && c.idx == c.failAt {
		c.err = errors.New("simulated cursor failure")
		return false
	}
	if c.idx >= len(c.docs) {
		return false
	}
	c.idx++
	return true
}

func (c *fakeMongoCursor) Decode(val any) error {
	dst, ok := val.(*bson.D)
	if !ok {
		return errors.New("expected *bson.D")
	}
	*dst = c.docs[c.idx-1]
	return nil
}

func (c *fakeMongoCursor) Err() error { return c.err }

func (c *fakeMongoCursor) Close(_ context.Context) error {
	c.closed = true
	return nil
}

// fakeMongoImportTarget 用于单测导入逻辑的内存目标
type fakeMongoImportTarget struct {
	dropped     bool
	batches     [][]mongoImportItem
	modes       []string
	upsertKeys  [][]string
	stopOnError []bool
	failLines   map[int]string // 指定行号模拟写失败
}

func (t *fakeMongoImportTarget) Drop(_ context.Context) error {
	t.dropped = true
	return nil
}

func (t *fakeMongoImportTarget) WriteBatch(
	_ context.Context,
	items []mongoImportItem,
	mode string,
	upsertKeys []string,
	stopOnError bool,
) (mongoBatchOutcome, error) {
	copied := append([]mongoImportItem(nil), items...)
	t.batches = append(t.batches, copied)
	t.modes = append(t.modes, mode)
	t.upsertKeys = append(t.upsertKeys, append([]string(nil), upsertKeys...))
	t.stopOnError = append(t.stopOnError, stopOnError)

	var out mongoBatchOutcome
	for _, it := range items {
		if mode == "upsert" {
			if _, err := buildMongoUpsertFilter(it.doc, upsertKeys); err != nil {
				out.failed++
				out.errors = append(out.errors, fmt.Sprintf("line %d: %v", it.line, err))
				if stopOnError {
					return out, err
				}
				continue
			}
		}
		if msg, bad := t.failLines[it.line]; bad {
			out.failed++
			out.errors = append(out.errors, fmt.Sprintf("line %d: %s", it.line, msg))
			if stopOnError {
				return out, errors.New(msg)
			}
			continue
		}
		if mode == "upsert" {
			out.modified++
		} else {
			out.inserted++
		}
	}
	return out, nil
}

func TestValidateMongoExportRequest(t *testing.T) {
	valid := MongoExportFileRequest{
		Database:   "app",
		Collection: "users",
		Path:       "/tmp/out.jsonl",
		Options:    MongoExportOptions{Filter: `{"active":true}`, Projection: `{"name":1}`, Sort: `{"_id":-1}`},
	}
	if _, _, _, fmtName, err := validateMongoExportRequest(valid); err != nil || fmtName != "jsonl" {
		t.Fatalf("expected valid request, got format=%q err=%v", fmtName, err)
	}

	cases := []struct {
		name string
		mod  func(*MongoExportFileRequest)
		want string
	}{
		{"empty db", func(r *MongoExportFileRequest) { r.Database = "" }, "invalid database"},
		{"empty coll", func(r *MongoExportFileRequest) { r.Collection = " " }, "invalid collection"},
		{"empty path", func(r *MongoExportFileRequest) { r.Path = "" }, "invalid path"},
		{"neg limit", func(r *MongoExportFileRequest) { r.Options.Limit = -1 }, "invalid limit"},
		{"bad format", func(r *MongoExportFileRequest) { r.Options.Format = "xml" }, "invalid format"},
		{"bad filter", func(r *MongoExportFileRequest) { r.Options.Filter = "{bad" }, "invalid filter"},
		{"bad projection", func(r *MongoExportFileRequest) { r.Options.Projection = "{bad" }, "invalid projection"},
		{"bad sort", func(r *MongoExportFileRequest) { r.Options.Sort = "{bad" }, "invalid sort"},
	}
	for _, tc := range cases {
		req := valid
		tc.mod(&req)
		_, _, _, _, err := validateMongoExportRequest(req)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got err=%v, want substring %q", tc.name, err, tc.want)
		}
	}
}

func TestMongoExportJSONLAndJSONAndLimit(t *testing.T) {
	oid, _ := bson.ObjectIDFromHex("507f1f77bcf86cd799439011")
	dec, _ := bson.ParseDecimal128("123.45")
	dt := bson.NewDateTimeFromTime(time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC))
	docs := []bson.D{
		{{Key: "_id", Value: oid}, {Key: "name", Value: "alice"}, {Key: "price", Value: dec}, {Key: "createdAt", Value: dt}},
		{{Key: "_id", Value: int64(2)}, {Key: "name", Value: "bob"}},
		{{Key: "_id", Value: int64(3)}, {Key: "name", Value: "charlie"}},
	}

	// JSONL with Limit=2 -> Truncated=true
	jsonlPath := filepath.Join(t.TempDir(), "users.jsonl")
	cur := &fakeMongoCursor{docs: docs, failAt: -1}
	res, err := exportMongoCursorToFile(context.Background(), cur, MongoExportOptions{Format: "jsonl", Limit: 2}, jsonlPath)
	if err != nil {
		t.Fatalf("export jsonl: %v", err)
	}
	if res.Rows != 2 || !res.Truncated || res.Bytes == 0 {
		t.Fatalf("unexpected jsonl result: %+v", res)
	}
	raw, err := os.ReadFile(jsonlPath)
	if err != nil {
		t.Fatalf("read jsonl: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d", len(lines))
	}
	if !strings.Contains(lines[0], `"$oid":"507f1f77bcf86cd799439011"`) || !strings.Contains(lines[0], `"$numberDecimal":"123.45"`) {
		t.Fatalf("expected extended JSON types in line 0, got %s", lines[0])
	}

	// JSON array without limit -> Truncated=false
	jsonPath := filepath.Join(t.TempDir(), "users.json")
	cur2 := &fakeMongoCursor{docs: docs, failAt: -1}
	res2, err := exportMongoCursorToFile(context.Background(), cur2, MongoExportOptions{Format: "json"}, jsonPath)
	if err != nil {
		t.Fatalf("export json: %v", err)
	}
	if res2.Rows != 3 || res2.Truncated {
		t.Fatalf("unexpected json result: %+v", res2)
	}
	raw2, _ := os.ReadFile(jsonPath)
	var arr []json.RawMessage
	if err := json.Unmarshal(raw2, &arr); err != nil || len(arr) != 3 {
		t.Fatalf("expected valid 3-element JSON array, err=%v len=%d", err, len(arr))
	}
}

func TestMongoExportCSVFlattenAndHeaderOrder(t *testing.T) {
	oid, _ := bson.ObjectIDFromHex("507f1f77bcf86cd799439011")
	docs := []bson.D{
		{
			{Key: "_id", Value: oid},
			{Key: "address", Value: bson.D{{Key: "city", Value: "Shanghai"}, {Key: "zip", Value: "200000"}}},
			{Key: "tags", Value: bson.A{"go", "db"}},
		},
		{
			{Key: "_id", Value: int64(2)},
			{Key: "extra", Value: true},
			{Key: "address", Value: bson.D{{Key: "city", Value: "Beijing"}}},
		},
	}

	csvPath := filepath.Join(t.TempDir(), "out.csv")
	cur := &fakeMongoCursor{docs: docs, failAt: -1}
	res, err := exportMongoCursorToFile(context.Background(), cur, MongoExportOptions{Format: "csv"}, csvPath)
	if err != nil {
		t.Fatalf("export csv: %v", err)
	}
	if res.Rows != 2 {
		t.Fatalf("expected 2 rows, got %d", res.Rows)
	}

	f, err := os.Open(csvPath)
	if err != nil {
		t.Fatalf("open csv: %v", err)
	}
	defer f.Close()
	records, err := csv.NewReader(f).ReadAll()
	if err != nil {
		t.Fatalf("read csv: %v", err)
	}
	if len(records) != 3 {
		t.Fatalf("expected header + 2 rows, got %d", len(records))
	}
	wantHeader := []string{"_id", "address.city", "address.zip", "tags", "extra"}
	if strings.Join(records[0], ",") != strings.Join(wantHeader, ",") {
		t.Fatalf("header = %v, want %v", records[0], wantHeader)
	}
	if !strings.Contains(records[1][0], "$oid") || records[1][1] != "Shanghai" || records[1][3] != `["go","db"]` {
		t.Fatalf("unexpected row 1: %v", records[1])
	}
	if records[2][1] != "Beijing" || records[2][4] != "true" {
		t.Fatalf("unexpected row 2: %v", records[2])
	}
}

func TestMongoExportAtomicCleanupOnError(t *testing.T) {
	dir := t.TempDir()
	outPath := filepath.Join(dir, "fail.jsonl")
	cur := &fakeMongoCursor{
		docs:   []bson.D{{{Key: "a", Value: 1}}, {{Key: "a", Value: 2}}},
		failAt: 1,
	}
	if _, err := exportMongoCursorToFile(context.Background(), cur, MongoExportOptions{Format: "jsonl"}, outPath); err == nil {
		t.Fatal("expected error from failing cursor")
	}
	if _, err := os.Stat(outPath); !os.IsNotExist(err) {
		t.Fatalf("expected no target file after failure, stat err=%v", err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Fatalf("expected temp file cleaned up, remaining=%v", entries)
	}
}

func TestMongoImportAutoDetectAndRoundTrip(t *testing.T) {
	dir := t.TempDir()

	// 1. JSONL (mixed canonical + relaxed Extended JSON) with UTF-8 BOM
	jsonlPath := filepath.Join(dir, "in.jsonl")
	jsonlContent := "\xEF\xBB\xBF" +
		`{"_id":{"$oid":"507f1f77bcf86cd799439011"},"n":{"$numberInt":"42"},"ts":{"$date":"2026-05-01T12:00:00Z"}}` + "\n" +
		`{"_id":{"$numberLong":"99"},"n":7,"d":{"$numberDecimal":"1.5"}}` + "\n"
	if err := os.WriteFile(jsonlPath, []byte(jsonlContent), 0o644); err != nil {
		t.Fatal(err)
	}
	target := &fakeMongoImportTarget{}
	res, err := importMongoFromFile(context.Background(), target, MongoImportOptions{
		Path:      jsonlPath,
		Mode:      "insert",
		BatchSize: 1,
		DropFirst: true,
	})
	if err != nil {
		t.Fatalf("import jsonl: %v", err)
	}
	if !target.dropped || res.Read != 2 || res.Inserted != 2 || res.Failed != 0 || len(target.batches) != 2 {
		t.Fatalf("unexpected jsonl import: res=%+v dropped=%v batches=%d", res, target.dropped, len(target.batches))
	}
	if _, ok := target.batches[0][0].doc[0].Value.(bson.ObjectID); !ok {
		t.Fatalf("expected ObjectID restored, got %T", target.batches[0][0].doc[0].Value)
	}

	// 2. JSON array auto-detected
	jsonPath := filepath.Join(dir, "in.json")
	if err := os.WriteFile(jsonPath, []byte("  [{\"a\":1},{\"a\":2}]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	target2 := &fakeMongoImportTarget{}
	res2, err := importMongoFromFile(context.Background(), target2, MongoImportOptions{
		Path:      jsonPath,
		Mode:      "insert",
		BatchSize: 500,
	})
	if err != nil || res2.Read != 2 || res2.Inserted != 2 {
		t.Fatalf("import json array: res=%+v err=%v", res2, err)
	}

	// 3. CSV auto-detected with BOM, type inference, dot-path nesting, mismatched column counts
	csvPath := filepath.Join(dir, "in.csv")
	csvContent := "\xEF\xBB\xBF_id,address.city,age,active,score,created,emptyCol\n" +
		`"{""$oid"":""507f1f77bcf86cd799439011""}",Shanghai,30,true,9.5,2026-05-01T12:00:00Z,null,EXTRA_IGNORED` + "\n" +
		`2,Beijing,25` + "\n"
	if err := os.WriteFile(csvPath, []byte(csvContent), 0o644); err != nil {
		t.Fatal(err)
	}
	target3 := &fakeMongoImportTarget{}
	res3, err := importMongoFromFile(context.Background(), target3, MongoImportOptions{
		Path:      csvPath,
		Mode:      "insert",
		BatchSize: 500,
	})
	if err != nil || res3.Read != 2 || res3.Inserted != 2 {
		t.Fatalf("import csv: res=%+v err=%v", res3, err)
	}
	doc0 := target3.batches[0][0].doc
	if v, ok := lookupBsonPath(doc0, "_id"); !ok {
		t.Fatal("missing _id")
	} else if _, isOID := v.(bson.ObjectID); !isOID {
		t.Fatalf("expected ObjectID from CSV, got %T (%v)", v, v)
	}
	if v, ok := lookupBsonPath(doc0, "address.city"); !ok || v != "Shanghai" {
		t.Fatalf("expected address.city=Shanghai, got %v (ok=%v)", v, ok)
	}
	if v, _ := lookupBsonPath(doc0, "age"); v != int64(30) {
		t.Fatalf("expected age=int64(30), got %T(%v)", v, v)
	}
	if v, _ := lookupBsonPath(doc0, "active"); v != true {
		t.Fatalf("expected active=true, got %T(%v)", v, v)
	}
	if v, _ := lookupBsonPath(doc0, "score"); v != float64(9.5) {
		t.Fatalf("expected score=9.5, got %T(%v)", v, v)
	}
	if v, _ := lookupBsonPath(doc0, "created"); v == nil {
		t.Fatal("expected DateTime for created")
	} else if _, isDT := v.(bson.DateTime); !isDT {
		t.Fatalf("expected bson.DateTime, got %T", v)
	}
	if v, ok := lookupBsonPath(doc0, "emptyCol"); !ok || v != nil {
		t.Fatalf("expected emptyCol=nil, got %v", v)
	}
	// Row 2 has fewer columns -> missing fields become nil
	doc1 := target3.batches[0][1].doc
	if v, ok := lookupBsonPath(doc1, "active"); !ok || v != nil {
		t.Fatalf("expected missing CSV column to be nil, got %v (ok=%v)", v, ok)
	}
}

func TestMongoImportErrorsAndUpsertFilter(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "mixed.jsonl")
	var sb strings.Builder
	for i := 0; i < 25; i++ {
		sb.WriteString("{bad json\n")
	}
	sb.WriteString(`{"user":{"email":"a@b.com"},"name":"ok"}` + "\n")
	if err := os.WriteFile(p, []byte(sb.String()), 0o644); err != nil {
		t.Fatal(err)
	}

	target := &fakeMongoImportTarget{}
	res, err := importMongoFromFile(context.Background(), target, MongoImportOptions{
		Path:        p,
		Mode:        "upsert",
		UpsertKeys:  []string{"user.email"},
		StopOnError: false,
		BatchSize:   500,
	})
	if err != nil {
		t.Fatalf("expected continue on error, got %v", err)
	}
	if res.Read != 26 || res.Failed != 25 || res.Modified != 1 {
		t.Fatalf("unexpected counts: %+v", res)
	}
	if len(res.Errors) != mongoImportMaxErrors {
		t.Fatalf("expected errors capped at %d, got %d", mongoImportMaxErrors, len(res.Errors))
	}
	if !strings.HasPrefix(res.Errors[0], "line 1:") {
		t.Fatalf("expected line number in error, got %q", res.Errors[0])
	}

	// StopOnError=true should stop at first bad line
	targetStop := &fakeMongoImportTarget{}
	_, err = importMongoFromFile(context.Background(), targetStop, MongoImportOptions{
		Path:        p,
		Mode:        "insert",
		StopOnError: true,
		BatchSize:   500,
	})
	if err == nil {
		t.Fatal("expected error when StopOnError=true")
	}
}

func TestValidateMongoImportRejectsNonRegularFile(t *testing.T) {
	dir := t.TempDir()
	_, err := validateAndNormalizeMongoImport(MongoImportFileRequest{
		Database:   "db",
		Collection: "c",
		Options:    MongoImportOptions{Path: dir},
	})
	if err == nil || !strings.Contains(err.Error(), "regular file") {
		t.Fatalf("expected regular file error, got %v", err)
	}
}

// ─── DropFirst：先导进临时集合，写完再对调 ───

func TestMongoStagingName(t *testing.T) {
	got := mongoStagingName("shop", "users", 1700000000000000000)
	if got != "users__idblink_import_1700000000000000000" {
		t.Fatalf("staging name = %q", got)
	}
	// 库名 + 集合名不能超过命名空间上限；放不下时截短原集合名的前缀，后缀保留
	db := strings.Repeat("d", 200)
	long := strings.Repeat("c", 200)
	got = mongoStagingName(db, long, 1)
	if got == "" {
		t.Fatal("expected a staging name")
	}
	if len(db)+1+len(got) > mongoImportMaxNamespaceBytes {
		t.Fatalf("namespace too long: %d", len(db)+1+len(got))
	}
	if !strings.HasSuffix(got, "__idblink_import_1") {
		t.Fatalf("suffix lost: %q", got)
	}
	// 截短不能把 UTF-8 字符切成两半
	got = mongoStagingName(strings.Repeat("d", 210), strings.Repeat("订", 30), 1)
	if !utf8.ValidString(got) {
		t.Fatalf("staging name is not valid UTF-8: %q", got)
	}
	// 库名本身就占满了命名空间：没法用临时集合
	if mongoStagingName(strings.Repeat("d", 255), "c", 1) != "" {
		t.Fatal("expected empty staging name when the database name alone fills the namespace")
	}
}

func TestImportMongoReplacingCollection(t *testing.T) {
	type call struct {
		op   string
		args []string
	}
	newOps := func(res ImportResult, importErr error, renameErr error) (mongoSwapOps, *[]call) {
		calls := &[]call{}
		return mongoSwapOps{
			drop: func(_ context.Context, name string) error {
				*calls = append(*calls, call{"drop", []string{name}})
				return nil
			},
			rename: func(_ context.Context, from, to string) error {
				*calls = append(*calls, call{"rename", []string{from, to}})
				return renameErr
			},
			importInto: func(_ context.Context, name string) (ImportResult, error) {
				*calls = append(*calls, call{"import", []string{name}})
				res.Errors = []string{}
				return res, importErr
			},
		}, calls
	}

	// 全部成功：临时集合清空 → 导入 → 一条对调命令替换原集合
	ops, calls := newOps(ImportResult{Read: 3, Inserted: 3}, nil, nil)
	res, err := importMongoReplacingCollection(context.Background(), "users", "users__idblink_import_1", ops)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.Aborted || res.Inserted != 3 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if len(*calls) != 3 {
		t.Fatalf("expected drop+import+rename, got %+v", *calls)
	}
	if (*calls)[2].op != "rename" || (*calls)[2].args[0] != "users__idblink_import_1" || (*calls)[2].args[1] != "users" {
		t.Fatalf("rename should swap staging into the original name: %+v", (*calls)[2])
	}

	// 有文档导入失败（「出错继续」）：不对调，原集合不动，临时集合删掉
	ops, calls = newOps(ImportResult{Read: 10, Inserted: 9, Failed: 1}, nil, nil)
	res, err = importMongoReplacingCollection(context.Background(), "users", "users__idblink_import_1", ops)
	if err != nil {
		t.Fatalf("partial failure is reported in the result, not as an error: %v", err)
	}
	if !res.Aborted {
		t.Fatal("expected Aborted=true when documents failed")
	}
	if len(*calls) != 3 || (*calls)[2].op != "drop" || (*calls)[2].args[0] != "users__idblink_import_1" {
		t.Fatalf("staging collection should be dropped without renaming: %+v", *calls)
	}
	if len(res.Errors) == 0 || !strings.Contains(res.Errors[0], "left untouched") {
		t.Fatalf("first error should explain the original collection is untouched: %v", res.Errors)
	}

	// 导入中途出错：同上，另外返回 error
	ops, calls = newOps(ImportResult{Read: 5, Inserted: 2}, errors.New("connection lost"), nil)
	res, err = importMongoReplacingCollection(context.Background(), "users", "users__idblink_import_1", ops)
	if err == nil || !strings.Contains(err.Error(), "left untouched") {
		t.Fatalf("expected an error mentioning the original collection is untouched, got %v", err)
	}
	if !res.Aborted || len(*calls) != 3 || (*calls)[2].op != "drop" {
		t.Fatalf("staging should be cleaned up: aborted=%v calls=%+v", res.Aborted, *calls)
	}

	// 对调命令失败：原集合还在，导入的数据留在临时集合里，报错要说出位置
	ops, _ = newOps(ImportResult{Read: 3, Inserted: 3}, nil, errors.New("rename failed"))
	_, err = importMongoReplacingCollection(context.Background(), "users", "users__idblink_import_1", ops)
	if err == nil || !strings.Contains(err.Error(), "users__idblink_import_1") || !strings.Contains(err.Error(), "unchanged") {
		t.Fatalf("expected an error naming the staging collection, got %v", err)
	}
}
