import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { paymentController } from "./payment.controller.ts";

export const paymentRouter = Router();

paymentRouter.get("/config", paymentController.getConfig);

// Payment initiation (patient only; amount/ownership derived strictly from DB).
paymentRouter.post("/initiate", authenticate, authorize("patient"), paymentController.initiate);
paymentRouter.post("/init", authenticate, authorize("patient"), paymentController.initiate);

// SSLCommerz server callbacks & IPN (never trust browser redirects without server validation).
paymentRouter.post("/callback/success", paymentController.callbackSuccess);
paymentRouter.get("/callback/success", paymentController.callbackSuccess);
paymentRouter.post("/callback/fail", paymentController.callbackFail);
paymentRouter.get("/callback/fail", paymentController.callbackFail);
paymentRouter.post("/callback/cancel", paymentController.callbackCancel);
paymentRouter.get("/callback/cancel", paymentController.callbackCancel);
paymentRouter.post("/callback/ipn", paymentController.callbackIpn);

paymentRouter.get("/my", authenticate, authorize("patient"), paymentController.listMine);
paymentRouter.get(
  "/operator",
  authenticate,
  authorize("operator"),
  paymentController.listOperator,
);

// Root list stays admin-only (existing oversight contract).
paymentRouter.get("/", authenticate, authorize("admin"), paymentController.listAdminPayments);

// Verified PDF invoice download (only for verified paid transactions, ownership-checked).
paymentRouter.get("/:paymentId/invoice", authenticate, paymentController.downloadInvoice);

// Detail: admin any; patient own; operator own doctor profile's (enforced in service).
paymentRouter.get("/:paymentId", authenticate, paymentController.getById);
