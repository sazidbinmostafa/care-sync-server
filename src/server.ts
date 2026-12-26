import { app } from "./app";
import { assertRequiredEnvForRuntime } from "./config/env";
import { env } from "./config/env";

async function bootstrap(): Promise<void> {
  assertRequiredEnvForRuntime();

  // Database connection is intentionally deferred until DB-backed features are implemented.
  // Call connectDb() here once MONGODB_URI is configured.

  app.listen(env.port, () => {
    console.log(`[caresync-server] listening on http://localhost:${env.port}`);
  });
}

bootstrap().catch((error) => {
  console.error("[caresync-server] startup failed", error);
  process.exit(1);
});