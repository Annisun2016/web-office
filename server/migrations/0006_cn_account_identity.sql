-- 0006_cn_account_identity.sql
-- 支持管理员账号（如 admin）/ 用户名 / 手机号 / 邮箱多凭证统一建号与登录，默认中文空间名称

UPDATE portal_settings
SET portal_title = '企业协作空间',
    brand_name = 'WebOffice 协作空间'
WHERE singleton_id = 1
  AND portal_title = 'WebOffice DocSpace';

ALTER TABLE portal_settings
    ALTER COLUMN portal_title SET DEFAULT '企业协作空间',
    ALTER COLUMN brand_name SET DEFAULT 'WebOffice 协作空间';

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';

UPDATE users
SET username = LOWER(email)
WHERE username = '' AND email <> '';

DROP INDEX IF EXISTS ux_users_email_lower;

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username_lower
    ON users (LOWER(username))
    WHERE status <> 'deleted' AND username <> '';

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower
    ON users (LOWER(email))
    WHERE status <> 'deleted' AND email <> '';

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_phone
    ON users (phone)
    WHERE status <> 'deleted' AND phone <> '';
