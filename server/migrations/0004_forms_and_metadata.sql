-- 0004_forms_and_metadata.sql
-- 表单收集状态（带持久化计算列）、源表单与个人草稿绑定、VDR 顺序角色填表映射、提交记录与自定义级联元数据四表

CREATE TABLE IF NOT EXISTS form_properties (
    file_id UUID PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    data_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    start_filling BOOLEAN GENERATED ALWAYS AS (COALESCE((data_json -> 'formFilling' -> 'startFilling') = 'true'::jsonb, FALSE)) STORED,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_form_properties_start ON form_properties (start_filling, file_id);

CREATE TABLE IF NOT EXISTS file_links (
    source_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    linked_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    linked_for_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source_file_id, linked_file_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_file_links_source_user ON file_links (source_file_id, linked_for_user_id);

CREATE TABLE IF NOT EXISTS form_role_mappings (
    form_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    room_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    role_name TEXT NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    role_color TEXT NOT NULL DEFAULT '2563eb',
    sequence_num INT NOT NULL CHECK (sequence_num >= 1),
    opened_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ,
    is_submitted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (form_file_id, role_name, user_id)
);

CREATE INDEX IF NOT EXISTS ix_form_role_mappings_room_user ON form_role_mappings (room_id, user_id);

CREATE TABLE IF NOT EXISTS form_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    template_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    result_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    result_number INT NOT NULL CHECK (result_number >= 1),
    submitted_by UUID REFERENCES users(id) ON DELETE SET NULL,
    submitter_label TEXT NOT NULL DEFAULT '',
    filling_session_id TEXT NOT NULL DEFAULT '',
    fields_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_form_submissions_template ON form_submissions (template_file_id, result_number ASC);
CREATE INDEX IF NOT EXISTS ix_form_submissions_session ON form_submissions (filling_session_id) WHERE filling_session_id <> '';

CREATE TABLE IF NOT EXISTS metadata_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    is_visible BOOLEAN NOT NULL DEFAULT TRUE,
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS metadata_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES metadata_templates(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    field_type TEXT NOT NULL CHECK (field_type IN ('string', 'date', 'number', 'single_choice', 'multi_choice')),
    options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    sort_order INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_metadata_fields_template ON metadata_fields (template_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS metadata_links (
    template_id UUID NOT NULL REFERENCES metadata_templates(id) ON DELETE CASCADE,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('folder', 'file')),
    entry_id UUID NOT NULL,
    is_cascade BOOLEAN NOT NULL DEFAULT FALSE,
    source_folder_id UUID REFERENCES folders(id) ON DELETE SET NULL,
    cascade_conflict TEXT NOT NULL DEFAULT 'skip' CHECK (cascade_conflict IN ('skip', 'overwrite')),
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (template_id, entry_type, entry_id)
);

CREATE INDEX IF NOT EXISTS ix_metadata_links_entry ON metadata_links (entry_type, entry_id);
CREATE INDEX IF NOT EXISTS ix_metadata_links_source_folder ON metadata_links (source_folder_id) WHERE source_folder_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS metadata_values (
    entry_type TEXT NOT NULL CHECK (entry_type IN ('folder', 'file')),
    entry_id UUID NOT NULL,
    field_id UUID NOT NULL REFERENCES metadata_fields(id) ON DELETE CASCADE,
    option_id TEXT NOT NULL DEFAULT '',
    value_string TEXT,
    value_number NUMERIC(28, 8),
    value_date TIMESTAMPTZ,
    updated_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (entry_type, entry_id, field_id, option_id)
);

CREATE INDEX IF NOT EXISTS ix_metadata_values_field_num ON metadata_values (field_id, value_number);
CREATE INDEX IF NOT EXISTS ix_metadata_values_field_date ON metadata_values (field_id, value_date);
