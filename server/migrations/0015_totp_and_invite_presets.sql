-- 0015_totp_and_invite_presets.sql
-- 增量迁移：2FA 安全暂存密钥、门户邀请预设群组/房间及异步批量还原/彻底删除操作类型扩展

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS totp_pending_secret TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS totp_pending_backup_hashes JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE portal_invitation_links
    ADD COLUMN IF NOT EXISTS preset_group_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS preset_room_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS preset_room_role TEXT NOT NULL DEFAULT 'editing';

ALTER TABLE async_operations
    DROP CONSTRAINT IF EXISTS async_operations_op_type_check;

ALTER TABLE async_operations
    ADD CONSTRAINT async_operations_op_type_check CHECK (op_type IN (
        'move', 'copy', 'delete', 'empty_trash', 'duplicate', 'bulk_download',
        'restore', 'purge', 'mark_as_read', 'reassign_data', 'remove_user_data', 'room_template'
    ));
