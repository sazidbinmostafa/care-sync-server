import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { analyticsService } from "./analytics.service.ts";

export const analyticsController = {
  async getOperatorAnalytics(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const analytics = await analyticsService.getOperatorAnalytics(req.user.id);
      res.status(200).json(sendSuccess(analytics, "Operator analytics retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async getPublicStats(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const stats = await analyticsService.getPublicStats();
      res.status(200).json(sendSuccess(stats, "Public platform statistics retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async getAdminAnalytics(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const analytics = await analyticsService.getAdminAnalytics();
      res.status(200).json(sendSuccess(analytics, "Admin analytics retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },
};
