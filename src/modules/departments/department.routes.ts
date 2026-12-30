import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { departmentController } from "./department.controller.ts";

export const departmentRouter = Router();

// Public department listing and details (active departments only).
departmentRouter.get("/", departmentController.listPublic);
departmentRouter.get("/admin/all", authenticate, authorize("admin"), departmentController.listAdmin);
departmentRouter.get("/:id", departmentController.getPublic);

// Admin create, update, and deactivate operations.
departmentRouter.post("/", authenticate, authorize("admin"), departmentController.create);
departmentRouter.patch("/:id", authenticate, authorize("admin"), departmentController.update);
departmentRouter.put("/:id", authenticate, authorize("admin"), departmentController.update);

departmentRouter.patch(
  "/:id/deactivate",
  authenticate,
  authorize("admin"),
  departmentController.deactivate,
);
departmentRouter.post(
  "/:id/deactivate",
  authenticate,
  authorize("admin"),
  departmentController.deactivate,
);
departmentRouter.delete("/:id", authenticate, authorize("admin"), departmentController.deactivate);

departmentRouter.patch("/:id/activate", authenticate, authorize("admin"), departmentController.activate);
departmentRouter.post("/:id/activate", authenticate, authorize("admin"), departmentController.activate);
