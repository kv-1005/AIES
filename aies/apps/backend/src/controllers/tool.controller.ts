import type {
  ApiSuccessResponse,
  NormalizedToolResult,
  PendingToolConfirmation,
  ToolExecutionAuditRecord,
  ToolMetadataPublic,
} from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../middleware/errorHandler.js';
import type { PermissionGateway } from '../tools/permissionGateway.js';
import {
  confirmationIdParamSchema,
  executeToolRequestSchema,
  executionIdParamSchema,
  listExecutionsQuerySchema,
  resolveConfirmationBodySchema,
  toolIdParamSchema,
} from '../tools/schemas.js';
import type { ToolAuditLogger } from '../tools/toolAuditLogger.js';
import type { ToolExecutor } from '../tools/toolExecutor.js';
import type { ToolRegistry } from '../tools/toolRegistry.js';

export class ToolController {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly executor: ToolExecutor,
    private readonly auditLogger: ToolAuditLogger,
    private readonly permissionGateway: PermissionGateway,
  ) {}

  private requireAuthContext(req: Request) {
    if (!req.auth?.userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
    }
    return req.auth;
  }

  public listTools = (_req: Request, res: Response, next: NextFunction): void => {
    try {
      const tools = this.registry.listPublicMetadata();
      const body: ApiSuccessResponse<ToolMetadataPublic[]> = {
        success: true,
        data: tools,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getTool = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const { toolId } = toolIdParamSchema.parse(req.params);
      const tool = this.registry.getPublicMetadata(toolId);
      if (!tool) {
        throw new AppError(404, 'TOOL_NOT_FOUND', `Tool "${toolId}" not found`);
      }
      const body: ApiSuccessResponse<ToolMetadataPublic> = {
        success: true,
        data: tool,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public executeTool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const auth = this.requireAuthContext(req);
      const parsed = executeToolRequestSchema.parse(req.body);

      const result = await this.executor.execute({
        toolIdOrName: parsed.toolId,
        rawArguments: parsed.arguments,
        userId: auth.userId,
        userRole: auth.role,
        channel: parsed.channel,
        conversationId: parsed.conversationId,
        sessionId: parsed.sessionId,
        confirmationId: parsed.confirmationId,
      });

      const status = result.success
        ? 200
        : result.error?.category === 'validation_error'
          ? 400
          : result.error?.category === 'permission_denied'
            ? 403
            : result.error?.category === 'approval_required'
              ? 202
              : result.error?.category === 'not_found'
                ? 404
                : result.error?.category === 'rate_limited'
                  ? 429
                  : result.error?.category === 'timeout'
                    ? 504
                    : 502;

      const body: ApiSuccessResponse<NormalizedToolResult<unknown>> = {
        success: true,
        data: result,
      };
      res.status(status).json(body);
    } catch (err) {
      next(err);
    }
  };

  public listExecutions = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const auth = this.requireAuthContext(req);
      const query = listExecutionsQuerySchema.parse(req.query);
      const result = await this.auditLogger.listOwnedExecutions({
        userId: auth.userId,
        toolId: query.toolId,
        page: query.page,
        limit: query.limit,
      });

      const body: ApiSuccessResponse<ToolExecutionAuditRecord[]> = {
        success: true,
        data: result.items,
        meta: { page: query.page, limit: query.limit, total: result.total },
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getExecution = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const auth = this.requireAuthContext(req);
      const { executionId } = executionIdParamSchema.parse(req.params);
      const record = await this.auditLogger.getOwnedExecution(executionId, auth.userId);
      const body: ApiSuccessResponse<ToolExecutionAuditRecord> = {
        success: true,
        data: record,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public resolveConfirmation = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const auth = this.requireAuthContext(req);
      const { confirmationId } = confirmationIdParamSchema.parse(req.params);
      const { decision } = resolveConfirmationBodySchema.parse(req.body);
      const updated = await this.permissionGateway.resolveConfirmation(
        confirmationId,
        auth.userId,
        decision,
      );
      const body: ApiSuccessResponse<PendingToolConfirmation> = {
        success: true,
        data: updated,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };
}
