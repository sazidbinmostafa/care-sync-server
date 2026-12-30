import { Db, MongoClient } from "mongodb";
import { COLLECTIONS } from "../utils/constants.ts";
import { env } from "./env.ts";

let client: MongoClient | null = null;
let db: Db | null = null;
let connectPromise: Promise<Db> | null = null;

export async function connectDB(): Promise<Db> {
  if (db) return db;
  if (connectPromise) return connectPromise;
  if (!env.mongoUri) {
    throw new Error("MONGODB_URI is not configured.");
  }

  connectPromise = (async () => {
    const mongoClient = new MongoClient(env.mongoUri, {
      // Reasonable defaults for Atlas/serverless-friendly operation.
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 10000,
    });

    try {
      await mongoClient.connect();
      const database = mongoClient.db(env.database);

      // Fail fast if credentials/network are invalid.
      await database.command({ ping: 1 });
      await ensureIndexes(database);

      client = mongoClient;
      db = database;
      return database;
    } catch (error) {
      try {
        await mongoClient.close();
      } catch {
        // Ignore secondary close errors during failed startup.
      }
      throw error;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export function getDB(): Db {
  if (!db) {
    throw new Error("Database not connected. Call connectDB() first.");
  }
  return db;
}

// Aliases requested by project convention.
export const getDb = getDB;
export const connectDb = connectDB;
export const disconnectDb = disconnectDB;

export async function disconnectDB(): Promise<void> {
  const activeClient = client;
  client = null;
  db = null;
  connectPromise = null;
  if (activeClient) {
    await activeClient.close();
  }
}

async function ensureIndexes(database: Db): Promise<void> {
  // NOTE: Better Auth manages `user/session/account/verification` collections and their schemas/indexes.
  // We only create indexes for domain collections to avoid conflicts.

  await database.collection(COLLECTIONS.doctorProfiles).createIndexes([
    // One doctor profile per Better Auth user.
    { key: { userId: 1 }, unique: true, name: "uniq_doctorProfiles_userId" },
    // Discovery/filtering.
    { key: { departmentId: 1, status: 1 }, name: "doctorProfiles_departmentId_status" },
    { key: { status: 1, isActive: 1 }, name: "doctorProfiles_status_isActive" },
    { key: { specialization: 1 }, name: "doctorProfiles_specialization" },
  ]);

  await database.collection(COLLECTIONS.departments).createIndexes([
    { key: { slug: 1 }, unique: true, name: "uniq_departments_slug" },
    { key: { isActive: 1, name: 1 }, name: "departments_isActive_name" },
  ]);

  await database.collection(COLLECTIONS.slots).createIndexes([
    // Prevent duplicate slot definitions for a doctor at the same start time.
    { key: { doctorId: 1, startAt: 1 }, unique: true, name: "uniq_slots_doctorId_startAt" },
    // Booking availability lookups.
    { key: { doctorId: 1, status: 1, startAt: 1 }, name: "slots_doctorId_status_startAt" },
    { key: { status: 1, holdExpiresAt: 1 }, name: "slots_status_holdExpiresAt" },
    { key: { appointmentId: 1 }, sparse: true, name: "slots_appointmentId" },
  ]);

  await database.collection(COLLECTIONS.appointments).createIndexes([
    { key: { patientId: 1, createdAt: -1 }, name: "appointments_patientId_createdAt" },
    { key: { doctorId: 1, startAt: 1 }, name: "appointments_doctorId_startAt" },
    { key: { doctorId: 1, status: 1, startAt: 1 }, name: "appointments_doctorId_status_startAt" },
    // Supports idempotent/payment lookups and one-to-one payment relation.
    { key: { paymentId: 1 }, unique: true, sparse: true, name: "uniq_appointments_paymentId" },
    { key: { slotId: 1 }, unique: true, sparse: true, name: "uniq_appointments_slotId" },
    { key: { status: 1, createdAt: -1 }, name: "appointments_status_createdAt" },
    // Admin/operator listing and monthly volume aggregations scoped by doctor.
    { key: { doctorId: 1, createdAt: -1 }, name: "appointments_doctorId_createdAt" },
    { key: { appointmentDate: 1, status: 1 }, name: "appointments_appointmentDate_status" },
  ]);

  await database.collection(COLLECTIONS.payments).createIndexes([
    // Provider transaction identifiers must be unique when present.
    { key: { transactionId: 1 }, unique: true, sparse: true, name: "uniq_payments_transactionId" },
    { key: { appointmentId: 1 }, unique: true, name: "uniq_payments_appointmentId" },
    { key: { patientId: 1, createdAt: -1 }, name: "payments_patientId_createdAt" },
    { key: { status: 1, createdAt: -1 }, name: "payments_status_createdAt" },
    // Operator revenue analytics scoped by doctor and payment status.
    { key: { doctorId: 1, status: 1, createdAt: -1 }, name: "payments_doctorId_status_createdAt" },
  ]);

  await database.collection(COLLECTIONS.reviews).createIndexes([
    // One review per appointment/patient-doctor appointment context.
    { key: { appointmentId: 1 }, unique: true, name: "uniq_reviews_appointmentId" },
    { key: { doctorId: 1, createdAt: -1 }, name: "reviews_doctorId_createdAt" },
    { key: { patientId: 1, createdAt: -1 }, name: "reviews_patientId_createdAt" },
    // Supports per-doctor rating aggregation lookups.
    { key: { doctorId: 1, rating: 1 }, name: "reviews_doctorId_rating" },
  ]);

  await database.collection(COLLECTIONS.savedDoctors).createIndexes([
    // Prevent duplicate saved specialists per patient (enforced atomically by MongoDB).
    { key: { patientId: 1, doctorId: 1 }, unique: true, name: "uniq_savedDoctors_patientId_doctorId" },
    { key: { patientId: 1, createdAt: -1 }, name: "savedDoctors_patientId_createdAt" },
  ]);

  await database.collection(COLLECTIONS.aiConversations).createIndexes([
    { key: { userId: 1, updatedAt: -1 }, name: "aiConversations_userId_updatedAt" },
    { key: { sessionId: 1 }, unique: true, sparse: true, name: "uniq_aiConversations_sessionId" },
  ]);
}