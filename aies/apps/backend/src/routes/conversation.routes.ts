import { Router, type RequestHandler } from 'express';
import type { ConversationController } from '../controllers/conversation.controller.js';

export function createConversationRouter(
  controller: ConversationController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  // All conversation endpoints require authenticated JWT user context
  router.use(requireAuth);

  router.post('/', controller.chat);
  router.get('/sessions', controller.listSessions);
  router.get('/sessions/:sessionId', controller.getSession);
  router.get('/sessions/:sessionId/messages', controller.getSessionMessages);
  router.delete('/sessions/:sessionId', controller.deleteSession);

  return router;
}
