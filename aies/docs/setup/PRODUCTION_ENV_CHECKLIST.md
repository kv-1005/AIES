# AIES Production Environment Variable Checklist (Railway)

Generate fresh cryptographic secrets locally (never commit them to Git):
```bash
npm run secrets:generate
```

## Required Railway Service Variables (`aies-backend`)

| Variable | Required Value / Source | Validation Enforced by `env.ts` |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Enables strict production security invariants |
| `PORT` | *(Injected automatically by Railway)* | Binds `0.0.0.0:$PORT` |
| `TRUST_PROXY` | `true` | Required behind Railway's reverse proxy |
| `LOG_LEVEL` | `info` | Structured JSON logs with PII/secret redaction |
| `PUBLIC_BASE_URL` | `https://<your-custom-or-railway-domain>` | Valid HTTPS URL |
| `CORS_ALLOWED_ORIGINS` | `https://<your-frontend-domain>` | **Production blocks `http://localhost`** |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` *(private network)* | Valid PostgreSQL URL (`pgvector/pgvector:pg16`) |
| `DATABASE_SSL` | `false` *(for `*.railway.internal`)* or `true` *(public proxy)* | Boolean |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` *(private network)* | Valid Redis URL |
| `JWT_ACCESS_SECRET` | 48+ random bytes from `secrets:generate` | ≥ 32 chars; **placeholders rejected in prod** |
| `JWT_REFRESH_SECRET` | 48+ random bytes from `secrets:generate` | ≥ 32 chars; **placeholders rejected in prod** |
| `APP_ENCRYPTION_KEY` | 64-char hex (32 bytes) from `secrets:generate` | Exact 64 hex; **example key rejected in prod** |
| `GEMINI_API_KEY` | Your Google AI Studio Developer API key | Required for live Gemini + `gemini-embedding-001` |
| `GEMINI_DEFAULT_MODEL` | `gemini-3.8-flash` | Configurable |
| `GEMINI_REASONING_MODEL` | `gemini-4-neon` | Configurable |
| `GEMINI_FAST_MODEL` | `gemini-3.5-flash-lite` | Configurable |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.5-flash-lite` | Configurable |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | 768-dim `pgvector` |
| `ALEXA_SKILL_ID` | `amzn1.ask.skill.<your-skill-uuid>` | Enforced on `POST /api/v1/alexa/request` |
| `ALEXA_VERIFY_SIGNATURE` | `true` | **Mandatory `true` in production** |
| `ALEXA_MAX_LATENCY_MS` | `6000` | Conservative ceiling (`<= 6500ms` vs 8s Alexa limit) |
| `GEMINI_TIMEOUT_MS` | `3800` | Must satisfy `primary + fallback <= ALEXA_MAX_LATENCY_MS` |
| `GEMINI_FALLBACK_TIMEOUT_MS` | `1800` | Must satisfy `primary + fallback <= ALEXA_MAX_LATENCY_MS` |
| `OAUTH_ISSUER` | `https://<your-oauth-domain>` | Matches Alexa Account Linking domain |
| `OAUTH_ALEXA_CLIENT_ID` | `aies-alexa-skill` | Matches Alexa Console Client ID |
| `OAUTH_ALEXA_CLIENT_SECRET` | 36+ random bytes from `secrets:generate` | ≥ 24 chars; **placeholders rejected in prod** |
| `OAUTH_REQUIRE_PKCE` | `true` | **Mandatory `true` in production (PKCE S256)** |
| `OAUTH_ALLOWED_REDIRECT_URIS` | Exact comma-separated Amazon Redirect URLs copied from Alexa Developer Console (`pitangui`, `layla`, `alexa.amazon.co.jp` **with your exact vendor ID suffix**) | Exact allowlist match |
| `OAUTH_ALLOWED_SCOPES` | `alexa:voice,assistant:read,assistant:write` | Matches Alexa Console scopes |
