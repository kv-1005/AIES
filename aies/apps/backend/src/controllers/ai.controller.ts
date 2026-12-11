import type { AiGenerateResponse, AiUsageSummary, ApiSuccessResponse } from '@aies/shared-types';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AiService } from '../ai/aiService.js';
import { aiGenerateRequestSchema } from '../ai/schemas.js';

const usageQuerySchema = z.object({
  userId: z.string().uuid().optional(),
});

export class AiController {
  constructor(private readonly aiService: AiService) {}

  public generate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const validated = aiGenerateRequestSchema.parse(req.body);
      const result = await this.aiService.generate(validated);

      const body: ApiSuccessResponse<AiGenerateResponse> = {
        success: true,
        data: result,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };

  public getModels = (_req: Request, res: Response, next: NextFunction): Promise<void> | void => {
    try {
      const data = this.aiService.getModelsAndHealth();
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  };

  public getUsage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = usageQuerySchema.parse(req.query);
      const summary = await this.aiService.getUsageSummary(query.userId);
      const body: ApiSuccessResponse<AiUsageSummary> = {
        success: true,
        data: summary,
      };
      res.status(200).json(body);
    } catch (err) {
      next(err);
    }
  };
}
