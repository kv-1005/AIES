import type { ApiSuccessResponse, AuthResponse, AuthTokenPair, UserProfile } from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from '../auth/authService.js';
import {
  loginRequestSchema,
  logoutRequestSchema,
  refreshTokenRequestSchema,
  registerRequestSchema,
} from '../auth/schemas.js';
import { AppError } from '../middleware/errorHandler.js';

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  public register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = registerRequestSchema.parse(req.body);
      const data = await this.authService.register(parsed);
      const body: ApiSuccessResponse<AuthResponse> = { success: true, data };
      res.status(201).json(body);
    } catch (err) {
      next(err);
    }
  };

  public login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = loginRequestSchema.parse(req.body);
      const data = await this.authService.login(parsed);
      const body: ApiSuccessResponse<AuthResponse> = { success: true, data };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = refreshTokenRequestSchema.parse(req.body);
      const data = await this.authService.refresh(parsed.refreshToken);
      const body: ApiSuccessResponse<AuthTokenPair> = { success: true, data };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth?.userId) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
      }
      const parsed = logoutRequestSchema.parse(req.body ?? {});
      await this.authService.logout({
        userId: req.auth.userId,
        refreshToken: parsed.refreshToken,
        revokeAllSessions: parsed.revokeAllSessions,
      });
      res.status(200).json({ success: true, data: { loggedOut: true } });
    } catch (err) {
      next(err);
    }
  };

  public me = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth?.userId) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
      }
      const data = await this.authService.getUserProfile(req.auth.userId);
      const body: ApiSuccessResponse<UserProfile> = { success: true, data };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };
}
