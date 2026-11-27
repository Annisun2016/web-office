-- 0018_vfs_composite_indexes.sql
-- VFS 与治理查询加速：PostgreSQL 17 复合/表达式/部分/覆盖/GIN 三元组索引加固（严格零建表，保持 47 表不变）

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. 顶层根分区门户配额亚毫秒级 Index-Only Scan 部分覆盖索引
CREATE INDEX IF NOT EXISTS ix_folders_root_quota_sum
    ON folders (id) INCLUDE (used_bytes)
    WHERE parent_id IS NULL;

-- 2. 物理对象引用计数与垃圾回收索引
CREATE INDEX IF NOT EXISTS ix_files_blob_sha256
    ON files (blob_sha256);

CREATE INDEX IF NOT EXISTS ix_file_versions_blob_sha256
    ON file_versions (blob_sha256);

-- 3. 同目录大小写不敏感查重与字典序排序表达式索引
CREATE INDEX IF NOT EXISTS ix_folders_parent_lower_title
    ON folders (parent_id, LOWER(title));

CREATE INDEX IF NOT EXISTS ix_files_folder_lower_title
    ON files (folder_id, LOWER(title));

-- 4. 所有者、根分区与 VDR 房间扫描复合索引
CREATE INDEX IF NOT EXISTS ix_files_owner_root_updated
    ON files (owner_id, root_folder_type, updated_at DESC);

CREATE INDEX IF NOT EXISTS ix_files_root_type_updated
    ON files (root_folder_type, updated_at DESC);

CREATE INDEX IF NOT EXISTS ix_files_room_updated
    ON files (root_room_id, updated_at DESC)
    WHERE root_room_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_folders_root_type_folder_type
    ON folders (root_folder_type, folder_type);

-- 5. 系统标签、收藏与最近打开覆盖索引
CREATE INDEX IF NOT EXISTS ix_tags_type_name
    ON tags (tag_type, name);

CREATE INDEX IF NOT EXISTS ix_tag_links_tag_entry_created
    ON tag_links (tag_id, entry_type, created_at DESC) INCLUDE (entry_id);

-- 6. 表单草稿关联反查与待提交工作流索引
CREATE INDEX IF NOT EXISTS ix_file_links_linked_user
    ON file_links (linked_file_id, linked_for_user_id);

CREATE INDEX IF NOT EXISTS ix_form_role_mappings_user_pending
    ON form_role_mappings (user_id, room_id)
    WHERE is_submitted = FALSE;

-- 7. ACL 共享主体查询、授权人反查与过期外链清理索引
CREATE INDEX IF NOT EXISTS ix_access_grants_subject_entry_active
    ON access_grants (subject_type, subject_id, entry_type, entry_id) INCLUDE (share_role)
    WHERE share_role <> 'none';

CREATE INDEX IF NOT EXISTS ix_access_grants_granted_by
    ON access_grants (granted_by);

CREATE INDEX IF NOT EXISTS ix_access_grants_expiring_links
    ON access_grants (subject_type)
    WHERE subject_type IN ('primary_external_link', 'external_link', 'invitation_link')
      AND (options_json ? 'expiresAt');

-- 8. 分片上传会话与异步后台操作巡检索引
CREATE INDEX IF NOT EXISTS ix_async_ops_chunk_session
    ON async_operations (anon_session_id)
    WHERE op_type = 'chunk_upload';

CREATE INDEX IF NOT EXISTS ix_async_ops_type_created
    ON async_operations (op_type, created_at);

CREATE INDEX IF NOT EXISTS ix_async_ops_status_updated
    ON async_operations (status, updated_at)
    WHERE op_type <> 'chunk_upload';

-- 9. 保留期治理与过期记录清理时间序索引
CREATE INDEX IF NOT EXISTS ix_webhook_deliveries_created_at
    ON webhook_deliveries (created_at);

CREATE INDEX IF NOT EXISTS ix_auth_sessions_expires_all
    ON auth_sessions (expires_at);

CREATE INDEX IF NOT EXISTS ix_portal_invites_active_exp
    ON portal_invitation_links (expires_at)
    WHERE is_revoked = FALSE;

CREATE INDEX IF NOT EXISTS ix_portal_invites_created_by
    ON portal_invitation_links (created_by);

CREATE INDEX IF NOT EXISTS ix_ai_prompt_templates_owner_created
    ON ai_prompt_templates (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_portal_backups_created_at
    ON portal_backups (created_at DESC);

CREATE INDEX IF NOT EXISTS ix_collab_ops_log_created_at
    ON collab_ops_log (created_at);

-- 10. 三元组模糊搜索 GIN 索引
CREATE INDEX IF NOT EXISTS ix_folders_title_trgm
    ON folders USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS ix_files_title_trgm
    ON files USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS ix_audit_events_action_trgm
    ON audit_events USING gin (action gin_trgm_ops);
