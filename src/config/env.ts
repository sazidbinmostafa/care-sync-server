import "dotenv/config";

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 5000),
  clientUrl: process.env.CLIENT_URL ?? "http://localhost:3000",
  mongoUri: process.env.MONGODB_URI ?? "",
  databaseName: process.env.DATABASE_NAME ?? "CareSync",
  // Auth Choice A: Better Auth runs on frontend; backend verifies signed JWT/API tokens.
  betterAuthSecret: process.env.BETTER_AUTH_SECRET ?? "",
  betterAuthUrl: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  sslStoreId: process.env.SSL_STORE_ID ?? "",
  sslStorePassword: process.env.SSL_STORE_PASSWORD ?? "",
  sslIsLive: process.env.SSL_IS_LIVE === "true",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
};

export function assertRequiredEnvForRuntime(): void {
  // Keep startup flexible for early scaffolding; enforce strictly per feature.
  // When auth-protected API routes are enabled, require BETTER_AUTH_SECRET.
}