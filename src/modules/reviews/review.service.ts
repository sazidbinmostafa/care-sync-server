import type { UserRole } from "../../middlewares/authenticate.ts";
import { AppError } from "../../utils/app-error.ts";
import { hasControlCharacters, toObjectId } from "../../utils/helpers.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import {
  buildRatingSummaryDto,
  emptyRatingSummary,
  reviewModel,
  type ReviewDocument,
} from "./review.model.ts";

const COMMENT_MAX_LENGTH = 1000;

type ReviewActor = {
  id: string;
  role: UserRole;
  name?: string;
};

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function assertBodyObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function validateRating(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
    throw badRequest("rating must be an integer between 1 and 5", { field: "rating" });
  }
  return value;
}

function validateComment(record: Record<string, unknown>): string {
  const raw = record.comment !== undefined ? record.comment : record.reviewText;
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw badRequest("comment must be a string", { field: "comment" });
  }
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (normalized.length > COMMENT_MAX_LENGTH) {
    throw badRequest(`comment must be at most ${COMMENT_MAX_LENGTH} characters`, { field: "comment" });
  }
  if (hasControlCharacters(normalized, true)) {
    throw badRequest("comment contains invalid characters", { field: "comment" });
  }
  return normalized;
}

function parsePositiveIntParam(
  value: unknown,
  field: string,
  fallback: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    throw badRequest(`${field} must be a positive integer`, { field });
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw badRequest(`${field} must be an integer between 1 and ${max}`, { field });
  }
  return parsed;
}

function toIso(value: Date): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : new Date().toISOString();
}

/**
 * Public-safe review DTO: exposes only reviewer display name and avatar.
 * Never includes patientId, email, phone, or any appointment medical/payment details.
 */
function toPublicReviewDto(
  doc: ReviewDocument,
  reviewer?: { name: string; image: string },
) {
  const reviewerName = reviewer?.name?.trim() ? reviewer.name.trim() : "Verified Patient";
  const reviewerImage = reviewer?.image || "";
  return {
    id: doc._id.toString(),
    _id: doc._id.toString(),
    doctorId: doc.doctorId,
    appointmentId: doc.appointmentId,
    rating: doc.rating,
    comment: doc.comment || "",
    reviewerName,
    reviewerImage,
    reviewer: {
      name: reviewerName,
      image: reviewerImage,
    },
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

export const reviewService = {
  async createReview(actor: ReviewActor, appointmentIdParam: string, body: unknown) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    if (actor.role !== "patient") {
      throw new AppError(403, "Only patients can submit reviews");
    }

    const appointmentObjectId = toObjectId(String(appointmentIdParam ?? ""), "appointmentId");
    const appointment = await reviewModel.findAppointmentById(appointmentObjectId.toString());
    if (!appointment) {
      throw new AppError(404, "Appointment not found");
    }

    // Ownership derived strictly from verified authentication, never request body.
    const appointmentPatientId =
      appointment.patientId !== undefined && appointment.patientId !== null
        ? String(appointment.patientId)
        : "";
    if (!appointmentPatientId || appointmentPatientId !== actor.id) {
      throw new AppError(403, "You can only review your own appointments");
    }

    const appointmentStatus =
      typeof appointment.status === "string" ? appointment.status.trim().toLowerCase() : "";
    if (appointmentStatus !== "completed") {
      throw badRequest("Reviews can only be submitted for completed appointments");
    }

    const record = assertBodyObject(body);
    const rating = validateRating(record.rating);
    const comment = validateComment(record);

    // Doctor is derived from the owned appointment, never from body.doctorId.
    const rawDoctorRef =
      appointment.doctorId !== undefined && appointment.doctorId !== null
        ? String(appointment.doctorId).trim()
        : "";
    if (!rawDoctorRef) {
      throw badRequest("Appointment does not reference a doctor");
    }
    const doctor = await doctorModel.findByIdOrUserId(rawDoctorRef);
    if (!doctor) {
      throw new AppError(404, "Doctor profile for this appointment was not found");
    }
    const canonicalDoctorId = doctor._id.toString();
    const canonicalAppointmentId = appointmentObjectId.toString();

    const existing = await reviewModel.findByAppointmentId(canonicalAppointmentId);
    if (existing) {
      throw new AppError(409, "This appointment has already been reviewed");
    }

    let created: ReviewDocument;
    try {
      created = await reviewModel.insertReview({
        patientId: actor.id,
        doctorId: canonicalDoctorId,
        appointmentId: canonicalAppointmentId,
        rating,
        comment,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "This appointment has already been reviewed");
      }
      throw error;
    }

    // Refresh cached counters used by rating sort; public responses also aggregate live.
    await reviewModel.refreshDoctorRatingStats(canonicalDoctorId);

    const displays = await reviewModel.findReviewerDisplays([actor.id]);
    const selfDisplay = displays[0] ?? {
      userId: actor.id,
      name: actor.name || "",
      image: "",
    };

    return toPublicReviewDto(created, selfDisplay);
  },

  async listDoctorReviews(doctorIdParam: string, query: Record<string, unknown>) {
    const trimmed = doctorIdParam.trim();
    if (!trimmed) {
      throw new AppError(404, "Doctor not found");
    }

    const doctor = await doctorModel.findByIdOrUserId(trimmed);
    const isDiscoverable =
      doctor !== null &&
      doctor.isActive === true &&
      doctor.verificationStatus === "approved" &&
      doctor.status === "approved";
    if (!doctor || !isDiscoverable) {
      throw new AppError(404, "Doctor not found");
    }
    const owner = await doctorModel.findUserById(doctor.userId);
    if (owner?.isBlocked) {
      throw new AppError(404, "Doctor not found");
    }

    const canonicalDoctorId = doctor._id.toString();
    const doctorIds = [...new Set([canonicalDoctorId, doctor.userId].filter(Boolean))];

    const page = parsePositiveIntParam(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveIntParam(query.limit, "limit", 10, 100);
    const skip = (page - 1) * limit;

    const [docs, total, summaries] = await Promise.all([
      reviewModel.findByDoctorIds(doctorIds, { skip, limit }),
      reviewModel.countByDoctorIds(doctorIds),
      reviewModel.getRatingSummaries([canonicalDoctorId]),
    ]);

    const displays = await reviewModel.findReviewerDisplays(docs.map((doc) => doc.patientId));
    const displayByUserId = new Map(displays.map((d) => [d.userId, d]));

    const reviews = docs.map((doc) => {
      const reviewer = displayByUserId.get(doc.patientId);
      return toPublicReviewDto(doc, reviewer);
    });

    const summary = summaries.get(canonicalDoctorId) ?? emptyRatingSummary();

    return {
      reviews,
      summary: buildRatingSummaryDto(summary),
      pagination: {
        page,
        limit,
        skip,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPrevPage: page > 1,
      },
    };
  },

  async listRecentPublic(query: Record<string, unknown>) {
    const page = parsePositiveIntParam(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveIntParam(query.limit, "limit", 6, 24);
    const skip = (page - 1) * limit;

    const [candidates, blockedUserIds] = await Promise.all([
      doctorModel.findMany(
        { verificationStatus: "approved", status: "approved", isActive: true },
        { limit: 1000 },
      ),
      doctorModel.findBlockedUserIds(),
    ]);
    const blockedSet = new Set(blockedUserIds);

    const discoverableDoctors = candidates.filter((doc) => !blockedSet.has(doc.userId));
    const doctorById = new Map<string, (typeof discoverableDoctors)[number]>();
    const reviewDoctorIds: string[] = [];
    for (const doc of discoverableDoctors) {
      const canonicalId = doc._id.toString();
      doctorById.set(canonicalId, doc);
      reviewDoctorIds.push(canonicalId);
      if (doc.userId) {
        doctorById.set(doc.userId, doc);
        reviewDoctorIds.push(doc.userId);
      }
    }

    const uniqueReviewDoctorIds = [...new Set(reviewDoctorIds)];
    if (uniqueReviewDoctorIds.length === 0) {
      return {
        reviews: [],
        summary: buildRatingSummaryDto(emptyRatingSummary()),
        pagination: {
          page,
          limit,
          skip,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPrevPage: false,
        },
      };
    }

    const [docs, total, summary] = await Promise.all([
      reviewModel.findByDoctorIds(uniqueReviewDoctorIds, { skip, limit }),
      reviewModel.countByDoctorIds(uniqueReviewDoctorIds),
      reviewModel.getOverallSummaryForDoctors(uniqueReviewDoctorIds),
    ]);

    const displays = await reviewModel.findReviewerDisplays(docs.map((doc) => doc.patientId));
    const displayByUserId = new Map(displays.map((d) => [d.userId, d]));

    const reviews = docs.map((doc) => {
      const doctor = doctorById.get(doc.doctorId) ?? null;
      return {
        ...toPublicReviewDto(doc, displayByUserId.get(doc.patientId)),
        doctor: doctor
          ? {
              id: doctor._id.toString(),
              fullName: doctor.fullName,
              name: doctor.fullName,
              specialization: doctor.specialization,
              specialty: doctor.specialization,
              department: doctor.department,
              profileImage: doctor.profileImage || "",
            }
          : null,
      };
    });

    return {
      reviews,
      summary: buildRatingSummaryDto(summary),
      pagination: {
        page,
        limit,
        skip,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPrevPage: page > 1,
      },
    };
  },
};
