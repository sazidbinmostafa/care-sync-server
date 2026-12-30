export const API_PREFIX = "/api/v1";

// Better Auth manages its own collections. In this project the user model is named "users".
// Do not create conflicting schemas/indexes for Better Auth collections.
export const COLLECTIONS = {
  // Actual configured model name in caresync-client Better Auth setup.
  betterAuthUsersModel: "users",
  // Better Auth default collection names (kept for compatibility/fallbacks).
  betterAuthUsers: "user",
  betterAuthSessions: "session",
  betterAuthAccounts: "account",
  betterAuthVerifications: "verification",
  doctorProfiles: "doctorProfiles",
  departments: "departments",
  slots: "slots",
  appointments: "appointments",
  payments: "payments",
  reviews: "reviews",
  savedDoctors: "savedDoctors",
  aiConversations: "aiConversations",
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];