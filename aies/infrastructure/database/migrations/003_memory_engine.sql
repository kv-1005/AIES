-- =============================================================================
-- AIES – Alexa Intelligence & Enhancement System
-- Migration 003: Phase 5 Short-Term, Long-Term & Semantic Memory Engine
-- Reuses existing pgvector extension and memory_records HNSW index from 001.
-- Adds:
--   - Memory categories, confidence scores, deduplication hash, conflict tracking,
--     access counts, and episodic flags on memory_records
--   - Explicit user memory consent & retention table (memory_consent_preferences)
--   - Durable background job status table (memory_background_jobs)
-- =============================================================================

ALTER TABLE memory_records
    ADD COLUMN IF NOT EXISTS category VARCHAR(40) NOT NULL DEFAULT 'PERSONAL_PREFERENCE',
    ADD COLUMN IF NOT EXISTS confidence_score NUMERIC(3,2) NOT NULL DEFAULT 0.80,
    ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS fact_key VARCHAR(120),
    ADD COLUMN IF NOT EXISTS conflict_status VARCHAR(24) NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS conflicts_with_id UUID REFERENCES memory_records(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS access_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_episodic BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE memory_records
    DROP CONSTRAINT IF EXISTS memory_records_category_check;

ALTER TABLE memory_records
    ADD CONSTRAINT memory_records_category_check
    CHECK (category IN (
        'PERSONAL_PREFERENCE',
        'USER_PROFILE',
        'EDUCATION',
        'PROFESSIONAL_INTEREST',
        'PROJECT',
        'COMMUNICATION_PREFERENCE',
        'RECURRING_ACTIVITY',
        'IMPORTANT_EVENT'
    ));

ALTER TABLE memory_records
    DROP CONSTRAINT IF EXISTS memory_records_confidence_check;

ALTER TABLE memory_records
    ADD CONSTRAINT memory_records_confidence_check
    CHECK (confidence_score >= 0 AND confidence_score <= 1);

ALTER TABLE memory_records
    DROP CONSTRAINT IF EXISTS memory_records_conflict_status_check;

ALTER TABLE memory_records
    ADD CONSTRAINT memory_records_conflict_status_check
    CHECK (conflict_status IN ('none', 'conflicting', 'superseded', 'confirmed'));

CREATE INDEX IF NOT EXISTS idx_memory_user_category_active
    ON memory_records(user_id, category, is_active) WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_memory_user_hash
    ON memory_records(user_id, content_hash) WHERE content_hash IS NOT NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_memory_user_fact_key
    ON memory_records(user_id, fact_key) WHERE fact_key IS NOT NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_memory_expires_at
    ON memory_records(expires_at) WHERE expires_at IS NOT NULL AND is_active = TRUE;

-- Dedicated user memory consent & retention settings (opt-in by default)
CREATE TABLE IF NOT EXISTS memory_consent_preferences (
    user_id                  UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    memory_enabled           BOOLEAN NOT NULL DEFAULT FALSE,
    explicit_consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
    consent_granted_at       TIMESTAMPTZ,
    consent_withdrawn_at     TIMESTAMPTZ,
    retention_days           INTEGER NOT NULL DEFAULT 365 CHECK (retention_days BETWEEN 1 AND 3650),
    allow_episodic_summaries BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_memory_consent_preferences_updated_at
    BEFORE UPDATE ON memory_consent_preferences
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();

-- Background summarization & memory extraction job tracking
CREATE TABLE IF NOT EXISTS memory_background_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dedupe_key      VARCHAR(160) NOT NULL UNIQUE,
    job_type        VARCHAR(32) NOT NULL
                    CHECK (job_type IN ('summarize_conversation', 'extract_memories', 'cleanup_expired')),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    status          VARCHAR(24) NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL DEFAULT 3,
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_memory_jobs_status
    ON memory_background_jobs(status, created_at ASC);

CREATE TRIGGER trg_memory_background_jobs_updated_at
    BEFORE UPDATE ON memory_background_jobs
    FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();
