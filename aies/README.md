# AIES – Alexa Intelligence & Enhancement System

AIES is a production-oriented, modular voice-assistant enhancement platform that connects Amazon Alexa Echo devices to Google's Gemini API (`@google/genai`) through a custom Alexa Skill, hybrid memory (Redis + PostgreSQL/`pgvector`), modular real-time tools, personal assistant workflows, smart-home adapters, OAuth 2.0 account linking, and a React dashboard with a built-in Voice Testing Lab.

---

## Architecture Highlights

- **Direct Railway HTTPS Alexa Skill**: Hosted directly on `aies-backend` (`POST /api/v1/alexa/request`) with raw-body Alexa signature/timestamp verification, avoiding AWS Lambda cold starts while strictly preserving Alexa's **8-second response deadline** (`ALEXA_MAX_LATENCY_MS=6500`).
- **Configurable Gemini Intelligence**: All model IDs (`GEMINI_DEFAULT_MODEL`, `GEMINI_REASONING_MODEL`, `GEMINI_FAST_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_EMBEDDING_MODEL`) are environment-driven, backed by intelligent failure handling, configurable fallbacks, and token/cost usage limits.
- **Hybrid Memory**: Redis (short-term context & continuation chunks) + PostgreSQL (structured preferences/facts) + `pgvector` (768-dim HNSW semantic retrieval).
- **Modular Real-Time Integrations**: Initial zero-key/native providers for **Open-Meteo** (weather), **Frankfurter** (currency), **CoinGecko** (cryptocurrency), and **Gemini Search Grounding** (web search).
- **OAuth 2.0 Account Linking**: Standards-based Authorization Code flow linking Alexa accounts to AIES user profiles.

See [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md), [docs/api/API_CONTRACTS.md](docs/api/API_CONTRACTS.md), [docs/setup/RAILWAY_DEPLOYMENT.md](docs/setup/RAILWAY_DEPLOYMENT.md), [docs/setup/PRODUCTION_ENV_CHECKLIST.md](docs/setup/PRODUCTION_ENV_CHECKLIST.md), and [docs/setup/ALEXA_ECHO_VALIDATION_GUIDE.md](docs/setup/ALEXA_ECHO_VALIDATION_GUIDE.md) for full details.

---

## Monorepo Structure

```text
aies/
├── apps/
│   ├── backend/              # Node.js + Express + TypeScript + WebSocket + SQL migration runner
│   └── frontend/             # React + TypeScript + Vite + Tailwind CSS Dashboard & Voice Testing Lab
├── alexa-skill/              # Alexa Custom Skill interaction models (en-IN, en-US, hi-IN) & handlers
├── packages/
│   ├── shared-types/         # Shared strict TypeScript contracts (API, AI, VoiceTestTrace, Domain)
│   └── shared-utils/         # Alexa SSML sanitizer/validator, Gemini cost estimator, secret redaction
├── infrastructure/
│   ├── database/migrations/  # Versioned PostgreSQL + pgvector SQL migrations
│   ├── docker/               # Multi-stage Dockerfiles & Nginx SPA config
│   ├── railway/              # Railway Config-as-Code (railway.backend.toml, railway.frontend.toml)
│   └── aws/                  # Optional AWS Lambda portability notes
├── docs/                     # Architecture, API contracts & Railway deployment guides
├── docker-compose.yml        # Local PostgreSQL (pgvector:pg16) + Redis 7 + optional full stack
└── .env.example              # Documented environment variable template
```

---

## Prerequisites

- **Node.js** `>= 20.0.0` (tested on Node 22 LTS) and **npm** `>= 10.0.0`
- **Docker Desktop** (for local PostgreSQL 16 + `pgvector` and Redis 7)

---

## Running Locally

### 1. Install Dependencies
```bash
cd aies
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your secrets (at minimum, generate random `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, 64-hex-char `APP_ENCRYPTION_KEY`, `OAUTH_ALEXA_CLIENT_SECRET`, and optionally `GEMINI_API_KEY`):

```bash
# PowerShell
Copy-Item .env.example .env
```

### 3. Start Local PostgreSQL (`pgvector`) and Redis
```bash
docker compose up -d postgres redis
```

### 4. Run Database Migrations
```bash
npm run db:migrate
```

### 5. Build Shared Packages & Start Development Servers
```bash
npm run build:packages

# Terminal 1 – Backend API & WebSocket (http://localhost:3001)
npm run dev:backend

# Terminal 2 – Frontend Dashboard (http://localhost:5173)
npm run dev:frontend
```

### 6. Verify System Health
Open `http://localhost:5173` or query the backend health endpoint directly:
```bash
curl http://localhost:3001/api/v1/system/health
```

---

## Useful Workspace Commands

| Command | Description |
| :--- | :--- |
| `npm run build` | Build shared packages, Alexa skill, backend, and frontend |
| `npm run typecheck` | Run strict TypeScript checks across all workspaces |
| `npm test` | Run all automated Vitest test suites across workspaces |
| `npm run db:migrate` | Apply pending transactional SQL migrations (`001`–`005`) |
| `npm run secrets:generate` | Generate cryptographically strong production secrets for Railway |
| `npm run verify:tls -- https://<domain>` | Inspect live port-443 TLS chain & verify Amazon-compatible CA (flags Let's Encrypt) |
| `npm run verify:db-redis` | Verify live PostgreSQL (`pgvector`, HNSW indexes, migrations) & Redis TTL/round-trip |
| `npm run verify:deployment -- https://<domain>` | Smoke-test live Railway health, legal pages, auth walls, Alexa guard, and OAuth SLA |
| `docker compose --profile full up --build` | Run the entire stack in Docker containers locally |

---

## Development Roadmap Status

- [x] **Phase 1**: Technical Architecture & System Design Specification
- [x] **Phase 2**: Monorepo Setup, Docker Compose, Railway Configs, SQL Migrations, Env Validation & Baseline Health Checks
- [x] **Phase 3**: Gemini Intelligence Engine (`@google/genai`), Model Router, Circuit Breaker, Fallback Manager, Usage/Cost Tracking & AI Endpoints
- [x] **Phase 4**: Multi-Turn Conversation Engine (Sessions, History, Token-Budgeted Context, Intent Classifier, Reference Resolver, Modes, Languages, Voice Continuation & Authenticated `/api/v1/chat`)
- [x] **Phase 5**: Short-Term, Long-Term & Semantic (`pgvector`) Memory Engine (`gemini-embedding-001` 768-dim, Consent & Privacy, Extraction, Lifecycle Deduplication/Conflict Detection, Episodic Summaries, Async Worker & Authenticated `/api/v1/memory`)
- [x] **Phase 6**: External Tool & Real-Time Intelligence Engine (Tool Registry, Gemini Function Calling, Permission Gateway, Audit Logging, Scoped Caching, Open-Meteo, Frankfurter, CoinGecko & Gemini Search Grounding)
- [x] **Phase 7**: User Auth, OAuth 2.0 Account Linking (PKCE S256 + Rotation + Mobile UI) & ASK SDK v2 Alexa Custom Skill (`/api/v1/alexa/request`)
- [ ] **Phase 8**: Railway Deployment & Physical Amazon Echo Validation *(In Progress — Production Security Hardened, Verification Scripts & Echo Runbook Ready; Live Railway Deploy & Physical Echo Test Pending)*
- [ ] **Phase 9**: Full React Admin Dashboard & Voice Testing Lab
- [ ] **Phase 10**: Personal Assistant Features (Reminders, Tasks, Notes, Google Calendar, Daily Briefing)
- [ ] **Phase 11**: Smart Home Integrations (Home Assistant / MQTT)
- [ ] **Phase 12**: Security Audit, Performance Benchmarking & Production Deployment
