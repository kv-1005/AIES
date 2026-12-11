# AIES – Technical Architecture Specification (Approved Rev 1.1)

This document captures the approved architecture for **AIES – Alexa Intelligence & Enhancement System**, incorporating all Phase 1 review modifications.

## 1. Key Approved Architectural Decisions

1. **Configurable Current Gemini Developer API Models**:
   - Uses official `@google/genai` SDK.
   - All model IDs are configured via environment variables (`GEMINI_DEFAULT_MODEL=gemini-3.8-flash`, `GEMINI_REASONING_MODEL=gemini-4-neon`, `GEMINI_FAST_MODEL=gemini-3.1-flash-lite`, `GEMINI_FALLBACK_MODEL=gemini-3.1-flash-lite`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`) plus an admin allowlist (`GEMINI_ALLOWED_MODELS`).
2. **OAuth 2.0 Account Linking (Alexa ↔ AIES)**:
   - Authorization Code Grant (`oauth_clients`, `oauth_authorization_codes`, `oauth_tokens`) links Amazon Alexa sessions to authenticated AIES accounts for personalized memory, reminders, calendar, smart home, and usage quotas.
3. **Intelligent API Failure Handling & Configurable Fallback**:
   - Configurable timeout (`GEMINI_TIMEOUT_MS`), bounded retry (`GEMINI_MAX_RETRIES`), circuit breaker (`CIRCUIT_BREAKER_FAILURE_THRESHOLD`, `CIRCUIT_BREAKER_RESET_MS`), and fallback modes (`fallback_model`, `cached_response`, `graceful_message`).
4. **API Usage Monitoring, Cost Tracking & Configurable Limits**:
   - Per-call token & estimated USD cost logging in `api_usage`, governed by configurable `usage_limits` (daily token ceiling, monthly USD cost ceiling, soft warning %, and enforcement action: `warn`, `downgrade_model`, or `block`).
5. **Voice Testing Lab in React Dashboard**:
   - Dedicated interactive simulator and inspector (`VoiceTestTrace`) to inspect raw Alexa requests, resolved intents/slots, retrieved `pgvector` memories, tool executions & timings, Gemini responses, validated SSML, and 8-second deadline compliance.
6. **Hybrid Memory Architecture**:
   - Short-term conversational turns in **Redis**, structured long-term preferences & facts in **PostgreSQL**, semantic vector retrieval via **`pgvector`** (`VECTOR(768)` + HNSW cosine index), and async rolling summarization.
7. **Railway Primary Deployment**:
   - Direct verified HTTPS Alexa Custom Skill endpoint (`POST /api/v1/alexa/request`) hosted on `aies-backend` with `ask-sdk-express-adapter` raw-body signature verification, alongside `aies-frontend`, Railway **`pgvector` PostgreSQL 16**, and Railway **Redis 7** over private networking (`*.railway.internal`).
8. **Data & Workspace Stack**:
   - TypeScript strict mode, `npm` Workspaces monorepo, `node-postgres` (`pg`), and transactional versioned SQL migrations (`infrastructure/database/migrations/`).
9. **Modular Real-Time Integrations**:
   - Initial providers: **Open-Meteo** (weather), **Frankfurter** (currency FX), **CoinGecko** (cryptocurrency), and **Gemini Search Grounding** (web search), all isolated behind provider adapter interfaces.
10. **Strict 8-Second Alexa Response Deadline**:
    - Alexa enforces an 8,000 ms hard ceiling. Progressive Responses are strictly UX acknowledgments and **never** extend execution time. Backend enforces `ALEXA_MAX_LATENCY_MS` (default 6,500 ms, hard validation ceiling ≤ 7,500 ms) and `GEMINI_TIMEOUT_MS < ALEXA_MAX_LATENCY_MS`.

## 2. System Topology

```mermaid
flowchart TB
    Echo["Amazon Echo / AVS"] <-->|"HTTPS POST /api/v1/alexa/request"| Backend["Railway: aies-backend (Express + ASK + WS)"]
    Dashboard["Railway: aies-frontend (React + Voice Lab)"] <-->|"HTTPS REST + WSS"| Backend
    Backend <--> PG[("Railway: PostgreSQL 16 + pgvector")]
    Backend <--> Redis[("Railway: Redis 7")]
    Backend <--> Gemini["Google Gemini API (@google/genai)"]
    Backend <--> Ext["Modular Adapters: Open-Meteo, Frankfurter, CoinGecko, Grounding, GCal, IoT"]
```
