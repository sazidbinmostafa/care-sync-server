import { type NextFunction, type Request, type Response } from "express";
import { sendSuccess } from "../../utils/api-response.ts";
import { AppError } from "../../utils/app-error.ts";
import { reviewService } from "./review.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function requireUser(req: Request) {
  if (!req.user?.id) {
    throw new AppError(401, "Unauthorized");
  }
  return req.user;
}

export const reviewController = {
  async createReview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      // Identity is derived only from req.user; body patientId/doctorId are never trusted.
      const review = await reviewService.createReview(
        { id: user.id, role: user.role, name: user.name },
        String(req.params.appointmentId ?? ""),
        req.body,
      );
      res.status(201).json(sendSuccess(review, "Review submitted successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listRecentPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { reviews, summary, pagination } = await reviewService.listRecentPublic(
        queryObject(req),
      );
      res.status(200).json({
        ...sendSuccess(reviews, "Recent reviews retrieved successfully"),
        reviews,
        summary,
        ratingSummary: summary,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async listDoctorReviews(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctorId = String(req.params.doctorId ?? req.params.id ?? "");
      const { reviews, summary, pagination } = await reviewService.listDoctorReviews(
        doctorId,
        queryObject(req),
      );
      res.status(200).json({
        ...sendSuccess(reviews, "Doctor reviews retrieved successfully"),
        reviews,
        summary,
        ratingSummary: summary,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },
};
