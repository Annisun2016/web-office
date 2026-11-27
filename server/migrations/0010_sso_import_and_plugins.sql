-- 0010_sso_import_and_plugins.sql
-- 企业 SSO / LDAP 身份源配置、数据导入任务历史、插件市场与 Plugin SDK 注册表

CREATE TABLE IF NOT EXISTS auth_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    protocol TEXT NOT NULL CHECK (protocol IN ('oidc', 'saml', 'ldap')),
    display_name TEXT NOT NULL,
    issuer_or_host TEXT NOT NULL,
    client_id_or_bind_dn TEXT NOT NULL DEFAULT '',
    client_secret TEXT NOT NULL DEFAULT '',
    callback_or_base_dn TEXT NOT NULL DEFAULT '',
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_status TEXT NOT NULL DEFAULT 'untested',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS data_import_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_type TEXT NOT NULL DEFAULT 'csv_users',
    file_name TEXT NOT NULL,
    imported_users INT NOT NULL DEFAULT 0,
    imported_files INT NOT NULL DEFAULT 0,
    skipped_count INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'completed',
    summary_text TEXT NOT NULL DEFAULT '',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspace_plugins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plugin_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    version TEXT NOT NULL DEFAULT '1.0.0',
    description TEXT NOT NULL DEFAULT '',
    entry_url TEXT NOT NULL,
    mount_point TEXT NOT NULL DEFAULT 'sidebar' CHECK (mount_point IN ('sidebar', 'toolbar', 'context_menu', 'editor')),
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
