-- 0013_portal_parity_extensions.sql
-- 门户设置、用户偏好与 AI 网关扩展列（纯 ADD COLUMN IF NOT EXISTS，零破坏现有数据与表总数）

ALTER TABLE portal_settings
    ADD COLUMN IF NOT EXISTS ai_services_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS admin_message TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS trusted_mail_domains TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS audit_retention_days INT NOT NULL DEFAULT 90,
    ADD COLUMN IF NOT EXISTS smtp_config_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS theme_mode TEXT NOT NULL DEFAULT 'light',
    ADD COLUMN IF NOT EXISTS notify_prefs_json JSONB NOT NULL DEFAULT '{"email":true,"inApp":true,"roomUpdates":true}'::jsonb;

ALTER TABLE folders
    ADD COLUMN IF NOT EXISTS agent_config_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE ai_gateway_settings
    ADD COLUMN IF NOT EXISTS task_models_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS web_search_json JSONB NOT NULL DEFAULT '{}'::jsonb;
