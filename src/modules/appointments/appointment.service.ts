import { ObjectId, type Filter } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { hasControlCharacters } from "../../utils/helpers.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import { paymentModel } from "../payments/payment.model.ts";
import { toSafePaymentDto } from "../payments/payment.service.ts";
import {
  appointmentModel,
  type AppointmentDocument,
  type DoctorSummaryRecord,
  type PatientSummaryRecord,
} from "./appointment.model.ts";

export const APPOINTMENT_STATUS_VALUES = [
  "pending",
  "confirmed",
  "completed",
  "cancelled",
  "rejected",
  "expired",
] as const;

const APPOINTMENT_STATUS_SET = new Set<string>(APPOINTMENT_STATUS_VALUES);

const PAYMENT_STATUS_FILTER_SET = new Set<string>([
  "unpaid",
  "initiated",
  "pending",
  "paid",
  "failed",
  "refunded",
]);

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function firstString(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : undefined;
}

function parsePositiveInt(value: unknown, field: string, fallback: number, max: number): number {
  const raw = firstString(value);
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw badRequest(`${field} must be a positive integer`, { field });
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw badRequest(`${field} must be an integer between 1 and ${max}`, { field });
  }
  return parsed;
}

function validateRefParam(value: unknown, field: string): string | undefined {
  const raw = firstString(value);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 128 || hasControlCharacters(trimmed)) {
    throw badRequest(`${field} is invalid`, { field });
  }
  return trimmed;
}

function parseDateBoundary(
  value: unknown,
  field: string,
  endOfDay: boolean,
): { date: Date; dayKey: string } | undefined {
  const raw = firstString(value);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 40 || hasControlCharacters(trimmed)) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD or ISO 8601)`, { field });
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const exact = new Date(`${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
    if (Number.isNaN(exact.getTime()) || exact.toISOString().slice(0, 10) !== trimmed) {
      throw badRequest(`${field} must be a valid calendar date`, { field });
    }
    return { date: exact, dayKey: trimmed };
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD or ISO 8601)`, { field });
  }
  return { date: parsed, dayKey: parsed.toISOString().slice(0, 10) };
}

function buildPagination(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    skip: (page - 1) * limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    hasNextPage: page * limit < total,
    hasPrevPage: page > 1,
  };
}

function toIso(value: Date | string | undefined): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function refString(value: string | ObjectId | undefined): string {
  if (typeof value === "string") return value;
  if (value instanceof ObjectId) return value.toString();
  return "";
}

function toAppointmentDto(
  doc: AppointmentDocument,
  patientById: Map<string, PatientSummaryRecord>,
  doctorByKey: Map<string, DoctorSummaryRecord>,
  paymentByAppointmentId: Map<string, ReturnType<typeof toSafePaymentDto>>,
) {
  const id = doc._id.toString();
  const patientId = refString(doc.patientId);
  const doctorId = refString(doc.doctorId);
  const patient = patientById.get(patientId) ?? null;
  const doctor = doctorByKey.get(doctorId) ?? null;
  const payment = paymentByAppointmentId.get(id) ?? null;

  const amountRaw = Number(doc.consultationFee ?? doc.fee ?? doc.amount ?? payment?.amount ?? 0);
  const paymentStatus =
    payment?.status ??
    (typeof doc.paymentStatus === "string" && doc.paymentStatus ? doc.paymentStatus : "unpaid");

  return {
    id,
    _id: id,
    patientId,
    doctorId,
    slotId: refString(doc.slotId) || null,
    paymentId: payment?.id ?? (refString(doc.paymentId) || null),
    status: typeof doc.status === "string" && doc.status ? doc.status : "pending",
    paymentStatus,
    appointmentDate:
      typeof doc.appointmentDate === "string"
        ? doc.appointmentDate
        : typeof doc.date === "string"
          ? doc.date
          : toIso(doc.startAt)?.slice(0, 10) ?? null,
    startAt: toIso(doc.startAt),
    endAt: toIso(doc.endAt),
    startTime: typeof doc.startTime === "string" ? doc.startTime : null,
    endTime: typeof doc.endTime === "string" ? doc.endTime : null,
    appointmentTime:
      typeof doc.appointmentTime === "string"
        ? doc.appointmentTime
        : typeof doc.startTime === "string"
          ? doc.startTime
          : null,
    consultationFee: Number.isFinite(amountRaw) ? amountRaw : 0,
    currency: payment?.currency ?? (typeof doc.currency === "string" ? doc.currency : "BDT"),
    consultationType:
      typeof doc.consultationType === "string"
        ? doc.consultationType
        : typeof doc.consultationMode === "string"
          ? doc.consultationMode
          : null,
    reason: typeof doc.reason === "string" ? doc.reason : null,
    patient: patient
      ? {
          id: patient.userId,
          name: patient.name,
          email: patient.email,
          image: patient.image,
          isBlocked: patient.isBlocked,
        }
      : null,
    doctor: doctor
      ? {
          id: doctor.id,
          userId: doctor.userId,
          fullName: doctor.fullName,
          specialization: doctor.specialization,
          department: doctor.department,
          profileImage: doctor.profileImage,
        }
      : null,
    payment,
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

async function enrichAppointments(docs: AppointmentDocument[]) {
  const patientIds = docs.map((doc) => refString(doc.patientId)).filter(Boolean);
  const doctorIds = docs.map((doc) => refString(doc.doctorId)).filter(Boolean);
  const appointmentIds = docs.map((doc) => doc._id.toString());

  const [patients, doctors, payments] = await Promise.all([
    appointmentModel.findPatientSummaries(patientIds),
    appointmentModel.findDoctorSummaries(doctorIds),
    paymentModel.findSafeByAppointmentIds(appointmentIds),
  ]);

  const patientById = new Map(patients.map((p) => [p.userId, p]));
  const doctorByKey = new Map<string, DoctorSummaryRecord>();
  for (const d of doctors) {
    doctorByKey.set(d.id, d);
    if (d.userId && !doctorByKey.has(d.userId)) doctorByKey.set(d.userId, d);
  }
  const paymentByAppointmentId = new Map<string, ReturnType<typeof toSafePaymentDto>>();
  for (const p of payments) {
    const dto = toSafePaymentDto(p);
    if (dto.appointmentId) paymentByAppointmentId.set(dto.appointmentId, dto);
  }

  return docs.map((doc) =>
    toAppointmentDto(doc, patientById, doctorByKey, paymentByAppointmentId),
  );
}

async function buildAdminAppointmentFilter(
  rawQuery: Record<string, unknown>,
): Promise<Filter<AppointmentDocument>> {
  const filter: Filter<AppointmentDocument> = {};

  const statusRaw = firstString(rawQuery.status);
  if (statusRaw !== undefined && statusRaw.trim() !== "") {
    const status = statusRaw.trim();
    if (!APPOINTMENT_STATUS_SET.has(status)) {
      throw badRequest(`status must be one of ${APPOINTMENT_STATUS_VALUES.join(", ")}`, {
        field: "status",
      });
    }
    filter.status = status;
  }

  const paymentStatusRaw = firstString(rawQuery.paymentStatus);
  if (paymentStatusRaw !== undefined && paymentStatusRaw.trim() !== "") {
    const paymentStatus = paymentStatusRaw.trim();
    if (!PAYMENT_STATUS_FILTER_SET.has(paymentStatus)) {
      throw badRequest(`paymentStatus must be one of ${[...PAYMENT_STATUS_FILTER_SET].join(", ")}`, {
        field: "paymentStatus",
      });
    }
    filter.paymentStatus = paymentStatus;
  }

  const doctorId = validateRefParam(rawQuery.doctorId, "doctorId");
  if (doctorId) {
    const profile = await doctorModel.findByIdOrUserId(doctorId);
    const candidates = new Set<string>([doctorId]);
    if (profile) {
      candidates.add(profile._id.toString());
      if (profile.userId) candidates.add(profile.userId);
    }
    const values: Array<string | ObjectId> = [...candidates];
    for (const value of [...candidates]) {
      if (ObjectId.isValid(value)) values.push(new ObjectId(value));
    }
    filter.doctorId = { $in: values };
  }

  const patientId = validateRefParam(rawQuery.patientId, "patientId");
  if (patientId) {
    const values: Array<string | ObjectId> = [patientId];
    if (ObjectId.isValid(patientId)) values.push(new ObjectId(patientId));
    filter.patientId = { $in: values };
  }

  const dateRaw = rawQuery.date;
  const from = parseDateBoundary(
    dateRaw !== undefined ? dateRaw : rawQuery.from ?? rawQuery.dateFrom ?? rawQuery.startDate,
    "from",
    false,
  );
  const to = parseDateBoundary(
    dateRaw !== undefined ? dateRaw : rawQuery.to ?? rawQuery.dateTo ?? rawQuery.endDate,
    "to",
    true,
  );

  if (from && to && from.date.getTime() > to.date.getTime()) {
    throw badRequest("from date cannot be after to date", { field: "from" });
  }

  if (from || to) {
    const dateClauses: Filter<AppointmentDocument>[] = [];
    const startRange: { $gte?: Date; $lte?: Date } = {};
    const dayRange: { $gte?: string; $lte?: string } = {};
    if (from) {
      startRange.$gte = from.date;
      dayRange.$gte = from.dayKey;
    }
    if (to) {
      startRange.$lte = to.date;
      dayRange.$lte = to.dayKey;
    }
    if (Object.keys(startRange).length > 0) {
      dateClauses.push({ startAt: startRange });
    }
    dateClauses.push({ appointmentDate: dayRange });
    dateClauses.push({ date: dayRange });
    filter.$or = dateClauses;
  }

  return filter;
}

export const appointmentService = {
  async listForAdmin(rawQuery: Record<string, unknown>) {
    const query =
      rawQuery !== null && typeof rawQuery === "object" && !Array.isArray(rawQuery)
        ? rawQuery
        : {};
    const filter = await buildAdminAppointmentFilter(query);
    const page = parsePositiveInt(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveInt(query.limit, "limit", 20, 100);
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      appointmentModel.findMany(filter, {
        sort: { createdAt: -1, _id: -1 },
        skip,
        limit,
      }),
      appointmentModel.count(filter),
    ]);

    const appointments = await enrichAppointments(docs);
    return {
      appointments,
      pagination: buildPagination(page, limit, total),
    };
  },

  async getAdminById(idOrObjectId: string) {
    const trimmed = String(idOrObjectId ?? "").trim();
    if (!trimmed || trimmed.length > 64 || hasControlCharacters(trimmed)) {
      throw badRequest("Invalid appointment id", { field: "appointmentId" });
    }
    const doc = await appointmentModel.findById(trimmed);
    if (!doc) {
      throw new AppError(404, "Appointment not found");
    }
    const [enriched] = await enrichAppointments([doc]);
    return enriched;
  },
};
