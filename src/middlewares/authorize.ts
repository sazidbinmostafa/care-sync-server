import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";
import { type AuthUser } from "./authenticate.ts";

export function authorize(...allowedRoles: AuthUser["role"][]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(new AppError(401, "Unauthorized"));
      return;
    }
    if (user.isBlocked) {
      next(new AppError(403, "Account is blocked"));
      return;
    }
    if (!allowedRoles.includes(user.role)) {
      next(new AppError(403, "Forbidden"));
      return;
    }
    next();
  };
}