import { Router, type RequestHandler } from 'express';
import type { AiController } from '../controllers/ai.controller.js';

export function createAiRouter(controller: AiController, requireAuth: RequestHandler): Router {
  const router = Router();
  // Production security: never expose unauthenticated AI generation, models, or usage endpoints
  router.use(requireAuth);
  router.post('/generate', controller.generate);
  router.get('/models', controller.getModels);
  router.get('/usage', controller.getUsage);
  return router;
}
