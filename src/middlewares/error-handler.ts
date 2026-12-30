import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../utils/app-error.ts";

type ErrorResponse = {
  success: false;
  message: string;
  details?: unknown;
};

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response<ErrorResponse>,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
    return;
  }

  if (
    err instanceof SyntaxError &&
    typeof (err as SyntaxError & { status?: unknown }).status === "number" &&
    (err as SyntaxError & { status?: number }).status === 400
  ) {
    res.status(400).json({ success: false, message: "Invalid JSON body" });
    return;
  }

  const message = err instanceof Error ? err.message : "Internal server error";
  res.status(500).json({ success: false, message });
}