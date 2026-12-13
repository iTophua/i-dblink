package api

import (
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"idblink/backend/db"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

type mongoArchiveLine struct {
	Type       string          `json:"_idblink_type"` // header | collection | doc | index
	Version    int             `json:"version,omitempty"`
	Database   string          `json:"database,omitempty"`
	Generated  string          `json:"generated,omitempty"`
	Collection string          `json:"collection,omitempty"`
	Doc        json.RawMessage `json:"doc,omitempty"`
	Keys       json.RawMessage `json:"keys,omitempty"`
	Unique     bool            `json:"unique,omitempty"`
	IndexName  string          `json:"name,omitempty"`
}

// backupMongoToFile 使用纯 Go 将 MongoDB 数据库导出为无损 Extended JSON NDJSON 归档（支持 gzip）。
func backupMongoToFile(
	ctx context.Context,
	mgr *db.Manager,
	opts BackupOptions,
	onProgress func(BackupProgress),
) (BackupResult, error) {
	client, err := mgr.GetMongo(opts.ConnectionID)
	if err != nil {
		return BackupResult{}, err
	}
	if strings.TrimSpace(opts.Database) == "" {
		return BackupResult{}, errors.New("database name is required")
	}
	database := client.Database(opts.Database)

	if onProgress != nil {
		onProgress(BackupProgress{Phase: "preparing"})
	}

	var collections []string
	if len(opts.Tables) > 0 {
		for _, c := range opts.Tables {
			if t := strings.TrimSpace(c); t != "" {
				collections = append(collections, t)
			}
		}
	} else {
		names, err := database.ListCollectionNames(ctx, bson.D{})
		if err != nil {
			return BackupResult{}, fmt.Errorf("failed to list collections: %w", err)
		}
		for _, n := range names {
			if !strings.HasPrefix(n, "system.") {
				collections = append(collections, n)
			}
		}
		sort.Strings(collections)
	}
	if len(collections) == 0 {
		return BackupResult{}, errors.New("no collections found to backup")
	}

	if dir := filepath.Dir(opts.FilePath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return BackupResult{}, fmt.Errorf("failed to create directory: %w", err)
		}
	}

	tmpPath := opts.FilePath + ".part"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return BackupResult{}, fmt.Errorf("failed to open output file: %w", err)
	}
	compressed := opts.Compress || strings.HasSuffix(strings.ToLower(opts.FilePath), ".gz")
	var gz *gzip.Writer
	var dest io.Writer = f
	if compressed {
		gz = gzip.NewWriter(f)
		dest = gz
	}
	succeeded := false
	defer func() {
		if !succeeded {
			if gz != nil {
				_ = gz.Close()
			}
			_ = f.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	bw := bufio.NewWriterSize(dest, 64*1024)
	var bytesWritten int64
	writeLine := func(v mongoArchiveLine) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		n1, err := bw.Write(b)
		bytesWritten += int64(n1)
		if err != nil {
			return err
		}
		if err := bw.WriteByte('\n'); err != nil {
			return err
		}
		bytesWritten++
		return nil
	}

	start := time.Now()
	if err := writeLine(mongoArchiveLine{
		Type:      "header",
		Version:   1,
		Database:  opts.Database,
		Generated: time.Now().Format(time.RFC3339),
	}); err != nil {
		return BackupResult{}, err
	}

	var totalDocs int64
	var warnings []string

	for idx, collName := range collections {
		if err := ctx.Err(); err != nil {
			return BackupResult{}, err
		}
		if onProgress != nil {
			onProgress(BackupProgress{
				Phase:         "running",
				Current:       idx + 1,
				Total:         len(collections),
				CurrentObject: collName,
				RowsProcessed: totalDocs,
				BytesWritten:  bytesWritten,
			})
		}

		coll := database.Collection(collName)
		if err := writeLine(mongoArchiveLine{Type: "collection", Collection: collName}); err != nil {
			return BackupResult{}, err
		}

		// 导出非 _id 索引定义（结构）
		if opts.IncludeStructure {
			idxCur, iErr := coll.Indexes().List(ctx)
			if iErr != nil {
				warnings = append(warnings, fmt.Sprintf("collection %s indexes: %v", collName, iErr))
			} else {
				for idxCur.Next(ctx) {
					var raw bson.M
					if idxCur.Decode(&raw) == nil {
						name, _ := raw["name"].(string)
						if name == "_id_" {
							continue
						}
						keyJSON, kErr := bson.MarshalExtJSON(raw["key"], true, false)
						if kErr != nil {
							continue
						}
						unique, _ := raw["unique"].(bool)
						if err := writeLine(mongoArchiveLine{
							Type:       "index",
							Collection: collName,
							IndexName:  name,
							Keys:       json.RawMessage(keyJSON),
							Unique:     unique,
						}); err != nil {
							_ = idxCur.Close(ctx)
							return BackupResult{}, err
						}
					}
				}
				_ = idxCur.Close(ctx)
			}
		}

		// 导出文档（无损规范 Extended JSON）
		if opts.IncludeData {
			cur, fErr := coll.Find(ctx, bson.D{})
			if fErr != nil {
				return BackupResult{}, fmt.Errorf("collection %s find failed: %w", collName, fErr)
			}
			for cur.Next(ctx) {
				if err := ctx.Err(); err != nil {
					_ = cur.Close(ctx)
					return BackupResult{}, err
				}
				extJSON, mErr := bson.MarshalExtJSON(cur.Current, true, false)
				if mErr != nil {
					_ = cur.Close(ctx)
					return BackupResult{}, fmt.Errorf("collection %s marshal doc: %w", collName, mErr)
				}
				if err := writeLine(mongoArchiveLine{
					Type:       "doc",
					Collection: collName,
					Doc:        json.RawMessage(extJSON),
				}); err != nil {
					_ = cur.Close(ctx)
					return BackupResult{}, err
				}
				totalDocs++
				if totalDocs%200 == 0 && onProgress != nil {
					onProgress(BackupProgress{
						Phase:         "running",
						Current:       idx + 1,
						Total:         len(collections),
						CurrentObject: collName,
						RowsProcessed: totalDocs,
						BytesWritten:  bytesWritten,
					})
				}
			}
			if err := cur.Err(); err != nil {
				_ = cur.Close(ctx)
				return BackupResult{}, err
			}
			_ = cur.Close(ctx)
		}
	}

	if err := bw.Flush(); err != nil {
		return BackupResult{}, err
	}
	if gz != nil {
		if err := gz.Close(); err != nil {
			return BackupResult{}, err
		}
	}
	if err := f.Close(); err != nil {
		return BackupResult{}, err
	}
	if err := os.Rename(tmpPath, opts.FilePath); err != nil {
		_ = os.Remove(tmpPath)
		return BackupResult{}, err
	}
	succeeded = true

	finalBytes := bytesWritten
	if st, err := os.Stat(opts.FilePath); err == nil {
		finalBytes = st.Size()
	}
	if onProgress != nil {
		onProgress(BackupProgress{
			Phase:         "done",
			Current:       len(collections),
			Total:         len(collections),
			RowsProcessed: totalDocs,
			BytesWritten:  finalBytes,
		})
	}
	return BackupResult{
		FilePath:       opts.FilePath,
		EngineUsed:     "builtin",
		TablesBackedUp: len(collections),
		RowsWritten:    totalDocs,
		BytesWritten:   finalBytes,
		ElapsedMs:      time.Since(start).Milliseconds(),
		Compressed:     compressed,
		Warnings:       warnings,
	}, nil
}

// restoreMongoFromFile 从 iDBLink MongoDB Extended JSON NDJSON 归档恢复集合、文档与索引。
func restoreMongoFromFile(
	ctx context.Context,
	mgr *db.Manager,
	opts RestoreOptions,
	onProgress func(RestoreProgress),
) (RestoreResult, error) {
	client, err := mgr.GetMongo(opts.ConnectionID)
	if err != nil {
		return RestoreResult{}, err
	}
	if strings.TrimSpace(opts.Database) == "" {
		return RestoreResult{}, errors.New("database name is required")
	}
	database := client.Database(opts.Database)

	stat, err := os.Stat(opts.FilePath)
	if err != nil {
		return RestoreResult{}, fmt.Errorf("backup file not found: %w", err)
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
			return RestoreResult{}, fmt.Errorf("failed to open gzip archive: %w", err)
		}
		defer gz.Close()
		src = gz
	}

	br := bufio.NewReaderSize(src, 64*1024)
	start := time.Now()
	if onProgress != nil {
		onProgress(RestoreProgress{Phase: "preparing", TotalBytes: stat.Size()})
	}

	const batchLimit = 200
	batches := map[string][]any{}
	dropped := map[string]bool{}
	var docsRestored int64
	var stmtsExec int64
	var stmtsFail int64
	var errList []string

	flushBatch := func(collName string) error {
		docs := batches[collName]
		if len(docs) == 0 {
			return nil
		}
		delete(batches, collName)
		res, err := database.Collection(collName).InsertMany(ctx, docs, options.InsertMany().SetOrdered(opts.StopOnError))
		if err != nil {
			stmtsFail++
			if len(errList) < 20 {
				errList = append(errList, fmt.Sprintf("collection %s insert: %v", collName, err))
			}
			if res != nil {
				docsRestored += int64(len(res.InsertedIDs))
			}
			if opts.StopOnError {
				return err
			}
			return nil
		}
		docsRestored += int64(len(res.InsertedIDs))
		stmtsExec++
		return nil
	}

	for {
		if err := ctx.Err(); err != nil {
			return RestoreResult{}, err
		}
		line, readErr := br.ReadString('\n')
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			var entry mongoArchiveLine
			if err := json.Unmarshal([]byte(trimmed), &entry); err != nil {
				stmtsFail++
				if len(errList) < 20 {
					errList = append(errList, fmt.Sprintf("invalid archive line: %v", err))
				}
				if opts.StopOnError {
					return RestoreResult{}, fmt.Errorf("invalid MongoDB backup format: %w", err)
				}
			} else {
				switch entry.Type {
				case "collection":
					if entry.Collection != "" && opts.DropExisting && !dropped[entry.Collection] {
						_ = database.Collection(entry.Collection).Drop(ctx)
						dropped[entry.Collection] = true
					}
					if onProgress != nil {
						onProgress(RestoreProgress{
							Phase:              "running",
							BytesRead:          cr.n,
							TotalBytes:         stat.Size(),
							StatementsExecuted: docsRestored,
							StatementsFailed:   stmtsFail,
							CurrentObject:      entry.Collection,
						})
					}
				case "index":
					if entry.Collection != "" && len(entry.Keys) > 0 {
						var keysDoc bson.D
						if err := bson.UnmarshalExtJSON(entry.Keys, true, &keysDoc); err == nil {
							idxOpts := options.Index()
							if entry.IndexName != "" {
								idxOpts.SetName(entry.IndexName)
							}
							if entry.Unique {
								idxOpts.SetUnique(true)
							}
							if _, err := database.Collection(entry.Collection).Indexes().CreateOne(ctx, mongo.IndexModel{
								Keys:    keysDoc,
								Options: idxOpts,
							}); err != nil {
								stmtsFail++
								if len(errList) < 20 {
									errList = append(errList, fmt.Sprintf("index %s.%s: %v", entry.Collection, entry.IndexName, err))
								}
							} else {
								stmtsExec++
							}
						}
					}
				case "doc":
					if entry.Collection != "" && len(entry.Doc) > 0 {
						if opts.DropExisting && !dropped[entry.Collection] {
							_ = database.Collection(entry.Collection).Drop(ctx)
							dropped[entry.Collection] = true
						}
						var doc bson.D
						if err := bson.UnmarshalExtJSON(entry.Doc, true, &doc); err != nil {
							stmtsFail++
							if len(errList) < 20 {
								errList = append(errList, fmt.Sprintf("decode %s doc: %v", entry.Collection, err))
							}
							if opts.StopOnError {
								return RestoreResult{}, err
							}
						} else {
							batches[entry.Collection] = append(batches[entry.Collection], doc)
							if len(batches[entry.Collection]) >= batchLimit {
								if err := flushBatch(entry.Collection); err != nil {
									return RestoreResult{}, err
								}
								if onProgress != nil {
									onProgress(RestoreProgress{
										Phase:              "running",
										BytesRead:          cr.n,
										TotalBytes:         stat.Size(),
										StatementsExecuted: docsRestored,
										StatementsFailed:   stmtsFail,
										CurrentObject:      entry.Collection,
									})
								}
							}
						}
					}
				}
			}
		}
		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			return RestoreResult{}, readErr
		}
	}

	for collName := range batches {
		if err := flushBatch(collName); err != nil {
			return RestoreResult{}, err
		}
	}

	if onProgress != nil {
		onProgress(RestoreProgress{
			Phase:              "done",
			BytesRead:          stat.Size(),
			TotalBytes:         stat.Size(),
			StatementsExecuted: docsRestored,
			StatementsFailed:   stmtsFail,
		})
	}

	return RestoreResult{
		EngineUsed:         "builtin",
		StatementsExecuted: stmtsExec,
		StatementsFailed:   stmtsFail,
		DocumentsRestored:  docsRestored,
		ElapsedMs:          time.Since(start).Milliseconds(),
		Errors:             errList,
	}, nil
}
