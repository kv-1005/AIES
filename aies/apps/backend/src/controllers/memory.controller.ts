import type {
  ApiSuccessResponse,
  CreateMemoryResponse,
  MemoryConsentPreferences,
  MemoryExportPayload,
  MemoryItem,
  MemorySearchResult,
} from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import type { MemoryService } from '../memory/memoryService.js';
import {
  createMemorySchema,
  listMemoryQuerySchema,
  memoryIdParamSchema,
  searchMemoryQuerySchema,
  updateConsentSchema,
  updateMemorySchema,
} from '../memory/schemas.js';
import { AppError } from '../middleware/errorHandler.js';

export class MemoryController {
  constructor(private readonly memoryService: MemoryService) {}

  private requireUserId(req: Request): string {
    if (!req.auth?.userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
    }
    return req.auth.userId;
  }

  public create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const parsed = createMemorySchema.parse(req.body);
      const data = await this.memoryService.createMemory(userId, parsed);
      const status = data.duplicateDetected ? 200 : 201;
      const body: ApiSuccessResponse<CreateMemoryResponse> = { success: true, data };
      res.status(status).json(body);
    } catch (err) {
      next(err);
    }
  };

  public list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const query = listMemoryQuerySchema.parse(req.query);
      const result = await this.memoryService.listMemories({
        userId,
        category: query.category,
        episodicOnly: query.episodicOnly,
        includeConflicting: query.includeConflicting,
        page: query.page,
        limit: query.limit,
      });

      const body: ApiSuccessResponse<MemoryItem[]> = {
        success: true,
        data: result.items,
        meta: { page: query.page, limit: query.limit, total: result.total },
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const query = searchMemoryQuerySchema.parse(req.query);
      const results = await this.memoryService.searchMemories({
        userId,
        query: query.q,
        topK: query.topK,
        category: query.category,
        minSimilarity: query.minSimilarity,
      });

      const body: ApiSuccessResponse<MemorySearchResult[]> = {
        success: true,
        data: results,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { memoryId } = memoryIdParamSchema.parse(req.params);
      const data = await this.memoryService.getMemory(memoryId, userId);
      const body: ApiSuccessResponse<MemoryItem> = { success: true, data };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { memoryId } = memoryIdParamSchema.parse(req.params);
      const patch = updateMemorySchema.parse(req.body);
      const data = await this.memoryService.updateMemory(memoryId, userId, patch);
      const body: ApiSuccessResponse<MemoryItem> = { success: true, data };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public deleteById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { memoryId } = memoryIdParamSchema.parse(req.params);
      await this.memoryService.deleteMemory(memoryId, userId);
      res.status(200).json({
        success: true,
        data: { memoryId, deleted: true },
      });
    } catch (err) {
      next(err);
    }
  };

  public clearAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const result = await this.memoryService.clearAllMemories(userId);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  };

  public exportAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const payload = await this.memoryService.exportMemories(userId);
      const body: ApiSuccessResponse<MemoryExportPayload> = { success: true, data: payload };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getConsent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const consent = await this.memoryService.getConsent(userId);
      const body: ApiSuccessResponse<MemoryConsentPreferences> = { success: true, data: consent };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public updateConsent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const parsed = updateConsentSchema.parse(req.body);
      const result = await this.memoryService.updateConsent(userId, parsed);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  };
}
