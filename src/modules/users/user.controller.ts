import { type NextFunction, type Request, type Response } from "express";
import { sendSuccess } from "../../utils/api-response.ts";
import { AppError } from "../../utils/app-error.ts";
import { userService } from "./user.service.ts";

function getAuthenticatedUserId(req: Request): string {
  const userId = req.user?.id;
  if (!userId) {
    throw new AppError(401, "Unauthorized");
  }
  return userId;
}

function getAuthenticatedUser(req: Request) {
  if (!req.user?.id) {
    throw new AppError(401, "Unauthorized");
  }
  return req.user;
}

export const userController = {
  async getMyProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = getAuthenticatedUserId(req);
      const profile = await userService.getMyProfile(userId);
      res.status(200).json(sendSuccess(profile, "Profile retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async updateMyProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // Identity always comes from verified JWT middleware (req.user), never req.body/params/query.
      const userId = getAuthenticatedUserId(req);
      const profile = await userService.updateMyProfile(userId, req.body);
      res.status(200).json(sendSuccess(profile, "Profile updated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async getSavedDoctors(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = getAuthenticatedUser(req);
      const doctors = await userService.getSavedDoctors(user.id, user.role);
      res.status(200).json({
        ...sendSuccess(doctors, "Saved specialists retrieved successfully"),
        savedDoctors: doctors,
      });
    } catch (error) {
      next(error);
    }
  },

  async saveDoctor(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = getAuthenticatedUser(req);
      const doctors = await userService.saveDoctor(
        user.id,
        user.role,
        String(req.params.doctorId ?? ""),
      );
      res.status(200).json({
        ...sendSuccess(doctors, "Specialist saved successfully"),
        savedDoctors: doctors,
      });
    } catch (error) {
      next(error);
    }
  },

  async removeSavedDoctor(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = getAuthenticatedUser(req);
      const doctors = await userService.removeSavedDoctor(
        user.id,
        user.role,
        String(req.params.doctorId ?? ""),
      );
      res.status(200).json({
        ...sendSuccess(doctors, "Specialist removed from saved specialists"),
        savedDoctors: doctors,
      });
    } catch (error) {
      next(error);
    }
  },
};
