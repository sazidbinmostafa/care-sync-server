import { ObjectId } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { escapeRegex, hasControlCharacters } from "../../utils/helpers.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import {
  adminModel,
  type SafeUserDocument,
  type UserListFilter,
} from "./admin.model.ts";

const SUPPORTED_ROLES = ["patient", "operator", "admin"] as const;
type SupportedRole = (typeof SUPPORTED_ROLES)[number];

const ROLE_SET = new Set<string>(SUPPORTED_ROLES);

export type AdminUserDto = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  phone: string | null;
  role: string;
  isBlocked: boolean;
  status: "active" | "blocked";
  createdAt: string | null;
  updatedAt: string | null;
};

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function assertBodyObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("Request body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function firstString(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : undefined;
}

function parsePositiveInt(value: unknown, field: string, fallback: number, max: number): number {
  const raw = firstString(value);
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw badRequest(`${field} must be a positive integer`, { field });
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw badRequest(`${field} must be an integer between 1 and ${max}`, { field });
  }
  return parsed;
}

function parseBooleanParam(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  const raw = firstString(value);
  if (raw === undefined || raw.trim() === "") return undefined;
  if (raw.trim() === "true") return true;
  if (raw.trim() === "false") return false;
  throw badRequest(`${field} must be true or false`, { field });
}

export function validateUserIdParam(userId: unknown): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  if (!trimmed || trimmed.length > 128 || hasControlCharacters(trimmed)) {
    throw badRequest("A valid userId is required", { field: "userId" });
  }
  return trimmed;
}

function toIso(value: Date | undefined): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
}

function toAdminUserDto(doc: SafeUserDocument): AdminUserDto {
  const id = doc._id.toString();
  const isBlocked = doc.isBlocked === true;
  return {
    id,
    name: typeof doc.name === "string" ? doc.name : "",
    email: typeof doc.email === "string" ? doc.email : "",
    emailVerified: doc.emailVerified === true,
    image: typeof doc.image === "string" && doc.image ? doc.image : null,
    phone: typeof doc.phone === "string" && doc.phone ? doc.phone : null,
    role: typeof doc.role === "string" && doc.role ? doc.role : "patient",
    isBlocked,
    status: isBlocked ? "blocked" : "active",
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

function buildListFilter(query: Record<string, unknown>): UserListFilter {
  const filter: UserListFilter = {};

  const searchRaw = firstString(query.search) ?? firstString(query.q);
  if (searchRaw !== undefined && searchRaw.trim() !== "") {
    const search = searchRaw.trim();
    if (search.length > 100 || hasControlCharacters(search)) {
      throw badRequest("search must be at most 100 characters", { field: "search" });
    }
    filter.search = escapeRegex(search);
  }

  const roleRaw = firstString(query.role);
  if (roleRaw !== undefined && roleRaw.trim() !== "" && roleRaw.trim() !== "all") {
    const role = roleRaw.trim();
    if (!ROLE_SET.has(role)) {
      throw badRequest("role must be one of patient, operator, admin", { field: "role" });
    }
    filter.role = role as SupportedRole;
  }

  const isBlockedDirect = parseBooleanParam(
    query.isBlocked !== undefined ? query.isBlocked : query.blocked,
    "isBlocked",
  );
  if (isBlockedDirect !== undefined) {
    filter.isBlocked = isBlockedDirect;
  }

  const statusRaw = firstString(query.status);
  if (statusRaw !== undefined && statusRaw.trim() !== "" && statusRaw.trim() !== "all") {
    const status = statusRaw.trim().toLowerCase();
    if (status !== "active" && status !== "blocked") {
      throw badRequest("status must be active or blocked", { field: "status" });
    }
    const fromStatus = status === "blocked";
    if (filter.isBlocked !== undefined && filter.isBlocked !== fromStatus) {
      throw badRequest("Conflicting isBlocked and status filters", { field: "status" });
    }
    filter.isBlocked = fromStatus;
  }

  const emailVerified = parseBooleanParam(query.emailVerified, "emailVerified");
  if (emailVerified !== undefined) {
    filter.emailVerified = emailVerified;
  }

  return filter;
}

function parseBlockedFromStatusBody(record: Record<string, unknown>): boolean {
  const hasIsBlocked = record.isBlocked !== undefined;
  const hasStatus = record.status !== undefined;
  const hasAction = record.action !== undefined;

  if (!hasIsBlocked && !hasStatus && !hasAction) {
    throw badRequest("Provide isBlocked (boolean) or status ('active' | 'blocked')", {
      field: "isBlocked",
    });
  }

  let derived: boolean | undefined;
  if (hasIsBlocked) {
    if (typeof record.isBlocked !== "boolean") {
      throw badRequest("isBlocked must be a boolean", { field: "isBlocked" });
    }
    derived = record.isBlocked;
  }

  if (hasStatus) {
    if (typeof record.status !== "string") {
      throw badRequest("status must be 'active' or 'blocked'", { field: "status" });
    }
    const status = record.status.trim().toLowerCase();
    const fromStatus = status === "blocked" ? true : status === "active" ? false : undefined;
    if (fromStatus === undefined) {
      throw badRequest("status must be 'active' or 'blocked'", { field: "status" });
    }
    if (derived !== undefined && derived !== fromStatus) {
      throw badRequest("Conflicting isBlocked and status values");
    }
    derived = fromStatus;
  }

  if (hasAction) {
    if (typeof record.action !== "string") {
      throw badRequest("action must be block, unblock, or reactivate", { field: "action" });
    }
    const action = record.action.trim().toLowerCase();
    const fromAction =
      action === "block"
        ? true
        : action === "unblock" || action === "reactivate" || action === "activate"
          ? false
          : undefined;
    if (fromAction === undefined) {
      throw badRequest("action must be block, unblock, or reactivate", { field: "action" });
    }
    if (derived !== undefined && derived !== fromAction) {
      throw badRequest("Conflicting status update values");
    }
    derived = fromAction;
  }

  return derived as boolean;
}

function getTargetObjectId(target: SafeUserDocument): ObjectId {
  const rawId = target._id;
  if (!(rawId instanceof ObjectId)) {
    throw new AppError(500, "User record identifier is invalid");
  }
  return rawId;
}

export const adminService = {
  async listUsers(rawQuery: Record<string, unknown>) {
    const query =
      rawQuery !== null && typeof rawQuery === "object" && !Array.isArray(rawQuery)
        ? rawQuery
        : {};
    const filter = buildListFilter(query);
    const page = parsePositiveInt(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveInt(query.limit, "limit", 20, 100);
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      adminModel.findUsers(filter, {
        skip,
        limit,
        sort: { createdAt: -1, _id: -1 },
      }),
      adminModel.countUsers(filter),
    ]);

    return {
      users: docs.map(toAdminUserDto),
      pagination: {
        page,
        limit,
        skip,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPrevPage: page > 1,
      },
    };
  },

  async getUserById(userIdParam: unknown) {
    const userId = validateUserIdParam(userIdParam);
    const doc = await adminModel.findSafeUserById(userId);
    if (!doc) {
      throw new AppError(404, "User not found");
    }
    const user = toAdminUserDto(doc);
    const profile = await doctorModel.findByUserId(user.id);
    return {
      ...user,
      doctorProfile: profile
        ? {
            id: profile._id.toString(),
            specialization: profile.specialization,
            department: profile.department,
            verificationStatus: profile.verificationStatus,
            status: profile.status,
            isActive: profile.isActive,
          }
        : null,
    };
  },

  async updateUserStatus(
    actor: { id: string; role: string },
    userIdParam: unknown,
    body: unknown,
  ) {
    const userId = validateUserIdParam(userIdParam);
    const record = assertBodyObject(body);
    const isBlocked = parseBlockedFromStatusBody(record);

    if (isBlocked && actor?.id && actor.id === userId) {
      throw badRequest("You cannot block your own administrator account");
    }

    const updated = await adminModel.runSerializedAdminGuardTransaction(async (session) => {
      const target = await adminModel.findSafeUserById(userId, session);
      if (!target) {
        throw new AppError(404, "User not found");
      }
      const targetOid = getTargetObjectId(target);
      const targetIdStr = targetOid.toString();
      const currentlyActive = target.isBlocked !== true;

      if (
        isBlocked &&
        target.role === "admin" &&
        currentlyActive
      ) {
        const activeAdmins = await adminModel.countActiveAdmins(session);
        if (activeAdmins <= 1) {
          throw badRequest("Cannot block the last active administrator");
        }
      }

      const doc = await adminModel.setUserBlocked(targetOid, isBlocked, session);
      if (!doc) {
        throw new AppError(404, "User not found");
      }

      if (isBlocked) {
        await adminModel.revokeUserSessions(targetOid, targetIdStr, session);
      }

      return doc;
    });

    return toAdminUserDto(updated);
  },

  async updateUserRole(
    userIdParam: unknown,
    body: unknown,
  ) {
    const userId = validateUserIdParam(userIdParam);
    const record = assertBodyObject(body);

    if (record.role === undefined || typeof record.role !== "string") {
      throw badRequest("role is required and must be a string", { field: "role" });
    }
    const role = record.role.trim();
    if (!ROLE_SET.has(role)) {
      throw badRequest("role must be one of patient, operator, admin", { field: "role" });
    }
    const nextRole = role as SupportedRole;

    const updated = await adminModel.runSerializedAdminGuardTransaction(async (session) => {
      const target = await adminModel.findSafeUserById(userId, session);
      if (!target) {
        throw new AppError(404, "User not found");
      }
      const targetOid = getTargetObjectId(target);
      const targetIdStr = targetOid.toString();

      if (target.role === "admin" && target.isBlocked !== true && nextRole !== "admin") {
        const activeAdmins = await adminModel.countActiveAdmins(session);
        if (activeAdmins <= 1) {
          throw badRequest("Cannot demote the last active administrator");
        }
      }

      const doc = await adminModel.setUserRole(targetOid, nextRole, session);
      if (!doc) {
        throw new AppError(404, "User not found");
      }

      if (target.role !== nextRole) {
        await adminModel.revokeUserSessions(targetOid, targetIdStr, session);
      }

      return doc;
    });

    return toAdminUserDto(updated);
  },
};
