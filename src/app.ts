import cors from "cors";
import express from "express";
import { env } from "./config/env";
import { errorHandler } from "./middlewares/error-handler";
import { notFound } from "./middlewares/not-found";
import { sendSuccess } from "./utils/api-response";
import { API_PREFIX } from "./utils/constants";

export const app = express();

app.use(
  cors({
    origin: env.clientUrl,
    credentials: true,
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const health = (_req: express.Request, res: express.Response) => {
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

app.get("/health", health);
app.get(`${API_PREFIX}/health`, health);

// Feature module routes will be mounted here under API_PREFIX.

app.use(notFound);
app.use(errorHandler);