# Deploying AIES on Railway (Phase 8 Production Guide)

## 1. Provision Railway Project & Managed Services
1. Push the `aies/` monorepo to a private GitHub repository (verify `.env` is NOT committed via `git status`).
2. Create a new **Railway Project**.
3. Add **PostgreSQL (`pgvector` template)** (`pgvector/pgvector:pg16`) with persistent volume enabled.
4. Add **Redis 7** (Railway managed Redis service).
5. Add **`aies-backend`** from your GitHub repo:
   - Set **Root Directory** to `aies` (if repo root is parent) or `/` (if repo root is `aies/`).
   - Set **Config-as-Code path** to `infrastructure/railway/railway.backend.toml`.
   - Note: `aies-frontend` is **not required** for Alexa Account Linking because `aies-backend` directly serves the mobile-friendly `/oauth/authorize` sign-in/consent UI and `/legal/{privacy,terms}` pages.
6. Configure all required Service Variables from [PRODUCTION_ENV_CHECKLIST.md](PRODUCTION_ENV_CHECKLIST.md) using Railway private networking references (`${{Postgres.DATABASE_URL}}` and `${{Redis.REDIS_URL}}`).
7. On deploy, `railway.backend.toml` runs `node apps/backend/dist/database/migrate.js` (applying idempotent migrations `001`–`005`) before starting `node apps/backend/dist/index.js` on `0.0.0.0:$PORT`, verified by `/api/v1/system/health`.

---

## 2. Critical Gate: TLS Certificate Authority Validation (Alexa Account Linking)

> [!CAUTION]
> **Amazon Alexa Account Linking CA Requirement:** Amazon's official Alexa Account Linking documentation explicitly notes that **Let's Encrypt** certificates are excluded/unsupported for Alexa OAuth Account Linking endpoints in Amazon's truststore. Railway's default `*.up.railway.app` and Railway-provisioned custom domain certificates commonly use **Let's Encrypt**!

### Step A: Inspect the Live Certificate Chain
Run the included TLS inspector against your deployed backend URL:
```bash
npm run verify:tls -- https://<your-backend-domain>
```
Check `letsEncryptDetected` in the JSON output:
- If `letsEncryptDetected: false` and the root CA is on Amazon's approved CA list (e.g., **DigiCert**, **Sectigo**, **GlobalSign**, **Google Trust Services**, **Amazon Trust Services / ACM**, **Entrust**), you may proceed directly.
- If `letsEncryptDetected: true` (expected on default `*.up.railway.app`):

### Step B: Supported Custom-Domain Certificate Solution (Cloudflare / Amazon-Approved CA)
1. Attach a custom domain (e.g., `api.yourdomain.com`) to `aies-backend` in Railway.
2. Proxy `api.yourdomain.com` through **Cloudflare** (Orange Cloud enabled, SSL/TLS mode = **Full (Strict)**) and configure Cloudflare Edge Certificates to use **Google Trust Services** (Cloudflare default) or **DigiCert** (Cloudflare Advanced Certificate Manager) — NOT Let's Encrypt.
3. Re-run `npm run verify:tls -- https://api.yourdomain.com` to confirm `letsEncryptDetected: false`, full valid chain, HTTPS port 443, and exact SAN domain match.
4. Set `PUBLIC_BASE_URL=https://api.yourdomain.com` and `OAUTH_ISSUER=https://api.yourdomain.com` in Railway.

---

## 3. Live Infrastructure & Endpoint Verification
Once deployed on Railway, run:
```bash
# 1. Verify live PostgreSQL (+pgvector, HNSW, migrations 001-005) & Redis 7
DATABASE_URL="<railway-public-or-tunneled-pg-url>" REDIS_URL="<railway-redis-url>" npm run verify:db-redis

# 2. Verify live HTTPS health, 401 auth guards, unsigned Alexa rejection, legal pages & OAuth <4.5s SLA
npm run verify:deployment -- https://<your-backend-domain>

# 3. Verify live external providers & Gemini Developer API
RUN_LIVE_PROVIDER_TESTS=true RUN_LIVE_GEMINI_TESTS=true GEMINI_API_KEY="<key>" npm run test:backend
```
