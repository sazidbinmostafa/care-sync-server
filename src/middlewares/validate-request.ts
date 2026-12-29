import { type NextFunction, type Request, type Response } from "express";
import { authenticate } from "./authenticate.ts";

// Placeholder: validate request bodies/params/query with a schema validator (e.g. zod) when added.
export function validateRequest(_schema: unknown) {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    next();
  };
}

export function ensureAuthenticated(req: Request, res: Response, next: NextFunction): void {
  void authenticate(req, res, next);
}