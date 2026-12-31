import type { VercelRequest, VercelResponse } from "@vercel/node";

import { app } from "../src/app.ts";
import { connectDB } from "../src/config/db.ts";
import { validateEnv } from "../src/config/env.ts";

let initialization: Promise<void> | null = null;

async function initialize(): Promise<void> {
  if (!initialization) {
    initialization = (async () => {
      validateEnv();
      await connectDB();
    })().catch((error) => {
      initialization = null;
      throw error;
    });
  }

  await initialization;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  try {
    await initialize();
    app(req, res);
  } catch (error) {
    console.error("[caresync-server] Serverless initialization failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}