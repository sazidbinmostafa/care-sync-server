import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { slotService } from "../slots/slot.service.ts";
import { doctorService } from "./doctor.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function requireUserId(req: Request): string {
  if (!req.user?.id) {
    throw new AppError(401, "Unauthorized");
  }
  return req.user.id;
}

export const doctorController = {
  async createMyProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = requireUserId(req);
      const profile = await doctorService.createMyProfile(
        { id: userId, name: req.user?.name, email: req.user?.email },
        req.body,
      );
      res.status(201).json(sendSuccess(profile, "Doctor profile created successfully"));
    } catch (error) {
      next(error);
    }
  },

  async getMyProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await doctorService.getMyProfile(requireUserId(req));
      res.status(200).json(sendSuccess(profile, "Doctor profile retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async updateMyProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const profile = await doctorService.updateProfile(
        { id: req.user.id, role: req.user.role },
        null,
        req.body,
      );
      res.status(200).json(sendSuccess(profile, "Doctor profile updated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async updateById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const profile = await doctorService.updateProfile(
        { id: req.user.id, role: req.user.role },
        String(req.params.id ?? ""),
        req.body,
      );
      res.status(200).json(sendSuccess(profile, "Doctor profile updated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctors, pagination } = await doctorService.listPublic(queryObject(req));
      res.status(200).json({
        ...sendSuccess(doctors, "Doctors retrieved successfully"),
        doctors,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async listFeatured(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctors = await doctorService.listFeatured(queryObject(req));
      res.status(200).json({
        ...sendSuccess(doctors, "Featured doctors retrieved successfully"),
        doctors,
      });
    } catch (error) {
      next(error);
    }
  },

  async getPublicById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctor = await doctorService.getPublicById(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(doctor, "Doctor retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listPublicDoctorSlots(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slots = await slotService.listPublicDoctorSlots(
        String(req.params.id ?? ""),
        queryObject(req),
      );
      res.status(200).json({
        ...sendSuccess(slots, "Available slots retrieved successfully"),
        slots,
      });
    } catch (error) {
      next(error);
    }
  },

  async listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctors, pagination } = await doctorService.listAdmin(queryObject(req));
      res.status(200).json({
        ...sendSuccess(doctors, "Doctor profiles retrieved successfully"),
        doctors,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async getAdminById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const profile = await doctorService.getPrivateByIdForActor(
        { id: req.user.id, role: req.user.role },
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(profile, "Doctor profile retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async verify(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctor = await doctorService.adminAction(
        requireUserId(req),
        String(req.params.id ?? ""),
        "verify",
        req.body,
      );
      res.status(200).json(sendSuccess(doctor, "Doctor verified and approved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async reject(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctor = await doctorService.adminAction(
        requireUserId(req),
        String(req.params.id ?? ""),
        "reject",
        req.body,
      );
      res.status(200).json(sendSuccess(doctor, "Doctor profile rejected"));
    } catch (error) {
      next(error);
    }
  },

  async suspend(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctor = await doctorService.adminAction(
        requireUserId(req),
        String(req.params.id ?? ""),
        "suspend",
        req.body,
      );
      res.status(200).json(sendSuccess(doctor, "Doctor suspended successfully"));
    } catch (error) {
      next(error);
    }
  },

  async reactivate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctor = await doctorService.adminAction(
        requireUserId(req),
        String(req.params.id ?? ""),
        "reactivate",
        req.body,
      );
      res.status(200).json(sendSuccess(doctor, "Doctor reactivated successfully"));
    } catch (error) {
      next(error);
    }
  },
};
