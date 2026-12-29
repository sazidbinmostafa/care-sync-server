import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";
import { type AuthUser, type UserRole } from "./authenticate.ts";

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(new AppError(401, "Unauthorized"));
      return;
    }
    if (user.isBlocked) {
      next(new AppError(403, "Forbidden"));
      return;
    }
    if (!allowedRoles.includes(user.role)) {
      next(new AppError(403, "Forbidden"));
      return;
    }
    next();
  };
}

export const requirePatient = authorize("patient");
export const requireOperator = authorize("operator");
export const requireAdmin = authorize("admin");

export function requireOwnerOrRoles(
  getOwnerId: (req: Request) => string | null | undefined,
  ...allowedRoles: UserRole[]
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(new AppError(401, "Unauthorized"));
      return;
    }
    if (user.isBlocked) {
      next(new AppError(403, "Forbidden"));
      return;
    }
    if (allowedRoles.includes(user.role)) {
      next();
      return;
    }

    const ownerId = getOwnerId(req);
    if (ownerId && ownerId === user.id) {
      next();
      return;
    }

    next(new AppError(403, "Forbidden"));
  };
}