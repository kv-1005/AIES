-- =============================================================================
-- AIES – Alexa Intelligence & Enhancement System
-- Migration 001: Initial Normalized PostgreSQL + pgvector Schema
-- Includes:
--   1. Core users, preferences (with Gemini fallback behavior), conversations, messages
--   2. Hybrid semantic memory (pgvector HNSW)
--   3. Personal assistant (reminders, tasks, notes, notification_preferences)
--   4. Integrations, smart_devices, pending_confirmations
--   5. Observability & cost control (tool_execution_logs, api_usage, usage_limits, system_events)
--   6. OAuth 2.0 Account Linking (oauth_clients, oauth_authorization_codes, oauth_tokens)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- Reusable updated_at trigger function
CREATE OR REPLACE FUNCTION set_updated_at_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. users
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           VARCHAR(255) NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    display_name    VARCHAR(120) NOT NULL,
    role            VARCHAR(20) NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    alexa_user_id   VARCHAR(255) UNIQUE,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 2. user_preferences
CREATE TABLE IF NOT EXISTS user_preferences (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                   UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    assistant_name            VARCHAR(60) NOT NULL DEFAULT 'AIES',
    preferred_language        VARCHAR(16) NOT NULL DEFAULT 'en-IN',
    default_response_mode     VARCHAR(24) NOT NULL DEFAULT 'normal'
                              CHECK (default_response_mode IN ('normal','detailed','learning','professional','quick','conversational')),
    response_length           VARCHAR(16) NOT NULL DEFAULT 'medium'
                              CHECK (response_length IN ('short','medium','detailed')),
    personality_preset        VARCHAR(32) NOT NULL DEFAULT 'friendly_companion'
                              CHECK (personality_preset IN ('professional_assistant','friendly_companion','technical_expert','learning_assistant','concise_assistant')),
    custom_system_instruction TEXT,
    gemini_model              VARCHAR(64) NOT NULL DEFAULT 'gemini-3.8-flash',
    gemini_fallback_model     VARCHAR(64) NOT NULL DEFAULT 'gemini-3.5-flash-lite',
    fallback_behavior         VARCHAR(24) NOT NULL DEFAULT 'fallback_model'
                              CHECK (fallback_behavior IN ('fallback_model','cached_response','graceful_message')),
    gemini_temperature        NUMERIC(3,2) NOT NULL DEFAULT 0.70 CHECK (gemini_temperature >= 0 AND gemini_temperature <= 2),
    memory_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
    auto_memory_consent       BOOLEAN NOT NULL DEFAULT FALSE,
    preferred_news_sources    JSONB NOT NULL DEFAULT '[]'::jsonb,
    daily_briefing_sections   JSONB NOT NULL DEFAULT '["weather","calendar","reminders","tasks","news"]'::jsonb,
    timezone                  VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_user_preferences_updated_at
    BEFORE UPDATE ON user_preferences
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 3. conversations
CREATE TABLE IF NOT EXISTS conversations (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel                  VARCHAR(16) NOT NULL CHECK (channel IN ('alexa','web','api','voice_lab')),
    alexa_session_id         VARCHAR(255),
    title                    VARCHAR(200),
    primary_category         VARCHAR(40) NOT NULL DEFAULT 'general_question',
    running_summary          TEXT,
    summary_up_to_message_id UUID,
    turn_count               INTEGER NOT NULL DEFAULT 0,
    status                   VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
    started_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_activity_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_conversations_user_activity
    ON conversations(user_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_alexa_session
    ON conversations(alexa_session_id) WHERE alexa_session_id IS NOT NULL;

-- 4. messages
CREATE TABLE IF NOT EXISTS messages (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id   UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role              VARCHAR(16) NOT NULL CHECK (role IN ('user','assistant','system','tool')),
    content_text      TEXT NOT NULL,
    spoken_ssml       TEXT,
    intent_category   VARCHAR(40),
    language_detected VARCHAR(16),
    response_mode     VARCHAR(24),
    token_input       INTEGER,
    token_output      INTEGER,
    latency_ms        INTEGER,
    metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_time
    ON messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_user_category
    ON messages(user_id, intent_category, created_at DESC);

-- 5. memory_records (pgvector 768-dim semantic embeddings)
CREATE TABLE IF NOT EXISTS memory_records (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    memory_type            VARCHAR(24) NOT NULL CHECK (memory_type IN ('preference','fact','summary','episode')),
    content                TEXT NOT NULL,
    embedding              VECTOR(768),
    importance_score       NUMERIC(3,2) NOT NULL DEFAULT 0.50 CHECK (importance_score >= 0 AND importance_score <= 1),
    consent_granted        BOOLEAN NOT NULL DEFAULT TRUE,
    is_sensitive           BOOLEAN NOT NULL DEFAULT FALSE,
    is_active              BOOLEAN NOT NULL DEFAULT TRUE,
    last_accessed_at       TIMESTAMPTZ,
    expires_at             TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_memory_user_active
    ON memory_records(user_id, is_active, memory_type);
CREATE INDEX IF NOT EXISTS idx_memory_embedding_hnsw
    ON memory_records USING hnsw (embedding vector_cosine_ops);

CREATE TRIGGER trg_memory_records_updated_at
    BEFORE UPDATE ON memory_records
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 6. reminders
CREATE TABLE IF NOT EXISTS reminders (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title                 VARCHAR(255) NOT NULL,
    description           TEXT,
    remind_at             TIMESTAMPTZ NOT NULL,
    timezone              VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    recurrence_rule       VARCHAR(120),
    status                VARCHAR(20) NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','triggered','completed','cancelled')),
    alexa_alert_token     VARCHAR(255),
    notification_channels JSONB NOT NULL DEFAULT '["dashboard","alexa_reminder"]'::jsonb,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reminders_due
    ON reminders(status, remind_at ASC) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_reminders_user
    ON reminders(user_id, remind_at DESC);

CREATE TRIGGER trg_reminders_updated_at
    BEFORE UPDATE ON reminders
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 7. tasks
CREATE TABLE IF NOT EXISTS tasks (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        VARCHAR(255) NOT NULL,
    description  TEXT,
    priority     VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
    status       VARCHAR(20) NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','completed','cancelled')),
    due_at       TIMESTAMPTZ,
    tags         TEXT[] NOT NULL DEFAULT '{}',
    completed_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_user_status
    ON tasks(user_id, status, priority);

CREATE TRIGGER trg_tasks_updated_at
    BEFORE UPDATE ON tasks
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 8. notes
CREATE TABLE IF NOT EXISTS notes (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      VARCHAR(200),
    content    TEXT NOT NULL,
    tags       TEXT[] NOT NULL DEFAULT '{}',
    embedding  VECTOR(768),
    is_pinned  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notes_user_updated
    ON notes(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_embedding_hnsw
    ON notes USING hnsw (embedding vector_cosine_ops);

CREATE TRIGGER trg_notes_updated_at
    BEFORE UPDATE ON notes
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 9. integrations (credentials encrypted via AES-256-GCM; never exposed raw)
CREATE TABLE IF NOT EXISTS integrations (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID REFERENCES users(id) ON DELETE CASCADE,
    provider_type         VARCHAR(40) NOT NULL
                          CHECK (provider_type IN ('gemini','alexa','web_search','news','weather','sports','finance','google_calendar','home_assistant','mqtt')),
    display_name          VARCHAR(100) NOT NULL,
    status                VARCHAR(20) NOT NULL DEFAULT 'disconnected'
                          CHECK (status IN ('connected','disconnected','degraded','error')),
    config_json           JSONB NOT NULL DEFAULT '{}'::jsonb,
    encrypted_credentials TEXT,
    last_health_check_at  TIMESTAMPTZ,
    last_error            TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_integrations_user_provider
    ON integrations(user_id, provider_type);

CREATE TRIGGER trg_integrations_updated_at
    BEFORE UPDATE ON integrations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 10. tool_execution_logs
CREATE TABLE IF NOT EXISTS tool_execution_logs (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id       UUID REFERENCES conversations(id) ON DELETE SET NULL,
    message_id            UUID REFERENCES messages(id) ON DELETE SET NULL,
    tool_name             VARCHAR(64) NOT NULL,
    arguments_sanitized   JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_summary        JSONB,
    status                VARCHAR(24) NOT NULL
                          CHECK (status IN ('success','failed','denied','awaiting_confirmation','timeout')),
    requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
    confirmed_by_user     BOOLEAN,
    duration_ms           INTEGER,
    error_message         TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tool_logs_created
    ON tool_execution_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_logs_user_tool
    ON tool_execution_logs(user_id, tool_name, created_at DESC);

-- 11. api_usage
CREATE TABLE IF NOT EXISTS api_usage (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID REFERENCES users(id) ON DELETE SET NULL,
    conversation_id    UUID REFERENCES conversations(id) ON DELETE SET NULL,
    provider           VARCHAR(32) NOT NULL,
    model_or_endpoint  VARCHAR(120) NOT NULL,
    prompt_tokens      INTEGER NOT NULL DEFAULT 0,
    completion_tokens  INTEGER NOT NULL DEFAULT 0,
    total_tokens       INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
    latency_ms         INTEGER NOT NULL,
    fallback_used      BOOLEAN NOT NULL DEFAULT FALSE,
    success            BOOLEAN NOT NULL DEFAULT TRUE,
    status_code        INTEGER,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_usage_time_provider
    ON api_usage(created_at DESC, provider);
CREATE INDEX IF NOT EXISTS idx_api_usage_user_time
    ON api_usage(user_id, created_at DESC);

-- 12. usage_limits (configurable daily token & monthly cost ceilings)
CREATE TABLE IF NOT EXISTS usage_limits (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE, -- NULL = global default
    daily_token_limit      INTEGER NOT NULL DEFAULT 500000 CHECK (daily_token_limit > 0),
    monthly_cost_limit_usd NUMERIC(10,2) NOT NULL DEFAULT 25.00 CHECK (monthly_cost_limit_usd > 0),
    soft_warning_percent   INTEGER NOT NULL DEFAULT 80 CHECK (soft_warning_percent BETWEEN 10 AND 100),
    enforcement_action     VARCHAR(24) NOT NULL DEFAULT 'warn'
                           CHECK (enforcement_action IN ('warn','downgrade_model','block')),
    is_active              BOOLEAN NOT NULL DEFAULT TRUE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_usage_limits_updated_at
    BEFORE UPDATE ON usage_limits
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 13. system_events
CREATE TABLE IF NOT EXISTS system_events (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    severity          VARCHAR(16) NOT NULL CHECK (severity IN ('debug','info','warn','error','critical')),
    component         VARCHAR(64) NOT NULL,
    event_type        VARCHAR(80) NOT NULL,
    message           TEXT NOT NULL,
    correlation_id    VARCHAR(64),
    details_sanitized JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_system_events_severity_time
    ON system_events(severity, created_at DESC);

-- 14. notification_preferences
CREATE TABLE IF NOT EXISTS notification_preferences (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                   UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    daily_briefing_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
    daily_briefing_time       TIME NOT NULL DEFAULT '08:00:00',
    timezone                  VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    channels                  JSONB NOT NULL DEFAULT '["dashboard"]'::jsonb,
    weather_alerts_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
    calendar_reminder_minutes INTEGER NOT NULL DEFAULT 15,
    news_digest_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
    news_categories           TEXT[] NOT NULL DEFAULT ARRAY['technology','world'],
    quiet_hours_start         TIME,
    quiet_hours_end           TIME,
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_notification_preferences_updated_at
    BEFORE UPDATE ON notification_preferences
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 15. smart_devices
CREATE TABLE IF NOT EXISTS smart_devices (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    integration_id        UUID NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
    external_device_id    VARCHAR(160) NOT NULL,
    name                  VARCHAR(100) NOT NULL,
    room                  VARCHAR(80),
    device_type           VARCHAR(40) NOT NULL
                          CHECK (device_type IN ('light','fan','switch','thermostat','lock','appliance','sensor','scene')),
    capabilities          JSONB NOT NULL DEFAULT '[]'::jsonb,
    requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
    is_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
    last_known_state      JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (integration_id, external_device_id)
);

CREATE TRIGGER trg_smart_devices_updated_at
    BEFORE UPDATE ON smart_devices
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- 16. pending_confirmations
CREATE TABLE IF NOT EXISTS pending_confirmations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    tool_name       VARCHAR(64) NOT NULL,
    sanitized_args  JSONB NOT NULL,
    prompt_text     TEXT NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','confirmed','rejected','expired')),
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pending_confirm_active
    ON pending_confirmations(conversation_id, status) WHERE status = 'pending';

-- 17. OAuth 2.0 Account Linking (Alexa <-> AIES)
CREATE TABLE IF NOT EXISTS oauth_clients (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id           VARCHAR(120) NOT NULL UNIQUE,
    client_secret_hash  TEXT NOT NULL,
    name                VARCHAR(120) NOT NULL,
    redirect_uris       TEXT[] NOT NULL,
    allowed_scopes      TEXT[] NOT NULL DEFAULT ARRAY['alexa:voice','assistant:read','assistant:write'],
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash      VARCHAR(128) NOT NULL UNIQUE,
    client_id      VARCHAR(120) NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    scopes         TEXT[] NOT NULL,
    expires_at     TIMESTAMPTZ NOT NULL,
    used_at        TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expiry
    ON oauth_authorization_codes(expires_at);

CREATE TABLE IF NOT EXISTS oauth_tokens (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id           VARCHAR(120) NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    access_token_hash   VARCHAR(128) NOT NULL UNIQUE,
    refresh_token_hash  VARCHAR(128) UNIQUE,
    scopes              TEXT[] NOT NULL,
    access_expires_at   TIMESTAMPTZ NOT NULL,
    refresh_expires_at  TIMESTAMPTZ,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user
    ON oauth_tokens(user_id, revoked_at);
