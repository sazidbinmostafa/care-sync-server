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