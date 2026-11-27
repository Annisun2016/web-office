-- 0002_vfs_closure_and_versions.sql
-- 统一目录与六类房间主表、目录闭包树（folder_tree）、系统虚拟根挂载表（bunch_roots）、文件与多版本修订组表

CREATE TABLE IF NOT EXISTS folders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id UUID REFERENCES folders(id) ON DELETE CASCADE,
    folder_type TEXT NOT NULL CHECK (folder_type IN (
        'default', 'user_root', 'trash_root', 'share_root', 'virtual_rooms_root',
        'archive_root', 'room_templates_root', 'default_templates_root', 'forms_root', 'ai_agents_root',
        'editing_room', 'custom_room', 'filling_forms_room', 'public_room', 'virtual_data_room', 'ai_room',
        'ready_form_folder', 'in_process_form_folder', 'form_done_folder', 'form_in_progress_folder',
        'ai_knowledge', 'ai_chat_outputs', 'ai_hidden'
    )),
    root_folder_type TEXT NOT NULL,
    root_room_id UUID REFERENCES folders(id) ON DELETE CASCADE,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    folders_count INT NOT NULL DEFAULT 0 CHECK (folders_count >= 0),
    files_count INT NOT NULL DEFAULT 0 CHECK (files_count >= 0),
    used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    updated_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_folders_parent_title ON folders (parent_id, title);
CREATE INDEX IF NOT EXISTS ix_folders_parent_updated ON folders (parent_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_folders_root_room ON folders (root_room_id) WHERE root_room_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_folders_owner_type ON folders (owner_id, folder_type);

CREATE TABLE IF NOT EXISTS folder_tree (
    parent_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    folder_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    level INT NOT NULL CHECK (level >= 0),
    PRIMARY KEY (parent_id, folder_id)
);

CREATE INDEX IF NOT EXISTS ix_folder_tree_folder_level ON folder_tree (folder_id, level DESC);

CREATE TABLE IF NOT EXISTS bunch_roots (
    right_node TEXT PRIMARY KEY,
    folder_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_bunch_roots_folder ON bunch_roots (folder_id);

CREATE TABLE IF NOT EXISTS files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    folder_id UUID NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    root_folder_type TEXT NOT NULL,
    root_room_id UUID REFERENCES folders(id) ON DELETE CASCADE,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    ext TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    component_kind TEXT NOT NULL CHECK (component_kind IN ('writer', 'et', 'wpp', 'pdf', 'binary')),
    current_version INT NOT NULL DEFAULT 1 CHECK (current_version >= 1),
    version_group INT NOT NULL DEFAULT 1 CHECK (version_group >= 1),
    size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    blob_key TEXT NOT NULL,
    blob_sha256 TEXT NOT NULL,
    file_status INT NOT NULL DEFAULT 0,
    forcesave_type INT NOT NULL DEFAULT 0,
    is_encrypted BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    updated_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_files_folder_title ON files (folder_id, title);
CREATE INDEX IF NOT EXISTS ix_files_folder_updated ON files (folder_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_files_root_room ON files (root_room_id) WHERE root_room_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS file_versions (
    file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    version INT NOT NULL CHECK (version >= 1),
    version_group INT NOT NULL DEFAULT 1 CHECK (version_group >= 1),
    is_current BOOLEAN NOT NULL DEFAULT FALSE,
    blob_key TEXT NOT NULL,
    blob_sha256 TEXT NOT NULL,
    size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
    forcesave_type INT NOT NULL DEFAULT 0,
    comment TEXT NOT NULL DEFAULT '',
    changes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (file_id, version)
);

CREATE INDEX IF NOT EXISTS ix_file_versions_current ON file_versions (file_id) WHERE is_current = TRUE;
