-- =============================================================================
-- AIES – Alexa Intelligence & Enhancement System
-- Migration 004: Phase 6 External Tool & Real-Time Intelligence Engine
-- Reuses existing tool_execution_logs & pending_confirmations from 001.
-- Adds:
--   - session_id, tool_id, provider, risk_level, error_category, cache_hit,
--     started_at, completed_at on tool_execution_logs
--   - Expanded status values ('rate_limited') on tool_execution_logs
--   - tool_id & args_hash on pending_confirmations for secure approval matching
-- =============================================================================

ALTER TABLE tool_execution_logs
    ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS tool_id VARCHAR(80),
    ADD COLUMN IF NOT EXISTS provider VARCHAR(64),
    ADD COLUMN IF NOT EXISTS risk_level VARCHAR(24) NOT NULL DEFAULT 'LOW',
    ADD COLUMN IF NOT EXISTS error_category VARCHAR(40),
    ADD COLUMN IF NOT EXISTS cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

ALTER TABLE tool_execution_logs
    DROP CONSTRAINT IF EXISTS tool_execution_logs_status_check;

ALTER TABLE tool_execution_logs
    ADD CONSTRAINT tool_execution_logs_status_check
    CHECK (status IN ('success', 'failed', 'denied', 'awaiting_confirmation', 'timeout', 'rate_limited'));

ALTER TABLE tool_execution_logs
    DROP CONSTRAINT IF EXISTS tool_execution_logs_risk_level_check;

ALTER TABLE tool_execution_logs
    ADD CONSTRAINT tool_execution_logs_risk_level_check
    CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'));

CREATE INDEX IF NOT EXISTS idx_tool_logs_session
    ON tool_execution_logs(session_id, created_at DESC) WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tool_logs_tool_id_time
    ON tool_execution_logs(tool_id, created_at DESC) WHERE tool_id IS NOT NULL;

ALTER TABLE pending_confirmations
    ADD COLUMN IF NOT EXISTS tool_id VARCHAR(80),
    ADD COLUMN IF NOT EXISTS args_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pending_confirm_user_status
    ON pending_confirmations(user_id, status, expires_at DESC);
