import type { ApiErrorResponse } from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  const body: ApiErrorResponse = {
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found`,
      correlationId: req.correlationId,
    },
  };
  res.status(404).json(body);
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof ZodError) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          correlationId: req.correlationId,
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      };
      res.status(400).json(body);
      return;
    }

    if (err instanceof AppError) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: err.code,
          message: err.message,
          correlationId: req.correlationId,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      };
      res.status(err.statusCode).json(body);
      return;
    }

    const errorName = err instanceof Error ? err.name : 'Error';
    const errorMessage = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    logger.error(
      {
        errorName,
        errorMessage,
        stack,
        method: req.method,
        correlationId: req.correlationId,
        path: req.originalUrl,
      },
      'Unhandled server error',
    );

    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected internal error occurred',
        correlationId: req.correlationId,
      },
    };
    res.status(500).json(body);
  };
}
