import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { doctorController } from "./doctor.controller.ts";

export const doctorRouter = Router();

// Public discovery and featured endpoints (registered before /:id).
doctorRouter.get("/featured", doctorController.listFeatured);
doctorRouter.get("/featured-doctors", doctorController.listFeatured);

// Admin management endpoints.
doctorRouter.get("/admin", authenticate, authorize("admin"), doctorController.listAdmin);
doctorRouter.get("/admin/all", authenticate, authorize("admin"), doctorController.listAdmin);
doctorRouter.get("/admin/:id", authenticate, authorize("admin"), doctorController.getAdminById);

doctorRouter.patch("/:id/verify", authenticate, authorize("admin"), doctorController.verify);
doctorRouter.post("/:id/verify", authenticate, authorize("admin"), doctorController.verify);
doctorRouter.patch("/:id/approve", authenticate, authorize("admin"), doctorController.verify);
doctorRouter.post("/:id/approve", authenticate, authorize("admin"), doctorController.verify);

doctorRouter.patch("/:id/reject", authenticate, authorize("admin"), doctorController.reject);
doctorRouter.post("/:id/reject", authenticate, authorize("admin"), doctorController.reject);

doctorRouter.patch("/:id/suspend", authenticate, authorize("admin"), doctorController.suspend);
doctorRouter.post("/:id/suspend", authenticate, authorize("admin"), doctorController.suspend);

doctorRouter.patch("/:id/reactivate", authenticate, authorize("admin"), doctorController.reactivate);
doctorRouter.post("/:id/reactivate", authenticate, authorize("admin"), doctorController.reactivate);
doctorRouter.patch("/:id/activate", authenticate, authorize("admin"), doctorController.reactivate);

// Operator's own professional profile endpoints (before /:id).
doctorRouter.post("/profile", authenticate, authorize("operator"), doctorController.createMyProfile);
doctorRouter.post("/me", authenticate, authorize("operator"), doctorController.createMyProfile);
doctorRouter.post("/me/profile", authenticate, authorize("operator"), doctorController.createMyProfile);

doctorRouter.get("/me", authenticate, authorize("operator"), doctorController.getMyProfile);
doctorRouter.get("/profile", authenticate, authorize("operator"), doctorController.getMyProfile);
doctorRouter.get("/me/profile", authenticate, authorize("operator"), doctorController.getMyProfile);

doctorRouter.patch("/me", authenticate, authorize("operator"), doctorController.updateMyProfile);
doctorRouter.patch("/profile", authenticate, authorize("operator"), doctorController.updateMyProfile);
doctorRouter.patch("/me/profile", authenticate, authorize("operator"), doctorController.updateMyProfile);

// Public doctor listing, details, and public available slots for a doctor.
doctorRouter.get("/", doctorController.listPublic);
doctorRouter.get("/:id/slots", doctorController.listPublicDoctorSlots);
doctorRouter.get("/:id/available-slots", doctorController.listPublicDoctorSlots);
doctorRouter.get("/:id", doctorController.getPublicById);

// Operator create via root path and scoped updates by id (service enforces ownership).
doctorRouter.post("/", authenticate, authorize("operator"), doctorController.createMyProfile);
doctorRouter.patch("/:id", authenticate, authorize("operator", "admin"), doctorController.updateById);
