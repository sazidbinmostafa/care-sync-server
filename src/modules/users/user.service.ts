import { ObjectId } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import {
  doctorModel,
  type DoctorProfileDocument,
} from "../doctors/doctor.model.ts";
import { toPublicDtosWithRatings } from "../doctors/doctor.service.ts";
import {
  savedDoctorModel,
  userModel,
  type ProfileUpdateFields,
  type SavedDoctorDocument,
  type UserDocument,
} from "./user.model.ts";

const NAME_MAX_LENGTH = 100;
const PHONE_MAX_LENGTH = 30;
const BIO_MAX_LENGTH = 1000;
const IMAGE_URL_MAX_LENGTH = 2048;

const EDITABLE_FIELD_MESSAGE = "Provide at least one editable field: name, phone, bio, or image.";

export type UserProfile = {
  id: string;
  name: string;
  email: string;
  role: string;
  phone: string;
  bio: string;
  image: string;
  imageUrl: string;
  emailVerified: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
};

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function assertNonEmptyUserId(userId: string): string {
  if (typeof userId !== "string" || !userId.trim()) {
    throw new AppError(401, "Unauthorized");
  }
  return userId.trim();
}

function hasControlCharacters(value: string, allowNewlines = false): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code === 127) return true;
    if (code < 32) {
      if (allowNewlines && (char === "\n" || char === "\r" || char === "\t")) continue;
      return true;
    }
  }
  return false;
}

function validateName(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("name must be a string", { field: "name" });
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw badRequest("name cannot be empty", { field: "name" });
  }
  if (trimmed.length > NAME_MAX_LENGTH) {
    throw badRequest(`name must be at most ${NAME_MAX_LENGTH} characters`, { field: "name" });
  }
  if (hasControlCharacters(trimmed)) {
    throw badRequest("name contains invalid characters", { field: "name" });
  }
  return trimmed;
}

function validatePhone(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("phone must be a string", { field: "phone" });
  }
  const trimmed = value.trim();
  if (!trimmed) return ""; // Empty string clears phone number.
  if (trimmed.length > PHONE_MAX_LENGTH) {
    throw badRequest(`phone must be at most ${PHONE_MAX_LENGTH} characters`, { field: "phone" });
  }
  if (!/^\+?[0-9()\-\s.]+$/.test(trimmed)) {
    throw badRequest("phone must be a valid phone number", { field: "phone" });
  }
  const digitCount = (trimmed.match(/\d/g) ?? []).length;
  if (digitCount < 6 || digitCount > 15) {
    throw badRequest("phone must contain between 6 and 15 digits", { field: "phone" });
  }
  return trimmed;
}

function validateBio(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("bio must be a string", { field: "bio" });
  }
  const trimmed = value.trim();
  if (trimmed.length > BIO_MAX_LENGTH) {
    throw badRequest(`bio must be at most ${BIO_MAX_LENGTH} characters`, { field: "bio" });
  }
  if (hasControlCharacters(trimmed, true)) {
    throw badRequest("bio contains invalid characters", { field: "bio" });
  }
  return trimmed;
}

function validateImageUrl(value: unknown, fieldLabel: string): string {
  if (typeof value !== "string") {
    throw badRequest(`${fieldLabel} must be a string URL`, { field: fieldLabel });
  }
  const trimmed = value.trim();
  if (!trimmed) return ""; // Empty string clears the profile image.

  if (trimmed.length > IMAGE_URL_MAX_LENGTH || hasControlCharacters(trimmed)) {
    throw badRequest("image must be a valid URL", { field: fieldLabel });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw badRequest("image must be a valid URL", { field: fieldLabel });
  }

  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    throw badRequest("image must be a valid http(s) image URL", { field: fieldLabel });
  }

  return trimmed;
}

/**
 * Validate and allowlist editable profile fields from untrusted request input.
 * Privileged/identity fields (role, isBlocked, email, _id, id, createdAt, etc.) are never read.
 */
function validateProfileUpdateInput(body: unknown): ProfileUpdateFields {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }

  const record = body as Record<string, unknown>;
  const fields: ProfileUpdateFields = {};

  if (record.name !== undefined) {
    fields.name = validateName(record.name);
  }
  if (record.phone !== undefined) {
    fields.phone = validatePhone(record.phone);
  }
  if (record.bio !== undefined) {
    fields.bio = validateBio(record.bio);
  }

  const hasImage = record.image !== undefined;
  const hasImageUrl = record.imageUrl !== undefined;
  if (hasImage && hasImageUrl) {
    if (typeof record.image !== "string" || record.image.trim() !== String(record.imageUrl).trim()) {
      throw badRequest("Provide a single profile image URL (image or imageUrl, not conflicting values)", {
        field: "image",
      });
    }
  }

  if (hasImage) {
    fields.image = validateImageUrl(record.image, "image");
  } else if (hasImageUrl) {
    fields.image = validateImageUrl(record.imageUrl, "imageUrl");
  }

  if (Object.keys(fields).length === 0) {
    throw badRequest(EDITABLE_FIELD_MESSAGE);
  }

  return fields;
}

function toIsoOrNull(value: Date | undefined): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

function toUserProfile(doc: UserDocument): UserProfile {
  const id =
    doc._id instanceof ObjectId
      ? doc._id.toString()
      : typeof doc.id === "string"
        ? doc.id
        : "";
  const image = typeof doc.image === "string" ? doc.image : "";

  return {
    id,
    name: typeof doc.name === "string" ? doc.name : "",
    email: typeof doc.email === "string" ? doc.email : "",
    role: typeof doc.role === "string" ? doc.role : "patient",
    phone: typeof doc.phone === "string" ? doc.phone : "",
    bio: typeof doc.bio === "string" ? doc.bio : "",
    image,
    imageUrl: image,
    emailVerified: doc.emailVerified === true,
    createdAt: toIsoOrNull(doc.createdAt),
    updatedAt: toIsoOrNull(doc.updatedAt),
  };
}

async function getActiveUserDocument(userId: string): Promise<UserDocument> {
  const doc = await userModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "User not found");
  }
  if (doc.isBlocked === true) {
    throw new AppError(403, "Forbidden");
  }
  return doc;
}

function assertPatientAccess(userId: string, role: string): void {
  assertNonEmptyUserId(userId);
  if (role !== "patient") {
    throw new AppError(403, "Only patients can manage saved specialists");
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Returns saved specialists with their corresponding public doctor information
 * and aggregated ratings. Saved entries whose doctor profile was deleted are
 * skipped safely instead of failing the request.
 */
async function listSavedDoctorDtos(patientId: string) {
  const entries = await savedDoctorModel.findByPatientId(patientId);
  if (entries.length === 0) return [];

  const objectIds = entries
    .map((entry) => entry.doctorId)
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const profilesById = new Map<string, DoctorProfileDocument>();
  if (objectIds.length > 0) {
    const profiles = await doctorModel.findMany(
      { _id: { $in: objectIds } },
      { limit: objectIds.length },
    );
    for (const profile of profiles) {
      profilesById.set(profile._id.toString(), profile);
    }
  }

  const resolved: Array<{ entry: SavedDoctorDocument; profile: DoctorProfileDocument }> = [];
  const seenProfileIds = new Set<string>();

  for (const entry of entries) {
    let profile = profilesById.get(entry.doctorId) ?? null;
    if (!profile) {
      // Supports entries stored under a userId reference, or skips deleted profiles.
      profile = await doctorModel.findByIdOrUserId(entry.doctorId);
    }
    if (!profile) continue;
    const profileId = profile._id.toString();
    if (seenProfileIds.has(profileId)) continue;
    seenProfileIds.add(profileId);
    resolved.push({ entry, profile });
  }

  const publicDtos = await toPublicDtosWithRatings(resolved.map((item) => item.profile));
  return publicDtos.map((dto, index) => {
    const { entry } = resolved[index];
    return {
      ...dto,
      doctorId: dto.id,
      savedAt: toIsoOrNull(entry.createdAt),
      doctor: dto,
    };
  });
}

export const userService = {
  async getMyProfile(userId: string): Promise<UserProfile> {
    const normalizedId = assertNonEmptyUserId(userId);
    const doc = await getActiveUserDocument(normalizedId);
    return toUserProfile(doc);
  },

  async updateMyProfile(userId: string, body: unknown): Promise<UserProfile> {
    const normalizedId = assertNonEmptyUserId(userId);

    // Ensure the account exists and is active before applying updates.
    await getActiveUserDocument(normalizedId);

    const fields = validateProfileUpdateInput(body);
    const updated = await userModel.updateProfileByUserId(normalizedId, fields);
    if (!updated) {
      throw new AppError(404, "User not found");
    }

    return toUserProfile(updated);
  },

  async getSavedDoctors(userId: string, role: string) {
    assertPatientAccess(userId, role);
    await getActiveUserDocument(userId);
    return listSavedDoctorDtos(userId);
  },

  async saveDoctor(userId: string, role: string, doctorIdParam: string) {
    assertPatientAccess(userId, role);
    await getActiveUserDocument(userId);

    // Patient identity always comes from verified auth (userId), never body/query.
    const key = String(doctorIdParam ?? "").trim();
    if (!key) {
      throw badRequest("doctorId is required", { field: "doctorId" });
    }

    const doctor = await doctorModel.findByIdOrUserId(key);
    if (!doctor) {
      throw new AppError(404, "Doctor not found");
    }
    const canonicalDoctorId = doctor._id.toString();

    const existing = await savedDoctorModel.findEntry(userId, canonicalDoctorId);
    if (existing) {
      throw new AppError(409, "This specialist is already saved");
    }

    try {
      await savedDoctorModel.insertEntry(userId, canonicalDoctorId);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "This specialist is already saved");
      }
      throw error;
    }

    return listSavedDoctorDtos(userId);
  },

  async removeSavedDoctor(userId: string, role: string, doctorIdParam: string) {
    assertPatientAccess(userId, role);
    await getActiveUserDocument(userId);

    const key = String(doctorIdParam ?? "").trim();
    if (!key) {
      throw badRequest("doctorId is required", { field: "doctorId" });
    }

    // Even if the doctor profile was deleted, still remove the patient's saved link.
    const doctor = await doctorModel.findByIdOrUserId(key);
    const candidateIds = doctor
      ? [doctor._id.toString(), key]
      : [key];
    await savedDoctorModel.deleteEntries(userId, candidateIds);

    return listSavedDoctorDtos(userId);
  },
};
