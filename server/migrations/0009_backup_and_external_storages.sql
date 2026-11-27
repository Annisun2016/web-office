-- 0009_backup_and_external_storages.sql
-- 完整整库与文档资产备份记录、定时备份策略、第三方云存储挂载连接表

CREATE TABLE IF NOT EXISTS portal_backups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_name TEXT NOT NULL,
    archive_path TEXT NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    table_counts_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'completed',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS backup_schedule_settings (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    interval_hours INT NOT NULL DEFAULT 24 CHECK (interval_hours >= 1),
    keep_count INT NOT NULL DEFAULT 7 CHECK (keep_count >= 1),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO backup_schedule_settings (singleton_id)
VALUES (1)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS external_storages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL CHECK (provider IN ('webdav', 's3', 'nextcloud')),
    name TEXT NOT NULL,
    endpoint_url TEXT NOT NULL,
    bucket_or_path TEXT NOT NULL DEFAULT '',
    access_key TEXT NOT NULL DEFAULT '',
    secret_key TEXT NOT NULL DEFAULT '',
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_status TEXT NOT NULL DEFAULT 'untested',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
