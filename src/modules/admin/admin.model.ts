import {
  ObjectId,
  type ClientSession,
  type Collection,
  type Filter,
  type Sort,
} from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

/**
 * Explicit allowlist of user fields safe for admin views.
 * Better Auth manages `users`; password hashes live in `account`, tokens/secrets
 * must never be returned or modified here.
 */
export const SAFE_USER_PROJECTION = {
  _id: 1,
  id: 1,
  name: 1,
  email: 1,
  emailVerified: 1,
  image: 1,
  phone: 1,
  role: 1,
  isBlocked: 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

export type SafeUserDocument = {
  _id: ObjectId | string;
  id?: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
  image?: string | null;
  phone?: string;
  role?: string;
  isBlocked?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

export type UserListFilter = {
  search?: string;
  role?: "patient" | "operator" | "admin";
  isBlocked?: boolean;
  emailVerified?: boolean;
};

type LockDocument = {
  _id: string;
  touchedAt: Date;
};

type SessionRecord = {
  _id: ObjectId;
  userId?: ObjectId | string;
};

const ADMIN_GUARD_LOCK_ID = "admin-active-admin-guard";

function getPrimaryUsersCollection(): Collection<SafeUserDocument> {
  return getDB().collection<SafeUserDocument>(COLLECTIONS.betterAuthUsersModel);
}

function getFallbackUsersCollection(): Collection<SafeUserDocument> {
  return getDB().collection<SafeUserDocument>(COLLECTIONS.betterAuthUsers);
}

function getSessionsCollection(): Collection<SessionRecord> {
  return getDB().collection<SessionRecord>(COLLECTIONS.betterAuthSessions);
}

function getLocksCollection(): Collection<LockDocument> {
  return getDB().collection<LockDocument>("caresyncLocks");
}

function buildUserIdFilter(userId: string): Filter<SafeUserDocument> {
  const filters: Filter<SafeUserDocument>[] = [{ id: userId }];
  if (ObjectId.isValid(userId)) {
    filters.push({ _id: new ObjectId(userId) });
  }
  return { $or: filters };
}

function buildSafeUserFilter(filter: UserListFilter): Filter<SafeUserDocument> {
  const query: Filter<SafeUserDocument>[] = [];
  if (filter.search) {
    const regex = { $regex: filter.search, $options: "i" };
    query.push({ $or: [{ name: regex }, { email: regex }] });
  }
  if (filter.role) {
    query.push({ role: filter.role });
  }
  if (typeof filter.isBlocked === "boolean") {
    query.push(filter.isBlocked ? { isBlocked: true } : { isBlocked: { $ne: true } });
  }
  if (typeof filter.emailVerified === "boolean") {
    query.push({ emailVerified: filter.emailVerified });
  }
  return query.length > 0 ? { $and: query } : {};
}

function sessionOptions(session?: ClientSession) {
  return session ? { session } : {};
}

function isTransientConcurrencyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const err = error as {
    code?: unknown;
    errorLabels?: unknown;
    message?: unknown;
    cause?: unknown;
  };

  const labels = Array.isArray(err.errorLabels) ? err.errorLabels : [];
  if (
    labels.includes("TransientTransactionError") ||
    labels.includes("UnknownTransactionCommitResult")
  ) {
    return true;
  }
  if (err.code === 112 || err.code === 251) return true;
  if (typeof err.message === "string" && err.message.includes("WriteConflict")) return true;

  return isTransientConcurrencyError(err.cause);
}

function isTransactionsUnsupportedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const err = error as { code?: unknown; message?: unknown };
  if (err.code === 20) return true;
  return (
    typeof err.message === "string" &&
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(err.message)
  );
}

// Fair in-process FIFO mutex so concurrent requests in this server never interleave.
let adminMutationQueue: Promise<void> = Promise.resolve();

async function withInProcessAdminMutex<T>(work: () => Promise<T>): Promise<T> {
  const previous = adminMutationQueue;
  let release!: () => void;
  adminMutationQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

export const adminModel = {
  async findUsers(
    filter: UserListFilter,
    options: { skip: number; limit: number; sort: Sort },
  ): Promise<SafeUserDocument[]> {
    const mongoFilter = buildSafeUserFilter(filter);
    return getPrimaryUsersCollection()
      .find(mongoFilter, { projection: SAFE_USER_PROJECTION })
      .sort(options.sort)
      .skip(options.skip)
      .limit(options.limit)
      .toArray();
  },

  async countUsers(filter: UserListFilter): Promise<number> {
    return getPrimaryUsersCollection().countDocuments(buildSafeUserFilter(filter));
  },

  async findSafeUserById(
    userId: string,
    session?: ClientSession,
  ): Promise<SafeUserDocument | null> {
    const doc = await getPrimaryUsersCollection().findOne(
      buildUserIdFilter(userId),
      { projection: SAFE_USER_PROJECTION, ...sessionOptions(session) },
    );
    if (doc) return doc;
    return getFallbackUsersCollection().findOne(
      buildUserIdFilter(userId),
      { projection: SAFE_USER_PROJECTION, ...sessionOptions(session) },
    );
  },

  async countActiveAdmins(session?: ClientSession): Promise<number> {
    return getPrimaryUsersCollection().countDocuments(
      { role: "admin", isBlocked: { $ne: true } },
      sessionOptions(session),
    );
  },

  /**
   * Runs a critical admin mutation inside a serialized transaction.
   * A shared lock document is written first so cross-process writers conflict and
   * retry on a fresh snapshot rather than both passing last-admin checks (write-skew).
   * Business AppErrors abort the transaction immediately without retrying.
   */
  async runSerializedAdminGuardTransaction<T>(
    work: (session?: ClientSession) => Promise<T>,
  ): Promise<T> {
    return withInProcessAdminMutex(async () => {
      // Ensure the shared lock document exists outside any transaction so that
      // concurrent transactions never race on an upsert insert.
      try {
        await getLocksCollection().updateOne(
          { _id: ADMIN_GUARD_LOCK_ID },
          { $setOnInsert: { touchedAt: new Date() } },
          { upsert: true },
        );
      } catch (error) {
        if (!(typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000)) {
          throw error;
        }
      }

      const client = getDB().client;
      const maxAttempts = 25;
      let lastError: unknown;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const session = client.startSession();
        try {
          let output: T | undefined;
          await session.withTransaction(async () => {
            await getLocksCollection().updateOne(
              { _id: ADMIN_GUARD_LOCK_ID },
              { $set: { touchedAt: new Date() } },
              { session },
            );
            output = await work(session);
          });
          return output as T;
        } catch (error) {
          lastError = error;
          if (error instanceof AppError) {
            throw error;
          }
          if (isTransactionsUnsupportedError(error)) {
            return work(undefined);
          }
          if (isTransientConcurrencyError(error) && attempt < maxAttempts - 1) {
            await new Promise((resolve) => setTimeout(resolve, Math.min(5 * (attempt + 1), 50)));
            continue;
          }
          throw error;
        } finally {
          await session.endSession();
        }
      }
      throw lastError;
    });
  },

  async setUserBlocked(
    targetId: ObjectId,
    isBlocked: boolean,
    session?: ClientSession,
  ): Promise<SafeUserDocument | null> {
    // Only ever touch isBlocked + updatedAt. Never touch Better Auth identity fields.
    return getPrimaryUsersCollection().findOneAndUpdate(
      { _id: targetId },
      { $set: { isBlocked, updatedAt: new Date() } },
      { returnDocument: "after", projection: SAFE_USER_PROJECTION, ...sessionOptions(session) },
    );
  },

  async setUserRole(
    targetId: ObjectId,
    role: "patient" | "operator" | "admin",
    session?: ClientSession,
  ): Promise<SafeUserDocument | null> {
    // Only ever touch role + updatedAt. Never touch isBlocked or identity fields.
    return getPrimaryUsersCollection().findOneAndUpdate(
      { _id: targetId },
      { $set: { role, updatedAt: new Date() } },
      { returnDocument: "after", projection: SAFE_USER_PROJECTION, ...sessionOptions(session) },
    );
  },

  /**
   * Revokes Better Auth sessions so already-issued session cookies stop working.
   * Never touches `account` (password hashes/credentials) or identity fields.
   */
  async revokeUserSessions(
    targetId: ObjectId,
    userIdString: string,
    session?: ClientSession,
  ): Promise<void> {
    const userRefs: Array<ObjectId | string> = [targetId, userIdString, targetId.toString()];
    await getSessionsCollection().deleteMany(
      { userId: { $in: userRefs } } as Filter<SessionRecord>,
      sessionOptions(session),
    );
  },
};
