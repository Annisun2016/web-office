-- 协作 CRDT OpLog 时间线与站点检索复合索引
CREATE INDEX IF NOT EXISTS ix_collab_ops_file_ver_created
    ON collab_ops_log (file_id, base_version, created_at DESC);
