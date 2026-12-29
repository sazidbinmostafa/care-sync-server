export const API_PREFIX = "/api/v1";

// Better Auth manages its own collections (user/session/account/verification).
// Do not create conflicting schemas/indexes for these collections.
export const COLLECTIONS = {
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
  aiConversations: "aiConversations",
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];