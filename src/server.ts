import { app } from "./app.ts";
import { connectDB, disconnectDB } from "./config/db.ts";
import { env, validateEnv } from "./config/env.ts";

async function bootstrap(): Promise<void> {
  validateEnv();

  let dbConnected = false;
  if (env.mongoUri) {
    await connectDB();
    dbConnected = true;
    console.log(`[caresync-server] connected to MongoDB database "${env.database}"`);
  } else {
    console.warn("[caresync-server] MONGODB_URI is not configured; starting without database connection");
  }

  const server = app.listen(env.port, () => {
    console.log(`[caresync-server] listening on http://localhost:${env.port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[caresync-server] received ${signal}, shutting down`);
    server.close(async () => {
      try {
        if (dbConnected) {
          await disconnectDB();
        }
        process.exit(0);
      } catch (error) {
        console.error("[caresync-server] shutdown failed", error);
        process.exit(1);
      }
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((error) => {
  console.error("[caresync-server] startup failed", error);
  process.exit(1);
});