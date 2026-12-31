import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { analyticsController } from "./analytics.controller.ts";

export const analyticsRouter = Router();

analyticsRouter.get("/public", analyticsController.getPublicStats);

analyticsRouter.get(
  "/operator",
  authenticate,
  authorize("operator"),
  analyticsController.getOperatorAnalytics,
);

analyticsRouter.get(
  "/admin",
  authenticate,
  authorize("admin"),
  analyticsController.getAdminAnalytics,
);
