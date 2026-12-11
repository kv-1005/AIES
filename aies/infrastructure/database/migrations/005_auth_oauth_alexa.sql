-- =============================================================================
-- AIES – Alexa Intelligence & Enhancement System
-- Migration 005: Phase 7 User Authentication, OAuth 2.0 (PKCE S256) & Alexa Linking
-- Reuses existing users, oauth_clients, oauth_authorization_codes, oauth_tokens
-- from 001_initial_schema.sql without duplicating tables.
-- =============================================================================

-- 1. Enhance users with login auditing and account-linking timestamps
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS alexa_linked_at TIMESTAMPTZ;

-- 2. Enhance oauth_clients for mandatory PKCE enforcement
ALTER TABLE oauth_clients
    ADD COLUMN IF NOT EXISTS require_pkce BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Enhance oauth_authorization_codes for PKCE S256 and state tracking
ALTER TABLE oauth_authorization_codes
    ADD COLUMN IF NOT EXISTS code_challenge VARCHAR(128),
    ADD COLUMN IF NOT EXISTS code_challenge_method VARCHAR(10) DEFAULT 'S256',
    ADD COLUMN IF NOT EXISTS state TEXT;

ALTER TABLE oauth_authorization_codes
    DROP CONSTRAINT IF EXISTS oauth_codes_pkce_method_check;

ALTER TABLE oauth_authorization_codes
    ADD CONSTRAINT oauth_codes_pkce_method_check
    CHECK (code_challenge_method IS NULL OR code_challenge_method = 'S256');

-- 4. Enhance oauth_tokens for refresh-token rotation and reuse detection
ALTER TABLE oauth_tokens
    ADD COLUMN IF NOT EXISTS token_family_id UUID NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS parent_token_id UUID REFERENCES oauth_tokens(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS revocation_reason VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family
    ON oauth_tokens(token_family_id);

-- 5. User API / Dashboard refresh tokens with rotation & reuse detection
CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash        VARCHAR(128) NOT NULL UNIQUE,
    token_family_id   UUID NOT NULL DEFAULT gen_random_uuid(),
    expires_at        TIMESTAMPTZ NOT NULL,
    rotated_at        TIMESTAMPTZ,
    revoked_at        TIMESTAMPTZ,
    revocation_reason VARCHAR(64),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_refresh_user
    ON auth_refresh_tokens(user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_family
    ON auth_refresh_tokens(token_family_id);

-- 6. Explicit Alexa <-> AIES account link mapping
CREATE TABLE IF NOT EXISTS alexa_account_links (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    alexa_user_id         VARCHAR(255) NOT NULL UNIQUE,
    oauth_token_family_id UUID,
    status                VARCHAR(20) NOT NULL DEFAULT 'linked'
                          CHECK (status IN ('linked', 'revoked')),
    locale                VARCHAR(16),
    linked_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    unlinked_at           TIMESTAMPTZ,
    last_seen_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alexa_links_user
    ON alexa_account_links(user_id, status);
