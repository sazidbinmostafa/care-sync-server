import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { paymentController } from "./payment.controller.ts";

export const paymentRouter = Router();

paymentRouter.get("/config", paymentController.getConfig);
paymentRouter.get("/my", authenticate, authorize("patient"), paymentController.listMine);
paymentRouter.get(
  "/operator",
  authenticate,
  authorize("operator"),
  paymentController.listOperator,
);

// Root list stays admin-only (existing oversight contract).
paymentRouter.get("/", authenticate, authorize("admin"), paymentController.listAdminPayments);

// Detail: admin any; patient own; operator own doctor profile's (enforced in service).
paymentRouter.get("/:paymentId", authenticate, paymentController.getById);
