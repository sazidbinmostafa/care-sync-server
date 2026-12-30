import type { Filter, Sort } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import {
  escapeRegex,
  hasControlCharacters,
  normalizeConsultationMode,
} from "../../utils/helpers.ts";
import { departmentModel, type DepartmentDocument } from "../departments/department.model.ts";
import {
  buildRatingSummaryDto,
  emptyRatingSummary,
  reviewModel,
} from "../reviews/review.model.ts";
import { slotModel } from "../slots/slot.model.ts";
import {
  doctorModel,
  type DoctorInsertFields,
  type DoctorProfileDocument,
  type DoctorUpdateFields,
} from "./doctor.model.ts";

export type DoctorOwnerContext = {
  id: string;
  name?: string;
  email?: string;
};

const TEXT_MAX = {
  fullName: 100,
  specialization: 120,
  registrationNumber: 80,
  bio: 2000,
  location: 200,
  address: 200,
  city: 100,
  experience: 100,
  url: 2048,
  rejectionReason: 500,
} as const;

const MAX_EXPERIENCE_YEARS = 60;
const MAX_CONSULTATION_FEE = 1_000_000;
const MAX_LIST_ITEMS = 30;
const MAX_KEYWORD_LENGTH = 100;

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function assertBodyObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function validateText(
  value: unknown,
  field: string,
  maxLength: number,
  options: { allowEmpty?: boolean; minLength?: number } = {},
): string {
  if (typeof value !== "string") {
    throw badRequest(`${field} must be a string`, { field });
  }
  const trimmed = value.trim();
  const minLength = options.minLength ?? (options.allowEmpty ? 0 : 2);
  if (trimmed.length < minLength || trimmed.length > maxLength) {
    throw badRequest(
      options.allowEmpty
        ? `${field} must be at most ${maxLength} characters`
        : `${field} must be between ${minLength} and ${maxLength} characters`,
      { field },
    );
  }
  if (hasControlCharacters(trimmed, maxLength >= 1000)) {
    throw badRequest(`${field} contains invalid characters`, { field });
  }
  return trimmed;
}

function validateUrl(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw badRequest(`${field} must be a URL string`, { field });
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > TEXT_MAX.url || hasControlCharacters(trimmed)) {
    throw badRequest(`${field} must be a valid http(s) URL`, { field });
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      throw badRequest(`${field} must be a valid http(s) URL`, { field });
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest(`${field} must be a valid http(s) URL`, { field });
  }
  return trimmed;
}

function validateStringList(value: unknown, field: string, itemMaxLength = 100): string[] {
  let items: unknown[];
  if (typeof value === "string") {
    items = value
      .split(/[,;\n]+/)
      .map((part) => part.trim())
      .filter(Boolean);
  } else if (Array.isArray(value)) {
    items = value;
  } else {
    throw badRequest(`${field} must be an array of strings or a comma-separated string`, { field });
  }

  if (items.length > MAX_LIST_ITEMS) {
    throw badRequest(`${field} cannot contain more than ${MAX_LIST_ITEMS} items`, { field });
  }

  const cleaned: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") {
      throw badRequest(`${field} items must be strings`, { field });
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > itemMaxLength || hasControlCharacters(trimmed)) {
      throw badRequest(`${field} items must be at most ${itemMaxLength} characters`, { field });
    }
    if (!cleaned.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      cleaned.push(trimmed);
    }
  }

  return cleaned;
}

function validateFee(value: unknown): number {
  const num = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof num !== "number" || !Number.isFinite(num) || num < 0 || num > MAX_CONSULTATION_FEE) {
    throw badRequest(`consultationFee must be a number between 0 and ${MAX_CONSULTATION_FEE}`, {
      field: "consultationFee",
    });
  }
  return Math.round(num * 100) / 100;
}

function validateExperienceYears(value: unknown): number {
  const num = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof num !== "number" || !Number.isFinite(num) || num < 0 || num > MAX_EXPERIENCE_YEARS) {
    throw badRequest(`experienceYears must be between 0 and ${MAX_EXPERIENCE_YEARS}`, {
      field: "experienceYears",
    });
  }
  return Math.round(num * 10) / 10;
}

function deriveExperienceYears(experience: unknown): number | null {
  if (typeof experience === "number") {
    return Number.isFinite(experience) ? experience : null;
  }
  if (typeof experience === "string") {
    const match = experience.trim().match(/(\d+(?:\.\d+)?)/);
    if (match) return Number(match[1]);
  }
  return null;
}

function formatExperienceLabel(years: number): string {
  return `${years} ${years === 1 ? "year" : "years"}`;
}

async function resolveDepartmentForProfile(record: Record<string, unknown>): Promise<DepartmentDocument> {
  const raw =
    record.departmentId !== undefined
      ? record.departmentId
      : record.department !== undefined
        ? record.department
        : record.departmentName;

  if (typeof raw !== "string" || !raw.trim()) {
    throw badRequest("departmentId (or department name/slug) is required", { field: "departmentId" });
  }

  const key = raw.trim();
  const matches = await departmentModel.findMatchingByKey(key);
  const exactId = matches.find((d) => d._id.toString() === key);
  const exactSlug = matches.find((d) => d.slug === key.toLowerCase());
  const dept = exactId ?? exactSlug ?? matches[0] ?? null;

  if (!dept) {
    throw badRequest("Selected department does not exist", { field: "departmentId" });
  }
  if (dept.isActive === false) {
    throw badRequest("Selected department is deactivated", { field: "departmentId" });
  }
  return dept;
}

function parseConsultationModes(record: Record<string, unknown>): string[] | undefined {
  const raw =
    record.consultationModes !== undefined
      ? record.consultationModes
      : record.consultationMode !== undefined
        ? record.consultationMode
        : record.consultationType;

  if (raw === undefined) return undefined;

  const candidates =
    typeof raw === "string"
      ? raw.split(",").map((part) => part.trim()).filter(Boolean)
      : Array.isArray(raw)
        ? raw
        : null;

  if (!candidates || candidates.length === 0 || candidates.length > 10) {
    throw badRequest("consultationModes must be a non-empty array of consultation modes", {
      field: "consultationModes",
    });
  }

  const normalized: string[] = [];
  for (const item of candidates) {
    const mode = normalizeConsultationMode(item);
    if (!normalized.includes(mode)) normalized.push(mode);
  }
  return normalized;
}

function toIso(value: Date): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : new Date().toISOString();
}

function toBaseDto(doc: DoctorProfileDocument) {
  const id = doc._id.toString();
  const departmentLabel = doc.department || doc.departmentSlug || "";
  return {
    id,
    _id: id,
    userId: doc.userId,
    fullName: doc.fullName,
    name: doc.fullName,
    profileImage: doc.profileImage || "",
    image: doc.profileImage || "",
    qualifications: Array.isArray(doc.qualifications) ? doc.qualifications : [],
    qualificationsText: Array.isArray(doc.qualifications) ? doc.qualifications.join(", ") : "",
    specialization: doc.specialization,
    specialty: doc.specialization,
    departmentId: doc.departmentId,
    department: departmentLabel,
    departmentName: departmentLabel,
    departmentSlug: doc.departmentSlug || "",
    registrationNumber: doc.registrationNumber,
    experience: doc.experience,
    experienceYears: Number(doc.experienceYears ?? 0),
    consultationFee: Number(doc.consultationFee ?? 0),
    fee: Number(doc.consultationFee ?? 0),
    bio: doc.bio || "",
    practiceLocation: doc.practiceLocation || "",
    location: doc.location || doc.practiceLocation || "",
    address: doc.address || "",
    city: doc.city || "",
    consultationModes: Array.isArray(doc.consultationModes) ? doc.consultationModes : [],
    consultationMode: Array.isArray(doc.consultationModes) ? doc.consultationModes[0] ?? null : null,
    credentials: Array.isArray(doc.credentials) ? doc.credentials : [],
    conditions: Array.isArray(doc.conditions) ? doc.conditions : [],
    tags: Array.isArray(doc.conditions) ? doc.conditions : [],
    verificationStatus: doc.verificationStatus,
    status: doc.status,
    isActive: doc.isActive === true,
    featured: doc.featured === true,
    verified: doc.verificationStatus === "approved" && doc.status !== "suspended",
    rating: Number(doc.rating ?? 0),
    reviews: Number(doc.reviews ?? 0),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

export function toPublicDoctorDto(doc: DoctorProfileDocument) {
  return toBaseDto(doc);
}

export function toPrivateDoctorDto(doc: DoctorProfileDocument) {
  return {
    ...toBaseDto(doc),
    rejectionReason: doc.rejectionReason ?? null,
    verifiedBy: doc.verifiedBy ?? null,
    verifiedAt: doc.verifiedAt instanceof Date ? doc.verifiedAt.toISOString() : null,
  };
}

function isPubliclyDiscoverable(doc: DoctorProfileDocument, blockedUserIds?: Set<string>): boolean {
  if (doc.isActive !== true) return false;
  if (doc.verificationStatus !== "approved") return false;
  if (doc.status !== "approved") return false;
  if (blockedUserIds?.has(doc.userId)) return false;
  return true;
}

async function buildPublicBaseFilter(): Promise<Filter<DoctorProfileDocument>> {
  const blockedUserIds = await doctorModel.findBlockedUserIds();
  const filter: Filter<DoctorProfileDocument> = {
    verificationStatus: "approved",
    status: "approved",
    isActive: true,
  };
  if (blockedUserIds.length > 0) {
    filter.userId = { $nin: blockedUserIds };
  }
  return filter;
}

function parseNonNegativeNumberParam(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw badRequest(`${field} must be a non-negative number`, { field });
  }
  const num = Number(value.trim());
  if (!Number.isFinite(num) || num < 0) {
    throw badRequest(`${field} must be a non-negative number`, { field });
  }
  return num;
}

function parsePageParam(value: unknown, field: string, fallback: number, max: number): number {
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

function resolveSort(query: Record<string, unknown>): Sort {
  const sortParam = typeof query.sort === "string" ? query.sort.trim().toLowerCase() : "";
  const sortBy = typeof query.sortBy === "string" ? query.sortBy.trim().toLowerCase() : "";
  const orderRaw =
    typeof query.order === "string"
      ? query.order
      : typeof query.sortOrder === "string"
        ? query.sortOrder
        : "";
  const orderLower = orderRaw.trim().toLowerCase();
  const desc = orderLower === "desc" || orderLower === "-1";

  const normalizedSort = sortParam.replace(/\s+/g, "-");
  if (
    ["fee_asc", "fee-asc", "fee_ascending", "price_asc", "price-asc", "price-low", "lowest_fee", "fee", "lowest-fee"].includes(normalizedSort)
  ) {
    return { consultationFee: 1, _id: 1 };
  }
  if (
    ["fee_desc", "fee-desc", "fee_descending", "price_desc", "price-desc", "price-high", "highest_fee", "highest-fee"].includes(normalizedSort)
  ) {
    return { consultationFee: -1, _id: 1 };
  }
  if (["experience", "experience_desc", "experience-desc", "most_experienced", "experience_years"].includes(normalizedSort)) {
    return { experienceYears: -1, _id: 1 };
  }
  if (["experience_asc", "experience-asc"].includes(normalizedSort)) {
    return { experienceYears: 1, _id: 1 };
  }
  if (["rating", "rating_desc", "rating-desc", "top_rated", "top-rated"].includes(normalizedSort)) {
    return { rating: -1, experienceYears: -1, _id: 1 };
  }
  if (["name", "name_asc", "name-asc"].includes(normalizedSort)) {
    return { fullName: 1, _id: 1 };
  }
  if (["name_desc", "name-desc"].includes(normalizedSort)) {
    return { fullName: -1, _id: 1 };
  }
  if (["newest", "recent", "latest"].includes(normalizedSort)) {
    return { createdAt: -1, _id: -1 };
  }

  if (sortBy) {
    const dir = desc ? -1 : 1;
    if (sortBy === "fee" || sortBy === "consultationfee" || sortBy === "price") {
      return { consultationFee: dir, _id: 1 };
    }
    if (sortBy === "experience" || sortBy === "experienceyears" || sortBy === "experience_years") {
      return { experienceYears: dir, _id: 1 };
    }
    if (sortBy === "rating") {
      return { rating: dir, _id: 1 };
    }
    if (sortBy === "name" || sortBy === "fullname") {
      return { fullName: dir, _id: 1 };
    }
    if (sortBy === "createdat" || sortBy === "newest") {
      return { createdAt: dir, _id: dir };
    }
    throw badRequest("Unsupported sortBy field");
  }

  return { featured: -1, rating: -1, createdAt: -1, _id: -1 };
}

function pickFirstString(query: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = query[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function buildPagination(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    hasNextPage: page * limit < total,
    hasPrevPage: page > 1,
  };
}

async function findNextAvailableLabel(profileId: string): Promise<string> {
  const upcoming = await slotModel.findMany(
    { doctorId: profileId, status: "available", startAt: { $gte: new Date() } },
    { sort: { startAt: 1, _id: 1 }, limit: 1 },
  );
  const next = upcoming[0];
  if (!next) return "See available slots";

  // Format in Asia/Dhaka (+06:00) to match the schedule's fixed timezone.
  const local = new Date(next.startAt.getTime() + 6 * 60 * 60_000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[local.getUTCMonth()] ?? "";
  const day = local.getUTCDate();
  const hour24 = local.getUTCHours();
  const minute = String(local.getUTCMinutes()).padStart(2, "0");
  const period = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${month} ${day}, ${hour12}:${minute} ${period}`;
}

/**
 * Maps doctor documents to public DTOs enriched with live MongoDB-aggregated rating
 * summaries (average, review count, and 1-5 star distribution) in a single query.
 */
export async function toPublicDtosWithRatings(docs: DoctorProfileDocument[]) {
  const summaries = await reviewModel.getRatingSummaries(docs.map((doc) => doc._id.toString()));
  return docs.map((doc) => {
    const summary = summaries.get(doc._id.toString()) ?? emptyRatingSummary();
    return {
      ...toPublicDoctorDto(doc),
      rating: summary.average,
      reviews: summary.total,
      reviewCount: summary.total,
      ratingDistribution: { ...summary.distribution },
      ratingSummary: buildRatingSummaryDto(summary),
    };
  });
}

async function toPublicDtosWithAvailability(docs: DoctorProfileDocument[]) {
  const withRatings = await toPublicDtosWithRatings(docs);
  return Promise.all(
    withRatings.map(async (dto) => ({
      ...dto,
      nextAvailable: await findNextAvailableLabel(dto.id),
    })),
  );
}

export const doctorService = {
  async createMyProfile(
    user: DoctorOwnerContext,
    body: unknown,
  ) {
    if (!user?.id) throw new AppError(401, "Unauthorized");
    const record = assertBodyObject(body);

    const existing = await doctorModel.findByUserId(user.id);
    if (existing) {
      throw new AppError(409, "A doctor profile already exists for this account");
    }

    const ownerSummary = await doctorModel.findUserById(user.id);
    const fullName =
      record.fullName !== undefined || record.name !== undefined
        ? validateText(record.fullName ?? record.name, "fullName", TEXT_MAX.fullName, { minLength: 2 })
        : validateText(user.name || ownerSummary?.name || "Doctor", "fullName", TEXT_MAX.fullName, { minLength: 1 });

    const specialization = validateText(
      record.specialization !== undefined ? record.specialization : record.specialty,
      "specialization",
      TEXT_MAX.specialization,
      { minLength: 2 },
    );

    const department = await resolveDepartmentForProfile(record);

    const qualificationsRaw =
      record.qualifications !== undefined ? record.qualifications : record.credentials;
    if (qualificationsRaw === undefined) {
      throw badRequest("qualifications is required", { field: "qualifications" });
    }
    const qualifications = validateStringList(qualificationsRaw, "qualifications");
    if (qualifications.length === 0) {
      throw badRequest("qualifications must include at least one qualification", { field: "qualifications" });
    }

    const registrationNumber = validateText(
      record.registrationNumber,
      "registrationNumber",
      TEXT_MAX.registrationNumber,
      { minLength: 2 },
    );

    if (record.consultationFee === undefined && record.fee === undefined) {
      throw badRequest("consultationFee is required", { field: "consultationFee" });
    }
    const consultationFee = validateFee(
      record.consultationFee !== undefined ? record.consultationFee : record.fee,
    );

    const derivedYears = deriveExperienceYears(record.experience);
    const experienceYears =
      record.experienceYears !== undefined
        ? validateExperienceYears(record.experienceYears)
        : derivedYears !== null
          ? validateExperienceYears(derivedYears)
          : 0;

    const experience =
      record.experience !== undefined && typeof record.experience === "string" && record.experience.trim()
        ? validateText(record.experience, "experience", TEXT_MAX.experience, { minLength: 1 })
        : formatExperienceLabel(experienceYears);

    const profileImageRaw =
      record.profileImage !== undefined
        ? record.profileImage
        : record.image !== undefined
          ? record.image
          : record.imageUrl !== undefined
            ? record.imageUrl
            : ownerSummary?.image || "";

    const practiceLocationRaw =
      record.practiceLocation !== undefined ? record.practiceLocation : record.location;
    const practiceLocation =
      practiceLocationRaw !== undefined
        ? validateText(practiceLocationRaw, "practiceLocation", TEXT_MAX.location, { allowEmpty: true })
        : "";
    const locationRaw =
      record.location !== undefined ? record.location : record.practiceLocation;
    const location =
      locationRaw !== undefined
        ? validateText(locationRaw, "location", TEXT_MAX.location, { allowEmpty: true })
        : practiceLocation;

    const consultationModes = parseConsultationModes(record) ?? ["in-person"];
    const credentials =
      record.credentials !== undefined
        ? validateStringList(record.credentials, "credentials")
        : qualifications;
    const conditionsRaw =
      record.conditions !== undefined ? record.conditions : record.tags;
    const conditions =
      conditionsRaw !== undefined ? validateStringList(conditionsRaw, "conditions") : [];

    const fields: DoctorInsertFields = {
      userId: user.id,
      fullName,
      profileImage: validateUrl(profileImageRaw, "profileImage"),
      qualifications,
      specialization,
      departmentId: department._id.toString(),
      department: department.name,
      departmentSlug: department.slug,
      registrationNumber,
      experience,
      experienceYears,
      consultationFee,
      bio:
        record.bio !== undefined
          ? validateText(record.bio, "bio", TEXT_MAX.bio, { allowEmpty: true, minLength: 0 })
          : "",
      practiceLocation,
      location,
      address:
        record.address !== undefined
          ? validateText(record.address, "address", TEXT_MAX.address, { allowEmpty: true })
          : "",
      city:
        record.city !== undefined
          ? validateText(record.city, "city", TEXT_MAX.city, { allowEmpty: true })
          : "",
      consultationModes,
      credentials,
      conditions,
      // Verification and activation state are controlled only by admins.
      verificationStatus: "pending",
      status: "pending",
      isActive: true,
      featured: false,
      rating: 0,
      reviews: 0,
      rejectionReason: null,
      verifiedBy: null,
      verifiedAt: null,
    };

    try {
      const created = await doctorModel.insertProfile(fields);
      return toPrivateDoctorDto(created);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === 11000
      ) {
        throw new AppError(409, "A doctor profile already exists for this account");
      }
      throw error;
    }
  },

  async getMyProfile(userId: string) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const doc = await doctorModel.findByUserId(userId);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found");
    }
    return toPrivateDoctorDto(doc);
  },

  async getMyProfileDocument(userId: string): Promise<DoctorProfileDocument> {
    if (!userId) throw new AppError(401, "Unauthorized");
    const doc = await doctorModel.findByUserId(userId);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found. Create your professional profile first.");
    }
    return doc;
  },

  async updateProfile(
    actor: { id: string; role: "patient" | "operator" | "admin" },
    idOrIdentifier: string | null,
    body: unknown,
  ) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");

    let target: DoctorProfileDocument | null = null;
    if (idOrIdentifier === null) {
      if (actor.role !== "operator") {
        throw new AppError(403, "Only operator accounts have a self-service doctor profile");
      }
      target = await doctorModel.findByUserId(actor.id);
    } else {
      target = await doctorModel.findByIdOrUserId(idOrIdentifier);
      if (target && actor.role !== "admin" && target.userId !== actor.id) {
        throw new AppError(403, "You can only update your own doctor profile");
      }
      if (target && actor.role === "patient" && target.userId !== actor.id) {
        throw new AppError(403, "Forbidden");
      }
    }

    if (!target) {
      throw new AppError(404, "Doctor profile not found");
    }
    if (actor.role !== "admin" && actor.role !== "operator") {
      throw new AppError(403, "Forbidden");
    }

    const record = assertBodyObject(body);
    const updates: DoctorUpdateFields = {};

    if (record.fullName !== undefined || record.name !== undefined) {
      updates.fullName = validateText(
        record.fullName ?? record.name,
        "fullName",
        TEXT_MAX.fullName,
        { minLength: 2 },
      );
    }

    if (
      record.profileImage !== undefined ||
      record.image !== undefined ||
      record.imageUrl !== undefined
    ) {
      const imageVal =
        record.profileImage !== undefined
          ? record.profileImage
          : record.image !== undefined
            ? record.image
            : record.imageUrl;
      updates.profileImage = validateUrl(imageVal, "profileImage");
    }

    if (record.qualifications !== undefined) {
      const list = validateStringList(record.qualifications, "qualifications");
      if (list.length === 0) {
        throw badRequest("qualifications must include at least one qualification");
      }
      updates.qualifications = list;
    }

    if (record.specialization !== undefined || record.specialty !== undefined) {
      updates.specialization = validateText(
        record.specialization ?? record.specialty,
        "specialization",
        TEXT_MAX.specialization,
        { minLength: 2 },
      );
    }

    if (
      record.departmentId !== undefined ||
      record.department !== undefined ||
      record.departmentName !== undefined
    ) {
      const department = await resolveDepartmentForProfile(record);
      updates.departmentId = department._id.toString();
      updates.department = department.name;
      updates.departmentSlug = department.slug;
    }

    if (record.registrationNumber !== undefined) {
      updates.registrationNumber = validateText(
        record.registrationNumber,
        "registrationNumber",
        TEXT_MAX.registrationNumber,
        { minLength: 2 },
      );
    }

    if (record.consultationFee !== undefined || record.fee !== undefined) {
      updates.consultationFee = validateFee(
        record.consultationFee !== undefined ? record.consultationFee : record.fee,
      );
    }

    if (record.experienceYears !== undefined || record.experience !== undefined) {
      const derived = deriveExperienceYears(record.experience);
      const years =
        record.experienceYears !== undefined
          ? validateExperienceYears(record.experienceYears)
          : derived !== null
            ? validateExperienceYears(derived)
            : target.experienceYears;
      updates.experienceYears = years;
      updates.experience =
        record.experience !== undefined && typeof record.experience === "string" && record.experience.trim()
          ? validateText(record.experience, "experience", TEXT_MAX.experience, { minLength: 1 })
          : formatExperienceLabel(years);
    }

    if (record.bio !== undefined) {
      updates.bio = validateText(record.bio, "bio", TEXT_MAX.bio, { allowEmpty: true, minLength: 0 });
    }

    if (record.practiceLocation !== undefined || record.location !== undefined) {
      const pl =
        record.practiceLocation !== undefined
          ? validateText(record.practiceLocation, "practiceLocation", TEXT_MAX.location, { allowEmpty: true })
          : String(target.practiceLocation || target.location || "");
      const loc =
        record.location !== undefined
          ? validateText(record.location, "location", TEXT_MAX.location, { allowEmpty: true })
          : pl;
      updates.practiceLocation = pl || loc;
      updates.location = loc || pl;
    }

    if (record.address !== undefined) {
      updates.address = validateText(record.address, "address", TEXT_MAX.address, { allowEmpty: true });
    }
    if (record.city !== undefined) {
      updates.city = validateText(record.city, "city", TEXT_MAX.city, { allowEmpty: true });
    }

    const modes = parseConsultationModes(record);
    if (modes !== undefined) updates.consultationModes = modes;

    if (record.credentials !== undefined) {
      updates.credentials = validateStringList(record.credentials, "credentials");
    }

    if (record.conditions !== undefined || record.tags !== undefined) {
      updates.conditions = validateStringList(
        record.conditions !== undefined ? record.conditions : record.tags,
        "conditions",
      );
    }

    if (record.featured !== undefined && actor.role === "admin") {
      if (typeof record.featured !== "boolean") {
        throw badRequest("featured must be a boolean");
      }
      updates.featured = record.featured;
    }

    if (Object.keys(updates).length === 0) {
      throw badRequest("Provide at least one editable profile field");
    }

    const updated = await doctorModel.updateProfileById(target._id.toString(), updates);
    if (!updated) {
      throw new AppError(404, "Doctor profile not found");
    }
    return toPrivateDoctorDto(updated);
  },

  async listPublic(query: Record<string, unknown>) {
    if (query.featured === "true" || query.featured === true) {
      const featured = await this.listFeatured(query);
      const pagination = buildPagination(1, featured.length || 1, featured.length);
      return { doctors: featured, pagination };
    }

    const andClauses: Filter<DoctorProfileDocument>[] = [await buildPublicBaseFilter()];

    const departmentParam = pickFirstString(query, ["department", "departmentId", "departmentSlug"]);
    if (departmentParam) {
      if (departmentParam.length > 100) {
        throw badRequest("department filter is too long");
      }
      const matches = await departmentModel.findMatchingByKey(departmentParam);
      const deptIds = matches.map((d) => d._id.toString());
      const slugs = matches.map((d) => d.slug);
      const nameRegex = `^${escapeRegex(departmentParam)}$`;

      if (matches.length > 0) {
        andClauses.push({
          $or: [
            { departmentId: { $in: deptIds } },
            { departmentSlug: { $in: slugs } },
            { department: { $regex: nameRegex, $options: "i" } },
          ],
        });
      } else {
        // Also match stored department labels (e.g. filter by free-text department name).
        andClauses.push({
          $or: [
            { department: { $regex: nameRegex, $options: "i" } },
            { departmentSlug: departmentParam.toLowerCase() },
          ],
        });
      }
    }

    const locationParam = pickFirstString(query, ["location", "city"]);
    if (locationParam) {
      if (locationParam.length > MAX_KEYWORD_LENGTH) {
        throw badRequest("location filter is too long");
      }
      const locationRegex = { $regex: escapeRegex(locationParam), $options: "i" };
      andClauses.push({
        $or: [
          { location: locationRegex },
          { practiceLocation: locationRegex },
          { city: locationRegex },
          { address: locationRegex },
        ],
      });
    }

    const minFee = parseNonNegativeNumberParam(
      query.minFee ?? query.minConsultationFee ?? query.min_fee,
      "minFee",
    );
    const maxFee = parseNonNegativeNumberParam(
      query.maxFee ?? query.maxConsultationFee ?? query.max_fee,
      "maxFee",
    );
    if (minFee !== undefined && maxFee !== undefined && minFee > maxFee) {
      throw badRequest("minFee cannot be greater than maxFee");
    }
    if (minFee !== undefined || maxFee !== undefined) {
      const feeFilter: { $gte?: number; $lte?: number } = {};
      if (minFee !== undefined) feeFilter.$gte = minFee;
      if (maxFee !== undefined) feeFilter.$lte = maxFee;
      andClauses.push({ consultationFee: feeFilter });
    }

    const specializationParam = pickFirstString(query, ["specialization", "specialty"]);
    if (specializationParam) {
      if (specializationParam.length > MAX_KEYWORD_LENGTH) {
        throw badRequest("specialization filter is too long");
      }
      andClauses.push({
        specialization: { $regex: escapeRegex(specializationParam), $options: "i" },
      });
    }

    const conditionParam = pickFirstString(query, ["condition"]);
    if (conditionParam) {
      if (conditionParam.length > MAX_KEYWORD_LENGTH) {
        throw badRequest("condition keyword is too long");
      }
      const conditionRegex = { $regex: escapeRegex(conditionParam), $options: "i" };
      andClauses.push({
        $or: [
          { conditions: conditionRegex },
          { specialization: conditionRegex },
          { bio: conditionRegex },
        ],
      });
    }

    const searchParam = pickFirstString(query, ["search", "q", "keyword"]);
    if (searchParam) {
      if (searchParam.length > MAX_KEYWORD_LENGTH) {
        throw badRequest("search keyword is too long");
      }
      const searchRegex = { $regex: escapeRegex(searchParam), $options: "i" };
      andClauses.push({
        $or: [
          { fullName: searchRegex },
          { specialization: searchRegex },
          { bio: searchRegex },
          { department: searchRegex },
          { qualifications: searchRegex },
          { credentials: searchRegex },
          { conditions: searchRegex },
        ],
      });
    }

    const filter: Filter<DoctorProfileDocument> =
      andClauses.length === 1 ? andClauses[0] : { $and: andClauses };

    const sort = resolveSort(query);
    const page = parsePageParam(query.page, "page", 1, 1_000_000);
    const limit = parsePageParam(query.limit, "limit", 10, 100);

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      doctorModel.findMany(filter, { sort, skip, limit }),
      doctorModel.count(filter),
    ]);

    return {
      doctors: await toPublicDtosWithAvailability(docs),
      pagination: buildPagination(page, limit, total),
    };
  },

  async listFeatured(query: Record<string, unknown>) {
    const baseFilter = await buildPublicBaseFilter();
    const limit = parsePageParam(query.limit, "limit", 6, 24);
    const sort = resolveSort(query);

    const featuredDocs = await doctorModel.findMany(
      { ...baseFilter, featured: true },
      { sort, limit },
    );

    const result = [...featuredDocs];
    if (result.length < limit) {
      const excludeIds = result.map((d) => d._id);
      const backfill = await doctorModel.findMany(
        {
          ...baseFilter,
          _id: { $nin: excludeIds },
          // Also match `featured` omitted on older docs safely via explicit list.
        },
        { sort: { rating: -1, experienceYears: -1, createdAt: -1, _id: 1 }, limit: limit - result.length },
      );
      result.push(...backfill);
    }

    return toPublicDtosWithAvailability(result);
  },

  async getPublicById(idOrUserId: string) {
    const doc = await doctorModel.findByIdOrUserId(idOrUserId);
    if (!doc || !isPubliclyDiscoverable(doc)) {
      throw new AppError(404, "Doctor not found");
    }
    const owner = await doctorModel.findUserById(doc.userId);
    if (owner?.isBlocked) {
      throw new AppError(404, "Doctor not found");
    }
    const [withAvailability] = await toPublicDtosWithAvailability([doc]);
    return withAvailability;
  },

  async getPrivateByIdForActor(
    actor: { id: string; role: "patient" | "operator" | "admin" },
    idOrIdentifier: string,
  ) {
    const doc = await doctorModel.findByIdOrUserId(idOrIdentifier);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found");
    }
    if (actor.role !== "admin" && doc.userId !== actor.id) {
      throw new AppError(403, "Forbidden");
    }
    return toPrivateDoctorDto(doc);
  },

  async listAdmin(query: Record<string, unknown>) {
    const filter: Filter<DoctorProfileDocument> = {};
    const statusParam = pickFirstString(query, ["verificationStatus", "status"]);
    if (statusParam) {
      if (!["pending", "approved", "rejected", "suspended"].includes(statusParam)) {
        throw badRequest("Invalid status filter");
      }
      if (statusParam === "suspended") {
        filter.isActive = false;
      } else {
        const typedStatus = statusParam as "pending" | "approved" | "rejected";
        filter.status = typedStatus;
        filter.verificationStatus = typedStatus;
      }
    }

    const page = parsePageParam(query.page, "page", 1, 1_000_000);
    const limit = parsePageParam(query.limit, "limit", 20, 100);
    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
      doctorModel.findMany(filter, { sort: { createdAt: -1, _id: -1 }, skip, limit }),
      doctorModel.count(filter),
    ]);

    return {
      doctors: docs.map(toPrivateDoctorDto),
      pagination: buildPagination(page, limit, total),
    };
  },

  async adminAction(
    adminUserId: string,
    idOrUserId: string,
    action: "verify" | "reject" | "suspend" | "reactivate",
    body: unknown,
  ) {
    if (!adminUserId) throw new AppError(401, "Unauthorized");
    const doc = await doctorModel.findByIdOrUserId(idOrUserId);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found");
    }

    const record =
      body !== undefined && body !== null
        ? assertBodyObject(body)
        : ({} as Record<string, unknown>);

    let fields: DoctorUpdateFields;
    switch (action) {
      case "verify": {
        fields = {
          verificationStatus: "approved",
          status: "approved",
          isActive: true,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
          rejectionReason: null,
        };
        break;
      }
      case "reject": {
        const rawReason = record.reason !== undefined ? record.reason : record.rejectionReason;
        const reason =
          rawReason !== undefined
            ? validateText(rawReason, "reason", TEXT_MAX.rejectionReason, { allowEmpty: true })
            : "";
        fields = {
          verificationStatus: "rejected",
          status: "rejected",
          rejectionReason: reason || null,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
        };
        break;
      }
      case "suspend": {
        fields = {
          isActive: false,
          status: "suspended",
        };
        break;
      }
      case "reactivate": {
        fields = {
          isActive: true,
          status: doc.verificationStatus,
        };
        break;
      }
    }

    const updated = await doctorModel.updateProfileById(doc._id.toString(), fields);
    if (!updated) {
      throw new AppError(404, "Doctor profile not found");
    }
    return toPrivateDoctorDto(updated);
  },
};
