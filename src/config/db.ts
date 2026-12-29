import { Db, MongoClient } from "mongodb";
import { env } from "./env.ts";

let client: MongoClient | null = null;
let db: Db | null = null;

export async function connectDB(): Promise<Db> {
  if (db) return db;
  if (!env.mongoUri) {
    throw new Error("MONGODB_URI is not configured.");
  }

  client = new MongoClient(env.mongoUri);
  await client.connect();
  db = client.db(env.database);
  return db;
}

export function getDB(): Db {
  if (!db) {
    throw new Error("Database not connected. Call connectDB() first.");
  }
  return db;
}

export async function disconnectDB(): Promise<void> {
  if (client) {
    await client.close();
  }
  client = null;
  db = null;
}