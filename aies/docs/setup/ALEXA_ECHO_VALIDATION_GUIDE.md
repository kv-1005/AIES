# Alexa Developer Console Setup & Physical Echo Validation Guide (Phase 8)

## 1. Alexa Developer Console Configuration

1. Open the **Amazon Alexa Developer Console** → **Create Skill**:
   - **Skill Name**: `My AI` *(or `My AI Assistant` if unavailable)*
   - **Primary Locale**: `English (IN)` (`en-IN`)
   - **Type**: Custom → **Hosting**: Provision your own
2. **Add Additional Locales** (Language Settings):
   - Add `English (US)` (`en-US`) and `Hindi (IN)` (`hi-IN`).
   - *Locale honesty note:* Amazon Alexa does not provide a native Tamil (`ta-IN`) ASR/TTS locale; Tamil & Tanglish queries are handled by AIES at the application level via `en-IN`.
3. **Upload Interaction Models** (JSON Editor for each locale):
   - `en-IN`: paste `alexa-skill/models/en-IN.json` (`invocationName: "my ai"`)
   - `en-US`: paste `alexa-skill/models/en-US.json` (`invocationName: "my ai"`)
   - `hi-IN`: paste `alexa-skill/models/hi-IN.json` (`invocationName: "माय एआई"`)
   - Click **Save Model** and **Build Model** for all 3 locales.
   - Verify every intent matches a registered ASK SDK v2 handler: `GeneralQueryIntent`, `WeatherIntent`, `CurrencyIntent`, `CryptoIntent`, `ContinueIntent`, `ChangeResponseModeIntent`, plus built-ins (`Yes`, `No`, `Help`, `Cancel`, `Stop`, `Fallback`).
4. **Configure HTTPS Endpoint**:
   - **Service Endpoint Type**: `HTTPS`
   - **Default Region**: `https://<your-verified-domain>/api/v1/alexa/request`
   - **SSL Certificate Type**: `"My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority."` (or trusted CA cert on custom domain)
   - Copy your **Skill ID** (`amzn1.ask.skill.xxxx`) and set `ALEXA_SKILL_ID` in Railway Variables.
5. **Configure Account Linking (OAuth 2.0 Authorization Code Grant + PKCE S256)**:
   - **Do you allow users to create an account or link to an existing account with you?**: **Yes**
   - **Security Provider Information**: **Auth Code Grant**
   - **Web Authorization URI**: `https://<your-verified-domain>/oauth/authorize`
   - **Access Token URI**: `https://<your-verified-domain>/oauth/token`
   - **Your Client ID**: `aies-alexa-skill` *(matches `OAUTH_ALEXA_CLIENT_ID`)*
   - **Your Secret**: *(matches `OAUTH_ALEXA_CLIENT_SECRET`)*
   - **Client Authentication Scheme**: `HTTP Basic (Recommended)`
   - **PKCE**: **Enable PKCE (S256)**
   - **Scope**: add `alexa:voice`, `assistant:read`, `assistant:write`
   - **Copy the 3 Amazon Alexa Redirect URLs** displayed at the bottom of the Account Linking page and paste them verbatim (comma-separated) into Railway's `OAUTH_ALLOWED_REDIRECT_URIS` variable.
6. **Distribution / Privacy & Compliance URLs**:
   - **Privacy Policy URL**: `https://<your-verified-domain>/legal/privacy`
   - **Terms of Use URL**: `https://<your-verified-domain>/legal/terms`
7. **Enable Skill Testing**:
   - Go to **Test** tab → switch **"Skill testing is enabled in"** to **Development**.
   - First register your AIES user account via `POST https://<your-verified-domain>/api/v1/auth/register`.
   - Open the **Amazon Alexa mobile app** (signed into the same Amazon developer account) → **Skills & Games** → **Your Skills** → **Dev** → **My AI** → **Enable to Use** → complete the mobile OAuth login & Allow screen!

---

## 2. Physical Amazon Echo Validation Checklist & Latency Log

Record actual results on a physical Echo device before marking physical validation complete:

| # | Test Scenario | Sample Utterance on Echo | Expected Outcome | Backend Latency (ms) | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Skill Enablement & Account Linking | Alexa App → Enable → Link | Mobile OAuth PKCE S256 login completes; `alexa_account_links` active | — | PENDING |
| 2 | LaunchRequest | *"Alexa, open my ai"* | Welcome prompt in device locale; mic stays open | — | PENDING |
| 3 | General Question | *"Ask what causes northern lights"* | Spoken SSML answer (< 8s total); Progressive Response if slow | — | PENDING |
| 4 | Follow-Up Context | *"Where is the best place to see them?"* | Resolves *"them"* = northern lights within same `aiesSessionId` | — | PENDING |
| 5 | Weather (Open-Meteo) | *"What is the weather in Chennai?"* | Current temp °C, feels-like, condition & rain probability | — | PENDING |
| 6 | Currency (Frankfurter) | *"Convert 500 USD to INR"* | Converted amount + ECB reference rate date disclaimer | — | PENDING |
| 7 | Crypto (CoinGecko) | *"What is the price of Bitcoin?"* | Current price + 24h % change + non-advice disclaimer | — | PENDING |
| 8 | Search Grounding | *"Search latest space mission news"* | Grounded current summary via Gemini Search Grounding | — | PENDING |
| 9 | Memory Retrieval | *(Grant consent via `/api/v1/memory/consent`)* Share a preference, start new session, ask related question | Semantic `pgvector` retrieval personalizes answer | — | PENDING |
| 10 | Voice Continuation | *"Explain quantum computing in detail"* → *"Continue"* | Chunk 1 + prompt; *"Continue"* serves chunk 2 (< 200ms, 0 Gemini calls) | — | PENDING |
| 11 | Response Mode Switch | *"Switch to concise mode"* → ask question | Mode switches deterministically; next reply is 1–2 crisp sentences | — | PENDING |
| 12 | Hindi / Tanglish | *"Alexa, open my ai"* (hi-IN) / *"Machine learning na enna?"* (en-IN) | Record actual Echo ASR transcript & TTS clarity | — | PENDING |
| 13 | Account Unlinking | `POST /api/v1/alexa/unlink` or Disable in Alexa App → speak again | Echo replies with `LinkAccount` card; zero access to prior history | — | PENDING |
| 14 | Failure Resilience | Simulate Redis stop / invalid Gemini key / timeout | Graceful spoken fallback; zero stack traces or crashes | — | PENDING |
