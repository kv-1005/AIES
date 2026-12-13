import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../middleware/errorHandler.js';
import { renderMobileAuthorizePage } from '../oauth/authorizePage.js';
import { OAuthProtocolError, type OAuthService } from '../oauth/oauthService.js';

const CSRF_COOKIE_NAME = 'aies_oauth_csrf';

function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function extractClientCredentials(req: Request): { clientId: string; clientSecret: string } {
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep !== -1) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, sep)),
        clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
      };
    }
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  return {
    clientId: typeof body.client_id === 'string' ? body.client_id : '',
    clientSecret: typeof body.client_secret === 'string' ? body.client_secret : '',
  };
}

export class OAuthController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly isProduction: boolean,
    private readonly logger?: Logger,
  ) {}

  private logUnexpectedError(event: string, req: Request, err: unknown): void {
    const errorName = err instanceof Error ? err.name : 'Error';
    const errorMessage = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    // Never log passwords, cookies, CSRF tokens, authorization codes, or OAuth tokens
    this.logger?.error(
      {
        event,
        method: req.method,
        path: req.path,
        correlationId: req.correlationId,
        errorName,
        errorMessage,
        stack,
      },
      'OAuth endpoint error',
    );
  }

  public getAuthorize = async (req: Request, res: Response): Promise<void> => {
    try {
      const q = req.query as Record<string, string | undefined>;
      const ctx = await this.oauthService.validateAuthorizeRequest({
        clientId: q.client_id ?? '',
        redirectUri: q.redirect_uri ?? '',
        responseType: q.response_type ?? '',
        scope: q.scope,
        state: q.state ?? '',
        codeChallenge: q.code_challenge,
        codeChallengeMethod: q.code_challenge_method,
      });

      const csrfToken = crypto.randomBytes(24).toString('base64url');
      res.cookie(CSRF_COOKIE_NAME, csrfToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: this.isProduction,
        maxAge: 10 * 60 * 1000,
        path: '/oauth/authorize',
      });

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(200).send(
        renderMobileAuthorizePage({
          clientName: ctx.client.name,
          clientId: ctx.client.clientId,
          redirectUri: ctx.redirectUri,
          responseType: 'code',
          scope: ctx.scopes.join(' '),
          state: ctx.state,
          codeChallenge: ctx.codeChallenge ?? '',
          codeChallengeMethod: ctx.codeChallengeMethod ?? '',
          csrfToken,
        }),
      );
    } catch (err) {
      if (err instanceof OAuthProtocolError) {
        res.status(err.statusCode).json(err.toResponse());
        return;
      }
      this.logUnexpectedError('oauth_get_authorize_error', req, err);
      res.status(500).json({ error: 'server_error', error_description: 'Unable to start authorization' });
    }
  };

  public postAuthorize = async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, string | undefined>;

    try {
      const cookies = parseCookieHeader(req.header('cookie'));
      const cookieCsrf = cookies[CSRF_COOKIE_NAME] ?? '';
      const bodyCsrf = body.csrf_token ?? '';

      if (
        !cookieCsrf ||
        !bodyCsrf ||
        cookieCsrf.length !== bodyCsrf.length ||
        !crypto.timingSafeEqual(Buffer.from(cookieCsrf), Buffer.from(bodyCsrf))
      ) {
        res.status(403).json({
          error: 'access_denied',
          error_description: 'CSRF validation failed on authorization form',
        });
        return;
      }

      const ctx = await this.oauthService.validateAuthorizeRequest({
        clientId: body.client_id ?? '',
        redirectUri: body.redirect_uri ?? '',
        responseType: body.response_type ?? '',
        scope: body.scope,
        state: body.state ?? '',
        codeChallenge: body.code_challenge,
        codeChallengeMethod: body.code_challenge_method,
      });

      if (body.decision === 'deny') {
        res.clearCookie(CSRF_COOKIE_NAME, { path: '/oauth/authorize' });
        res.redirect(302, this.oauthService.buildDeniedRedirect(ctx.redirectUri, ctx.state));
        return;
      }

      try {
        const { redirectUrl } = await this.oauthService.approveAuthorization({
          context: ctx,
          email: body.email ?? '',
          password: body.password ?? '',
        });
        res.clearCookie(CSRF_COOKIE_NAME, { path: '/oauth/authorize' });
        res.redirect(302, redirectUrl);
      } catch (approveErr) {
        // Only invalid user credentials should re-render the 401 form; DB/system failures must propagate
        if (!(approveErr instanceof AppError && approveErr.statusCode === 401)) {
          throw approveErr;
        }
        // Re-render mobile page with fresh CSRF token & generic non-enumerating error
        const freshCsrf = crypto.randomBytes(24).toString('base64url');
        res.cookie(CSRF_COOKIE_NAME, freshCsrf, {
          httpOnly: true,
          sameSite: 'lax',
          secure: this.isProduction,
          maxAge: 10 * 60 * 1000,
          path: '/oauth/authorize',
        });
        res.status(401).setHeader('Content-Type', 'text/html; charset=utf-8').send(
          renderMobileAuthorizePage({
            clientName: ctx.client.name,
            clientId: ctx.client.clientId,
            redirectUri: ctx.redirectUri,
            responseType: 'code',
            scope: ctx.scopes.join(' '),
            state: ctx.state,
            codeChallenge: ctx.codeChallenge ?? '',
            codeChallengeMethod: ctx.codeChallengeMethod ?? '',
            csrfToken: freshCsrf,
            errorMessage: 'Invalid email or password. Please try again.',
          }),
        );
      }
    } catch (err) {
      if (err instanceof OAuthProtocolError) {
        res.status(err.statusCode).json(err.toResponse());
        return;
      }
      this.logUnexpectedError('oauth_post_authorize_error', req, err);
      res.status(500).json({ error: 'server_error', error_description: 'Authorization failed' });
    }
  };

  public postToken = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const startMs = performance.now();
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const grantType = body.grant_type ?? '';
    const { clientId, clientSecret } = extractClientCredentials(req);

    try {
      const tokenResponse = await this.oauthService.exchangeToken({
        grantType,
        clientId,
        clientSecret,
        code: body.code,
        redirectUri: body.redirect_uri,
        codeVerifier: body.code_verifier,
        refreshToken: body.refresh_token,
      });

      this.logger?.info(
        {
          event: 'oauth_token_issued',
          grantType,
          clientId: clientId || 'missing',
          expiresIn: tokenResponse.expires_in,
          durationMs: Math.max(1, Math.round(performance.now() - startMs)),
        },
        'OAuth token exchange succeeded',
      );
      res.status(200).json(tokenResponse);
    } catch (err) {
      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      if (err instanceof OAuthProtocolError) {
        this.logger?.warn(
          {
            event: 'oauth_token_rejected',
            grantType,
            clientId: clientId || 'missing',
            oauthError: err.oauthError,
            statusCode: err.statusCode,
            durationMs,
          },
          'OAuth token exchange rejected',
        );
        res.status(err.statusCode).json(err.toResponse());
        return;
      }
      // CRITICAL for Amazon Alexa Account Linking:
      // Transient DB/infrastructure errors MUST return 503 server_error (NOT 400 invalid_grant)
      // so Amazon does not accidentally unlink the user's Echo device.
      this.logUnexpectedError('oauth_post_token_error', req, err);
      res.status(503).json({
        error: 'server_error',
        error_description: 'Temporary service unavailability while processing token request',
      });
    }
  };

  public postRevoke = async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = (req.body ?? {}) as Record<string, string | undefined>;
      const { clientId, clientSecret } = extractClientCredentials(req);

      if (!body.token) {
        res.status(400).json({
          error: 'invalid_request',
          error_description: 'token parameter is required',
        });
        return;
      }

      await this.oauthService.revokeToken({
        clientId,
        clientSecret,
        token: body.token,
      });

      res.status(200).json({ revoked: true });
    } catch (err) {
      if (err instanceof OAuthProtocolError) {
        res.status(err.statusCode).json(err.toResponse());
        return;
      }
      this.logUnexpectedError('oauth_post_revoke_error', req, err);
      res.status(500).json({ error: 'server_error', error_description: 'Revocation failed' });
    }
  };
}
