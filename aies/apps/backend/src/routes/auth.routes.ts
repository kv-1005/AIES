import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import type { AuthController } from '../controllers/auth.controller.js';

export function createAuthRouter(
  controller: AuthController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  const authRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Please try again in a minute.',
      },
    },
  });

  router.post('/register', authRateLimit, controller.register);
  router.post('/login', authRateLimit, controller.login);
  router.post('/refresh', authRateLimit, controller.refresh);
  router.post('/logout', requireAuth, controller.logout);
  router.get('/me', requireAuth, controller.me);

  return router;
}
