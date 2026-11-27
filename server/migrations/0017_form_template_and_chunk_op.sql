-- 0017_form_template_and_chunk_op.sql
-- 增量迁移：纯扩展列与枚举约束（严格保持 46 业务表 + 1 迁移表 = 47 表不变）

ALTER TABLE files
    ADD COLUMN IF NOT EXISTS form_template_file_id UUID REFERENCES files(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_files_form_template ON files (form_template_file_id) WHERE form_template_file_id IS NOT NULL;

ALTER TABLE async_operations
    DROP CONSTRAINT IF EXISTS async_operations_op_type_check;

ALTER TABLE async_operations
    ADD CONSTRAINT async_operations_op_type_check CHECK (op_type IN (
        'move', 'copy', 'delete', 'empty_trash', 'duplicate', 'bulk_download', 'archive_zip',
        'restore', 'purge', 'mark_as_read', 'reassign_data', 'remove_user_data', 'room_template',
        'chunk_upload'
    ));
