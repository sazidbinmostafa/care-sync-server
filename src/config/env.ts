import "dotenv/config";

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT value "${value}". Expected an integer between 1 and 65535.`);
  }
  return parsed;
}

function parseBoolean(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback;
  const normalized = value.toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Invalid boolean value "${value}". Expected true/false or 1/0.`);
}

const nodeEnv = readEnv("NODE_ENV") ?? "development";
const port = parsePort(readEnv("PORT"), 5000);
const clientUrl = readEnv("CLIENT_URL") ?? "http://localhost:3000";
const serverUrl = (readEnv("SERVER_URL") ?? `http://localhost:${port}`).replace(/\/+$/, "");
// Support both names: .env.example uses DATABASE_NAME; existing local .env may use DATABASE.
const database = readEnv("DATABASE_NAME") ?? readEnv("DATABASE") ?? "CareSync";

export const env = {
  nodeEnv,
  port,
  clientUrl,
  serverUrl,
  mongoUri: readEnv("MONGODB_URI") ?? "",
  database,
  // Auth Choice A: Better Auth runs on frontend; backend verifies signed JWT/API tokens.
  betterAuthSecret: readEnv("BETTER_AUTH_SECRET") ?? "",
  betterAuthUrl: readEnv("BETTER_AUTH_URL") ?? "http://localhost:3000",
  sslStoreId: readEnv("SSL_STORE_ID") ?? "",
  sslStorePassword: readEnv("SSL_STORE_PASSWORD") ?? "",
  sslIsLive: parseBoolean(readEnv("SSL_IS_LIVE"), false),
  geminiApiKey: readEnv("GEMINI_API_KEY") ?? "",
  geminiModel: readEnv("GEMINI_MODEL") ?? "gemini-3.5-flash-lite",
  groqApiKey: readEnv("GROQ_API_KEY") ?? "",
  // Production chat model verified at https://console.groq.com/docs/models
  groqModel: readEnv("GROQ_MODEL") ?? "openai/gpt-oss-120b",
} as const;

export function validateEnv(): void {
  const requiredVariables = [
    "MONGODB_URI",
    "CLIENT_URL",
  ] as const;

  const missing = requiredVariables.filter((name) => {
    return !readEnv(name);
  });

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }
}