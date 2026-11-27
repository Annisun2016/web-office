-- 0003_rooms_acl_tags_and_order.sql
-- VDR 自定义序号表、房间设置表、房间分组表、五主体统一 ACL 授权表与系统/自定义标签表

CREATE TABLE IF NOT EXISTS files_order (
    entry_type TEXT NOT NULL CHECK (entry_type IN ('folder', 'file')),
    entry_id UUID NOT NULL,
    parent_folder_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    sort_order INT NOT NULL CHECK (sort_order >= 1),
    PRIMARY KEY (entry_type, entry_id)
);

CREATE INDEX IF NOT EXISTS ix_files_order_parent ON files_order (parent_folder_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS room_settings (
    room_id UUID PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
    is_private BOOLEAN NOT NULL DEFAULT FALSE,
    has_logo BOOLEAN NOT NULL DEFAULT FALSE,
    logo_color TEXT NOT NULL DEFAULT '2563eb',
    cover_url TEXT NOT NULL DEFAULT '',
    is_indexing BOOLEAN NOT NULL DEFAULT FALSE,
    quota_bytes BIGINT NOT NULL DEFAULT -2,
    is_deny_download BOOLEAN NOT NULL DEFAULT FALSE,
    watermark_json JSONB,
    lifetime_json JSONB,
    save_form_as_xlsx BOOLEAN NOT NULL DEFAULT TRUE,
    send_form_to_external_db BOOLEAN NOT NULL DEFAULT FALSE,
    chat_settings_json JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS room_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    section_kind TEXT NOT NULL DEFAULT 'rooms' CHECK (section_kind IN ('rooms', 'forms')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_room_groups_user_section ON room_groups (user_id, section_kind);

CREATE TABLE IF NOT EXISTS room_group_items (
    group_id UUID NOT NULL REFERENCES room_groups(id) ON DELETE CASCADE,
    room_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, room_id)
);

CREATE TABLE IF NOT EXISTS access_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('folder', 'file')),
    entry_id UUID NOT NULL,
    subject_type TEXT NOT NULL CHECK (subject_type IN (
        'user', 'group', 'primary_external_link', 'external_link', 'invitation_link'
    )),
    subject_id UUID NOT NULL,
    link_token TEXT UNIQUE,
    share_role TEXT NOT NULL CHECK (share_role IN (
        'none', 'room_owner', 'room_manager', 'content_creator', 'editing',
        'fill_forms', 'review', 'comment', 'read', 'custom_filter', 'restrict'
    )),
    granted_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    options_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (entry_type, entry_id, subject_type, subject_id)
);

CREATE INDEX IF NOT EXISTS ix_access_grants_entry ON access_grants (entry_type, entry_id);
CREATE INDEX IF NOT EXISTS ix_access_grants_subject ON access_grants (subject_type, subject_id);

CREATE TABLE IF NOT EXISTS tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID,
    name TEXT NOT NULL,
    tag_type TEXT NOT NULL CHECK (tag_type IN (
        'new', 'favorite', 'locked', 'recent', 'template', 'custom',
        'pin', 'origin', 'recent_by_link', 'from_room', 'custom_filter', 'primary_link_revoked'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_tags_owner_type_name ON tags (owner_id, tag_type, name);

CREATE TABLE IF NOT EXISTS tag_links (
    tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('folder', 'file')),
    entry_id UUID NOT NULL,
    created_by UUID,
    tag_count INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tag_id, entry_type, entry_id)
);

CREATE INDEX IF NOT EXISTS ix_tag_links_entry ON tag_links (entry_type, entry_id);
CREATE INDEX IF NOT EXISTS ix_tag_links_created_desc ON tag_links (created_at DESC);
