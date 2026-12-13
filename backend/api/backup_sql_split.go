package api

import (
	"bufio"
	"io"
	"strings"
	"unicode"

	"idblink/backend/db"
)

// streamSQLStatements 按数据库方言流式切分 SQL 备份文件，逐条回调给执行器。
// 正确处理：
//   - 单引号/双引号/反引号字符串与标识符（MySQL/CH/TD 识别反斜杠转义，PG 识别 E'...' 转义）
//   - 单行注释（-- ...，以及 MySQL 的 # ...）与块注释（/* ... */，MySQL 可执行注释 /*! ... */ 原样保留执行）
//   - PostgreSQL 美元引号（$$...$$ / $tag$...$tag$），函数体内的分号不会误切
//   - MySQL dump 中的 DELIMITER 指令（如存储过程/触发器体）
//   - 超大单行 INSERT 语句（采用 bufio.Reader 逐行读取，避免 bufio.Scanner 64KB 令牌上限）
func streamSQLStatements(r io.Reader, dbType string, onStmt func(stmt string, bytesRead int64) error) error {
	br := bufio.NewReaderSize(r, 64*1024)
	isMySQL := db.IsMySQLFamily(dbType)
	isPG := db.IsPostgresFamily(dbType)
	backslashEscape := isMySQL || dbType == "clickhouse" || dbType == "tdengine"

	delimiter := ";"
	var buf strings.Builder
	var bytesRead int64

	inSingle := false
	inDouble := false
	inBacktick := false
	inBlockComment := false
	pgEscapeStr := false
	dollarTag := "" // 非空表示处于 PG $tag$...$tag$ 字符串内

	flush := func() error {
		stmt := strings.TrimSpace(buf.String())
		buf.Reset()
		if stmt == "" {
			return nil
		}
		if isOnlyComments(stmt, isMySQL) {
			return nil
		}
		return onStmt(stmt, bytesRead)
	}

	for {
		line, readErr := br.ReadString('\n')
		if len(line) > 0 {
			bytesRead += int64(len(line))

			// 仅在不在字符串/注释内时识别独立的 DELIMITER 指令（MySQL dump 常见）
			if !inSingle && !inDouble && !inBacktick && !inBlockComment && dollarTag == "" {
				trimmedLine := strings.TrimSpace(line)
				if strings.TrimSpace(buf.String()) == "" && len(trimmedLine) > 10 && strings.EqualFold(trimmedLine[:10], "DELIMITER ") {
					if next := strings.TrimSpace(trimmedLine[10:]); next != "" {
						buf.Reset()
						delimiter = next
						continue
					}
				}
			}

			n := len(line)
			for i := 0; i < n; {
				ch := line[i]

				if inBlockComment {
					buf.WriteByte(ch)
					if ch == '*' && i+1 < n && line[i+1] == '/' {
						buf.WriteByte('/')
						i += 2
						inBlockComment = false
						continue
					}
					i++
					continue
				}

				if dollarTag != "" {
					if ch == '$' && strings.HasPrefix(line[i:], dollarTag) {
						buf.WriteString(dollarTag)
						i += len(dollarTag)
						dollarTag = ""
						continue
					}
					buf.WriteByte(ch)
					i++
					continue
				}

				if inSingle {
					buf.WriteByte(ch)
					if (backslashEscape || pgEscapeStr) && ch == '\\' && i+1 < n {
						buf.WriteByte(line[i+1])
						i += 2
						continue
					}
					if ch == '\'' {
						if i+1 < n && line[i+1] == '\'' {
							buf.WriteByte('\'')
							i += 2
							continue
						}
						inSingle = false
						pgEscapeStr = false
					}
					i++
					continue
				}

				if inDouble {
					buf.WriteByte(ch)
					if backslashEscape && ch == '\\' && i+1 < n {
						buf.WriteByte(line[i+1])
						i += 2
						continue
					}
					if ch == '"' {
						if i+1 < n && line[i+1] == '"' {
							buf.WriteByte('"')
							i += 2
							continue
						}
						inDouble = false
					}
					i++
					continue
				}

				if inBacktick {
					buf.WriteByte(ch)
					if ch == '`' {
						if i+1 < n && line[i+1] == '`' {
							buf.WriteByte('`')
							i += 2
							continue
						}
						inBacktick = false
					}
					i++
					continue
				}

				// 不在引号/注释内：检查行注释
				if ch == '-' && i+1 < n && line[i+1] == '-' {
					// -- 后为空白/换行/结尾才算 SQL 单行注释
					if i+2 >= n || line[i+2] == ' ' || line[i+2] == '\t' || line[i+2] == '\r' || line[i+2] == '\n' {
						buf.WriteString(line[i:])
						break
					}
				}
				if isMySQL && ch == '#' {
					buf.WriteString(line[i:])
					break
				}
				if ch == '/' && i+1 < n && line[i+1] == '*' {
					// MySQL 条件可执行注释 /*!40101 SET ... */ 保留内容，其他块注释照常进入注释状态
					inBlockComment = true
					buf.WriteString("/*")
					i += 2
					continue
				}

				// PG E'...' 字符串
				if isPG && (ch == 'E' || ch == 'e') && i+1 < n && line[i+1] == '\'' {
					if i == 0 || !isIdentChar(line[i-1]) {
						inSingle = true
						pgEscapeStr = true
						buf.WriteByte(ch)
						buf.WriteByte('\'')
						i += 2
						continue
					}
				}

				// PG $tag$...$tag$ 美元引号
				if isPG && ch == '$' {
					if tag := matchDollarTag(line[i:]); tag != "" && (i == 0 || !isIdentChar(line[i-1])) {
						dollarTag = tag
						buf.WriteString(tag)
						i += len(tag)
						continue
					}
				}

				if ch == '\'' {
					inSingle = true
					buf.WriteByte(ch)
					i++
					continue
				}
				if ch == '"' {
					inDouble = true
					buf.WriteByte(ch)
					i++
					continue
				}
				if ch == '`' {
					inBacktick = true
					buf.WriteByte(ch)
					i++
					continue
				}

				// 分隔符命中 → 输出一条完整语句
				if strings.HasPrefix(line[i:], delimiter) {
					if err := flush(); err != nil {
						return err
					}
					i += len(delimiter)
					continue
				}

				buf.WriteByte(ch)
				i++
			}
		}

		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			return readErr
		}
	}

	return flush()
}

func isIdentChar(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_'
}

func matchDollarTag(s string) string {
	if len(s) < 2 || s[0] != '$' {
		return ""
	}
	if s[1] == '$' {
		return "$$"
	}
	if !((s[1] >= 'a' && s[1] <= 'z') || (s[1] >= 'A' && s[1] <= 'Z') || s[1] == '_') {
		return ""
	}
	for i := 2; i < len(s); i++ {
		if s[i] == '$' {
			return s[:i+1]
		}
		if !isIdentChar(s[i]) {
			return ""
		}
	}
	return ""
}

// isOnlyComments 跳过纯注释/空白片段（避免把注释当 SQL 发给不支持空语句的引擎，如 PG / SQLite）。
// MySQL 的 /*!40101 ... */ 可执行注释不被视为纯注释。
func isOnlyComments(s string, isMySQL bool) bool {
	i := 0
	n := len(s)
	for i < n {
		for i < n && unicode.IsSpace(rune(s[i])) {
			i++
		}
		if i >= n {
			return true
		}
		if s[i] == '-' && i+1 < n && s[i+1] == '-' {
			nl := strings.IndexByte(s[i:], '\n')
			if nl < 0 {
				return true
			}
			i += nl + 1
			continue
		}
		if isMySQL && s[i] == '#' {
			nl := strings.IndexByte(s[i:], '\n')
			if nl < 0 {
				return true
			}
			i += nl + 1
			continue
		}
		if s[i] == '/' && i+1 < n && s[i+1] == '*' {
			if isMySQL && i+2 < n && s[i+2] == '!' {
				return false
			}
			end := strings.Index(s[i+2:], "*/")
			if end < 0 {
				return true
			}
			i += 2 + end + 2
			continue
		}
		return false
	}
	return true
}
