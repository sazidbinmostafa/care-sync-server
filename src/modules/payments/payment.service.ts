import { ObjectId, type Filter } from "mongodb";
import { env } from "../../config/env.ts";
import { AppError } from "../../utils/app-error.ts";
import { escapeRegex } from "../../utils/helpers.ts";
import { type UserRole } from "../../middlewares/authenticate.ts";
import { appointmentModel } from "../appointments/appointment.model.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import { paymentModel, type PaymentDocument } from "./payment.model.ts";

export const PAYMENT_STATUS_VALUES = [
  "initiated",
  "pending",
  "paid",
  "failed",
  "refunded",
] as const;

const PAYMENT_STATUS_SET = new Set<string>(PAYMENT_STATUS_VALUES);

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function assertPlainObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("Query/body must be an object");
  }
  return value as Record<string, unknown>;
}

function firstString(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof value === "string" || typeof raw === "string" ? String(raw) : undefined;
}

function parsePositiveInt(value: unknown, field: string, fallback: number, max: number): number {
  const raw = firstString(value);
  if (raw === undefined) return fallback;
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
  if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw badRequest(`${field} is invalid`, { field });
  }
  return trimmed;
}

export function parseDateBoundary(
  value: unknown,
  field: string,
  endOfDay: boolean,
): Date | undefined {
  const raw = firstString(value);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD or ISO 8601)`, { field });
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const isoDay = `${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`;
    const parsed = new Date(isoDay);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
      throw badRequest(`${field} must be a valid calendar date`, { field });
    }
    return parsed;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD or ISO 8601)`, { field });
  }
  return parsed;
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

function refToString(value: string | ObjectId | undefined): string | null {
  if (typeof value === "string" && value) return value;
  if (value instanceof ObjectId) return value.toString();
  return null;
}

function isVerifiedPaid(doc: PaymentDocument): boolean {
  const status = doc.status ?? doc.paymentStatus;
  return (
    status === "paid" &&
    doc.verified !== false &&
    doc.paymentStatus !== "refunded"
  );
}

function safeHttpUrl(value: string | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Explicit allowlist DTO for admin payment views. Never spreads raw documents so
 * gateway credentials, card data, or IPN payloads can never leak.
 */
export function toSafePaymentDto(doc: PaymentDocument) {
  const id = doc._id.toString();
  const amountRaw = Number(doc.amount ?? 0);
  const amount = Number.isFinite(amountRaw) ? amountRaw : 0;
  const status = typeof doc.status === "string" && doc.status ? doc.status : "pending";

  return {
    id,
    _id: id,
    transactionId: typeof doc.transactionId === "string" ? doc.transactionId : "",
    appointmentId: refToString(doc.appointmentId) ?? "",
    patientId: refToString(doc.patientId),
    doctorId: refToString(doc.doctorId),
    amount,
    currency: typeof doc.currency === "string" && doc.currency ? doc.currency : "BDT",
    status,
    paymentStatus: status,
    provider: typeof doc.provider === "string" && doc.provider ? doc.provider : "sslcommerz",
    paidAt: toIso(doc.paidAt) ?? toIso(doc.verifiedAt),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

async function enrichPaymentDtos(docs: PaymentDocument[]) {
  const appointmentIds = docs
    .map((doc) => refToString(doc.appointmentId))
    .filter((id): id is string => typeof id === "string" && ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const doctorIds = [
    ...new Set(
      docs.map((doc) => refToString(doc.doctorId)).filter((id): id is string => Boolean(id)),
    ),
  ];
  const doctorObjectIds = doctorIds
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const [appointments, doctors] = await Promise.all([
    appointmentIds.length > 0
      ? appointmentModel.findMany({ _id: { $in: appointmentIds } }, { limit: 500 })
      : Promise.resolve([]),
    doctorIds.length > 0
      ? doctorModel.findMany(
          {
            $or: [
              { userId: { $in: doctorIds } },
              ...(doctorObjectIds.length > 0 ? [{ _id: { $in: doctorObjectIds } }] : []),
            ],
          },
          { limit: 500 },
        )
      : Promise.resolve([]),
  ]);

  const appointmentById = new Map(appointments.map((doc) => [doc._id.toString(), doc]));
  const doctorByKey = new Map<string, (typeof doctors)[number]>();
  for (const doc of doctors) {
    doctorByKey.set(doc._id.toString(), doc);
    if (doc.userId && !doctorByKey.has(doc.userId)) doctorByKey.set(doc.userId, doc);
  }

  return docs.map((doc) => {
    const base = toSafePaymentDto(doc);
    const paid = isVerifiedPaid(doc);
    const appt = appointmentById.get(base.appointmentId) ?? null;
    const doctor = base.doctorId ? (doctorByKey.get(base.doctorId) ?? null) : null;
    const storedInvoiceUrl = safeHttpUrl(doc.invoice?.invoiceUrl);
    const paidAt = base.paidAt;

    return {
      ...base,
      verifiedPaid: paid,
      invoiceAvailable: paid,
      invoice: paid
        ? {
            invoiceNumber:
              doc.invoice?.invoiceNumber ||
              `INV-${(doc.transactionId || doc._id.toString().slice(-8)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 40).toUpperCase()}`,
            invoiceUrl: storedInvoiceUrl,
            generatedAt: toIso(doc.invoice?.generatedAt) ?? paidAt ?? base.createdAt,
          }
        : null,
      appointment: appt
        ? {
            id: appt._id.toString(),
            status: appt.status || "pending",
            appointmentDate:
              typeof appt.appointmentDate === "string" ? appt.appointmentDate : null,
            startTime: typeof appt.startTime === "string" ? appt.startTime : null,
            endTime: typeof appt.endTime === "string" ? appt.endTime : null,
            consultationFee: Number(appt.consultationFee ?? appt.fee ?? 0),
          }
        : null,
      doctor: doctor
        ? {
            id: doctor._id.toString(),
            fullName: doctor.fullName,
            specialization: doctor.specialization,
            department: doctor.department,
            profileImage: doctor.profileImage || "",
          }
        : null,
    };
  });
}

async function buildPaymentFilter(rawQuery: Record<string, unknown>): Promise<Filter<PaymentDocument>> {
  const query = assertPlainObject(rawQuery);
  const filter: Filter<PaymentDocument> = {};

  const status = firstString(query.status) ?? firstString(query.paymentStatus);
  if (status !== undefined && status.trim() !== "") {
    if (!PAYMENT_STATUS_SET.has(status.trim())) {
      throw badRequest(`status must be one of ${PAYMENT_STATUS_VALUES.join(", ")}`, {
        field: "status",
      });
    }
    filter.status = status.trim();
  }

  const patientId = validateRefParam(query.patientId, "patientId");
  if (patientId) filter.patientId = patientId;

  const doctorId = validateRefParam(query.doctorId, "doctorId");
  if (doctorId) filter.doctorId = doctorId;

  const appointmentId = validateRefParam(query.appointmentId, "appointmentId");
  if (appointmentId) filter.appointmentId = appointmentId;

  const transactionId = validateRefParam(query.transactionId, "transactionId");
  if (transactionId) filter.transactionId = transactionId;

  const currencyRaw = firstString(query.currency);
  if (currencyRaw !== undefined && currencyRaw.trim() !== "") {
    if (!/^[A-Za-z]{3}$/.test(currencyRaw.trim())) {
      throw badRequest("currency must be a 3-letter currency code", { field: "currency" });
    }
    filter.currency = currencyRaw.trim().toUpperCase();
  }

  const providerRaw = firstString(query.provider);
  if (providerRaw !== undefined && providerRaw.trim() !== "") {
    const provider = providerRaw.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,30}$/.test(provider)) {
      throw badRequest("provider is invalid", { field: "provider" });
    }
    filter.provider = provider;
  }

  const searchRaw = firstString(query.search) ?? firstString(query.q);
  if (searchRaw !== undefined && searchRaw.trim() !== "") {
    const search = searchRaw.trim();
    if (search.length > 100) {
      throw badRequest("search must be at most 100 characters", { field: "search" });
    }
    const regex = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ transactionId: regex }, { appointmentId: regex }];
  }

  const from = parseDateBoundary(query.from ?? query.dateFrom ?? query.startDate, "from", false);
  const to = parseDateBoundary(query.to ?? query.dateTo ?? query.endDate, "to", true);
  if (from && to && from.getTime() > to.getTime()) {
    throw badRequest("from date cannot be after to date", { field: "from" });
  }
  if (from || to) {
    filter.createdAt = {
      ...(from ? { $gte: from } : {}),
      ...(to ? { $lte: to } : {}),
    };
  }

  return filter;
}

async function listScopedPayments(
  scopedFilter: Filter<PaymentDocument>,
  rawQuery: Record<string, unknown>,
) {
  const page = parsePositiveInt(rawQuery.page, "page", 1, 1_000_000);
  const limit = parsePositiveInt(rawQuery.limit, "limit", 20, 100);
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    paymentModel.findMany(scopedFilter, { sort: { createdAt: -1, _id: -1 }, skip, limit }),
    paymentModel.count(scopedFilter),
  ]);

  const payments = await enrichPaymentDtos(docs);
  return {
    payments,
    pagination: buildPagination(page, limit, total),
  };
}

export const paymentService = {
  async listAdminPayments(rawQuery: Record<string, unknown>) {
    const query = assertPlainObject(rawQuery);
    const filter = await buildPaymentFilter(query);

    const page = parsePositiveInt(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveInt(query.limit, "limit", 20, 100);
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      paymentModel.findMany(filter, { sort: { createdAt: -1, _id: -1 }, skip, limit }),
      paymentModel.count(filter),
    ]);

    return {
      payments: docs.map(toSafePaymentDto),
      pagination: buildPagination(page, limit, total),
    };
  },

  async getAdminPaymentById(paymentId: string) {
    const doc = await paymentModel.findSafeById(String(paymentId ?? ""));
    if (!doc) throw new AppError(404, "Payment record not found");
    return toSafePaymentDto(doc);
  },

  async listForPatient(userId: string, rawQuery: Record<string, unknown>) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const query = assertPlainObject(rawQuery);
    const base = await buildPaymentFilter({ ...query, patientId: undefined });
    const scopedFilter: Filter<PaymentDocument> = {
      $and: [base, { patientId: userId }],
    };
    return listScopedPayments(scopedFilter, query);
  },

  async listForOperator(userId: string, rawQuery: Record<string, unknown>) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const query = assertPlainObject(rawQuery);
    const page = parsePositiveInt(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveInt(query.limit, "limit", 20, 100);

    const doctor = await doctorModel.findByUserId(userId);
    if (!doctor) {
      return { payments: [], pagination: buildPagination(page, limit, 0) };
    }

    const profileId = doctor._id.toString();
    const docIds: Array<string | ObjectId> = [profileId];
    if (ObjectId.isValid(profileId)) docIds.push(new ObjectId(profileId));
    const base = await buildPaymentFilter({ ...query, doctorId: undefined });
    const scopedFilter: Filter<PaymentDocument> = {
      $and: [
        base,
        { $or: [{ doctorId: { $in: docIds } }, { doctorId: doctor.userId }] },
      ],
    };
    return listScopedPayments(scopedFilter, query);
  },

  async getForActor(actor: { id: string; role: UserRole }, paymentId: string) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    const doc = await paymentModel.findSafeById(String(paymentId ?? ""));
    if (!doc) throw new AppError(404, "Payment record not found");

    if (actor.role === "patient") {
      if (refToString(doc.patientId) !== actor.id) {
        throw new AppError(404, "Payment record not found");
      }
    } else if (actor.role === "operator") {
      const doctor = await doctorModel.findByUserId(actor.id);
      const docDoctorId = refToString(doc.doctorId);
      const owns =
        doctor !== null &&
        (docDoctorId === doctor._id.toString() || docDoctorId === doctor.userId);
      if (!owns) throw new AppError(404, "Payment record not found");
    } else if (actor.role !== "admin") {
      throw new AppError(403, "Forbidden");
    }

    const [enriched] = await enrichPaymentDtos([doc]);
    return enriched;
  },

  getGatewayStatus() {
    const configured = Boolean(env.sslStoreId && env.sslStorePassword);
    return {
      provider: "sslcommerz",
      gatewayConfigured: configured,
      onlinePaymentEnabled: configured,
      pdfInvoiceGenerationEnabled: false,
      currency: "BDT",
      message: configured
        ? "SSLCommerz online payment is configured."
        : "Online card payment is not configured on this server. Bookings are saved immediately as unpaid and confirmed by the doctor's operator; invoices appear only for verified paid transactions.",
    };
  },
};
