import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";

export function notFound(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, "Route not found"));
}