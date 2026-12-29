import cors from "cors";
import express from "express";
import { env } from "./config/env.ts";
import { authenticate } from "./middlewares/authenticate.ts";
import { errorHandler } from "./middlewares/error-handler.ts";
import { notFound } from "./middlewares/not-found.ts";
import { sendSuccess } from "./utils/api-response.ts";
import { API_PREFIX } from "./utils/constants.ts";

export const app = express();

app.use(
  cors({
    origin: env.clientUrl,
    credentials: true,
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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

// Auth verification endpoint (protected by signed JWT bearer token + current DB user check).
app.get(`${API_PREFIX}/auth/me`, authenticate, (req, res) => {
  res.status(200).json(sendSuccess({ user: req.user }, "Authenticated user"));
});

// Feature module routes will be mounted here under API_PREFIX.

app.use(notFound);
app.use(errorHandler);