package localdb

import (
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// ungroupedGroupID 本地库里「未分组」伪分组的 id（connection_groups 里有一行 default / 未分组）。
const ungroupedGroupID = "default"

// normalizeGroupID 把「不分组」统一成 NULL。
// 连接树只把空值当作未分组；存成 'default' 的连接在树里两头不沾——既不属于任何真实分组，
// 也不算未分组。删除分组时曾把组内连接写成这个值，表现为删除分组后组内连接整组消失。
func normalizeGroupID(groupID *string) *string {
	if groupID == nil || *groupID == ungroupedGroupID || strings.TrimSpace(*groupID) == "" {
		return nil
	}
	return groupID
}

// ConnectionRepository 连接配置仓库
type ConnectionRepository struct {
	db *sql.DB
}

// NewConnectionRepository 创建连接仓库
func NewConnectionRepository(db *sql.DB) *ConnectionRepository {
	return &ConnectionRepository{db: db}
}

// GetAll 获取所有连接配置
func (r *ConnectionRepository) GetAll() ([]*DbConnection, error) {
	rows, err := r.db.Query(`
		SELECT id, name, db_type, host, port, username, database, group_id, color,
		       COALESCE(ssh_enabled, 0),
		       ssh_host, ssh_port, ssh_username, ssh_auth_method, ssh_private_key_path,
		       ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path, ssl_skip_verify,
		       COALESCE(environment, ''), COALESCE(read_only, 0),
		       sort_order, created_at, updated_at
		FROM connections
		ORDER BY sort_order, name
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query connections: %w", err)
	}
	defer rows.Close()

	var connections []*DbConnection
	for rows.Next() {
		conn, err := scanConnection(rows)
		if err != nil {
			return nil, err
		}
		connections = append(connections, conn)
	}

	return connections, rows.Err()
}

// GetByID 根据ID获取连接配置
func (r *ConnectionRepository) GetByID(id string) (*DbConnection, error) {
	row := r.db.QueryRow(`
		SELECT id, name, db_type, host, port, username, database, group_id, color,
		       COALESCE(ssh_enabled, 0),
		       ssh_host, ssh_port, ssh_username, ssh_auth_method, ssh_private_key_path,
		       ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path, ssl_skip_verify,
		       COALESCE(environment, ''), COALESCE(read_only, 0),
		       sort_order, created_at, updated_at
		FROM connections WHERE id = ?
	`, id)

	return scanConnection(row)
}

// Save 保存连接配置（INSERT 或 UPDATE）
func (r *ConnectionRepository) Save(conn *DbConnection) error {
	now := time.Now().UTC()
	conn.UpdatedAt = now
	conn.GroupID = normalizeGroupID(conn.GroupID)

	if conn.ID == "" {
		conn.ID = uuid.New().String()
		conn.CreatedAt = now
		return r.insert(conn)
	}

	existing, err := r.GetByID(conn.ID)
	if err != nil {
		return err
	}
	if existing == nil {
		conn.CreatedAt = now
		return r.insert(conn)
	}

	conn.CreatedAt = existing.CreatedAt
	return r.update(conn)
}

func (r *ConnectionRepository) insert(conn *DbConnection) error {
	_, err := r.db.Exec(`
		INSERT INTO connections (
			id, name, db_type, host, port, username, database, group_id, color,
			ssh_enabled,
			ssh_host, ssh_port, ssh_username, ssh_auth_method, ssh_private_key_path,
			ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path, ssl_skip_verify,
			environment, read_only,
			sort_order, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		conn.ID, conn.Name, conn.DbType, conn.Host, conn.Port, conn.Username,
		conn.Database, conn.GroupID, conn.Color,
		conn.SSHEnabled,
		conn.SSHHost, conn.SSHPort, conn.SSHUsername, conn.SSHAuthMethod, conn.SSHPrivateKeyPath,
		conn.SSLEnabled, conn.SSLCAPath, conn.SSLCertPath, conn.SSLKeyPath, conn.SSLSkipVerify,
		conn.Environment, conn.ReadOnly,
		conn.SortOrder, conn.CreatedAt.Format(time.RFC3339), conn.UpdatedAt.Format(time.RFC3339),
	)
	if err != nil {
		return fmt.Errorf("failed to insert connection: %w", err)
	}
	return nil
}

func (r *ConnectionRepository) update(conn *DbConnection) error {
	_, err := r.db.Exec(`
		UPDATE connections SET
			name = ?, db_type = ?, host = ?, port = ?, username = ?,
			database = ?, group_id = ?, color = ?,
			ssh_enabled = ?, ssh_host = ?, ssh_port = ?, ssh_username = ?, ssh_auth_method = ?, ssh_private_key_path = ?,
			ssl_enabled = ?, ssl_ca_path = ?, ssl_cert_path = ?, ssl_key_path = ?, ssl_skip_verify = ?,
			environment = ?, read_only = ?,
			sort_order = ?, updated_at = ?
		WHERE id = ?
	`,
		conn.Name, conn.DbType, conn.Host, conn.Port, conn.Username,
		conn.Database, conn.GroupID, conn.Color,
		conn.SSHEnabled, conn.SSHHost, conn.SSHPort, conn.SSHUsername, conn.SSHAuthMethod, conn.SSHPrivateKeyPath,
		conn.SSLEnabled, conn.SSLCAPath, conn.SSLCertPath, conn.SSLKeyPath, conn.SSLSkipVerify,
		conn.Environment, conn.ReadOnly,
		conn.SortOrder, conn.UpdatedAt.Format(time.RFC3339), conn.ID,
	)
	if err != nil {
		return fmt.Errorf("failed to update connection: %w", err)
	}
	return nil
}

// Delete 删除连接配置
func (r *ConnectionRepository) Delete(id string) error {
	_, err := r.db.Exec("DELETE FROM connections WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("failed to delete connection: %w", err)
	}
	return nil
}

// SetOptions 只更新环境标签与只读开关，不触碰连接的其他字段和密码。
func (r *ConnectionRepository) SetOptions(id, environment string, readOnly bool) error {
	res, err := r.db.Exec(
		"UPDATE connections SET environment = ?, read_only = ?, updated_at = ? WHERE id = ?",
		environment, readOnly, time.Now().UTC().Format(time.RFC3339), id,
	)
	if err != nil {
		return fmt.Errorf("failed to update connection options: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("connection %s not found", id)
	}
	return nil
}

// UpdateSortOrders 批量更新连接排序
func (r *ConnectionRepository) UpdateSortOrders(orders map[string]int) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer tx.Rollback()

	for id, order := range orders {
		_, err := tx.Exec("UPDATE connections SET sort_order = ?, updated_at = ? WHERE id = ?",
			order, time.Now().UTC().Format(time.RFC3339), id)
		if err != nil {
			return fmt.Errorf("failed to update sort_order for %s: %w", id, err)
		}
	}
	return tx.Commit()
}

// GetPassword 获取连接密码
func (r *ConnectionRepository) GetPassword(connectionID string) (string, error) {
	var password string
	err := r.db.QueryRow(
		"SELECT password FROM connection_passwords WHERE connection_id = ?",
		connectionID,
	).Scan(&password)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("failed to get password: %w", err)
	}
	return password, nil
}

// SavePassword 保存连接密码
func (r *ConnectionRepository) SavePassword(connectionID, password string) error {
	_, err := r.db.Exec(`
		INSERT INTO connection_passwords (connection_id, password)
		VALUES (?, ?)
		ON CONFLICT(connection_id) DO UPDATE SET password = excluded.password
	`, connectionID, password)
	if err != nil {
		return fmt.Errorf("failed to save password: %w", err)
	}
	return nil
}

// DeletePassword 删除连接密码
func (r *ConnectionRepository) DeletePassword(connectionID string) error {
	_, err := r.db.Exec(
		"DELETE FROM connection_passwords WHERE connection_id = ?",
		connectionID,
	)
	if err != nil {
		return fmt.Errorf("failed to delete password: %w", err)
	}
	return nil
}

// GetSSHCredentials 获取连接的 SSH 密码和口令（均已加密存储）
func (r *ConnectionRepository) GetSSHCredentials(connectionID string) (sshPassword, sshPassphrase string, err error) {
	err = r.db.QueryRow(
		"SELECT ssh_password, ssh_passphrase FROM connection_ssh_credentials WHERE connection_id = ?",
		connectionID,
	).Scan(&sshPassword, &sshPassphrase)
	if err == sql.ErrNoRows {
		return "", "", nil
	}
	if err != nil {
		return "", "", fmt.Errorf("failed to get ssh credentials: %w", err)
	}
	return sshPassword, sshPassphrase, nil
}

// SaveSSHCredentials 保存连接的 SSH 密码和口令（调用方负责加密）
func (r *ConnectionRepository) SaveSSHCredentials(connectionID, sshPassword, sshPassphrase string) error {
	_, err := r.db.Exec(`
		INSERT INTO connection_ssh_credentials (connection_id, ssh_password, ssh_passphrase)
		VALUES (?, ?, ?)
		ON CONFLICT(connection_id) DO UPDATE SET
			ssh_password = excluded.ssh_password,
			ssh_passphrase = excluded.ssh_passphrase
	`, connectionID, sshPassword, sshPassphrase)
	if err != nil {
		return fmt.Errorf("failed to save ssh credentials: %w", err)
	}
	return nil
}

// DeleteSSHCredentials 删除连接的 SSH 凭据
func (r *ConnectionRepository) DeleteSSHCredentials(connectionID string) error {
	_, err := r.db.Exec(
		"DELETE FROM connection_ssh_credentials WHERE connection_id = ?",
		connectionID,
	)
	if err != nil {
		return fmt.Errorf("failed to delete ssh credentials: %w", err)
	}
	return nil
}

// GroupRepository 连接分组仓库
type GroupRepository struct {
	db *sql.DB
}

// NewGroupRepository 创建分组仓库
func NewGroupRepository(db *sql.DB) *GroupRepository {
	return &GroupRepository{db: db}
}

// GetAll 获取所有连接分组
func (r *GroupRepository) GetAll() ([]*ConnectionGroup, error) {
	rows, err := r.db.Query(`
		SELECT id, name, icon, color, parent_id, sort_order, created_at, updated_at
		FROM connection_groups
		ORDER BY sort_order, name
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query groups: %w", err)
	}
	defer rows.Close()

	var groups []*ConnectionGroup
	for rows.Next() {
		group, err := scanGroup(rows)
		if err != nil {
			return nil, err
		}
		groups = append(groups, group)
	}

	return groups, rows.Err()
}

// Save 保存连接分组（INSERT 或 UPDATE）
func (r *GroupRepository) Save(group *ConnectionGroup) error {
	now := time.Now().UTC()
	group.UpdatedAt = now

	if group.ID == "" {
		group.ID = uuid.New().String()
		group.CreatedAt = now
		return r.insertGroup(group)
	}

	existing := r.db.QueryRow("SELECT id FROM connection_groups WHERE id = ?", group.ID)
	var id string
	if err := existing.Scan(&id); err != nil {
		if err == sql.ErrNoRows {
			group.CreatedAt = now
			return r.insertGroup(group)
		}
		return fmt.Errorf("failed to check group existence: %w", err)
	}

	return r.updateGroup(group)
}

func (r *GroupRepository) insertGroup(group *ConnectionGroup) error {
	_, err := r.db.Exec(`
		INSERT INTO connection_groups (id, name, icon, color, parent_id, sort_order, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`,
		group.ID, group.Name, group.Icon, group.Color,
		group.ParentID, group.SortOrder,
		group.CreatedAt.Format(time.RFC3339), group.UpdatedAt.Format(time.RFC3339),
	)
	if err != nil {
		return fmt.Errorf("failed to insert group: %w", err)
	}
	return nil
}

func (r *GroupRepository) updateGroup(group *ConnectionGroup) error {
	_, err := r.db.Exec(`
		UPDATE connection_groups SET
			name = ?, icon = ?, color = ?, parent_id = ?, sort_order = ?, updated_at = ?
		WHERE id = ?
	`,
		group.Name, group.Icon, group.Color, group.ParentID, group.SortOrder,
		group.UpdatedAt.Format(time.RFC3339), group.ID,
	)
	if err != nil {
		return fmt.Errorf("failed to update group: %w", err)
	}
	return nil
}

// Delete 删除连接分组
func (r *GroupRepository) Delete(id string) error {
	if id == "default" {
		return fmt.Errorf("cannot delete default group")
	}

	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			tx.Rollback()
		}
	}()

	// 组内连接变为未分组（NULL，口径见 normalizeGroupID）
	_, err = tx.Exec("UPDATE connections SET group_id = NULL WHERE group_id = ?", id)
	if err != nil {
		return err
	}

	// Delete group
	_, err = tx.Exec("DELETE FROM connection_groups WHERE id = ?", id)
	if err != nil {
		return err
	}

	return tx.Commit()
}

// SnippetRepository 代码片段仓库
type SnippetRepository struct {
	db *sql.DB
}

// NewSnippetRepository 创建代码片段仓库
func NewSnippetRepository(db *sql.DB) *SnippetRepository {
	return &SnippetRepository{db: db}
}

// GetAll 获取所有代码片段
func (r *SnippetRepository) GetAll() ([]*Snippet, error) {
	rows, err := r.db.Query(`
		SELECT id, name, sql_text, db_type, category, tags, is_private, created_at, updated_at
		FROM snippets
		ORDER BY updated_at DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query snippets: %w", err)
	}
	defer rows.Close()

	var snippets []*Snippet
	for rows.Next() {
		snippet, err := scanSnippet(rows)
		if err != nil {
			return nil, err
		}
		snippets = append(snippets, snippet)
	}

	return snippets, rows.Err()
}

// Save 保存代码片段（INSERT 或 UPDATE）
func (r *SnippetRepository) Save(snippet *Snippet) error {
	now := time.Now().UTC()
	snippet.UpdatedAt = now

	if snippet.ID == "" {
		snippet.ID = uuid.New().String()
		snippet.CreatedAt = now
		return r.insertSnippet(snippet)
	}

	existing := r.db.QueryRow("SELECT id FROM snippets WHERE id = ?", snippet.ID)
	var id string
	if err := existing.Scan(&id); err != nil {
		if err == sql.ErrNoRows {
			snippet.CreatedAt = now
			return r.insertSnippet(snippet)
		}
		return fmt.Errorf("failed to check snippet existence: %w", err)
	}

	return r.updateSnippet(snippet)
}

func (r *SnippetRepository) insertSnippet(snippet *Snippet) error {
	_, err := r.db.Exec(`
		INSERT INTO snippets (id, name, sql_text, db_type, category, tags, is_private, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		snippet.ID, snippet.Name, snippet.SQLText, snippet.DbType,
		snippet.Category, snippet.Tags, snippet.IsPrivate,
		snippet.CreatedAt.Format(time.RFC3339), snippet.UpdatedAt.Format(time.RFC3339),
	)
	if err != nil {
		return fmt.Errorf("failed to insert snippet: %w", err)
	}
	return nil
}

func (r *SnippetRepository) updateSnippet(snippet *Snippet) error {
	_, err := r.db.Exec(`
		UPDATE snippets SET
			name = ?, sql_text = ?, db_type = ?, category = ?, tags = ?,
			is_private = ?, updated_at = ?
		WHERE id = ?
	`,
		snippet.Name, snippet.SQLText, snippet.DbType, snippet.Category,
		snippet.Tags, snippet.IsPrivate,
		snippet.UpdatedAt.Format(time.RFC3339), snippet.ID,
	)
	if err != nil {
		return fmt.Errorf("failed to update snippet: %w", err)
	}
	return nil
}

// Delete 删除代码片段
func (r *SnippetRepository) Delete(id string) error {
	_, err := r.db.Exec("DELETE FROM snippets WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("failed to delete snippet: %w", err)
	}
	return nil
}

// HistoryRepository 操作历史仓库
type HistoryRepository struct {
	db *sql.DB
}

// NewHistoryRepository 创建操作历史仓库
func NewHistoryRepository(db *sql.DB) *HistoryRepository {
	return &HistoryRepository{db: db}
}

// HistoryEntry 操作审计记录详情。
type HistoryEntry struct {
	ConnectionID   string
	ConnectionName string
	DbType         string
	DatabaseName   string
	Action         string
	Detail         string
	DurationMs     int64
	AffectedRows   int64
	Success        bool
	ErrorMessage   string
}

const maxHistoryEntries = 5000

// Record 记录操作历史（兼容旧调用签名）
func (r *HistoryRepository) Record(connID, action string, success bool, errMsg string) error {
	return r.RecordDetail(HistoryEntry{
		ConnectionID: connID,
		Action:       action,
		Success:      success,
		ErrorMessage: errMsg,
	})
}

// RecordDetail 记录含完整上下文的操作审计历史
func (r *HistoryRepository) RecordDetail(entry HistoryEntry) error {
	id := uuid.New().String()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := r.db.Exec(
		`INSERT INTO connection_history
		 (id, connection_id, connection_name, db_type, database_name, action, detail, duration_ms, affected_rows, success, error_message, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, entry.ConnectionID, entry.ConnectionName, entry.DbType, entry.DatabaseName,
		entry.Action, entry.Detail, entry.DurationMs, entry.AffectedRows, entry.Success, entry.ErrorMessage, now,
	)
	if err != nil {
		return fmt.Errorf("failed to record history: %w", err)
	}
	// 防止历史记录无限膨胀：超出上限时清理最旧记录
	_, _ = r.db.Exec(
		`DELETE FROM connection_history WHERE id IN (
			SELECT id FROM connection_history ORDER BY created_at DESC LIMIT -1 OFFSET ?
		)`,
		maxHistoryEntries,
	)
	return nil
}

// GetRecent 获取最近的操作历史（回溯旧记录时通过 LEFT JOIN connections 兜底补全连接名与库类型）
func (r *HistoryRepository) GetRecent(limit int) ([]map[string]interface{}, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 2000 {
		limit = 2000
	}
	rows, err := r.db.Query(
		`SELECT h.id, h.connection_id,
		        COALESCE(NULLIF(h.connection_name, ''), c.name, '') AS connection_name,
		        COALESCE(NULLIF(h.db_type, ''), c.db_type, '') AS db_type,
		        COALESCE(h.database_name, '') AS database_name,
		        h.action,
		        COALESCE(h.detail, '') AS detail,
		        COALESCE(h.duration_ms, 0) AS duration_ms,
		        COALESCE(h.affected_rows, 0) AS affected_rows,
		        h.success,
		        COALESCE(h.error_message, '') AS error_message,
		        h.created_at
		 FROM connection_history h
		 LEFT JOIN connections c ON c.id = h.connection_id
		 ORDER BY h.created_at DESC
		 LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to query history: %w", err)
	}
	defer rows.Close()

	result := make([]map[string]interface{}, 0)
	for rows.Next() {
		var id, connID, connName, dbType, dbName, action, detail, errMsg, createdAt string
		var durationMs, affectedRows int64
		var success bool
		if err := rows.Scan(
			&id, &connID, &connName, &dbType, &dbName,
			&action, &detail, &durationMs, &affectedRows,
			&success, &errMsg, &createdAt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan history: %w", err)
		}
		result = append(result, map[string]interface{}{
			"id":              id,
			"connection_id":   connID,
			"connection_name": connName,
			"db_type":         dbType,
			"database_name":   dbName,
			"action":          action,
			"detail":          detail,
			"duration_ms":     durationMs,
			"affected_rows":   affectedRows,
			"success":         success,
			"error_message":   errMsg,
			"created_at":      createdAt,
		})
	}
	return result, rows.Err()
}

// Clear 清空操作历史
func (r *HistoryRepository) Clear() error {
	_, err := r.db.Exec("DELETE FROM connection_history")
	if err != nil {
		return fmt.Errorf("failed to clear history: %w", err)
	}
	return nil
}

// 辅助函数：扫描连接配置
func scanConnection(scanner interface {
	Scan(dest ...interface{}) error
}) (*DbConnection, error) {
	var conn DbConnection
	var createdAt, updatedAt string

	err := scanner.Scan(
		&conn.ID, &conn.Name, &conn.DbType, &conn.Host, &conn.Port, &conn.Username,
		&conn.Database, &conn.GroupID, &conn.Color,
		&conn.SSHEnabled,
		&conn.SSHHost, &conn.SSHPort, &conn.SSHUsername, &conn.SSHAuthMethod, &conn.SSHPrivateKeyPath,
		&conn.SSLEnabled, &conn.SSLCAPath, &conn.SSLCertPath, &conn.SSLKeyPath, &conn.SSLSkipVerify,
		&conn.Environment, &conn.ReadOnly,
		&conn.SortOrder, &createdAt, &updatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to scan connection: %w", err)
	}

	conn.CreatedAt, err = time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse created_at: %w", err)
	}
	conn.UpdatedAt, err = time.Parse(time.RFC3339, updatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse updated_at: %w", err)
	}

	return &conn, nil
}

// 辅助函数：扫描分组
func scanGroup(scanner interface {
	Scan(dest ...interface{}) error
}) (*ConnectionGroup, error) {
	var group ConnectionGroup
	var createdAt, updatedAt string

	err := scanner.Scan(
		&group.ID, &group.Name, &group.Icon, &group.Color,
		&group.ParentID, &group.SortOrder,
		&createdAt, &updatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to scan group: %w", err)
	}

	group.CreatedAt, err = time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse created_at: %w", err)
	}
	group.UpdatedAt, err = time.Parse(time.RFC3339, updatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse updated_at: %w", err)
	}

	return &group, nil
}

// 辅助函数：扫描代码片段
func scanSnippet(scanner interface {
	Scan(dest ...interface{}) error
}) (*Snippet, error) {
	var snippet Snippet
	var createdAt, updatedAt string

	err := scanner.Scan(
		&snippet.ID, &snippet.Name, &snippet.SQLText, &snippet.DbType,
		&snippet.Category, &snippet.Tags, &snippet.IsPrivate,
		&createdAt, &updatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to scan snippet: %w", err)
	}

	snippet.CreatedAt, err = time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse created_at: %w", err)
	}
	snippet.UpdatedAt, err = time.Parse(time.RFC3339, updatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse updated_at: %w", err)
	}

	return &snippet, nil
}

// FavoriteRepository 收藏仓库
type FavoriteRepository struct {
	db *sql.DB
}

func NewFavoriteRepository(db *sql.DB) *FavoriteRepository {
	return &FavoriteRepository{db: db}
}

func (r *FavoriteRepository) GetAll() ([]*Favorite, error) {
	rows, err := r.db.Query(`
		SELECT id, type, name, connection_id, database, table_name, sql_text, tags, created_at, updated_at
		FROM favorites ORDER BY updated_at DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query favorites: %w", err)
	}
	defer rows.Close()

	var favorites []*Favorite
	for rows.Next() {
		fav, err := scanFavorite(rows)
		if err != nil {
			return nil, err
		}
		favorites = append(favorites, fav)
	}

	return favorites, rows.Err()
}

func (r *FavoriteRepository) Save(fav *Favorite) error {
	now := time.Now().UTC()
	fav.UpdatedAt = now

	if fav.ID == "" {
		fav.ID = uuid.New().String()
		fav.CreatedAt = now
		return r.insertFavorite(fav)
	}

	existing := r.db.QueryRow("SELECT id FROM favorites WHERE id = ?", fav.ID)
	var id string
	if err := existing.Scan(&id); err != nil {
		if err == sql.ErrNoRows {
			fav.CreatedAt = now
			return r.insertFavorite(fav)
		}
		return fmt.Errorf("failed to check favorite existence: %w", err)
	}

	return r.updateFavorite(fav)
}

func (r *FavoriteRepository) insertFavorite(fav *Favorite) error {
	_, err := r.db.Exec(`
		INSERT INTO favorites (id, type, name, connection_id, database, table_name, sql_text, tags, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		fav.ID, fav.Type, fav.Name, fav.ConnectionID, fav.Database, fav.TableName, fav.SqlText, fav.Tags,
		fav.CreatedAt.Format(time.RFC3339), fav.UpdatedAt.Format(time.RFC3339),
	)
	if err != nil {
		return fmt.Errorf("failed to insert favorite: %w", err)
	}
	return nil
}

func (r *FavoriteRepository) updateFavorite(fav *Favorite) error {
	_, err := r.db.Exec(`
		UPDATE favorites SET type=?, name=?, connection_id=?, database=?, table_name=?, sql_text=?, tags=?, updated_at=?
		WHERE id=?
	`,
		fav.Type, fav.Name, fav.ConnectionID, fav.Database, fav.TableName, fav.SqlText, fav.Tags,
		fav.UpdatedAt.Format(time.RFC3339), fav.ID,
	)
	if err != nil {
		return fmt.Errorf("failed to update favorite: %w", err)
	}
	return nil
}

func (r *FavoriteRepository) Delete(id string) error {
	_, err := r.db.Exec("DELETE FROM favorites WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("failed to delete favorite: %w", err)
	}
	return nil
}

func scanFavorite(scanner interface {
	Scan(dest ...interface{}) error
}) (*Favorite, error) {
	var fav Favorite
	var createdAt, updatedAt string

	err := scanner.Scan(
		&fav.ID, &fav.Type, &fav.Name, &fav.ConnectionID, &fav.Database,
		&fav.TableName, &fav.SqlText, &fav.Tags,
		&createdAt, &updatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to scan favorite: %w", err)
	}

	fav.CreatedAt, err = time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse created_at: %w", err)
	}
	fav.UpdatedAt, err = time.Parse(time.RFC3339, updatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to parse updated_at: %w", err)
	}

	return &fav, nil
}

// ==================== AI 配置 ====================

// AIConfigRepository AI 配置仓库（键值对存储，敏感值由调用方加密后写入）
type AIConfigRepository struct {
	db *sql.DB
}

// NewAIConfigRepository 创建 AI 配置仓库
func NewAIConfigRepository(db *sql.DB) *AIConfigRepository {
	return &AIConfigRepository{db: db}
}

// Get 获取指定 key 的值（不存在返回空字符串 + nil）
func (r *AIConfigRepository) Get(key string) (string, error) {
	var value string
	err := r.db.QueryRow(`SELECT value FROM ai_config WHERE key = ?`, key).Scan(&value)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("failed to query ai_config[%s]: %w", key, err)
	}
	return value, nil
}

// Set 设置键值（upsert）
func (r *AIConfigRepository) Set(key, value string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := r.db.Exec(
		`INSERT INTO ai_config (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, value, now,
	)
	if err != nil {
		return fmt.Errorf("failed to set ai_config[%s]: %w", key, err)
	}
	return nil
}

// Delete 删除指定 key
func (r *AIConfigRepository) Delete(key string) error {
	_, err := r.db.Exec(`DELETE FROM ai_config WHERE key = ?`, key)
	if err != nil {
		return fmt.Errorf("failed to delete ai_config[%s]: %w", key, err)
	}
	return nil
}

// GetAll 获取所有配置（key → value）
func (r *AIConfigRepository) GetAll() (map[string]string, error) {
	rows, err := r.db.Query(`SELECT key, value FROM ai_config`)
	if err != nil {
		return nil, fmt.Errorf("failed to query ai_config: %w", err)
	}
	defer rows.Close()

	m := make(map[string]string)
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		m[k] = v
	}
	return m, rows.Err()
}
