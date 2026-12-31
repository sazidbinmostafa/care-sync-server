import {
  ObjectId,
  type ClientSession,
  type Collection,
  type Filter,
} from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

/**
 * Review document stored in the shared `reviews` collection.
 * ID conventions (matching slots/doctorProfiles):
 * - `_id` is a MongoDB ObjectId.
 * - `patientId` is the Better Auth user id string (never an email or embedded user object).
 * - `doctorId` is the canonical `doctorProfiles._id` string.
 * - `appointmentId` is the `appointments._id` string.
 */
export type ReviewDocument = {
  _id: ObjectId;
  patientId: string;
  doctorId: string;
  appointmentId: string;
  rating: number;
  comment: string;
  createdAt: Date;
  updatedAt: Date;
};

export type ReviewInsertFields = Omit<ReviewDocument, "_id" | "createdAt" | "updatedAt">;

export type AppointmentReviewSource = {
  _id: ObjectId;
  patientId?: string | ObjectId;
  doctorId?: string | ObjectId;
  status?: string;
};

export type RatingDistribution = {
  1: number;
  2: number;
  3: number;
  4: number;
  5: number;
};

export type DoctorRatingSummary = {
  average: number;
  total: number;
  distribution: RatingDistribution;
};

export type ReviewerDisplay = {
  userId: string;
  name: string;
  image: string;
};

type ReviewerLookupDoc = {
  _id: ObjectId | string;
  id?: string;
  name?: string;
  image?: string | null;
};

type RatingGroupRow = {
  _id: string;
  avg: number | null;
  total: number;
  r1: number;
  r2: number;
  r3: number;
  r4: number;
  r5: number;
};

function getReviewsCollection(): Collection<ReviewDocument> {
  return getDB().collection<ReviewDocument>(COLLECTIONS.reviews);
}

function sessionOption(session?: ClientSession) {
  return session ? { session } : {};
}

export function emptyRatingDistribution(): RatingDistribution {
  return { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
}

export function emptyRatingSummary(): DoctorRatingSummary {
  return { average: 0, total: 0, distribution: emptyRatingDistribution() };
}

export function buildRatingSummaryDto(summary: DoctorRatingSummary) {
  return {
    average: summary.average,
    total: summary.total,
    totalReviews: summary.total,
    reviewCount: summary.total,
    distribution: { ...summary.distribution },
  };
}

function roundAverage(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

export const reviewModel = {
  async findAppointmentById(appointmentId: string): Promise<AppointmentReviewSource | null> {
    const trimmed = appointmentId.trim();
    if (!ObjectId.isValid(trimmed)) return null;
    return getDB()
      .collection<AppointmentReviewSource>(COLLECTIONS.appointments)
      .findOne(
        { _id: new ObjectId(trimmed) },
        { projection: { patientId: 1, doctorId: 1, status: 1 } },
      );
  },

  async findByAppointmentId(
    appointmentId: string,
    session?: ClientSession,
  ): Promise<ReviewDocument | null> {
    if (!appointmentId) return null;
    return getReviewsCollection().findOne({ appointmentId }, sessionOption(session));
  },

  async insertReview(
    fields: ReviewInsertFields,
    session?: ClientSession,
  ): Promise<ReviewDocument> {
    const now = new Date();
    const doc: ReviewDocument = {
      _id: new ObjectId(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    await getReviewsCollection().insertOne(doc, sessionOption(session));
    return doc;
  },

  async findByDoctorIds(
    doctorIds: string[],
    options: { skip?: number; limit?: number },
  ): Promise<ReviewDocument[]> {
    const ids = [...new Set(doctorIds.filter(Boolean))];
    if (ids.length === 0) return [];

    let cursor = getReviewsCollection()
      .find({ doctorId: { $in: ids } })
      .sort({ createdAt: -1, _id: -1 });

    if (typeof options.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }
    return cursor.toArray();
  },

  async countByDoctorIds(doctorIds: string[]): Promise<number> {
    const ids = [...new Set(doctorIds.filter(Boolean))];
    if (ids.length === 0) return 0;
    const filter: Filter<ReviewDocument> = { doctorId: { $in: ids } };
    return getReviewsCollection().countDocuments(filter);
  },

  async getOverallSummaryForDoctors(doctorIds: string[]): Promise<DoctorRatingSummary> {
    const ids = [...new Set(doctorIds.filter(Boolean))];
    if (ids.length === 0) return emptyRatingSummary();

    const rows = await getReviewsCollection()
      .aggregate<RatingGroupRow>([
        { $match: { doctorId: { $in: ids } } },
        {
          $group: {
            _id: "all",
            avg: { $avg: "$rating" },
            total: { $sum: 1 },
            r1: { $sum: { $cond: [{ $eq: ["$rating", 1] }, 1, 0] } },
            r2: { $sum: { $cond: [{ $eq: ["$rating", 2] }, 1, 0] } },
            r3: { $sum: { $cond: [{ $eq: ["$rating", 3] }, 1, 0] } },
            r4: { $sum: { $cond: [{ $eq: ["$rating", 4] }, 1, 0] } },
            r5: { $sum: { $cond: [{ $eq: ["$rating", 5] }, 1, 0] } },
          },
        },
      ])
      .toArray();

    const row = rows[0];
    if (!row) return emptyRatingSummary();
    return {
      average: roundAverage(Number(row.avg ?? 0)),
      total: Number(row.total ?? 0),
      distribution: {
        1: Number(row.r1 ?? 0),
        2: Number(row.r2 ?? 0),
        3: Number(row.r3 ?? 0),
        4: Number(row.r4 ?? 0),
        5: Number(row.r5 ?? 0),
      },
    };
  },

  /**
   * Computes average, total count, and 1-5 star distribution inside MongoDB
   * using aggregation (never loads all reviews into application memory).
   */
  async getRatingSummaries(
    doctorIds: string[],
    session?: ClientSession,
  ): Promise<Map<string, DoctorRatingSummary>> {
    const ids = [...new Set(doctorIds.filter((id) => typeof id === "string" && id.length > 0))];
    const result = new Map<string, DoctorRatingSummary>();
    if (ids.length === 0) return result;

    const rows = await getReviewsCollection()
      .aggregate<RatingGroupRow>(
        [
          { $match: { doctorId: { $in: ids } } },
          {
            $group: {
              _id: "$doctorId",
              avg: { $avg: "$rating" },
              total: { $sum: 1 },
              r1: { $sum: { $cond: [{ $eq: ["$rating", 1] }, 1, 0] } },
              r2: { $sum: { $cond: [{ $eq: ["$rating", 2] }, 1, 0] } },
              r3: { $sum: { $cond: [{ $eq: ["$rating", 3] }, 1, 0] } },
              r4: { $sum: { $cond: [{ $eq: ["$rating", 4] }, 1, 0] } },
              r5: { $sum: { $cond: [{ $eq: ["$rating", 5] }, 1, 0] } },
            },
          },
        ],
        sessionOption(session),
      )
      .toArray();

    for (const row of rows) {
      result.set(row._id, {
        average: roundAverage(Number(row.avg ?? 0)),
        total: Number(row.total ?? 0),
        distribution: {
          1: Number(row.r1 ?? 0),
          2: Number(row.r2 ?? 0),
          3: Number(row.r3 ?? 0),
          4: Number(row.r4 ?? 0),
          5: Number(row.r5 ?? 0),
        },
      });
    }

    return result;
  },

  /**
   * Keeps the denormalized rating/reviews counters on doctorProfiles synchronized
   * (used by sort=rating and admin listings). Public API responses also read live
   * aggregation summaries so they are always accurate.
   */
  async refreshDoctorRatingStats(
    doctorProfileId: string,
    session?: ClientSession,
  ): Promise<DoctorRatingSummary> {
    const summaries = await this.getRatingSummaries([doctorProfileId], session);
    const summary = summaries.get(doctorProfileId) ?? emptyRatingSummary();

    if (ObjectId.isValid(doctorProfileId)) {
      await getDB()
        .collection(COLLECTIONS.doctorProfiles)
        .updateOne(
          { _id: new ObjectId(doctorProfileId) },
          {
            $set: {
              rating: summary.average,
              reviews: summary.total,
              updatedAt: new Date(),
            },
          },
          sessionOption(session),
        );
    }

    return summary;
  },

  /**
   * Fetches ONLY safe public display fields (name and avatar image) for reviewers.
   * Never selects email, phone, or other private profile fields.
   */
  async findReviewerDisplays(patientIds: string[]): Promise<ReviewerDisplay[]> {
    const uniqueIds = [...new Set(patientIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) return [];

    const objectIds = uniqueIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const filters: Filter<ReviewerLookupDoc>[] = [{ id: { $in: uniqueIds } }];
    if (objectIds.length > 0) {
      filters.push({ _id: { $in: objectIds } });
    }

    const docs = await getDB()
      .collection<ReviewerLookupDoc>(COLLECTIONS.betterAuthUsersModel)
      .find(
        { $or: filters },
        { projection: { name: 1, image: 1, id: 1 } },
      )
      .toArray();

    return docs.map((doc) => ({
      userId: String(doc._id),
      name: typeof doc.name === "string" ? doc.name : "",
      image: typeof doc.image === "string" ? doc.image : "",
    }));
  },
};
