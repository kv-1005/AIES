import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { OAuthController } from '../controllers/oauth.controller.js';

export function createOAuthRouter(controller: OAuthController): Router {
  const router = Router();

  const oauthRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: 'access_denied',
      error_description: 'Too many OAuth requests. Please retry in a minute.',
    },
  });

  // OAuth 2.0 forms & Amazon Alexa token calls use application/x-www-form-urlencoded
  router.use(express.urlencoded({ extended: false }));
  router.use(express.json({ limit: '64kb' }));

  // Allow Alexa mobile app WebViews to follow 302 redirects back to Amazon's OAuth redirect URIs
  router.use('/authorize', (_req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self' https://pitangui.amazon.com https://layla.amazon.com https://alexa.amazon.co.jp; frame-ancestors 'none'",
    );
    next();
  });

  router.get('/authorize', oauthRateLimit, controller.getAuthorize);
  router.post('/authorize', oauthRateLimit, controller.postAuthorize);
  router.post('/token', oauthRateLimit, controller.postToken);
  router.post('/revoke', oauthRateLimit, controller.postRevoke);

  return router;
}
