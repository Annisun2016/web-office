package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log/slog"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/migrations"
)

const MIGRATION_ADVISORY_LOCK_KEY int64 = 2026112201

type systemBunchSpec struct {
	RightNode  string
	FolderType string
	Title      string
}

var globalSystemBunches = []systemBunchSpec{
	{RightNode: "files/virtualrooms/", FolderType: "virtual_rooms_root", Title: "Rooms"},
	{RightNode: "files/archive/", FolderType: "archive_root", Title: "Archive"},
	{RightNode: "files/roomtemplates/", FolderType: "room_templates_root", Title: "Room Templates"},
	{RightNode: "files/defaulttemplates/", FolderType: "default_templates_root", Title: "Default Templates"},
	{RightNode: "files/forms/", FolderType: "forms_root", Title: "Forms"},
	{RightNode: "files/aiagents/", FolderType: "ai_agents_root", Title: "AI Agents"},
	{RightNode: "files/share/", FolderType: "share_root", Title: "Shared With Me"},
}

// RunMigrations 获取全局 PostgreSQL 会话级咨询锁并按字典序幂等执行全部 SQL 迁移脚本。
func RunMigrations(ctx context.Context, pool *pgxpool.Pool) error {
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("db.RunMigrations acquire conn: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", MIGRATION_ADVISORY_LOCK_KEY); err != nil {
		return fmt.Errorf("db.RunMigrations acquire advisory lock: %w", err)
	}
	defer unlockAdvisoryLock(ctx, conn)

	if err := ensureMigrationTable(ctx, conn); err != nil {
		return err
	}
	if err := upgradeLegacyMigrationNames(ctx, conn); err != nil {
		return err
	}
	scriptNames, err := listMigrationFiles()
	if err != nil {
		return err
	}
	for _, scriptName := range scriptNames {
		if err := applySingleMigration(ctx, pool, scriptName); err != nil {
			return err
		}
	}
	return EnsureIncrementalSchemaExtensions(ctx, pool)
}

func unlockAdvisoryLock(ctx context.Context, conn *pgxpool.Conn) {
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_unlock($1)", MIGRATION_ADVISORY_LOCK_KEY); err != nil {
		slog.Warn("release migration advisory lock failed", "err", err)
	}
}

func ensureMigrationTable(ctx context.Context, conn *pgxpool.Conn) error {
	const ddl = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version_name TEXT PRIMARY KEY,
    checksum_sha256 TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`
	if _, err := conn.Exec(ctx, ddl); err != nil {
		return fmt.Errorf("db.ensureMigrationTable create table: %w", err)
	}
	return nil
}

var legacyMigrationRenames = [][2]string{
	{"0013_round5_parity_extensions.sql", "0013_portal_parity_extensions.sql"},
	{"0015_round5_deep_hardening.sql", "0015_totp_and_invite_presets.sql"},
	{"0016_round6_deep_hardening.sql", "0016_async_archive_zip_op.sql"},
	{"0017_round7_hardening.sql", "0017_form_template_and_chunk_op.sql"},
	{"0018_round19_composite_indexes.sql", "0018_vfs_composite_indexes.sql"},
}

func upgradeLegacyMigrationNames(ctx context.Context, conn *pgxpool.Conn) error {
	const sqlStmt = `
UPDATE schema_migrations
SET version_name = $2, checksum_sha256 = $3
WHERE version_name = $1
  AND NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version_name = $2)`
	for _, pair := range legacyMigrationRenames {
		rawSQL, err := fs.ReadFile(migrations.FS, pair[1])
		if err != nil {
			return fmt.Errorf("db.upgradeLegacyMigrationNames read %s: %w", pair[1], err)
		}
		digest := sha256.Sum256(rawSQL)
		checksum := hex.EncodeToString(digest[:])
		if _, err := conn.Exec(ctx, sqlStmt, pair[0], pair[1], checksum); err != nil {
			return fmt.Errorf("db.upgradeLegacyMigrationNames %s -> %s: %w", pair[0], pair[1], err)
		}
	}
	return nil
}

func listMigrationFiles() ([]string, error) {
	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		return nil, fmt.Errorf("db.listMigrationFiles read embed dir: %w", err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

func applySingleMigration(ctx context.Context, pool *pgxpool.Pool, scriptName string) error {
	rawSQL, err := fs.ReadFile(migrations.FS, scriptName)
	if err != nil {
		return fmt.Errorf("db.applySingleMigration read %s: %w", scriptName, err)
	}
	digest := sha256.Sum256(rawSQL)
	checksum := hex.EncodeToString(digest[:])

	return WithTx(ctx, pool, func(tx pgx.Tx) error {
		var existingChecksum string
		err := tx.QueryRow(ctx,
			"SELECT checksum_sha256 FROM schema_migrations WHERE version_name = $1",
			scriptName,
		).Scan(&existingChecksum)
		if err == nil {
			if existingChecksum != checksum {
				return fmt.Errorf("db.applySingleMigration checksum mismatch on %s", scriptName)
			}
			return nil
		}
		if err != pgx.ErrNoRows {
			return fmt.Errorf("db.applySingleMigration check %s: %w", scriptName, err)
		}
		if _, execErr := tx.Exec(ctx, string(rawSQL)); execErr != nil {
			return fmt.Errorf("db.applySingleMigration execute %s: %w", scriptName, execErr)
		}
		if _, recErr := tx.Exec(ctx,
			"INSERT INTO schema_migrations (version_name, checksum_sha256) VALUES ($1, $2)",
			scriptName, checksum,
		); recErr != nil {
			return fmt.Errorf("db.applySingleMigration record %s: %w", scriptName, recErr)
		}
		return nil
	})
}

// EnsurePortalSystemRoots 在首个 Owner 创建时幂等挂载全门户虚拟系统根目录与闭包节点。
func EnsurePortalSystemRoots(ctx context.Context, querier Querier, ownerID string) error {
	for _, spec := range globalSystemBunches {
		if err := ensureRootFolderAndBunch(ctx, querier, spec.RightNode, spec.FolderType, spec.Title, ownerID); err != nil {
			return err
		}
	}
	return nil
}

// EnsurePersonalRoots 为非访客正式成员幂等创建个人文档根目录与个人回收站根目录（Guest 严禁调用）。
func EnsurePersonalRoots(ctx context.Context, querier Querier, userID string) error {
	myRightNode := fmt.Sprintf("files/my/%s", userID)
	if err := ensureRootFolderAndBunch(ctx, querier, myRightNode, "user_root", "My Documents", userID); err != nil {
		return err
	}
	trashRightNode := fmt.Sprintf("files/trash/%s", userID)
	return ensureRootFolderAndBunch(ctx, querier, trashRightNode, "trash_root", "Trash", userID)
}

func ensureRootFolderAndBunch(
	ctx context.Context,
	querier Querier,
	rightNode string,
	folderType string,
	title string,
	ownerID string,
) error {
	var existingFolderID string
	err := querier.QueryRow(ctx, "SELECT folder_id::text FROM bunch_roots WHERE right_node = $1", rightNode).Scan(&existingFolderID)
	if err == nil {
		return nil
	}
	if err != pgx.ErrNoRows {
		return fmt.Errorf("db.ensureRootFolderAndBunch query %s: %w", rightNode, err)
	}
	var newFolderID string
	const insertFolderSQL = `
INSERT INTO folders (folder_type, root_folder_type, owner_id, title, created_by, updated_by)
VALUES ($1, $1, $2::uuid, $3, $2::uuid, $2::uuid)
RETURNING id::text`
	if err := querier.QueryRow(ctx, insertFolderSQL, folderType, ownerID, title).Scan(&newFolderID); err != nil {
		return fmt.Errorf("db.ensureRootFolderAndBunch insert folder %s: %w", rightNode, err)
	}
	if _, err := querier.Exec(ctx,
		"INSERT INTO folder_tree (parent_id, folder_id, level) VALUES ($1::uuid, $1::uuid, 0)",
		newFolderID,
	); err != nil {
		return fmt.Errorf("db.ensureRootFolderAndBunch insert closure %s: %w", rightNode, err)
	}
	if _, err := querier.Exec(ctx,
		"INSERT INTO bunch_roots (right_node, folder_id) VALUES ($1, $2::uuid)",
		rightNode, newFolderID,
	); err != nil {
		return fmt.Errorf("db.ensureRootFolderAndBunch insert bunch %s: %w", rightNode, err)
	}
	return nil
}
