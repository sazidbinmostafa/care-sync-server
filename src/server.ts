import { app } from "./app.ts";
import { connectDB, disconnectDB } from "./config/db.ts";
import { env, validateEnv } from "./config/env.ts";

async function bootstrap(): Promise<void> {
  validateEnv();

  // Connect to MongoDB before accepting HTTP requests.
  await connectDB();
  console.log(`[caresync-server] connected to MongoDB database "${env.database}"`);

  const server = app.listen(env.port, () => {
    console.log(`[caresync-server] listening on http://localhost:${env.port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[caresync-server] received ${signal}, shutting down`);
    server.close(async () => {
      try {
        await disconnectDB();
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

export default app;