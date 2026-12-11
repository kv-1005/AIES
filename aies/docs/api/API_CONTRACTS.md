# AIES API Contracts (v1)

Base path: `/api/v1`

## Implemented in Phases 2–8

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/system/health` | Public | Checks PostgreSQL (+ `pgvector`), Redis, Gemini readiness, and conservative Alexa deadline budget (`ALEXA_MAX_LATENCY_MS`). |
| `GET` | `/api/v1/system/live` | Public | Lightweight liveness probe (`200`). |
| `GET` | `/legal/privacy` | Public | Mobile-friendly Privacy Policy page for Alexa Developer Console & Account Linking. |
| `GET` | `/legal/terms` | Public | Mobile-friendly Terms of Use page for Alexa Developer Console & Account Linking. |
| `POST` | `/api/v1/auth/register` | Public (Rate-Limited) | Registers a new AIES user with scrypt password hashing & returns JWT access + refresh token pair. |
| `POST` | `/api/v1/auth/login` | Public (Rate-Limited) | Constant-time anti-enumeration login returning JWT access + refresh tokens. |
| `POST` | `/api/v1/auth/refresh` | Public (Rate-Limited) | Rotates refresh token and revokes entire token family on reuse detection. |
| `POST` | `/api/v1/auth/logout` | **JWT Bearer Required** | Revokes session or all user refresh tokens. |
| `GET` | `/api/v1/auth/me` | **JWT Bearer Required** | Returns authenticated `UserProfile`. |
| `GET / POST` | `/oauth/authorize` | OAuth Client + CSRF | Mobile-friendly Alexa Account Linking sign-in & consent UI enforcing exact `redirect_uri`, `state`, scopes, and PKCE S256. |
| `POST` | `/oauth/token` | OAuth Client Auth | Authorization Code + PKCE S256 verifier exchange & Refresh Token rotation with reuse detection (meets Amazon's 4.5s SLA). |
| `POST` | `/oauth/revoke` | OAuth Client Auth | RFC 7009 token family revocation & Alexa unlink. |
| `POST` | `/api/v1/alexa/request` | **Alexa Signature + Timestamp + Skill ID** | Raw-body verified ASK SDK v2 Custom Skill webhook (mounted before global `express.json()`), replay-protected, linked via OAuth access token to `ConversationService`, `MemoryService`, `AiService`, and `ToolExecutor`. |
| `POST` | `/api/v1/alexa/unlink` | **JWT Bearer Required** | Revokes user's OAuth tokens & marks Alexa account links as revoked. |
| `POST` | `/api/v1/ai/generate` | **JWT Bearer Required** | Channel-independent Gemini Intelligence endpoint (authenticated since Phase 8). |
| `GET` | `/api/v1/ai/models` | **JWT Bearer Required** | Configured Gemini models, budgets, and circuit breaker states. |
| `GET` | `/api/v1/ai/usage` | **JWT Bearer Required** | Token consumption, estimated USD cost, and usage limit telemetry. |
| `POST` | `/api/v1/chat` | **JWT Bearer Required** | Multi-turn conversation with semantic memory, Gemini function calling, voice continuation, and Alexa deadline guard. |
| `GET / DELETE` | `/api/v1/chat/sessions*` | **JWT Bearer Required** | Owner-scoped session listing, retrieval, message history, and termination. |
| `GET / POST / PATCH / DELETE` | `/api/v1/memory*` | **JWT Bearer Required** | Consent-gated semantic memory CRUD, search, export, clear-all, and consent management. |
| `GET / POST` | `/api/v1/tools*` | **JWT Bearer Required** | Tool discovery, execution, audit logs, and confirmation resolution. |
| `WS` | `/ws` | Baseline | Real-time dashboard event stream. |

### `POST /api/v1/ai/generate` Example Request & Response

```json
{
  "prompt": "Explain photosynthesis briefly.",
  "channel": "alexa",
  "mode": "normal",
  "personality": "friendly_companion",
  "responseLength": "short",
  "language": "en-IN"
}
```

```json
{
  "success": true,
  "data": {
    "text": "Photosynthesis is how plants turn sunlight, water, and carbon dioxide into food and oxygen.",
    "spokenText": "Photosynthesis is how plants turn sunlight, water, and carbon dioxide into food and oxygen.",
    "ssml": "<speak>Photosynthesis is how plants turn sunlight, water, and carbon dioxide into food and oxygen.</speak>",
    "ssmlValid": true,
    "chunks": [
      "Photosynthesis is how plants turn sunlight, water, and carbon dioxide into food and oxygen."
    ],
    "hasMoreChunks": false,
    "modelId": "gemini-3.8-flash",
    "primaryModelId": "gemini-3.8-flash",
    "status": "success",
    "fallbackUsed": false,
    "durationMs": 640,
    "usage": {
      "inputTokens": 92,
      "outputTokens": 19,
      "totalTokens": 111,
      "estimatedCostUsd": 0.00014,
      "usageEstimated": false
    }
  }
}
```

## Planned Endpoints (Phases 8–11)

- **Physical Echo Validation (Phase 8)**: Railway deployment & live Echo voice validation
- **Dashboard & Voice Testing Lab (Phase 9)**: `POST /api/v1/voice-lab/simulate`, `/api/v1/analytics`, `/api/v1/config/*`, `/api/v1/integrations/*`, `/api/v1/system/logs`
- **Personal Assistant & Smart Home (Phases 10–11)**: `/api/v1/reminders/*`, `/api/v1/tasks/*`, `/api/v1/notes/*`, `/api/v1/calendar/*`, `/api/v1/briefing/daily`, `/api/v1/smart-home/devices/*`
