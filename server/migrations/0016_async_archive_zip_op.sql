-- 0016_async_archive_zip_op.sql
-- 增量迁移：扩展异步批量任务 archive_zip 枚举支持

ALTER TABLE async_operations
    DROP CONSTRAINT IF EXISTS async_operations_op_type_check;

ALTER TABLE async_operations
    ADD CONSTRAINT async_operations_op_type_check CHECK (op_type IN (
        'move', 'copy', 'delete', 'empty_trash', 'duplicate', 'bulk_download', 'archive_zip',
        'restore', 'purge', 'mark_as_read', 'reassign_data', 'remove_user_data', 'room_template'
    ));
