import { ObjectId, type Filter } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { escapeRegex } from "../../utils/helpers.ts";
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

function toIso(value: Date | undefined): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
}

function refToString(value: string | ObjectId | undefined): string | null {
  if (typeof value === "string" && value) return value;
  if (value instanceof ObjectId) return value.toString();
  return null;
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

export const paymentService = {
  async listAdminPayments(rawQuery: Record<string, unknown>) {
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

    const from = parseDateBoundary(
      query.from ?? query.dateFrom ?? query.startDate,
      "from",
      false,
    );
    const to = parseDateBoundary(
      query.to ?? query.dateTo ?? query.endDate,
      "to",
      true,
    );
    if (from && to && from.getTime() > to.getTime()) {
      throw badRequest("from date cannot be after to date", { field: "from" });
    }
    if (from || to) {
      filter.createdAt = {
        ...(from ? { $gte: from } : {}),
        ...(to ? { $lte: to } : {}),
      };
    }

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
};
