import type { UserRole } from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from '../utils/jwt.js';
import { AppError } from './errorHandler.js';

export interface AuthContext {
  userId: string;
  role: UserRole;
  email?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function createRequireAuth(jwtAccessSecret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication bearer token is required'));
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication bearer token is empty'));
      return;
    }

    try {
      const payload = verifyAccessToken(token, jwtAccessSecret);
      req.auth = {
        userId: payload.sub,
        role: payload.role,
        ...(payload.email ? { email: payload.email } : {}),
      };
      next();
    } catch {
      next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token'));
    }
  };
}
