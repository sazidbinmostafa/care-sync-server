import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { userController } from "./user.controller.ts";

export const userRouter = Router();

// All user-module endpoints require a verified JWT and non-blocked DB account.
userRouter.use(authenticate);

// Patient-only saved specialists (identity derived from req.user, never params/body).
userRouter.get("/me/saved-doctors", authorize("patient"), userController.getSavedDoctors);
userRouter.put("/me/saved-doctors/:doctorId", authorize("patient"), userController.saveDoctor);
userRouter.delete(
  "/me/saved-doctors/:doctorId",
  authorize("patient"),
  userController.removeSavedDoctor,
);

userRouter.get("/me", userController.getMyProfile);
userRouter.patch("/me", userController.updateMyProfile);
