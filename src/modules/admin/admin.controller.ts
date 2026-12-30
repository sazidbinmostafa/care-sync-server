import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { departmentService } from "../departments/department.service.ts";
import { doctorService } from "../doctors/doctor.service.ts";
import { adminService } from "./admin.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

export const adminController = {
  async listUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { users, pagination } = await adminService.listUsers(queryObject(req));
      res.status(200).json({
        ...sendSuccess(users, "Users retrieved successfully"),
        users,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async getUserById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = await adminService.getUserById(req.params.userId);
      res.status(200).json({
        ...sendSuccess(user, "User retrieved successfully"),
        user,
      });
    } catch (error) {
      next(error);
    }
  },

  async updateUserStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const user = await adminService.updateUserStatus(
        { id: req.user.id, role: req.user.role },
        req.params.userId,
        req.body,
      );
      res.status(200).json({
        ...sendSuccess(user, "User status updated successfully"),
        user,
      });
    } catch (error) {
      next(error);
    }
  },

  async updateUserRole(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const user = await adminService.updateUserRole(req.params.userId, req.body);
      res.status(200).json({
        ...sendSuccess(user, "User role updated successfully"),
        user,
      });
    } catch (error) {
      next(error);
    }
  },

  async listPendingDoctors(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctors, pagination } = await doctorService.listAdmin({
        ...queryObject(req),
        status: "pending",
      });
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

  async getDepartmentById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.getAdminByIdOrSlug(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(department, "Department retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },
};
