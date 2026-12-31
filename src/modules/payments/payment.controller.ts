import { type NextFunction, type Request, type Response } from "express";
import { env } from "../../config/env.ts";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { paymentService } from "./payment.service.ts";

function callbackPayload(req: Request): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  if (req.query && typeof req.query === "object") {
    for (const [k, v] of Object.entries(req.query)) {
      merged[k] = Array.isArray(v) ? v[0] : v;
    }
  }
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    Object.assign(merged, req.body);
  }
  return merged;
}

function buildClientRedirect(
  outcome: "paid" | "failed" | "cancelled" | "invalid",
  params: { tranId?: string; appointmentId?: string; paymentId?: string },
): string {
  const base = env.clientUrl.replace(/\/+$/, "");
  const url = new URL(`${base}/dashboard/patient/payments`);
  url.searchParams.set("payment", outcome);
  if (params.tranId) url.searchParams.set("tran_id", params.tranId);
  if (params.appointmentId) url.searchParams.set("appointmentId", params.appointmentId);
  if (params.paymentId) url.searchParams.set("paymentId", params.paymentId);
  return url.toString();
}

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

  async initiate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const result = await paymentService.initiatePayment(user, req.body);
      res.status(200).json(sendSuccess(result, "Payment session initiated"));
    } catch (error) {
      next(error);
    }
  },

  async callbackSuccess(req: Request, res: Response): Promise<void> {
    try {
      const result = await paymentService.verifyAndFinalizeCallback(
        "success",
        callbackPayload(req),
      );
      res.redirect(
        303,
        buildClientRedirect(result.outcome, {
          tranId: result.transactionId,
          appointmentId: result.appointmentId,
          paymentId: result.paymentId,
        }),
      );
    } catch {
      res.redirect(303, buildClientRedirect("failed", {}));
    }
  },

  async callbackFail(req: Request, res: Response): Promise<void> {
    try {
      const result = await paymentService.verifyAndFinalizeCallback(
        "fail",
        callbackPayload(req),
      );
      res.redirect(
        303,
        buildClientRedirect(result.outcome, {
          tranId: result.transactionId,
          appointmentId: result.appointmentId,
          paymentId: result.paymentId,
        }),
      );
    } catch {
      res.redirect(303, buildClientRedirect("failed", {}));
    }
  },

  async callbackCancel(req: Request, res: Response): Promise<void> {
    try {
      const result = await paymentService.verifyAndFinalizeCallback(
        "cancel",
        callbackPayload(req),
      );
      res.redirect(
        303,
        buildClientRedirect(result.outcome, {
          tranId: result.transactionId,
          appointmentId: result.appointmentId,
          paymentId: result.paymentId,
        }),
      );
    } catch {
      res.redirect(303, buildClientRedirect("cancelled", {}));
    }
  },

  async callbackIpn(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await paymentService.verifyAndFinalizeCallback(
        "ipn",
        callbackPayload(req),
      );
      res.status(200).json(sendSuccess(result, result.message));
    } catch (error) {
      next(error);
    }
  },

  async downloadInvoice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const { buffer, filename } = await paymentService.generateInvoicePdfForActor(
        { id: user.id, role: user.role },
        String(req.params.paymentId ?? ""),
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", String(buffer.length));
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).end(buffer);
    } catch (error) {
      next(error);
    }
  },
};
