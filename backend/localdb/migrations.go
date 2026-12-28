package localdb

import (
	"database/sql"
	"fmt"
)

// RunMigrations 运行数据库迁移
func RunMigrations(db *sql.DB) error {
	migrations := []string{
		`CREATE TABLE IF NOT EXISTS connections (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			db_type TEXT NOT NULL,
			host TEXT NOT NULL,
			port INTEGER NOT NULL,
			username TEXT NOT NULL,
			database TEXT,
			group_id TEXT,
			color TEXT,
			ssh_enabled BOOLEAN NOT NULL DEFAULT 0,
			ssh_host TEXT,
			ssh_port TEXT,
			ssh_username TEXT,
			ssh_auth_method TEXT,
			ssh_private_key_path TEXT,
			ssl_enabled TEXT,
			ssl_ca_path TEXT,
			ssl_cert_path TEXT,
			ssl_key_path TEXT,
			ssl_skip_verify TEXT,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS connection_groups (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			icon TEXT NOT NULL,
			color TEXT NOT NULL,
			parent_id TEXT,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS connection_passwords (
			connection_id TEXT PRIMARY KEY,
			password TEXT NOT NULL,
			FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
		)`,
		`CREATE TABLE IF NOT EXISTS connection_ssh_credentials (
			connection_id TEXT PRIMARY KEY,
			ssh_password TEXT NOT NULL,
			ssh_passphrase TEXT NOT NULL,
			FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
		)`,
		`CREATE TABLE IF NOT EXISTS snippets (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			sql_text TEXT NOT NULL,
			db_type TEXT,
			category TEXT DEFAULT '通用',
			tags TEXT,
			is_private BOOLEAN DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS connection_history (
			id TEXT PRIMARY KEY,
			connection_id TEXT NOT NULL,
			action TEXT NOT NULL,
			success BOOLEAN NOT NULL,
			error_message TEXT,
			created_at TEXT NOT NULL,
			FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
		)`,
		`CREATE TABLE IF NOT EXISTS app_config (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_connections_group_id ON connections(group_id)`,
		`CREATE INDEX IF NOT EXISTS idx_connections_name ON connections(name)`,
		`CREATE INDEX IF NOT EXISTS idx_connection_groups_sort_name ON connection_groups(sort_order, name)`,
		`CREATE INDEX IF NOT EXISTS idx_snippets_category ON snippets(category)`,
		`CREATE INDEX IF NOT EXISTS idx_snippets_db_type ON snippets(db_type)`,
		`INSERT OR IGNORE INTO connection_groups (id, name, icon, color, parent_id, sort_order, created_at, updated_at)
		 VALUES ('default', '未分组', '📁', '#6d6d6d', NULL, 0, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`,
		`CREATE TABLE IF NOT EXISTS favorites (
			id TEXT PRIMARY KEY,
			type TEXT NOT NULL DEFAULT 'table',
			name TEXT NOT NULL,
			connection_id TEXT,
			database TEXT,
			table_name TEXT,
			sql_text TEXT,
			tags TEXT DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
		)`,
		`CREATE INDEX IF NOT EXISTS idx_favorites_type ON favorites(type)`,
		`CREATE INDEX IF NOT EXISTS idx_favorites_connection_id ON favorites(connection_id)`,
		// AI 配置（键值对，敏感值如 api_key 为 AES-256-GCM 密文）
		`CREATE TABLE IF NOT EXISTS ai_config (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		// AI 对话历史：会话（标题 + 发问时的上下文）与消息。connection_id 不设外键——
		// 连接被删除后对话仍保留；消息随会话在仓库层显式删除（SQLite 默认不开外键级联）
		`CREATE TABLE IF NOT EXISTS ai_chat_sessions (
			id TEXT PRIMARY KEY,
			title TEXT NOT NULL DEFAULT '',
			connection_id TEXT,
			context_json TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_updated ON ai_chat_sessions(updated_at)`,
		`CREATE TABLE IF NOT EXISTS ai_chat_messages (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			seq INTEGER NOT NULL,
			role TEXT NOT NULL,
			content TEXT NOT NULL,
			status TEXT,
			error TEXT,
			elapsed_ms INTEGER,
			attached_sql TEXT,
			created_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session ON ai_chat_messages(session_id, seq)`,
		// 「不分组」统一存 NULL（口径见 normalizeGroupID）。旧版删除分组时把组内连接写成了
		// 'default'，这些连接在连接树里不显示；每次启动归一一遍，幂等
		`UPDATE connections SET group_id = NULL WHERE group_id = 'default'`,
	}

	for i, migration := range migrations {
		if _, err := db.Exec(migration); err != nil {
			return fmt.Errorf("migration %d failed: %w (sql: %s)", i, err, migration)
		}
	}

	db.Exec("ALTER TABLE connections ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")
	db.Exec("ALTER TABLE connections ADD COLUMN environment TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE connections ADD COLUMN read_only BOOLEAN NOT NULL DEFAULT 0")
	db.Exec("ALTER TABLE connection_history ADD COLUMN connection_name TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE connection_history ADD COLUMN db_type TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE connection_history ADD COLUMN database_name TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE connection_history ADD COLUMN detail TEXT NOT NULL DEFAULT ''")
	db.Exec("ALTER TABLE connection_history ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0")
	db.Exec("ALTER TABLE connection_history ADD COLUMN affected_rows INTEGER NOT NULL DEFAULT 0")
	db.Exec("CREATE INDEX IF NOT EXISTS idx_connection_history_created_at ON connection_history(created_at DESC)")

	// SSH 开关单独存一列（此前用「有没有 ssh_host」表示开关，关掉开关只能把 SSH 配置清空）。
	// 老库补这一列时回填一次：填了 SSH 主机的连接一直是走隧道的，按「已开启」处理。
	// 只在刚加上这一列时回填——之后关掉开关的连接同样留着 SSH 配置，不能再被改回开启
	if err := addConnectionColumnOnce(db, "ssh_enabled", "BOOLEAN NOT NULL DEFAULT 0",
		`UPDATE connections SET ssh_enabled = 1 WHERE ssh_host IS NOT NULL AND ssh_host != ''`); err != nil {
		return err
	}

	return nil
}

// hasTableColumn 表里有没有这一列
func hasTableColumn(db *sql.DB, table, column string) (bool, error) {
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return false, fmt.Errorf("failed to inspect %s: %w", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notNull, primaryKey int
		var name, columnType string
		var defaultValue sql.NullString
		if err := rows.Scan(&cid, &name, &columnType, &notNull, &defaultValue, &primaryKey); err != nil {
			return false, fmt.Errorf("failed to read %s columns: %w", table, err)
		}
		if name == column {
			return true, rows.Err()
		}
	}
	return false, rows.Err()
}

// addConnectionColumnOnce 给 connections 补一列。这一列原本不存在时才建，并在建好之后执行一次
// once（新列的回填）；已经存在时什么都不做
func addConnectionColumnOnce(db *sql.DB, column, definition, once string) error {
	present, err := hasTableColumn(db, "connections", column)
	if err != nil {
		return err
	}
	if present {
		return nil
	}
	if _, err := db.Exec("ALTER TABLE connections ADD COLUMN " + column + " " + definition); err != nil {
		return fmt.Errorf("add column %s failed: %w", column, err)
	}
	if _, err := db.Exec(once); err != nil {
		return fmt.Errorf("backfill %s failed: %w", column, err)
	}
	return nil
}
