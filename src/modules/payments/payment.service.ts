import { randomBytes } from "node:crypto";
import { ObjectId, type Filter } from "mongodb";
import { env } from "../../config/env.ts";
import { generateInvoicePdfBuffer } from "../../integrations/pdf-invoice.ts";
import {
  initSslCommerzSession,
  isSslCommerzConfigured,
  validateSslCommerzTransaction,
} from "../../integrations/sslcommerz.ts";
import { AppError } from "../../utils/app-error.ts";
import { API_PREFIX } from "../../utils/constants.ts";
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
    const configured = isSslCommerzConfigured();
    return {
      provider: "sslcommerz",
      gatewayConfigured: configured,
      onlinePaymentEnabled: configured,
      pdfInvoiceGenerationEnabled: true,
      mode: env.sslIsLive ? "live" : "sandbox",
      currency: "BDT",
      message: configured
        ? `SSLCommerz online payment is configured (${env.sslIsLive ? "live" : "sandbox"} mode).`
        : "Online payment is not configured on this server. Bookings are saved as unpaid and confirmed by the doctor's operator; PDF invoices are generated only for verified paid transactions.",
    };
  },

  async initiatePayment(
    actor: { id: string; role: UserRole; name?: string; email?: string },
    body: unknown,
  ) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    if (actor.role !== "patient") {
      throw new AppError(403, "Only patients can initiate appointment payments");
    }
    if (!isSslCommerzConfigured()) {
      throw new AppError(
        503,
        "Online payment gateway (SSLCommerz) is not configured on this server.",
      );
    }

    const record = assertPlainObject(body);
    const appointmentId = String(record.appointmentId ?? "").trim();
    if (!ObjectId.isValid(appointmentId)) {
      throw badRequest("Valid appointmentId is required", { field: "appointmentId" });
    }

    const appointment = await appointmentModel.findById(appointmentId);
    if (!appointment) {
      throw new AppError(404, "Appointment not found");
    }
    if (refToString(appointment.patientId) !== actor.id) {
      throw new AppError(403, "You can only pay for your own appointments");
    }

    const status = appointment.status || "pending";
    if (!["pending", "confirmed"].includes(status)) {
      throw new AppError(
        409,
        `Cannot initiate payment for an appointment with status '${status}'`,
      );
    }

    const existingPayment = await paymentModel.findByAppointmentId(appointmentId);
    if (existingPayment && isVerifiedPaid(existingPayment)) {
      throw new AppError(409, "This appointment has already been paid");
    }
    if (appointment.paymentStatus === "paid") {
      throw new AppError(409, "This appointment has already been paid");
    }

    const amount = Number(appointment.consultationFee ?? appointment.fee ?? appointment.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new AppError(400, "Appointment consultation fee is invalid for online payment");
    }
    const currency = (
      typeof appointment.currency === "string" && appointment.currency.trim()
        ? appointment.currency.trim()
        : "BDT"
    ).toUpperCase();

    const doctorId = refToString(appointment.doctorId) ?? "";
    const doctor = doctorId ? await doctorModel.findByIdOrUserId(doctorId) : null;
    const transactionId = `CS-${appointmentId.slice(-6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;

    const callbackBase = `${env.serverUrl}${API_PREFIX}/payments/callback`;
    const session = await initSslCommerzSession({
      transactionId,
      amount,
      currency,
      successUrl: `${callbackBase}/success`,
      failUrl: `${callbackBase}/fail`,
      cancelUrl: `${callbackBase}/cancel`,
      ipnUrl: `${callbackBase}/ipn`,
      productName: doctor ? `Consultation - ${doctor.fullName}` : "CareSync Consultation",
      productCategory: doctor?.department || "Healthcare",
      customerName: actor.name || "CareSync Patient",
      customerEmail: actor.email || "patient@caresync.health",
      appointmentId,
    });

    const payment = await paymentModel.upsertInitiated({
      appointmentId,
      patientId: actor.id,
      doctorId,
      amount,
      currency,
      transactionId,
      sessionKey: session.sessionKey,
      provider: "sslcommerz",
    });

    await appointmentModel.transitionById(
      appointmentId,
      { paymentStatus: { $ne: "paid" } },
      { paymentStatus: "initiated", paymentId: payment._id.toString() },
    );

    return {
      paymentId: payment._id.toString(),
      appointmentId,
      transactionId,
      amount,
      currency,
      status: "initiated",
      gatewayPageUrl: session.gatewayPageUrl,
    };
  },

  async verifyAndFinalizeCallback(
    kind: "success" | "fail" | "cancel" | "ipn",
    payload: Record<string, unknown>,
  ): Promise<{
    outcome: "paid" | "failed" | "cancelled" | "invalid";
    transactionId: string;
    appointmentId: string;
    paymentId: string;
    message: string;
  }> {
    const tranId = firstString(payload.tran_id)?.trim() ?? "";
    const valId = firstString(payload.val_id)?.trim() ?? "";

    if (!tranId) {
      return {
        outcome: "invalid",
        transactionId: "",
        appointmentId: "",
        paymentId: "",
        message: "Missing transaction reference.",
      };
    }

    const payment = await paymentModel.findByTransactionId(tranId);
    if (!payment) {
      return {
        outcome: "invalid",
        transactionId: tranId,
        appointmentId: "",
        paymentId: "",
        message: "Transaction record not found.",
      };
    }

    const appointmentId = refToString(payment.appointmentId) ?? "";
    const paymentId = payment._id.toString();

    // Idempotency: once verified paid, repeated callbacks always succeed cleanly.
    if (isVerifiedPaid(payment)) {
      return {
        outcome: "paid",
        transactionId: tranId,
        appointmentId,
        paymentId,
        message: "Payment already verified.",
      };
    }

    if (kind === "fail" || kind === "cancel") {
      await paymentModel.markFailedIfNotPaid(
        payment._id,
        kind === "fail" ? "failed" : "pending",
      );
      if (appointmentId) {
        await appointmentModel.transitionById(
          appointmentId,
          { paymentStatus: { $ne: "paid" } },
          { paymentStatus: kind === "fail" ? "failed" : "unpaid" },
        );
      }
      return {
        outcome: kind === "fail" ? "failed" : "cancelled",
        transactionId: tranId,
        appointmentId,
        paymentId,
        message: kind === "fail" ? "Payment failed." : "Payment was cancelled.",
      };
    }

    // For success / IPN callbacks, NEVER trust redirect payload alone — verify server-to-server.
    const validation = await validateSslCommerzTransaction(valId);
    const expectedAmount = Number(payment.amount ?? 0);
    const expectedCurrency = (payment.currency || "BDT").toUpperCase();

    const amountMatches = Math.abs(validation.amount - expectedAmount) <= 0.01;
    const currencyMatches = validation.currency.toUpperCase() === expectedCurrency;
    const tranMatches = validation.transactionId === tranId;

    if (!validation.valid || !tranMatches || !amountMatches || !currencyMatches) {
      await paymentModel.markFailedIfNotPaid(payment._id, "failed");
      if (appointmentId) {
        await appointmentModel.transitionById(
          appointmentId,
          { paymentStatus: { $ne: "paid" } },
          { paymentStatus: "failed" },
        );
      }
      return {
        outcome: "failed",
        transactionId: tranId,
        appointmentId,
        paymentId,
        message: validation.errorMessage || "Server-side payment verification failed.",
      };
    }

    const invoiceNumber = `INV-${tranId.replace(/[^A-Za-z0-9-]/g, "").slice(0, 40).toUpperCase()}`;
    await paymentModel.markVerifiedPaid({
      paymentId: payment._id,
      valId: validation.valId,
      bankTranId: validation.bankTranId,
      cardType: validation.cardType,
      invoiceNumber,
    });

    if (appointmentId) {
      await appointmentModel.transitionById(
        appointmentId,
        { status: "pending", paymentStatus: { $ne: "paid" } },
        { status: "confirmed", paymentStatus: "paid", paymentId },
      );
      // Ensure already-confirmed appointments also reflect paid status.
      await appointmentModel.transitionById(
        appointmentId,
        { paymentStatus: { $ne: "paid" } },
        { paymentStatus: "paid", paymentId },
      );
    }

    return {
      outcome: "paid",
      transactionId: tranId,
      appointmentId,
      paymentId,
      message: "Payment verified successfully.",
    };
  },

  async generateInvoicePdfForActor(
    actor: { id: string; role: UserRole },
    paymentId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    const doc = await paymentModel.findSafeById(String(paymentId ?? ""));
    if (!doc) throw new AppError(404, "Payment record not found");

    if (actor.role === "patient") {
      if (refToString(doc.patientId) !== actor.id) {
        throw new AppError(403, "You can only access your own invoices");
      }
    } else if (actor.role === "operator") {
      const doctor = await doctorModel.findByUserId(actor.id);
      const docDoctorId = refToString(doc.doctorId);
      const owns =
        doctor !== null &&
        (docDoctorId === doctor._id.toString() || docDoctorId === doctor.userId);
      if (!owns) throw new AppError(403, "Forbidden");
    } else if (actor.role !== "admin") {
      throw new AppError(403, "Forbidden");
    }

    if (!isVerifiedPaid(doc)) {
      throw new AppError(
        409,
        "Invoices are only available for verified paid transactions.",
      );
    }

    const appointmentId = refToString(doc.appointmentId) ?? "";
    const patientId = refToString(doc.patientId) ?? "";
    const doctorId = refToString(doc.doctorId) ?? "";

    const [appointment, patients, doctors] = await Promise.all([
      appointmentId ? appointmentModel.findById(appointmentId) : Promise.resolve(null),
      patientId ? appointmentModel.findPatientSummaries([patientId]) : Promise.resolve([]),
      doctorId ? appointmentModel.findDoctorSummaries([doctorId]) : Promise.resolve([]),
    ]);

    const patient = patients[0] ?? null;
    const doctor = doctors[0] ?? null;
    const invoiceNumber =
      doc.invoice?.invoiceNumber ||
      `INV-${(doc.transactionId || doc._id.toString().slice(-8)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 40).toUpperCase()}`;

    const formatReadable = (d?: Date | string | null) => {
      const iso = toIso(d ?? undefined);
      if (!iso) return new Date().toLocaleDateString("en-US", { dateStyle: "medium" });
      return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
    };

    const buffer = await generateInvoicePdfBuffer({
      invoiceNumber,
      issuedAt: formatReadable(doc.invoice?.generatedAt ?? doc.verifiedAt ?? doc.paidAt),
      transactionId: doc.transactionId || doc._id.toString(),
      provider: doc.provider || "sslcommerz",
      status: "paid",
      amount: Number(doc.amount ?? 0),
      currency: doc.currency || "BDT",
      patientName: patient?.name || "CareSync Patient",
      patientEmail: patient?.email || "—",
      doctorName: doctor?.fullName || "Specialist",
      doctorSpecialization: doctor?.specialization || "Medical Consultation",
      department: doctor?.department || "",
      appointmentId: appointmentId || "—",
      appointmentDate:
        typeof appointment?.appointmentDate === "string" ? appointment.appointmentDate : "—",
      appointmentTime:
        appointment?.startTime && appointment?.endTime
          ? `${appointment.startTime} - ${appointment.endTime}`
          : appointment?.startTime || "—",
      consultationType:
        typeof appointment?.consultationType === "string"
          ? appointment.consultationType
          : "in-person",
      paidAt: formatReadable(doc.paidAt ?? doc.verifiedAt),
    });

    const safeName = invoiceNumber.replace(/[^A-Za-z0-9_-]/g, "");
    return { buffer, filename: `CareSync-${safeName}.pdf` };
  },
};
