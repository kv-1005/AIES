import { Router, type RequestHandler } from 'express';
import type { AiController } from '../controllers/ai.controller.js';
import type { AuthController } from '../controllers/auth.controller.js';
import type { ConversationController } from '../controllers/conversation.controller.js';
import type { HealthController } from '../controllers/health.controller.js';
import type { MemoryController } from '../controllers/memory.controller.js';
import type { ToolController } from '../controllers/tool.controller.js';
import { createAiRouter } from './ai.routes.js';
import { createAuthRouter } from './auth.routes.js';
import { createConversationRouter } from './conversation.routes.js';
import { createHealthRouter } from './health.routes.js';
import { createMemoryRouter } from './memory.routes.js';
import { createToolRouter } from './tool.routes.js';

export interface ApiRouterDeps {
  healthController: HealthController;
  authController: AuthController;
  aiController: AiController;
  conversationController: ConversationController;
  memoryController: MemoryController;
  toolController: ToolController;
  requireAuth: RequestHandler;
}

export function createApiV1Router(deps: ApiRouterDeps): Router {
  const router = Router();
  router.use('/system', createHealthRouter(deps.healthController));
  router.use('/auth', createAuthRouter(deps.authController, deps.requireAuth));
  router.use('/ai', createAiRouter(deps.aiController, deps.requireAuth));
  router.use('/chat', createConversationRouter(deps.conversationController, deps.requireAuth));
  router.use('/memory', createMemoryRouter(deps.memoryController, deps.requireAuth));
  router.use('/tools', createToolRouter(deps.toolController, deps.requireAuth));
  return router;
}
