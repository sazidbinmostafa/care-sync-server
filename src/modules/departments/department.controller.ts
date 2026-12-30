import { type NextFunction, type Request, type Response } from "express";
import { sendSuccess } from "../../utils/api-response.ts";
import { departmentService } from "./department.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

export const departmentController = {
  async listPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { departments, pagination } = await departmentService.listPublic(queryObject(req));
      res.status(200).json({
        ...sendSuccess(departments, "Departments retrieved successfully"),
        departments,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { departments, pagination } = await departmentService.listAdmin(queryObject(req));
      res.status(200).json({
        ...sendSuccess(departments, "Departments retrieved successfully"),
        departments,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async getPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.getPublicByIdOrSlug(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(department, "Department retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.create(req.body);
      res.status(201).json(sendSuccess(department, "Department created successfully"));
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.update(String(req.params.id ?? ""), req.body);
      res.status(200).json(sendSuccess(department, "Department updated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async deactivate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.deactivate(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(department, "Department deactivated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async activate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const department = await departmentService.activate(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(department, "Department activated successfully"));
    } catch (error) {
      next(error);
    }
  },
};
