import type { ApiSuccessResponse, SystemHealthResponse } from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import type { HealthService } from '../services/health.service.js';

export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  public getHealth = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const health = await this.healthService.getSystemHealth();
      const httpStatus = health.status === 'unhealthy' ? 503 : 200;
      const body: ApiSuccessResponse<SystemHealthResponse> = {
        success: true,
        data: health,
      };
      res.status(httpStatus).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getLiveness = (_req: Request, res: Response): void => {
    res.status(200).json({
      success: true,
      data: {
        status: 'alive',
        timestamp: new Date().toISOString(),
      },
    });
  };
}
