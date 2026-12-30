import { ObjectId, type Collection, type Filter } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

/**
 * Better Auth user document (modelName: "users").
 * Better Auth owns identity/account fields; this module only reads them and updates
 * explicitly allowlisted profile fields.
 */
export type UserDocument = {
  _id: ObjectId;
  id?: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
  image?: string | null;
  phone?: string;
  bio?: string;
  role?: string;
  isBlocked?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

export type ProfileUpdateFields = {
  name?: string;
  phone?: string;
  bio?: string;
  image?: string;
};

/**
 * Saved specialist link document (stored in its own `savedDoctors` collection so a
 * compound unique index on { patientId, doctorId } atomically prevents duplicates).
 * Both IDs follow domain conventions: strings of the user id and doctor profile _id.
 */
export type SavedDoctorDocument = {
  _id: ObjectId;
  patientId: string;
  doctorId: string;
  createdAt: Date;
  updatedAt: Date;
};

function getSavedDoctorsCollection(): Collection<SavedDoctorDocument> {
  return getDB().collection<SavedDoctorDocument>(COLLECTIONS.savedDoctors);
}

function getPrimaryCollection(): Collection<UserDocument> {
  return getDB().collection<UserDocument>(COLLECTIONS.betterAuthUsersModel);
}

function getFallbackCollection(): Collection<UserDocument> {
  return getDB().collection<UserDocument>(COLLECTIONS.betterAuthUsers);
}

function buildUserIdFilter(userId: string): Filter<UserDocument> {
  const filters: Filter<UserDocument>[] = [{ id: userId }];
  if (ObjectId.isValid(userId)) {
    filters.push({ _id: new ObjectId(userId) });
  }
  return { $or: filters };
}

async function findInCollection(
  collection: Collection<UserDocument>,
  userId: string,
): Promise<UserDocument | null> {
  return collection.findOne(buildUserIdFilter(userId));
}

function buildProfileSet(fields: ProfileUpdateFields): Partial<UserDocument> {
  // Explicitly construct $set from allowlisted keys only. Never spread request bodies.
  const $set: Partial<UserDocument> = { updatedAt: new Date() };
  if (fields.name !== undefined) $set.name = fields.name;
  if (fields.phone !== undefined) $set.phone = fields.phone;
  if (fields.bio !== undefined) $set.bio = fields.bio;
  if (fields.image !== undefined) $set.image = fields.image;
  return $set;
}

async function updateInCollection(
  collection: Collection<UserDocument>,
  userId: string,
  fields: ProfileUpdateFields,
): Promise<UserDocument | null> {
  return collection.findOneAndUpdate(buildUserIdFilter(userId), { $set: buildProfileSet(fields) }, {
    returnDocument: "after",
  });
}

export const userModel = {
  async findByUserId(userId: string): Promise<UserDocument | null> {
    const normalized = userId.trim();
    if (!normalized) return null;

    const primary = await findInCollection(getPrimaryCollection(), normalized);
    if (primary) return primary;

    // Fallback only if Better Auth's default "user" collection is used instead.
    return findInCollection(getFallbackCollection(), normalized);
  },

  async updateProfileByUserId(
    userId: string,
    fields: ProfileUpdateFields,
  ): Promise<UserDocument | null> {
    const normalized = userId.trim();
    if (!normalized) return null;

    const primary = await updateInCollection(getPrimaryCollection(), normalized, fields);
    if (primary) return primary;

    return updateInCollection(getFallbackCollection(), normalized, fields);
  },
};

export const savedDoctorModel = {
  async findEntry(
    patientId: string,
    doctorId: string,
  ): Promise<SavedDoctorDocument | null> {
    if (!patientId || !doctorId) return null;
    return getSavedDoctorsCollection().findOne({ patientId, doctorId });
  },

  async insertEntry(
    patientId: string,
    doctorId: string,
  ): Promise<SavedDoctorDocument> {
    const now = new Date();
    const doc: SavedDoctorDocument = {
      _id: new ObjectId(),
      patientId,
      doctorId,
      createdAt: now,
      updatedAt: now,
    };
    await getSavedDoctorsCollection().insertOne(doc);
    return doc;
  },

  async deleteEntries(patientId: string, doctorIds: string[]): Promise<number> {
    const ids = [...new Set(doctorIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (!patientId || ids.length === 0) return 0;
    const result = await getSavedDoctorsCollection().deleteMany({
      patientId,
      doctorId: { $in: ids },
    });
    return result.deletedCount;
  },

  async findByPatientId(patientId: string): Promise<SavedDoctorDocument[]> {
    if (!patientId) return [];
    return getSavedDoctorsCollection()
      .find({ patientId })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
  },
};
