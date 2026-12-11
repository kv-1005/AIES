import type {
  ApiSuccessResponse,
  ChatResponse,
  ConversationMessage,
  ConversationSession,
} from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import type { ConversationService } from '../conversation/conversationService.js';
import {
  chatRequestSchema,
  paginationQuerySchema,
  sessionIdParamSchema,
} from '../conversation/schemas.js';
import { AppError } from '../middleware/errorHandler.js';

export class ConversationController {
  constructor(private readonly conversationService: ConversationService) {}

  private requireUserId(req: Request): string {
    if (!req.auth?.userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
    }
    return req.auth.userId;
  }

  public chat = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const parsed = chatRequestSchema.parse(req.body);
      const idempotencyHeader = req.header('idempotency-key') ?? undefined;

      const data = await this.conversationService.sendMessage(userId, parsed, idempotencyHeader);
      const body: ApiSuccessResponse<ChatResponse> = {
        success: true,
        data,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public listSessions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { page, limit } = paginationQuerySchema.parse(req.query);
      const result = await this.conversationService.listSessions(userId, page, limit);

      const body: ApiSuccessResponse<ConversationSession[]> = {
        success: true,
        data: result.items,
        meta: { page, limit, total: result.total },
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getSession = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { sessionId } = sessionIdParamSchema.parse(req.params);
      const session = await this.conversationService.getSession(sessionId, userId);

      const body: ApiSuccessResponse<ConversationSession> = {
        success: true,
        data: session,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getSessionMessages = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { sessionId } = sessionIdParamSchema.parse(req.params);
      const { page, limit } = paginationQuerySchema.parse(req.query);

      const result = await this.conversationService.getSessionMessages(
        sessionId,
        userId,
        page,
        limit,
      );

      const body: ApiSuccessResponse<ConversationMessage[]> = {
        success: true,
        data: result.items,
        meta: { page, limit, total: result.total },
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public deleteSession = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.requireUserId(req);
      const { sessionId } = sessionIdParamSchema.parse(req.params);
      await this.conversationService.deleteSession(sessionId, userId);

      res.status(200).json({
        success: true,
        data: { sessionId, terminated: true },
      });
    } catch (err) {
      next(err);
    }
  };
}
