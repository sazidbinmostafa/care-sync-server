import cors from "cors";
import express from "express";
import { env } from "./config/env.ts";
import { connectDB } from "./config/db.ts";
import { authenticate } from "./middlewares/authenticate.ts";
import { errorHandler } from "./middlewares/error-handler.ts";
import { notFound } from "./middlewares/not-found.ts";
import { adminRouter } from "./modules/admin/admin.routes.ts";
import { analyticsRouter } from "./modules/analytics/analytics.routes.ts";
import { appointmentRouter } from "./modules/appointments/appointment.routes.ts";
import { assistantRouter } from "./modules/assistant/assistant.routes.ts";
import { departmentRouter } from "./modules/departments/department.routes.ts";
import { doctorRouter } from "./modules/doctors/doctor.routes.ts";
import { paymentRouter } from "./modules/payments/payment.routes.ts";
import { reviewRouter } from "./modules/reviews/review.routes.ts";
import { slotRouter } from "./modules/slots/slot.routes.ts";
import { userRouter } from "./modules/users/user.routes.ts";
import { sendSuccess } from "./utils/api-response.ts";
import { API_PREFIX } from "./utils/constants.ts";

export const app = express();

app.use(
  cors({
    origin: env.clientUrl,
    credentials: true,
    exposedHeaders: ["Content-Disposition"],
  }),
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Ensure MongoDB is connected before processing requests.
app.use(async (_req, _res, next) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    next(error);
  }
});

const healthCheck = (_req: express.Request, res: express.Response) => {
  res.status(200).json(
    sendSuccess(
      {
        service: "caresync-server",
        status: "ok",
        timestamp: new Date().toISOString(),
      },
      "CareSync API is running",
    ),
  );
};

app.get("/", healthCheck);
app.get("/health", healthCheck);
app.get(`${API_PREFIX}/health`, healthCheck);
app.get(API_PREFIX, healthCheck);

// Auth verification endpoint.
app.get(`${API_PREFIX}/auth/me`, authenticate, (req, res) => {
  res.status(200).json(sendSuccess({ user: req.user }, "Authenticated user"));
});

app.use(`${API_PREFIX}/users`, userRouter);
app.use(`${API_PREFIX}/departments`, departmentRouter);
app.use(`${API_PREFIX}/doctors`, doctorRouter);
app.use(`${API_PREFIX}/slots`, slotRouter);
app.use(`${API_PREFIX}/admin`, adminRouter);
app.use(`${API_PREFIX}/analytics`, analyticsRouter);
app.use(`${API_PREFIX}/appointments`, appointmentRouter);
app.use(`${API_PREFIX}/payments`, paymentRouter);
app.use(`${API_PREFIX}/assistant`, assistantRouter);

app.use(API_PREFIX, reviewRouter);

app.use(notFound);
app.use(errorHandler);

export default app;
