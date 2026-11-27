-- 0001_org_auth_and_apikeys.sql
-- 门户全局配置、五级身份用户、访客可见性关系、组织群组、三级世代号会话、API Keys 与注册邀请链接

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS portal_settings (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    portal_title TEXT NOT NULL DEFAULT 'WebOffice DocSpace',
    brand_name TEXT NOT NULL DEFAULT 'WebOffice',
    logo_url TEXT NOT NULL DEFAULT '',
    default_locale TEXT NOT NULL DEFAULT 'zh-CN',
    timezone_name TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    tenant_quota_bytes BIGINT NOT NULL DEFAULT 107374182400,
    default_room_quota_bytes BIGINT NOT NULL DEFAULT -2,
    default_user_quota_bytes BIGINT NOT NULL DEFAULT 10737418240,
    max_paid_seats INT NOT NULL DEFAULT 50 CHECK (max_paid_seats >= 1),
    max_pinned_rooms INT NOT NULL DEFAULT 10 CHECK (max_pinned_rooms >= 1),
    allow_external_share BOOLEAN NOT NULL DEFAULT TRUE,
    block_existing_links_on_restrict BOOLEAN NOT NULL DEFAULT FALSE,
    allow_member_invitations BOOLEAN NOT NULL DEFAULT TRUE,
    limit_devtools_to_admins BOOLEAN NOT NULL DEFAULT FALSE,
    tfa_mode TEXT NOT NULL DEFAULT 'none' CHECK (tfa_mode IN ('none', 'totp')),
    password_min_len INT NOT NULL DEFAULT 8 CHECK (password_min_len BETWEEN 8 AND 30),
    password_require_upper BOOLEAN NOT NULL DEFAULT FALSE,
    password_require_digit BOOLEAN NOT NULL DEFAULT FALSE,
    password_require_symbol BOOLEAN NOT NULL DEFAULT FALSE,
    brute_force_max_attempts INT NOT NULL DEFAULT 5 CHECK (brute_force_max_attempts >= 2),
    brute_force_window_sec INT NOT NULL DEFAULT 60 CHECK (brute_force_window_sec >= 10),
    brute_force_block_sec INT NOT NULL DEFAULT 60 CHECK (brute_force_block_sec >= 10),
    session_ttl_hours INT NOT NULL DEFAULT 168 CHECK (session_ttl_hours >= 1),
    csp_allowed_origins TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ip_whitelist_cidrs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    tenant_cookie_gen BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO portal_settings (singleton_id)
VALUES (1)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    portal_type TEXT NOT NULL CHECK (portal_type IN ('owner', 'admin', 'room_admin', 'user', 'guest')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'terminated', 'deleted')),
    activation_status TEXT NOT NULL DEFAULT 'activated' CHECK (activation_status IN ('pending', 'activated')),
    quota_bytes BIGINT NOT NULL DEFAULT 10737418240,
    avatar_color TEXT NOT NULL DEFAULT '#2563eb',
    user_cookie_gen BIGINT NOT NULL DEFAULT 1,
    totp_secret TEXT NOT NULL DEFAULT '',
    is_totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    totp_backup_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
    invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
    terminated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower ON users (LOWER(email)) WHERE status <> 'deleted';
CREATE INDEX IF NOT EXISTS ix_users_type_status ON users (portal_type, status);

CREATE TABLE IF NOT EXISTS user_relations (
    manager_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    guest_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (manager_id, guest_id)
);

CREATE INDEX IF NOT EXISTS ix_user_relations_guest ON user_relations (guest_id);

CREATE TABLE IF NOT EXISTS groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    manager_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_groups_name_lower ON groups (LOWER(name));

CREATE TABLE IF NOT EXISTS group_members (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS ix_group_members_user_id ON group_members (user_id);

CREATE OR REPLACE FUNCTION forbid_guest_group_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    member_portal_type TEXT;
BEGIN
    SELECT portal_type INTO member_portal_type FROM users WHERE id = NEW.user_id;
    IF member_portal_type = 'guest' THEN
        RAISE EXCEPTION 'guest user % cannot be added to organization group %', NEW.user_id, NEW.group_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_forbid_guest_in_group ON group_members;
CREATE TRIGGER trg_forbid_guest_in_group
    BEFORE INSERT OR UPDATE ON group_members
    FOR EACH ROW
    EXECUTE FUNCTION forbid_guest_group_membership();

CREATE TABLE IF NOT EXISTS auth_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_sha256 TEXT NOT NULL UNIQUE,
    tenant_gen_snapshot BIGINT NOT NULL DEFAULT 1,
    user_gen_snapshot BIGINT NOT NULL DEFAULT 1,
    client_ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_auth_sessions_user_active
    ON auth_sessions (user_id, expires_at)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key_sha256 TEXT NOT NULL UNIQUE,
    key_postfix TEXT NOT NULL,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['*']::TEXT[],
    ip_cidrs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_api_keys_user_active ON api_keys (user_id, is_active);

CREATE TABLE IF NOT EXISTS portal_invitation_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token TEXT NOT NULL UNIQUE,
    target_portal_type TEXT NOT NULL CHECK (target_portal_type IN ('admin', 'room_admin', 'user', 'guest')),
    max_use_count INT NOT NULL DEFAULT 100 CHECK (max_use_count >= 1),
    current_use_count INT NOT NULL DEFAULT 0 CHECK (current_use_count >= 0),
    expires_at TIMESTAMPTZ NOT NULL,
    is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
