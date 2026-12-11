import { escapeXml } from '@aies/shared-utils';

export interface AuthorizePageParams {
  clientName: string;
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  csrfToken: string;
  errorMessage?: string;
}

/**
 * Renders a mobile-friendly HTML authorization & sign-in page designed for
 * Amazon Alexa's in-app mobile WebView with strict XSS escaping and CSRF token.
 */
export function renderMobileAuthorizePage(params: AuthorizePageParams): string {
  const scopesList = params.scope
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `<li>${escapeXml(s)}</li>`)
    .join('');

  const errorBanner = params.errorMessage
    ? `<div class="error" role="alert">${escapeXml(params.errorMessage)}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>Link AIES with Amazon Alexa</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a; color: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    }
    .card {
      width: 100%; max-width: 420px; background: #1e293b; border: 1px solid #334155;
      border-radius: 16px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.35);
    }
    .badge { display: inline-block; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
      color: #818cf8; font-weight: 700; margin-bottom: 6px; }
    h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; }
    p { margin: 0 0 16px; color: #cbd5e1; font-size: 14px; line-height: 1.45; }
    .scopes { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 12px 14px; margin-bottom: 18px; }
    .scopes-title { font-size: 12px; color: #94a3b8; margin-bottom: 6px; font-weight: 600; }
    ul { margin: 0; padding-left: 18px; font-size: 13px; color: #e2e8f0; }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; color: #e2e8f0; }
    input[type="email"], input[type="password"] {
      width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid #475569;
      background: #0f172a; color: #f8fafc; font-size: 16px; margin-bottom: 14px;
    }
    .actions { display: flex; gap: 10px; margin-top: 8px; }
    button {
      flex: 1; padding: 13px 16px; border-radius: 10px; font-size: 15px; font-weight: 600;
      cursor: pointer; border: none;
    }
    .btn-primary { background: #6366f1; color: #ffffff; }
    .btn-secondary { background: #334155; color: #e2e8f0; }
    .error { background: rgba(244,63,94,0.15); border: 1px solid rgba(244,63,94,0.45);
      color: #fda4af; border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 14px; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">AIES Account Linking</span>
    <h1>Authorize ${escapeXml(params.clientName)}</h1>
    <p>Sign in with your AIES account to link your Amazon Echo device securely via OAuth 2.0 (PKCE S256).</p>
    ${errorBanner}
    <div class="scopes">
      <div class="scopes-title">Requested Permissions</div>
      <ul>${scopesList}</ul>
    </div>
    <form method="POST" action="/oauth/authorize" autocomplete="on">
      <input type="hidden" name="csrf_token" value="${escapeXml(params.csrfToken)}" />
      <input type="hidden" name="client_id" value="${escapeXml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeXml(params.redirectUri)}" />
      <input type="hidden" name="response_type" value="${escapeXml(params.responseType)}" />
      <input type="hidden" name="scope" value="${escapeXml(params.scope)}" />
      <input type="hidden" name="state" value="${escapeXml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeXml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeXml(params.codeChallengeMethod)}" />

      <label for="email">AIES Email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" />

      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Enter your password" />

      <div class="actions">
        <button type="submit" name="decision" value="deny" class="btn-secondary" formnovalidate>Deny</button>
        <button type="submit" name="decision" value="approve" class="btn-primary">Allow &amp; Link</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}
