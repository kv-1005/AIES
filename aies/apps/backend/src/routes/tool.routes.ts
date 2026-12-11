import { Router, type RequestHandler } from 'express';
import type { ToolController } from '../controllers/tool.controller.js';

export function createToolRouter(
  controller: ToolController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  // Never expose arbitrary server-side tool execution or audit logs to unauthenticated clients
  router.use(requireAuth);

  // Static paths MUST precede /:toolId
  router.post('/execute', controller.executeTool);
  router.get('/executions', controller.listExecutions);
  router.get('/executions/:executionId', controller.getExecution);
  router.post('/confirmations/:confirmationId', controller.resolveConfirmation);

  router.get('/', controller.listTools);
  router.get('/:toolId', controller.getTool);

  return router;
}
