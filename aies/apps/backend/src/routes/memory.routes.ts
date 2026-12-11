import { Router, type RequestHandler } from 'express';
import type { MemoryController } from '../controllers/memory.controller.js';

export function createMemoryRouter(
  controller: MemoryController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  // Every memory operation enforces authenticated JWT user ownership
  router.use(requireAuth);

  // Static sub-routes MUST precede /:memoryId
  router.get('/search', controller.search);
  router.get('/export', controller.exportAll);
  router.get('/consent', controller.getConsent);
  router.post('/consent', controller.updateConsent);

  router.post('/', controller.create);
  router.get('/', controller.list);
  router.delete('/', controller.clearAll);

  router.get('/:memoryId', controller.getById);
  router.patch('/:memoryId', controller.update);
  router.delete('/:memoryId', controller.deleteById);

  return router;
}
