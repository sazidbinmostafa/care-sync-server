import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { paymentService } from "./payment.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function requireUser(req: Request) {
  if (!req.user?.id) throw new AppError(401, "Unauthorized");
  return req.user;
}

function sendPaymentList(
  res: Response,
  payload: { payments: unknown[]; pagination: unknown },
  message = "Payment transactions retrieved successfully",
): void {
  res.status(200).json({
    ...sendSuccess(payload.payments, message),
    payments: payload.payments,
    transactions: payload.payments,
    pagination: payload.pagination,
    meta: payload.pagination,
  });
}

export const paymentController = {
  async listAdminPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { payments, pagination } = await paymentService.listAdminPayments(queryObject(req));
      sendPaymentList(res, { payments, pagination });
    } catch (error) {
      next(error);
    }
  },

  async listMine(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const result = await paymentService.listForPatient(user.id, queryObject(req));
      sendPaymentList(res, result);
    } catch (error) {
      next(error);
    }
  },

  async listOperator(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const result = await paymentService.listForOperator(user.id, queryObject(req));
      sendPaymentList(res, result);
    } catch (error) {
      next(error);
    }
  },

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const payment = await paymentService.getForActor(
        { id: user.id, role: user.role },
        String(req.params.paymentId ?? req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(payment, "Payment transaction retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  getConfig(_req: Request, res: Response, next: NextFunction): void {
    try {
      const config = paymentService.getGatewayStatus();
      res.status(200).json(sendSuccess(config, "Payment gateway configuration retrieved"));
    } catch (error) {
      next(error);
    }
  },

  async getAdminPaymentById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payment = await paymentService.getAdminPaymentById(String(req.params.paymentId ?? ""));
      res.status(200).json(sendSuccess(payment, "Payment transaction retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },
};
