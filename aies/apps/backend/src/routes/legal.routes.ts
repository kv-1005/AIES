import { Router } from 'express';

/**
 * Public legal pages required by the Amazon Alexa Developer Console for
 * Account Linking & skill distribution (Privacy Policy & Terms of Use URLs).
 */
export function createLegalRouter(): Router {
  const router = Router();

  router.get('/privacy', (_req, res) => {
    res
      .status(200)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>AIES Privacy Policy</title></head>
<body style="font-family:system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.6;color:#0f172a;">
<h1>AIES – Privacy Policy</h1>
<p>AIES (Alexa Intelligence &amp; Enhancement System) processes voice queries routed through the Amazon Alexa Custom Skill solely to generate AI responses using Google Gemini and permitted real-time tools.</p>
<ul>
  <li><strong>Account Linking:</strong> Your Amazon Alexa account is linked via OAuth 2.0 (PKCE S256). You can unlink at any time via the Alexa app or AIES dashboard.</li>
  <li><strong>Explicit Memory Consent:</strong> Long-term persistent memory is disabled by default and requires explicit opt-in consent. You may inspect, export, or permanently delete all memories at any time.</li>
  <li><strong>Security &amp; Redaction:</strong> Passwords, API keys, and authentication tokens are hashed or encrypted and never stored as memories or written to logs.</li>
</ul>
</body></html>`);
  });

  router.get('/terms', (_req, res) => {
    res
      .status(200)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>AIES Terms of Use</title></head>
<body style="font-family:system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.6;color:#0f172a;">
<h1>AIES – Terms of Use</h1>
<p>AIES provides informational AI assistance powered by Google Gemini and third-party public data providers (Open-Meteo, Frankfurter, CoinGecko). Currency exchange rates are European Central Bank reference rates and cryptocurrency figures are informational market data only, not financial or investment advice.</p>
<p>By linking your Amazon Alexa device to AIES, you agree to use the service in compliance with Amazon Alexa and Google Gemini policies.</p>
</body></html>`);
  });

  return router;
}
