import { type NextFunction, type Request, type Response } from "express";
import { sendSuccess } from "../../utils/api-response.ts";
import { paymentService } from "./payment.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

export const paymentController = {
  async listAdminPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { payments, pagination } = await paymentService.listAdminPayments(queryObject(req));
      res.status(200).json({
        ...sendSuccess(payments, "Payment transactions retrieved successfully"),
        payments,
        transactions: payments,
        pagination,
        meta: pagination,
      });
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
