import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { appointmentController } from "./appointment.controller.ts";

export const appointmentRouter = Router();

// Admin-only appointment oversight (no status transitions are exposed here).
// Patient booking/review routes are mounted by their respective modules.
appointmentRouter.get(
  "/admin",
  authenticate,
  authorize("admin"),
  appointmentController.listAdmin,
);
appointmentRouter.get("/", authenticate, authorize("admin"), appointmentController.listAdmin);
appointmentRouter.get(
  "/:id",
  authenticate,
  authorize("admin"),
  appointmentController.getAdminById,
);
