import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";

export type AuthUser = {
  id: string;
  role: "patient" | "operator" | "admin";
  isBlocked?: boolean;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// TODO: Verify Better Auth API JWT (Bearer token) signature + claims.
// Do NOT trust client-submitted user IDs or roles.
export function authenticate(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(501, "Authentication is not implemented yet"));
}