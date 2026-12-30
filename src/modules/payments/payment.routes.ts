import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { paymentController } from "./payment.controller.ts";

export const paymentRouter = Router();

// Admin-only read views of payment transactions (payment processing lives in Prompt 12).
paymentRouter.get("/", authenticate, authorize("admin"), paymentController.listAdminPayments);
paymentRouter.get(
  "/:paymentId",
  authenticate,
  authorize("admin"),
  paymentController.getAdminPaymentById,
);
