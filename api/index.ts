import type { VercelRequest, VercelResponse } from "@vercel/node";

import { app } from "../src/app.ts";
import { connectDB } from "../src/config/db.ts";
import { validateEnv } from "../src/config/env.ts";

let initialization: Promise<void> | null = null;

async function initialize() {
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
) {
  try {
    await initialize();

    return app(req, res);
  } catch (error) {
    console.error("[caresync-server] Vercel initialization failed:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}