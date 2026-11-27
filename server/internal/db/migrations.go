package db

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
)

const externalStorageRegionColumnPatchSQL = `
ALTER TABLE external_storages ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT '';`

const singlePortalOwnerPartialUniqueIndexSQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_portal_owner
ON users ((1))
WHERE portal_type = 'owner' AND status <> 'deleted';`

const dedupeDuplicateFileLockTagsSQL = `
DELETE FROM tag_links tl_victim
USING (
    SELECT tl.tag_id, tl.entry_type, tl.entry_id,
           ROW_NUMBER() OVER (
               PARTITION BY tl.entry_id
               ORDER BY CASE WHEN tg.name = 'system' THEN 0 ELSE 1 END ASC,
                        tl.created_at ASC,
                        tl.tag_id ASC
           ) AS row_rank
    FROM tag_links tl
    JOIN tags tg ON tg.id = tl.tag_id
    WHERE tg.owner_id IS NULL
      AND tg.tag_type = 'locked'
      AND tl.entry_type = 'file'
) ranked
WHERE tl_victim.tag_id = ranked.tag_id
  AND tl_victim.entry_type = ranked.entry_type
  AND tl_victim.entry_id = ranked.entry_id
  AND ranked.row_rank > 1;`

const tagLinksIsFileLockColumnPatchSQL = `
ALTER TABLE tag_links ADD COLUMN IF NOT EXISTS is_file_lock BOOLEAN NOT NULL DEFAULT FALSE;`

const backfillTagLinksIsFileLockSQL = `
UPDATE tag_links tl
SET is_file_lock = TRUE
FROM tags tg
WHERE tl.tag_id = tg.id
  AND tg.owner_id IS NULL
  AND tg.tag_type = 'locked'
  AND tl.entry_type = 'file'
  AND tl.is_file_lock = FALSE;`

const syncTagLinksFileLockFuncSQL = `
CREATE OR REPLACE FUNCTION trg_fn_sync_tag_links_file_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.entry_type = 'file' THEN
        SELECT EXISTS (
            SELECT 1 FROM tags tg
            WHERE tg.id = NEW.tag_id
              AND tg.owner_id IS NULL
              AND tg.tag_type = 'locked'
        ) INTO NEW.is_file_lock;
    ELSE
        NEW.is_file_lock := FALSE;
    END IF;
    RETURN NEW;
END;
$$;`

const syncTagLinksFileLockTriggerSQL = `
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_sync_tag_links_file_lock'
          AND tgrelid = 'tag_links'::regclass
    ) THEN
        CREATE TRIGGER trg_sync_tag_links_file_lock
        BEFORE INSERT OR UPDATE OF tag_id, entry_type ON tag_links
        FOR EACH ROW
        EXECUTE FUNCTION trg_fn_sync_tag_links_file_lock();
    END IF;
END;
$$;`

const singleFileLockPartialUniqueIndexSQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_tag_links_single_file_lock
ON tag_links (entry_id)
WHERE entry_type = 'file' AND is_file_lock = TRUE;`

const dedupeActiveDuplicateFilesInFolderSQL = `
UPDATE files fl_dup
SET title = CASE
    WHEN fl_dup.ext <> '' AND RIGHT(LOWER(fl_dup.title), LENGTH(fl_dup.ext)) = LOWER(fl_dup.ext)
        THEN LEFT(fl_dup.title, LENGTH(fl_dup.title) - LENGTH(fl_dup.ext)) || ' (' || SUBSTRING(fl_dup.id::text, 1, 6) || ')' || fl_dup.ext
    ELSE fl_dup.title || ' (' || SUBSTRING(fl_dup.id::text, 1, 6) || ')'
END
FROM (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY folder_id, LOWER(title)
               ORDER BY created_at ASC, id ASC
           ) AS row_rank
    FROM files
    WHERE root_folder_type <> 'trash_root'
) ranked
WHERE fl_dup.id = ranked.id AND ranked.row_rank > 1;`

const activeFilesUniqueLowerTitleIndexSQL = `
CREATE UNIQUE INDEX IF NOT EXISTS uq_files_folder_lower_title_active
ON files (folder_id, LOWER(title))
WHERE root_folder_type <> 'trash_root';`

const dedupeActiveDuplicateSubfoldersSQL = `
UPDATE folders fd_dup
SET title = fd_dup.title || ' (' || SUBSTRING(fd_dup.id::text, 1, 6) || ')'
FROM (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY parent_id, LOWER(title)
               ORDER BY created_at ASC, id ASC
           ) AS row_rank
    FROM folders
    WHERE parent_id IS NOT NULL
      AND folder_type = 'default'
      AND root_folder_type <> 'trash_root'
) ranked
WHERE fd_dup.id = ranked.id AND ranked.row_rank > 1;`

const activeSubfoldersUniqueLowerTitleIndexSQL = `
CREATE UNIQUE INDEX IF NOT EXISTS uq_folders_parent_lower_title_active
ON folders (parent_id, LOWER(title))
WHERE parent_id IS NOT NULL AND folder_type = 'default' AND root_folder_type <> 'trash_root';`

// EnsureIncrementalSchemaExtensions 幂等补齐增量扩展列与约束索引（供迁移入口或测试初始化安全重入调用）。
func EnsureIncrementalSchemaExtensions(ctx context.Context, pool *pgxpool.Pool) error {
	if pool == nil {
		return nil
	}
	if _, err := pool.Exec(ctx, externalStorageRegionColumnPatchSQL); err != nil {
		return fmt.Errorf("db.EnsureIncrementalSchemaExtensions external_storages.region: %w", err)
	}
	if _, err := pool.Exec(ctx, singlePortalOwnerPartialUniqueIndexSQL); err != nil {
		return fmt.Errorf("db.EnsureIncrementalSchemaExtensions idx_users_single_portal_owner: %w", err)
	}
	if err := ensureSingleFileLockConstraint(ctx, pool); err != nil {
		return err
	}
	return ensureActiveSiblingUniqueNameConstraints(ctx, pool)
}

func ensureActiveSiblingUniqueNameConstraints(ctx context.Context, pool *pgxpool.Pool) error {
	steps := []struct {
		name string
		stmt string
	}{
		{name: "dedupe_active_files_in_folder", stmt: dedupeActiveDuplicateFilesInFolderSQL},
		{name: "uq_files_folder_lower_title_active", stmt: activeFilesUniqueLowerTitleIndexSQL},
		{name: "dedupe_active_subfolders", stmt: dedupeActiveDuplicateSubfoldersSQL},
		{name: "uq_folders_parent_lower_title_active", stmt: activeSubfoldersUniqueLowerTitleIndexSQL},
	}
	for _, step := range steps {
		if _, err := pool.Exec(ctx, step.stmt); err != nil {
			return fmt.Errorf("db.ensureActiveSiblingUniqueNameConstraints %s: %w", step.name, err)
		}
	}
	return nil
}

func ensureSingleFileLockConstraint(ctx context.Context, pool *pgxpool.Pool) error {
	steps := []struct {
		name string
		stmt string
	}{
		{name: "dedupe_file_locks", stmt: dedupeDuplicateFileLockTagsSQL},
		{name: "tag_links.is_file_lock", stmt: tagLinksIsFileLockColumnPatchSQL},
		{name: "backfill_is_file_lock", stmt: backfillTagLinksIsFileLockSQL},
		{name: "trg_fn_sync_tag_links_file_lock", stmt: syncTagLinksFileLockFuncSQL},
		{name: "trg_sync_tag_links_file_lock", stmt: syncTagLinksFileLockTriggerSQL},
		{name: "idx_tag_links_single_file_lock", stmt: singleFileLockPartialUniqueIndexSQL},
	}
	for _, step := range steps {
		if _, err := pool.Exec(ctx, step.stmt); err != nil {
			return fmt.Errorf("db.ensureSingleFileLockConstraint %s: %w", step.name, err)
		}
	}
	return nil
}
