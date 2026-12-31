import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { authorize } from "../../middlewares/authorize.ts";
import { reviewController } from "./review.controller.ts";

// Review endpoints mounted under API_PREFIX with explicit resource paths.
export const reviewRouter = Router();

// Patient-only review creation nested under appointments.
reviewRouter.post(
  "/appointments/:appointmentId/reviews",
  authenticate,
  authorize("patient"),
  reviewController.createReview,
);

// Public recent reviews across verified, active doctors.
reviewRouter.get("/reviews", reviewController.listRecentPublic);

// Public paginated reviews for a doctor.
reviewRouter.get("/doctors/:doctorId/reviews", reviewController.listDoctorReviews);
