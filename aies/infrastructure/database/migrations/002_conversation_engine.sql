-- =============================================================================
-- AIES – Alexa Intelligence & Enhancement System
-- Migration 002: Phase 4 Conversation Engine Schema Enhancements
-- Adds:
--   - Session-level response_mode, language, expires_at, ended_at on conversations
--   - Expanded conversation status ('active','archived','ended','expired')
--   - Idempotency key (client_request_id), estimated_tokens, resolved_reference on messages
--   - Optimized indexes for recent-message retrieval and idempotent lookups
-- =============================================================================

ALTER TABLE conversations
    ADD COLUMN IF NOT EXISTS response_mode VARCHAR(24) NOT NULL DEFAULT 'NORMAL',
    ADD COLUMN IF NOT EXISTS language VARCHAR(16) NOT NULL DEFAULT 'en',
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;

ALTER TABLE conversations
    DROP CONSTRAINT IF EXISTS conversations_status_check;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_status_check
    CHECK (status IN ('active', 'archived', 'ended', 'expired'));

ALTER TABLE conversations
    DROP CONSTRAINT IF EXISTS conversations_response_mode_check;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_response_mode_check
    CHECK (response_mode IN ('NORMAL', 'CONCISE', 'DETAILED', 'TECHNICAL', 'VOICE_FRIENDLY'));

ALTER TABLE conversations
    DROP CONSTRAINT IF EXISTS conversations_language_check;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_language_check
    CHECK (language IN ('en', 'hi', 'ta', 'tanglish'));

CREATE INDEX IF NOT EXISTS idx_conversations_user_status_expiry
    ON conversations(user_id, status, expires_at DESC);

ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS estimated_tokens INTEGER,
    ADD COLUMN IF NOT EXISTS resolved_reference TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_conversation_recent
    ON messages(conversation_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_session_client_request
    ON messages(conversation_id, client_request_id)
    WHERE client_request_id IS NOT NULL AND role = 'user';
