import { ObjectId, type Collection, type Filter, type Sort } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

export type DoctorVerificationStatus = "pending" | "approved" | "rejected";
export type DoctorProfileStatus = DoctorVerificationStatus | "suspended";

export type DoctorProfileDocument = {
  _id: ObjectId;
  userId: string;
  fullName: string;
  profileImage: string;
  qualifications: string[];
  specialization: string;
  departmentId: string;
  department: string;
  departmentSlug: string;
  registrationNumber: string;
  experience: string;
  experienceYears: number;
  consultationFee: number;
  bio: string;
  practiceLocation: string;
  location: string;
  address: string;
  city: string;
  consultationModes: string[];
  credentials: string[];
  conditions: string[];
  verificationStatus: DoctorVerificationStatus;
  status: DoctorProfileStatus;
  isActive: boolean;
  featured: boolean;
  rating: number;
  reviews: number;
  rejectionReason: string | null;
  verifiedBy: string | null;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DoctorInsertFields = Omit<DoctorProfileDocument, "_id" | "createdAt" | "updatedAt">;

export type DoctorUpdateFields = Partial<Omit<DoctorProfileDocument, "_id" | "userId" | "createdAt">>;

type UserLookupDoc = {
  _id: ObjectId | string;
  id?: string;
  name?: string;
  email?: string;
  phone?: string;
  image?: string | null;
  isBlocked?: boolean;
};

export type UserSummary = {
  userId: string;
  name: string;
  email: string;
  phone: string;
  image: string;
  isBlocked: boolean;
};

function getProfilesCollection(): Collection<DoctorProfileDocument> {
  return getDB().collection<DoctorProfileDocument>(COLLECTIONS.doctorProfiles);
}

function getUsersCollection(): Collection<UserLookupDoc> {
  return getDB().collection<UserLookupDoc>(COLLECTIONS.betterAuthUsersModel);
}

function buildExplicitSet(fields: DoctorUpdateFields): Partial<DoctorProfileDocument> {
  // Never spread untrusted request bodies: copy only known schema keys explicitly.
  const $set: Partial<DoctorProfileDocument> = { updatedAt: new Date() };
  if (fields.fullName !== undefined) $set.fullName = fields.fullName;
  if (fields.profileImage !== undefined) $set.profileImage = fields.profileImage;
  if (fields.qualifications !== undefined) $set.qualifications = fields.qualifications;
  if (fields.specialization !== undefined) $set.specialization = fields.specialization;
  if (fields.departmentId !== undefined) $set.departmentId = fields.departmentId;
  if (fields.department !== undefined) $set.department = fields.department;
  if (fields.departmentSlug !== undefined) $set.departmentSlug = fields.departmentSlug;
  if (fields.registrationNumber !== undefined) $set.registrationNumber = fields.registrationNumber;
  if (fields.experience !== undefined) $set.experience = fields.experience;
  if (fields.experienceYears !== undefined) $set.experienceYears = fields.experienceYears;
  if (fields.consultationFee !== undefined) $set.consultationFee = fields.consultationFee;
  if (fields.bio !== undefined) $set.bio = fields.bio;
  if (fields.practiceLocation !== undefined) $set.practiceLocation = fields.practiceLocation;
  if (fields.location !== undefined) $set.location = fields.location;
  if (fields.address !== undefined) $set.address = fields.address;
  if (fields.city !== undefined) $set.city = fields.city;
  if (fields.consultationModes !== undefined) $set.consultationModes = fields.consultationModes;
  if (fields.credentials !== undefined) $set.credentials = fields.credentials;
  if (fields.conditions !== undefined) $set.conditions = fields.conditions;
  if (fields.verificationStatus !== undefined) $set.verificationStatus = fields.verificationStatus;
  if (fields.status !== undefined) $set.status = fields.status;
  if (fields.isActive !== undefined) $set.isActive = fields.isActive;
  if (fields.featured !== undefined) $set.featured = fields.featured;
  if (fields.rating !== undefined) $set.rating = fields.rating;
  if (fields.reviews !== undefined) $set.reviews = fields.reviews;
  if (fields.rejectionReason !== undefined) $set.rejectionReason = fields.rejectionReason;
  if (fields.verifiedBy !== undefined) $set.verifiedBy = fields.verifiedBy;
  if (fields.verifiedAt !== undefined) $set.verifiedAt = fields.verifiedAt;
  return $set;
}

function toUserSummary(doc: UserLookupDoc): UserSummary {
  const idStr = String(doc._id);
  return {
    userId: typeof doc.id === "string" && doc.id ? doc.id : idStr,
    name: typeof doc.name === "string" ? doc.name : "",
    email: typeof doc.email === "string" ? doc.email : "",
    phone: typeof doc.phone === "string" ? doc.phone : "",
    image: typeof doc.image === "string" ? doc.image : "",
    isBlocked: doc.isBlocked === true,
  };
}

export const doctorModel = {
  async insertProfile(fields: DoctorInsertFields): Promise<DoctorProfileDocument> {
    const now = new Date();
    const doc: DoctorProfileDocument = {
      _id: new ObjectId(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    await getProfilesCollection().insertOne(doc);
    return doc;
  },

  async findByUserId(userId: string): Promise<DoctorProfileDocument | null> {
    if (!userId) return null;
    return getProfilesCollection().findOne({ userId });
  },

  async findById(id: string): Promise<DoctorProfileDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getProfilesCollection().findOne({ _id: new ObjectId(id) });
  },

  async findByIdOrUserId(idOrUserId: string): Promise<DoctorProfileDocument | null> {
    const trimmed = idOrUserId.trim();
    if (!trimmed) return null;

    if (ObjectId.isValid(trimmed)) {
      const byId = await getProfilesCollection().findOne({ _id: new ObjectId(trimmed) });
      if (byId) return byId;
    }
    return getProfilesCollection().findOne({ userId: trimmed });
  },

  async updateProfileById(
    profileId: string,
    fields: DoctorUpdateFields,
  ): Promise<DoctorProfileDocument | null> {
    if (!ObjectId.isValid(profileId)) return null;
    return getProfilesCollection().findOneAndUpdate(
      { _id: new ObjectId(profileId) },
      { $set: buildExplicitSet(fields) },
      { returnDocument: "after" },
    );
  },

  async findMany(
    filter: Filter<DoctorProfileDocument>,
    options?: { sort?: Sort; skip?: number; limit?: number },
  ): Promise<DoctorProfileDocument[]> {
    const sort: Sort = options?.sort ?? { createdAt: -1, _id: -1 };
    let cursor = getProfilesCollection().find(filter).sort(sort);

    if (typeof options?.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }

    return cursor.toArray();
  },

  async count(filter: Filter<DoctorProfileDocument>): Promise<number> {
    return getProfilesCollection().countDocuments(filter);
  },

  async findBlockedUserIds(): Promise<string[]> {
    const docs = await getUsersCollection()
      .find({ isBlocked: true }, { projection: { _id: 1, id: 1 } })
      .toArray();

    const ids = new Set<string>();
    for (const doc of docs) {
      if (doc._id) ids.add(String(doc._id));
      if (typeof doc.id === "string" && doc.id) ids.add(doc.id);
    }
    return [...ids];
  },

  async findUserById(userId: string): Promise<UserSummary | null> {
    const trimmed = userId.trim();
    if (!trimmed) return null;

    const filters: Filter<UserLookupDoc>[] = [{ id: trimmed }];
    if (ObjectId.isValid(trimmed)) {
      filters.push({ _id: new ObjectId(trimmed) });
    }
    const doc = await getUsersCollection().findOne({ $or: filters });
    return doc ? toUserSummary(doc) : null;
  },

  async findUsersByIds(userIds: string[]): Promise<UserSummary[]> {
    const uniqueIds = [...new Set(userIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) return [];

    const objectIds = uniqueIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const filters: Filter<UserLookupDoc>[] = [{ id: { $in: uniqueIds } }];
    if (objectIds.length > 0) {
      filters.push({ _id: { $in: objectIds } });
    }

    const docs = await getUsersCollection()
      .find({ $or: filters })
      .toArray();

    return docs.map(toUserSummary);
  },
};
