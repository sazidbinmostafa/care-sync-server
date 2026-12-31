import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { appointmentController } from "./appointment.controller.ts";

export const appointmentRouter = Router();

// Specific collection/role routes must precede "/:id".
appointmentRouter.get(
  "/my",
  authenticate,
  authorize("patient"),
  appointmentController.listMine,
);
appointmentRouter.get(
  "/operator",
  authenticate,
  authorize("operator"),
  appointmentController.listOperator,
);
appointmentRouter.get(
  "/admin",
  authenticate,
  authorize("admin"),
  appointmentController.listAdmin,
);

// Root list remains admin-only (existing admin oversight contract).
appointmentRouter.get("/", authenticate, authorize("admin"), appointmentController.listAdmin);

// Patient booking (status/paymentStatus derived server-side as pending/unpaid).
appointmentRouter.post("/", authenticate, authorize("patient"), appointmentController.book);

// Ownership-scoped status transitions.
appointmentRouter.patch(
  "/:id/cancel",
  authenticate,
  authorize("patient"),
  appointmentController.cancel,
);
appointmentRouter.post(
  "/:id/cancel",
  authenticate,
  authorize("patient"),
  appointmentController.cancel,
);
appointmentRouter.patch(
  "/:id/status",
  authenticate,
  authorize("operator"),
  appointmentController.updateStatus,
);
appointmentRouter.post(
  "/:id/status",
  authenticate,
  authorize("operator"),
  appointmentController.updateStatus,
);
appointmentRouter.patch(
  "/:id/confirm",
  authenticate,
  authorize("operator"),
  appointmentController.confirm,
);
appointmentRouter.patch(
  "/:id/reject",
  authenticate,
  authorize("operator"),
  appointmentController.reject,
);
appointmentRouter.patch(
  "/:id/complete",
  authenticate,
  authorize("operator"),
  appointmentController.complete,
);

// Detail: admin any appointment; patient own; operator own doctor profile's (checked in service).
appointmentRouter.get("/:id", authenticate, appointmentController.getById);
