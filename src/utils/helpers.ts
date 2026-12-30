import { ObjectId } from "mongodb";
import { AppError } from "./app-error.ts";

/**
 * Domain collections use MongoDB ObjectId for their own _id.
 * Better Auth manages user IDs as strings, so references to users are stored as strings
 * (e.g. doctorProfiles.userId, appointments.patientId) rather than ObjectIds.
 */
export function toObjectId(value: string, fieldName = "id"): ObjectId {
  if (!ObjectId.isValid(value)) {
    throw new AppError(400, `Invalid ${fieldName}`);
  }
  return new ObjectId(value);
}

export function isValidObjectId(value: string): boolean {
  return ObjectId.isValid(value);
}

export function normalizeUserId(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new AppError(400, "User id is required");
  }
  return normalized;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasControlCharacters(value: string, allowNewlines = false): boolean {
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

const CONSULTATION_MODE_ALIASES: Record<string, string> = {
  "in-person": "in-person",
  "in person": "in-person",
  inperson: "in-person",
  offline: "in-person",
  chamber: "in-person",
  online: "online",
  virtual: "online",
  telemedicine: "online",
  telehealth: "online",
  video: "video",
  "video-consultation": "video",
  "video consultation": "video",
  phone: "phone",
  audio: "audio",
};

export function normalizeConsultationMode(value: string): string {
  if (typeof value !== "string" || hasControlCharacters(value)) {
    throw new AppError(400, "consultationMode must be a valid string");
  }
  const lowered = value.trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, " ");
  if (!lowered) {
    throw new AppError(400, "consultationMode cannot be empty");
  }
  const mapped = CONSULTATION_MODE_ALIASES[lowered] ?? lowered.replace(/\s+/g, "-");
  if (mapped.length < 2 || mapped.length > 30 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(mapped)) {
    throw new AppError(400, `Invalid consultation mode: "${value}"`);
  }
  return mapped;
}

function modeEquivalenceKey(mode: string): string {
  return mode === "video" ? "online" : mode;
}

/**
 * Validates that the requested consultation mode is offered by the doctor profile and
 * returns the doctor's canonical configured mode string.
 */
export function resolveDoctorConsultationMode(
  requestedMode: unknown,
  doctorModes: string[],
): string {
  if (typeof requestedMode !== "string" || !requestedMode.trim()) {
    throw new AppError(400, "consultationMode must be a non-empty string");
  }
  const normalizedRequested = normalizeConsultationMode(requestedMode);
  const requestedKey = modeEquivalenceKey(normalizedRequested);

  for (const configured of doctorModes) {
    const normalizedConfigured = normalizeConsultationMode(configured);
    if (modeEquivalenceKey(normalizedConfigured) === requestedKey) {
      return normalizedConfigured;
    }
  }

  throw new AppError(
    400,
    `Consultation mode "${requestedMode}" is not offered by this doctor`,
  );
}
