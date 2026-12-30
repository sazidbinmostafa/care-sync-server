import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { slotController } from "./slot.controller.ts";

export const slotRouter = Router();

// Public available slots for approved, active doctors only (static prefixes before /:id).
slotRouter.get("/doctor/:doctorId", slotController.listPublicDoctorSlots);
slotRouter.get("/public/:doctorId", slotController.listPublicDoctorSlots);
slotRouter.get("/available/:doctorId", slotController.listPublicDoctorSlots);

// Operator's own slot listing (all statuses), protected from /:id collisions.
slotRouter.get("/my", authenticate, authorize("operator"), slotController.listMySlots);
slotRouter.get("/me", authenticate, authorize("operator"), slotController.listMySlots);
slotRouter.get("/", authenticate, authorize("operator"), slotController.listMySlots);

// Operator schedule management.
slotRouter.post("/", authenticate, authorize("operator"), slotController.createMySlot);

slotRouter.patch(
  "/:id/block",
  authenticate,
  authorize("operator"),
  slotController.blockMySlot,
);
slotRouter.post(
  "/:id/block",
  authenticate,
  authorize("operator"),
  slotController.blockMySlot,
);
slotRouter.patch(
  "/:id/unblock",
  authenticate,
  authorize("operator"),
  slotController.unblockMySlot,
);
slotRouter.post(
  "/:id/unblock",
  authenticate,
  authorize("operator"),
  slotController.unblockMySlot,
);

slotRouter.get("/:id", authenticate, slotController.getById);
slotRouter.patch("/:id", authenticate, authorize("operator"), slotController.updateMySlot);
slotRouter.put("/:id", authenticate, authorize("operator"), slotController.updateMySlot);
slotRouter.delete("/:id", authenticate, authorize("operator"), slotController.deleteMySlot);
