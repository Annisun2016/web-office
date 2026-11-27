-- 0005_ops_collab_webhooks_audit.sql
-- 批量异步文件任务队列、在线实时协同增量日志、防 SSRF 签名 Webhooks 及登录/操作审计表

CREATE TABLE IF NOT EXISTS async_operations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID,
    anon_session_id TEXT NOT NULL DEFAULT '',
    op_type TEXT NOT NULL CHECK (op_type IN (
        'move', 'copy', 'delete', 'empty_trash', 'duplicate', 'bulk_download',
        'mark_as_read', 'reassign_data', 'remove_user_data', 'room_template'
    )),
    status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'running', 'completed', 'failed', 'cancelled')),
    progress INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    result_url TEXT NOT NULL DEFAULT '',
    error_text TEXT NOT NULL DEFAULT '',
    is_consumed BOOLEAN NOT NULL DEFAULT FALSE,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_async_ops_owner_active ON async_operations (owner_id, is_consumed, updated_at DESC);

CREATE TABLE IF NOT EXISTS collab_ops_log (
    id BIGSERIAL PRIMARY KEY,
    file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    base_version INT NOT NULL CHECK (base_version >= 1),
    seq_num BIGINT NOT NULL CHECK (seq_num >= 1),
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_label TEXT NOT NULL DEFAULT '',
    op_kind TEXT NOT NULL,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (file_id, base_version, seq_num)
);

CREATE INDEX IF NOT EXISTS ix_collab_ops_file_seq ON collab_ops_log (file_id, base_version, seq_num ASC);

CREATE TABLE IF NOT EXISTS webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    payload_url TEXT NOT NULL,
    secret_key TEXT NOT NULL DEFAULT '',
    is_ssl_verify BOOLEAN NOT NULL DEFAULT TRUE,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    triggers TEXT[] NOT NULL DEFAULT ARRAY['*']::TEXT[],
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id BIGSERIAL PRIMARY KEY,
    webhook_id UUID NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    trigger_name TEXT NOT NULL,
    request_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
    request_body JSONB NOT NULL DEFAULT '{}'::jsonb,
    response_status INT NOT NULL DEFAULT 0,
    response_body TEXT NOT NULL DEFAULT '',
    duration_ms INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_webhook_deliveries_hook_desc ON webhook_deliveries (webhook_id, created_at DESC);

CREATE TABLE IF NOT EXISTS login_events (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    email_attempted TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    is_success BOOLEAN NOT NULL,
    client_ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    session_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_login_events_created_desc ON login_events (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_login_events_user_desc ON login_events (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
    id BIGSERIAL PRIMARY KEY,
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    entry_type TEXT NOT NULL DEFAULT '',
    entry_id UUID,
    room_id UUID,
    target_user_id UUID,
    client_ip TEXT NOT NULL DEFAULT '',
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_audit_events_created_desc ON audit_events (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_audit_events_room_action ON audit_events (room_id, action, target_user_id) WHERE room_id IS NOT NULL;
