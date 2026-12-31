import { ObjectId, type ClientSession, type Filter, type Sort } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { hasControlCharacters } from "../../utils/helpers.ts";
import { type UserRole } from "../../middlewares/authenticate.ts";
import { doctorModel, type DoctorProfileDocument } from "../doctors/doctor.model.ts";
import { paymentModel } from "../payments/payment.model.ts";
import { toSafePaymentDto } from "../payments/payment.service.ts";
import { slotModel } from "../slots/slot.model.ts";
import { runSerializedDoctorWrite } from "../slots/slot.service.ts";
import {
  appointmentModel,
  type AppointmentDocument,
  type DoctorSummaryRecord,
  type PatientSummaryRecord,
} from "./appointment.model.ts";

const REASON_MAX_LENGTH = 500;

const OPERATOR_TRANSITIONS: Record<
  "confirmed" | "rejected" | "completed",
  { from: readonly string[]; verb: string }
> = {
  confirmed: { from: ["pending"], verb: "confirm" },
  rejected: { from: ["pending"], verb: "reject" },
  completed: { from: ["confirmed"], verb: "complete" },
};

export type OperatorTargetStatus = keyof typeof OPERATOR_TRANSITIONS;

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
    cancellationReason:
      typeof doc.cancellationReason === "string" ? doc.cancellationReason : null,
    rejectionReason: typeof doc.rejectionReason === "string" ? doc.rejectionReason : null,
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
    const trimmed = validateAppointmentIdParam(idOrObjectId);
    const doc = await appointmentModel.findById(trimmed);
    if (!doc) {
      throw new AppError(404, "Appointment not found");
    }
    const [enriched] = await enrichAppointments([doc]);
    return enriched;
  },

  /**
   * Patient booking from a real operator-created available slot.
   * Atomically claims the slot (status -> booked) and inserts a pending/unpaid appointment.
   * Never trusts client-supplied doctorId, patientId, consultationFee, or status.
   */
  async bookForPatient(actor: { id: string; role: UserRole }, body: unknown) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    if (actor.role !== "patient") {
      throw new AppError(403, "Only patients can book appointments");
    }

    const record = assertBodyObject(body);
    const rawSlotId = record.slotId;
    if (typeof rawSlotId !== "string" || !ObjectId.isValid(rawSlotId.trim())) {
      throw badRequest("slotId must be a valid slot id", { field: "slotId" });
    }
    const slotId = rawSlotId.trim();
    const reason = parseOptionalReason(record.reason, "reason");

    const slot = await slotModel.findById(slotId);
    if (!slot) throw new AppError(404, "Slot not found");

    const doctor = await doctorModel.findById(slot.doctorId);
    assertDoctorAcceptingBookings(doctor);
    const owner = await doctorModel.findUserById(doctor.userId);
    if (owner?.isBlocked) {
      throw new AppError(409, "Doctor is not currently accepting bookings");
    }

    if (slot.status !== "available") {
      throw new AppError(409, "This slot is no longer available");
    }
    if (slot.startAt.getTime() <= Date.now()) {
      throw badRequest("Cannot book a slot in the past", { field: "slotId" });
    }

    const doctorProfileId = doctor._id.toString();
    const patientRefFilter = buildRefInFilter("patientId", [actor.id]);
    const doctorRefFilter = buildRefInFilter("doctorId", [doctorProfileId, doctor.userId]);
    const appointmentObjectId = new ObjectId();

    let created: AppointmentDocument;
    try {
      created = await runSerializedDoctorWrite(
        doctorProfileId,
        async (session: ClientSession | undefined) => {
          await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

          const currentSlot = await slotModel.findById(slotId, session);
          if (!currentSlot || currentSlot.status !== "available") {
            throw new AppError(409, "This slot is no longer available");
          }
          if (currentSlot.startAt.getTime() <= Date.now()) {
            throw badRequest("Cannot book a slot in the past", { field: "slotId" });
          }

          const activeForSlot = await slotModel.findAppointmentsBySlotId(slotId, session);
          if (activeForSlot.length > 0) {
            throw new AppError(409, "This slot has already been booked");
          }

          const overlapFilter: Filter<AppointmentDocument> = {
            $and: [
              patientRefFilter,
              doctorRefFilter,
              { status: { $nin: ["cancelled", "rejected", "expired"] } },
              {
                $or: [
                  { startAt: { $lt: currentSlot.endAt }, endAt: { $gt: currentSlot.startAt } },
                  {
                    appointmentDate: currentSlot.date,
                    startTime: currentSlot.startTime,
                  },
                ],
              },
            ],
          };
          const overlappingCount = await appointmentModel.count(overlapFilter, session);
          if (overlappingCount > 0) {
            throw new AppError(
              409,
              "You already have an active appointment for this doctor at this time",
            );
          }

          const claimed = await slotModel.bookAvailableSlot(
            slotId,
            appointmentObjectId.toString(),
            session,
          );
          if (!claimed) {
            throw new AppError(409, "This slot is no longer available");
          }

          try {
            return await appointmentModel.insert(
              {
                _id: appointmentObjectId,
                patientId: actor.id,
                doctorId: doctorProfileId,
                slotId,
                status: "pending",
                paymentStatus: "unpaid",
                consultationFee: currentSlot.consultationFee,
                currency: "BDT",
                appointmentDate: currentSlot.date,
                startTime: currentSlot.startTime,
                endTime: currentSlot.endTime,
                startAt: currentSlot.startAt,
                endAt: currentSlot.endAt,
                consultationType: currentSlot.consultationMode,
                consultationMode: currentSlot.consultationMode,
                ...(reason ? { reason } : {}),
              },
              session,
            );
          } catch (insertError) {
            // Non-transactional fallback (standalone MongoDB): release the claimed slot on failure.
            if (!session) {
              await slotModel.releaseSlotForAppointment(slotId);
            }
            throw insertError;
          }
        },
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "This slot has already been booked");
      }
      throw error;
    }

    const [enriched] = await enrichAppointments([created]);
    return enriched;
  },

  async listForPatient(userId: string, rawQuery: Record<string, unknown>) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const query = sanitizeQueryObject(rawQuery);
    const filter = await buildAdminAppointmentFilter(query);
    const scopedFilter: Filter<AppointmentDocument> = {
      $and: [filter, buildRefInFilter("patientId", [userId])],
    };
    return listScopedAppointments(scopedFilter, query);
  },

  async listForOperator(userId: string, rawQuery: Record<string, unknown>) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const query = sanitizeQueryObject(rawQuery);
    const page = parsePositiveInt(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveInt(query.limit, "limit", 20, 100);

    const doctor = await doctorModel.findByUserId(userId);
    if (!doctor) {
      return { appointments: [], pagination: buildPagination(page, limit, 0) };
    }

    // Strip any client doctorId so operators can never widen scope beyond their own profile.
    const filter = await buildAdminAppointmentFilter({ ...query, doctorId: undefined });
    const scopedFilter: Filter<AppointmentDocument> = {
      $and: [
        filter,
        buildRefInFilter("doctorId", [doctor._id.toString(), doctor.userId]),
      ],
    };
    return listScopedAppointments(scopedFilter, query, page, limit);
  },

  async getForActor(actor: { id: string; role: UserRole }, id: string) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    const trimmed = validateAppointmentIdParam(id);
    const doc = await appointmentModel.findById(trimmed);
    if (!doc) throw new AppError(404, "Appointment not found");

    if (actor.role !== "admin") {
      if (actor.role === "patient") {
        if (refString(doc.patientId) !== actor.id) {
          throw new AppError(404, "Appointment not found");
        }
      } else if (actor.role === "operator") {
        const doctor = await doctorModel.findByUserId(actor.id);
        const docDoctorId = refString(doc.doctorId);
        const owns =
          doctor !== null &&
          (docDoctorId === doctor._id.toString() || docDoctorId === doctor.userId);
        if (!owns) throw new AppError(404, "Appointment not found");
      } else {
        throw new AppError(403, "Forbidden");
      }
    }

    const [enriched] = await enrichAppointments([doc]);
    return enriched;
  },

  async cancelForPatient(
    userId: string,
    appointmentIdParam: string,
    body?: unknown,
  ) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const appointmentId = validateAppointmentIdParam(appointmentIdParam);
    const record = body === undefined || body === null ? {} : assertBodyObject(body);
    const reason = parseOptionalReason(
      record.reason !== undefined ? record.reason : record.cancellationReason,
      "reason",
    );

    const existing = await appointmentModel.findById(appointmentId);
    if (!existing) throw new AppError(404, "Appointment not found");
    if (refString(existing.patientId) !== userId) {
      throw new AppError(403, "You can only cancel your own appointments");
    }
    const currentStatus = existing.status || "pending";
    if (!["pending", "confirmed"].includes(currentStatus)) {
      throw new AppError(
        409,
        `Cannot cancel an appointment with status '${currentStatus}'`,
      );
    }

    const payments = await paymentModel.findSafeByAppointmentIds([appointmentId]);
    const hasVerifiedPaid = payments.some(
      (p) => (p.status ?? p.paymentStatus) === "paid" && p.verified !== false,
    );
    if (hasVerifiedPaid || existing.paymentStatus === "paid") {
      throw new AppError(
        409,
        "Paid appointments cannot be cancelled online without refund processing",
      );
    }

    const doctorRef = refString(existing.doctorId);
    const lockKey = ObjectId.isValid(doctorRef) ? doctorRef : null;

    const execute = async (session?: ClientSession) => {
      const current = await appointmentModel.findById(appointmentId, session);
      if (!current || refString(current.patientId) !== userId) {
        throw new AppError(404, "Appointment not found");
      }
      if (!["pending", "confirmed"].includes(current.status || "pending")) {
        throw new AppError(
          409,
          `Cannot cancel an appointment with status '${current.status || "pending"}'`,
        );
      }

      const slotId = refString(current.slotId);
      const updated = await appointmentModel.transitionById(
        appointmentId,
        { status: { $in: ["pending", "confirmed"] } },
        {
          status: "cancelled",
          ...(reason ? { cancellationReason: reason } : {}),
          ...(slotId ? { releasedSlotId: slotId } : {}),
        },
        session,
        true,
      );
      if (!updated) {
        throw new AppError(409, "Appointment status changed; refresh and try again");
      }

      if (slotId) {
        await slotModel.releaseSlotForAppointment(slotId, session);
      }
      return updated;
    };

    const updated = lockKey
      ? await runSerializedDoctorWrite(lockKey, async (session) => {
          await slotModel.acquireDoctorScheduleLock(lockKey, session);
          return execute(session);
        })
      : await execute();

    const [enriched] = await enrichAppointments([updated]);
    return enriched;
  },

  async changeStatusForOperator(
    userId: string,
    appointmentIdParam: string,
    targetStatus: OperatorTargetStatus,
    body?: unknown,
  ) {
    if (!userId) throw new AppError(401, "Unauthorized");
    if (!Object.prototype.hasOwnProperty.call(OPERATOR_TRANSITIONS, targetStatus)) {
      throw badRequest("status must be one of confirmed, rejected, completed", {
        field: "status",
      });
    }
    const appointmentId = validateAppointmentIdParam(appointmentIdParam);
    const record = body === undefined || body === null ? {} : assertBodyObject(body);
    const reason =
      targetStatus === "rejected"
        ? parseOptionalReason(record.reason, "reason")
        : undefined;

    const doctor = await doctorModel.findByUserId(userId);
    if (!doctor) throw new AppError(404, "Doctor profile not found");

    const doctorProfileId = doctor._id.toString();
    const transition = OPERATOR_TRANSITIONS[targetStatus];

    const updated = await runSerializedDoctorWrite(
      doctorProfileId,
      async (session: ClientSession | undefined) => {
        await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

        const current = await appointmentModel.findById(appointmentId, session);
        if (!current) throw new AppError(404, "Appointment not found");
        const docDoctorId = refString(current.doctorId);
        if (docDoctorId !== doctorProfileId && docDoctorId !== doctor.userId) {
          throw new AppError(
            403,
            "You can only manage appointments for your own doctor profile",
          );
        }

        const currentStatus = current.status || "pending";
        if (!transition.from.includes(currentStatus)) {
          throw new AppError(
            409,
            `Cannot ${transition.verb} an appointment with status '${currentStatus}'`,
          );
        }

        if (targetStatus === "rejected") {
          if (current.paymentStatus === "paid") {
            throw new AppError(
              409,
              "Paid appointments cannot be rejected without refund processing",
            );
          }
          const slotId = refString(current.slotId);
          const next = await appointmentModel.transitionById(
            appointmentId,
            { status: { $in: [...transition.from] } },
            {
              status: "rejected",
              ...(reason ? { rejectionReason: reason } : {}),
              ...(slotId ? { releasedSlotId: slotId } : {}),
            },
            session,
            true,
          );
          if (!next) {
            throw new AppError(409, "Appointment status changed; refresh and try again");
          }
          if (slotId) {
            await slotModel.releaseSlotForAppointment(slotId, session);
          }
          return next;
        }

        const next = await appointmentModel.transitionById(
          appointmentId,
          { status: { $in: [...transition.from] } },
          { status: targetStatus },
          session,
          false,
        );
        if (!next) {
          throw new AppError(409, "Appointment status changed; refresh and try again");
        }
        return next;
      },
    );

    const [enriched] = await enrichAppointments([updated]);
    return enriched;
  },
};

function assertBodyObject(body: unknown): Record<string, unknown> {
  if (body === null || body === undefined) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function sanitizeQueryObject(rawQuery: Record<string, unknown>): Record<string, unknown> {
  return rawQuery !== null && typeof rawQuery === "object" && !Array.isArray(rawQuery)
    ? rawQuery
    : {};
}

function validateAppointmentIdParam(value: unknown): string {
  const trimmed = String(value ?? "").trim();
  if (!trimmed || trimmed.length > 64 || hasControlCharacters(trimmed)) {
    throw badRequest("Invalid appointment id", { field: "appointmentId" });
  }
  return trimmed;
}

function parseOptionalReason(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw badRequest(`${field} must be a string`, { field });
  }
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (normalized.length > REASON_MAX_LENGTH) {
    throw badRequest(`${field} must be at most ${REASON_MAX_LENGTH} characters`, {
      field,
    });
  }
  if (hasControlCharacters(normalized, true)) {
    throw badRequest(`${field} contains invalid characters`, { field });
  }
  return normalized || undefined;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function buildRefInFilter(
  field: "doctorId" | "patientId",
  ids: string[],
): Filter<AppointmentDocument> {
  const values: Array<string | ObjectId> = [];
  for (const raw of ids) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    values.push(trimmed);
    if (ObjectId.isValid(trimmed)) values.push(new ObjectId(trimmed));
  }
  if (values.length === 0) {
    return { [field]: "__no_matching_reference__" } as Filter<AppointmentDocument>;
  }
  return { [field]: { $in: values } } as Filter<AppointmentDocument>;
}

function assertDoctorAcceptingBookings(
  doctor: DoctorProfileDocument | null,
): asserts doctor is DoctorProfileDocument {
  if (
    !doctor ||
    doctor.verificationStatus !== "approved" ||
    doctor.status !== "approved" ||
    doctor.isActive !== true
  ) {
    throw new AppError(409, "This doctor is not currently accepting bookings");
  }
}

function resolveScopedSort(query: Record<string, unknown>): Sort {
  const sortRaw = firstString(query.sortBy) ?? firstString(query.sort);
  const field =
    sortRaw === "startAt" || sortRaw === "appointmentDate" || sortRaw === "createdAt"
      ? sortRaw
      : "createdAt";
  const orderRaw = firstString(query.order) ?? firstString(query.sortOrder);
  const direction = orderRaw === "asc" ? 1 : -1;
  return { [field]: direction, _id: direction };
}

async function listScopedAppointments(
  scopedFilter: Filter<AppointmentDocument>,
  query: Record<string, unknown>,
  parsedPage?: number,
  parsedLimit?: number,
) {
  const page = parsedPage ?? parsePositiveInt(query.page, "page", 1, 1_000_000);
  const limit = parsedLimit ?? parsePositiveInt(query.limit, "limit", 20, 100);
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    appointmentModel.findMany(scopedFilter, {
      sort: resolveScopedSort(query),
      skip,
      limit,
    }),
    appointmentModel.count(scopedFilter),
  ]);

  const appointments = await enrichAppointments(docs);
  return {
    appointments,
    pagination: buildPagination(page, limit, total),
  };
}
