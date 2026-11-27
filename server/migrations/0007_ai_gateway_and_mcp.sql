-- 0007_ai_gateway_and_mcp.sql
-- 协作空间统一 AI 模型网关配置中心与 MCP (Model Context Protocol) 服务器注册表

CREATE TABLE IF NOT EXISTS ai_gateway_settings (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    provider_name TEXT NOT NULL DEFAULT 'OpenAI Compatible',
    base_url TEXT NOT NULL DEFAULT 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api_key TEXT NOT NULL DEFAULT '',
    chat_model TEXT NOT NULL DEFAULT 'qwen-plus',
    vision_model TEXT NOT NULL DEFAULT 'qwen3-vl-plus',
    image_model TEXT NOT NULL DEFAULT 'qwen-image-2.0',
    audio_model TEXT NOT NULL DEFAULT 'qwen3.8-omni-flash',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ai_gateway_settings (singleton_id)
VALUES (1)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS mcp_servers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    transport TEXT NOT NULL DEFAULT 'streamable_http' CHECK (transport IN ('streamable_http', 'sse')),
    server_url TEXT NOT NULL,
    auth_header TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    tools_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_status TEXT NOT NULL DEFAULT 'unknown',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_mcp_servers_enabled ON mcp_servers (is_enabled, created_at DESC);
