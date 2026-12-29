import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";

// Placeholder: validate request bodies/params/query with a schema validator (e.g. zod) when added.
export function validateRequest(_schema: unknown) {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    next();
  };
}

export function ensureAuthenticated(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(501, "Authentication middleware not implemented"));
}