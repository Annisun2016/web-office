-- 0012_user_read_markers.sql
-- 记录每个用户的「全部已读」时间戳，驱动房间/文件未读更新角标

CREATE TABLE IF NOT EXISTS user_read_markers (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
