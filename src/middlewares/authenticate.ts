import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";
import { type NextFunction, type Request, type Response } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.ts";
import { env } from "../config/env.ts";
import { AppError } from "../utils/app-error.ts";
import { COLLECTIONS } from "../utils/constants.ts";

export type UserRole = "patient" | "operator" | "admin";

export type AuthUser = {
  id: string;
  role: UserRole;
  isBlocked: boolean;
  email?: string;
  name?: string;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

type JwtHeader = {
  alg?: string;
  kid?: string;
  typ?: string;
};

type JwtPayload = {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  [key: string]: unknown;
};

type Jwk = JsonWebKey & {
  kid?: string;
  alg?: string;
  crv?: string;
  kty?: string;
};

type JwksResponse = { keys?: Jwk[] };

type CachedJwks = {
  keys: Jwk[];
  fetchedAt: number;
};

const JWKS_CACHE_MS = 5 * 60 * 1000;
let jwksCache: CachedJwks | null = null;

function unauthorized(message = "Unauthorized"): AppError {
  return new AppError(401, message);
}

function getBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.trim()) {
    throw unauthorized("Missing authorization token");
  }

  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== "bearer" || !token || rest.length > 0) {
    throw unauthorized("Invalid authorization header format");
  }
  return token;
}

function decodeJwtPart<T>(part: string, label: string): T {
  try {
    const json = Buffer.from(part, "base64url").toString("utf8");
    return JSON.parse(json) as T;
  } catch {
    throw unauthorized(`Invalid token ${label}`);
  }
}

function getExpectedIssuers(): string[] {
  const candidates = [env.betterAuthUrl, process.env.BETTER_AUTH_URL, process.env.NEXT_PUBLIC_APP_URL]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().replace(/\/+$/, ""));
  return [...new Set(candidates)];
}

function getJwksUrl(): string {
  // Better Auth default base path is /api/auth and JWT plugin default JWKS path is /jwks.
  const base = env.betterAuthUrl.replace(/\/+$/, "");
  return `${base}/api/auth/jwks`;
}

function normalizeJwk(doc: Record<string, unknown>): Jwk | null {
  const publicKeyRaw = doc.publicKey;
  let publicKey: Jwk | null = null;

  if (typeof publicKeyRaw === "string") {
    try {
      publicKey = JSON.parse(publicKeyRaw) as Jwk;
    } catch {
      return null;
    }
  } else if (publicKeyRaw && typeof publicKeyRaw === "object") {
    publicKey = publicKeyRaw as Jwk;
  }

  if (!publicKey || typeof publicKey !== "object") return null;

  const id =
    (typeof doc.id === "string" && doc.id) ||
    (doc._id instanceof ObjectId ? doc._id.toString() : typeof doc._id === "string" ? doc._id : undefined);

  return {
    ...publicKey,
    kid: typeof publicKey.kid === "string" ? publicKey.kid : id,
    alg: typeof doc.alg === "string" ? doc.alg : publicKey.alg,
    crv: typeof doc.crv === "string" ? doc.crv : publicKey.crv,
  };
}

async function getJwksFromDb(): Promise<Jwk[]> {
  try {
    const db = getDB();
    const docs = await db
      .collection("jwks")
      .find({}, { projection: { publicKey: 1, alg: 1, crv: 1, id: 1 } })
      .toArray();

    return docs
      .map((doc) => normalizeJwk(doc as Record<string, unknown>))
      .filter((key): key is Jwk => Boolean(key?.kid));
  } catch {
    return [];
  }
}

async function getJwksFromAuthServer(): Promise<Jwk[]> {
  const response = await fetch(getJwksUrl(), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    return [];
  }

  const body = (await response.json()) as JwksResponse;
  return Array.isArray(body?.keys) ? body.keys : [];
}

async function getJwks(): Promise<Jwk[]> {
  if (jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_CACHE_MS) {
    return jwksCache.keys;
  }

  // Prefer local DB JWKS (same source used by Better Auth in this deployment).
  const dbKeys = await getJwksFromDb();
  const keys = dbKeys.length > 0 ? dbKeys : await getJwksFromAuthServer();

  if (keys.length === 0) {
    throw unauthorized("Unable to verify authentication token");
  }

  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

function assertJwtClaims(payload: JwtPayload): void {
  const now = Math.floor(Date.now() / 1000);

  if (typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw unauthorized("Invalid token payload");
  }

  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw unauthorized("Invalid token expiration");
  }
  if (payload.exp <= now) {
    throw unauthorized("Token expired");
  }

  if (typeof payload.nbf === "number" && payload.nbf > now + 30) {
    throw unauthorized("Token is not active");
  }

  const expectedIssuers = getExpectedIssuers();
  if (typeof payload.iss === "string" && expectedIssuers.length > 0 && !expectedIssuers.includes(payload.iss.replace(/\/+$/, ""))) {
    throw unauthorized("Invalid token issuer");
  }

  if (payload.aud !== undefined) {
    const expectedAudiences = expectedIssuers;
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const hasValidAudience = audiences.some(
      (aud) => typeof aud === "string" && (expectedAudiences.length === 0 || expectedAudiences.includes(aud.replace(/\/+$/, ""))),
    );
    if (!hasValidAudience) {
      throw unauthorized("Invalid token audience");
    }
  }
}

function verifyJwtSignature(token: string, header: JwtHeader, payloadPart: string, headerPart: string, jwk: Jwk): JwtPayload {
  if (header.alg !== "EdDSA") {
    // Current Better Auth config uses EdDSA (Ed25519). Reject unexpected algorithms.
    throw unauthorized("Unsupported token algorithm");
  }
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw unauthorized("Invalid token signing key");
  }

  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const data = Buffer.from(`${headerPart}.${payloadPart}`);
  const signature = Buffer.from(token.split(".")[2] ?? "", "base64url");
  if (signature.length === 0) {
    throw unauthorized("Invalid token signature");
  }

  const valid = verifySignature(null, data, publicKey, signature);
  if (!valid) {
    throw unauthorized("Invalid token signature");
  }

  return decodeJwtPart<JwtPayload>(payloadPart, "payload");
}

async function verifyBearerJwt(token: string): Promise<JwtPayload> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw unauthorized("Invalid token format");
  }
  const [headerPart, payloadPart] = parts;
  const header = decodeJwtPart<JwtHeader>(headerPart, "header");

  if (!header.kid || typeof header.kid !== "string") {
    throw unauthorized("Invalid token header");
  }

  const keys = await getJwks();
  const jwk = keys.find((key) => key.kid === header.kid);
  if (!jwk) {
    // Key rotation/cache staleness fallback.
    jwksCache = null;
    const refreshedKeys = await getJwks();
    const refreshed = refreshedKeys.find((key) => key.kid === header.kid);
    if (!refreshed) {
      throw unauthorized("Invalid token key");
    }
    const payload = verifyJwtSignature(token, header, payloadPart, headerPart, refreshed);
    assertJwtClaims(payload);
    return payload;
  }

  const payload = verifyJwtSignature(token, header, payloadPart, headerPart, jwk);
  assertJwtClaims(payload);
  return payload;
}

function toAuthUser(doc: Record<string, unknown>): AuthUser {
  const id = doc._id instanceof ObjectId ? doc._id.toString() : typeof doc._id === "string" ? doc._id : null;
  const role = doc.role;
  const isBlocked = doc.isBlocked === true;

  if (!id || (role !== "patient" && role !== "operator" && role !== "admin")) {
    throw unauthorized("Unauthorized");
  }

  return {
    id,
    role,
    isBlocked,
    email: typeof doc.email === "string" ? doc.email : undefined,
    name: typeof doc.name === "string" ? doc.name : undefined,
  };
}

async function findAuthUserById(userId: string): Promise<AuthUser> {
  const db = getDB();
  const objectId = ObjectId.isValid(userId) ? new ObjectId(userId) : null;

  // Better Auth is configured with modelName "users" in this project.
  const usersCollection = db.collection(COLLECTIONS.betterAuthUsersModel);
  let userDoc = objectId ? await usersCollection.findOne({ _id: objectId }) : null;
  if (!userDoc) {
    userDoc = await usersCollection.findOne({ id: userId } as never);
  }

  // Fallback for default Better Auth collection name if config differs.
  if (!userDoc) {
    const fallbackCollection = db.collection(COLLECTIONS.betterAuthUsers);
    userDoc = objectId ? await fallbackCollection.findOne({ _id: objectId }) : null;
    if (!userDoc) {
      userDoc = await fallbackCollection.findOne({ id: userId } as never);
    }
  }

  if (!userDoc) {
    throw unauthorized("Unauthorized");
  }

  return toAuthUser(userDoc as Record<string, unknown>);
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  let stage = "read-token";

  try {
    const token = getBearerToken(req);

    stage = "verify-jwt";
    const payload = await verifyBearerJwt(token);

    stage = "find-user";
    const user = await findAuthUserById(String(payload.sub));

    stage = "check-blocked-status";
    if (user.isBlocked) {
      next(new AppError(403, "Forbidden"));
      return;
    }

    req.user = user;
    next();
  } catch (error) {
    console.error("[AUTH DEBUG]", {
      stage,
      errorName: error instanceof Error ? error.name : "Unknown",
      errorMessage: error instanceof Error ? error.message : "Unknown error",
    });

    if (error instanceof AppError) {
      next(error);
      return;
    }

    next(unauthorized("Unauthorized"));
  }
}
export async function optionalAuthenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  if (!req.headers.authorization) {
    next();
    return;
  }
  await authenticate(req, _res, next);
}