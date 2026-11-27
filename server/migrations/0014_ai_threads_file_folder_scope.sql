-- 为 AI 历史对话线程补充单文档与目录作用域隔离列，防止不同文档的对话互相串扰
ALTER TABLE ai_chat_threads
  ADD COLUMN IF NOT EXISTS file_id UUID REFERENCES files(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS folder_id UUID REFERENCES folders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ai_chat_threads_owner_scope
  ON ai_chat_threads (owner_id, file_id, room_id, folder_id, updated_at DESC);
