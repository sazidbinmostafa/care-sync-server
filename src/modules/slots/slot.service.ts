import type { ClientSession, Filter } from "mongodb";
import { getDB } from "../../config/db.ts";
import { AppError } from "../../utils/app-error.ts";
import { resolveDoctorConsultationMode } from "../../utils/helpers.ts";
import {
  doctorModel,
  type DoctorProfileDocument,
} from "../doctors/doctor.model.ts";
import {
  slotModel,
  type AppointmentTimeRecord,
  type SlotDocument,
  type SlotInsertFields,
  type SlotStatus,
  type SlotUpdateFields,
} from "./slot.model.ts";

/**
 * Fixed timezone for clinic schedules: Asia/Dhaka (UTC+06:00, no daylight saving).
 * Wall-clock `date` + `HH:mm` always map deterministically to UTC `startAt`/`endAt`,
 * independent of the server's host timezone.
 */
export const SLOT_TIMEZONE = "Asia/Dhaka";
export const SLOT_UTC_OFFSET_MINUTES = 6 * 60;
const SLOT_TIMEZONE_OFFSET_MS = SLOT_UTC_OFFSET_MINUTES * 60_000;

const MIN_SLOT_DURATION_MINUTES = 15;
const MAX_SLOT_DURATION_MINUTES = 12 * 60;
const MAX_CONSULTATION_FEE = 1_000_000;
const MAX_OPERATOR_SLOTS_RETURNED = 1000;

const SLOT_STATUSES: readonly SlotStatus[] = ["available", "held", "booked", "blocked"];

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

function assertBodyObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 2020 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimeValue(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function timeToMinutes(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Half-open interval overlap: [aStart, aEnd) overlaps [bStart, bEnd) iff aStart < bEnd && bStart < aEnd.
 * Adjacent slots (e.g. 10:00-10:30 and 10:30-11:00) do NOT overlap.
 */
export function rangesOverlap(
  aStartMinutes: number,
  aEndMinutes: number,
  bStartMinutes: number,
  bEndMinutes: number,
): boolean {
  return aStartMinutes < bEndMinutes && bStartMinutes < aEndMinutes;
}

function zonedTimeToUtcDate(dateKey: string, timeHHmm: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hours, minutes] = timeHHmm.split(":").map(Number);
  const utcMs = Date.UTC(year, month - 1, day, hours, minutes, 0, 0) - SLOT_TIMEZONE_OFFSET_MS;
  return new Date(utcMs);
}

export function getTodayKeyInZone(now: Date = new Date()): string {
  return new Date(now.getTime() + SLOT_TIMEZONE_OFFSET_MS).toISOString().slice(0, 10);
}

function validateDateInput(value: unknown, field = "date"): string {
  if (!isValidDateKey(value)) {
    throw badRequest(`${field} must be a valid calendar date in YYYY-MM-DD format`, { field });
  }
  return value;
}

function validateTimeInput(value: unknown, field: "startTime" | "endTime"): string {
  if (!isValidTimeValue(value)) {
    throw badRequest(`${field} must be a valid 24-hour time in HH:mm format`, { field });
  }
  return value;
}

function validateSlotTimes(date: string, startTime: string, endTime: string) {
  const startMin = timeToMinutes(startTime);
  const endMin = timeToMinutes(endTime);

  if (endMin <= startMin) {
    throw badRequest("End time must be after start time", { field: "endTime" });
  }
  const duration = endMin - startMin;
  if (duration < MIN_SLOT_DURATION_MINUTES) {
    throw badRequest(`Slot duration must be at least ${MIN_SLOT_DURATION_MINUTES} minutes`, {
      field: "endTime",
    });
  }
  if (duration > MAX_SLOT_DURATION_MINUTES) {
    throw badRequest("Slot duration cannot exceed 12 hours", { field: "endTime" });
  }

  const startAt = zonedTimeToUtcDate(date, startTime);
  const endAt = zonedTimeToUtcDate(date, endTime);
  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
    throw badRequest("Invalid slot date or time");
  }

  return { date, startTime, endTime, startMin, endMin, startAt, endAt };
}

function assertFutureStart(startAt: Date): void {
  if (startAt.getTime() <= Date.now()) {
    throw badRequest("Slot start time must be in the future");
  }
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

function toIso(value: Date): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : new Date().toISOString();
}

function toSlotDto(doc: SlotDocument) {
  return {
    id: doc._id.toString(),
    _id: doc._id.toString(),
    doctorId: doc.doctorId,
    date: doc.date,
    startTime: doc.startTime,
    endTime: doc.endTime,
    startAt: toIso(doc.startAt),
    endAt: toIso(doc.endAt),
    consultationFee: doc.consultationFee,
    fee: doc.consultationFee,
    consultationMode: doc.consultationMode,
    status: doc.status,
    holdExpiresAt: doc.holdExpiresAt ? toIso(doc.holdExpiresAt) : null,
    appointmentId: doc.appointmentId ?? null,
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

function toPublicSlotDto(doc: SlotDocument) {
  return {
    id: doc._id.toString(),
    _id: doc._id.toString(),
    doctorId: doc.doctorId,
    date: doc.date,
    startTime: doc.startTime,
    endTime: doc.endTime,
    startAt: toIso(doc.startAt),
    endAt: toIso(doc.endAt),
    consultationFee: doc.consultationFee,
    fee: doc.consultationFee,
    consultationMode: doc.consultationMode,
    status: doc.status,
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

function appointmentConflictsWithWindow(
  appointment: AppointmentTimeRecord,
  date: string,
  startMin: number,
  endMin: number,
  startAt: Date,
  endAt: Date,
): boolean {
  if (typeof appointment.startTime === "string" && typeof appointment.endTime === "string") {
    const apptDate = appointment.appointmentDate || appointment.date;
    if (apptDate === date && isValidTimeValue(appointment.startTime) && isValidTimeValue(appointment.endTime)) {
      const aStart = timeToMinutes(appointment.startTime);
      const aEnd = timeToMinutes(appointment.endTime);
      if (rangesOverlap(startMin, endMin, aStart, aEnd)) {
        return true;
      }
    }
  }

  const apptStartMs =
    appointment.startAt instanceof Date
      ? appointment.startAt.getTime()
      : typeof appointment.startAt === "string"
        ? Date.parse(appointment.startAt)
        : Number.NaN;
  const apptEndMs =
    appointment.endAt instanceof Date
      ? appointment.endAt.getTime()
      : typeof appointment.endAt === "string"
        ? Date.parse(appointment.endAt)
        : Number.NaN;

  if (!Number.isNaN(apptStartMs) && !Number.isNaN(apptEndMs)) {
    return startAt.getTime() < apptEndMs && apptStartMs < endAt.getTime();
  }

  const apptDate = appointment.appointmentDate || appointment.date;
  return Boolean(apptDate === date);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function isTransientConcurrencyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const err = error as {
    code?: unknown;
    errorLabels?: unknown;
    message?: unknown;
    cause?: unknown;
  };

  const labels = Array.isArray(err.errorLabels) ? err.errorLabels : [];
  if (
    labels.includes("TransientTransactionError") ||
    labels.includes("UnknownTransactionCommitResult")
  ) {
    return true;
  }
  if (err.code === 112 || err.code === 251) return true; // WriteConflict / NoSuchTransaction (lock conflict)
  if (typeof err.message === "string" && err.message.includes("WriteConflict")) return true;

  return isTransientConcurrencyError(err.cause);
}

function isTransactionsUnsupportedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const err = error as { code?: unknown; message?: unknown };
  if (err.code === 20) return true; // IllegalOperation on standalone MongoDB
  return (
    typeof err.message === "string" &&
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(err.message)
  );
}

/**
 * Runs a doctor-scoped mutation serially per doctor.
 * Inside a MongoDB transaction we first acquire a write lock on the parent doctorProfiles document
 * so simultaneous writers conflict and retry (taking a fresh snapshot after the winner commits),
 * then re-check overlap and mutate atomically.
 */
export async function runSerializedDoctorWrite<T>(
  doctorProfileId: string,
  work: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  const executeNonTransactional = async (): Promise<T> => work(undefined);

  const client = getDB().client;
  const maxAttempts = 25;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const session = client.startSession();
    try {
      let output: T | undefined;
      await session.withTransaction(async () => {
        output = await work(session);
      });
      return output as T;
    } catch (error) {
      lastError = error;
      if (isTransactionsUnsupportedError(error)) {
        return executeNonTransactional();
      }
      if (isTransientConcurrencyError(error) && attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(5 * (attempt + 1), 50)));
        continue;
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  throw lastError;
}

async function assertNoConflicts(
  doctor: DoctorProfileDocument,
  window: {
    date: string;
    startTime: string;
    endTime: string;
    startMin: number;
    endMin: number;
    startAt: Date;
    endAt: Date;
  },
  excludeSlotId?: string,
  session?: ClientSession,
): Promise<void> {
  // 1. Overlapping slots for the same doctor (checked in service layer with rangesOverlap).
  const overlappingDocs = await slotModel.findOverlapping(
    doctor._id.toString(),
    window.startAt,
    window.endAt,
    excludeSlotId ? { excludeSlotId } : undefined,
    session,
  );

  for (const other of overlappingDocs) {
    if (excludeSlotId && other._id.toString() === excludeSlotId) continue;
    if (
      rangesOverlap(
        window.startMin,
        window.endMin,
        timeToMinutes(other.startTime),
        timeToMinutes(other.endTime),
      )
    ) {
      throw new AppError(
        409,
        `Slot overlaps an existing ${other.status} slot (${other.startTime}-${other.endTime}) for this doctor`,
      );
    }
  }

  // 2. Cross-check existing non-cancelled appointments to guard against state drift.
  const appointments = await slotModel.findAppointmentsInRange(
    [doctor._id.toString(), doctor.userId],
    window.startAt,
    window.endAt,
    window.date,
    session,
  );
  for (const appointment of appointments) {
    if (
      appointmentConflictsWithWindow(
        appointment,
        window.date,
        window.startMin,
        window.endMin,
        window.startAt,
        window.endAt,
      )
    ) {
      throw new AppError(409, "Slot overlaps an existing appointment for this doctor");
    }
  }
}

async function assertSlotHasNoActiveAppointment(
  slotId: string,
  session?: ClientSession,
): Promise<void> {
  const appointments = await slotModel.findAppointmentsBySlotId(slotId, session);
  if (appointments.length > 0) {
    throw new AppError(409, "Slot is referenced by an active appointment and cannot be changed");
  }
}

function assertDoctorCanManageSchedule(doctor: DoctorProfileDocument): void {
  if (doctor.isActive !== true || doctor.status === "suspended") {
    throw new AppError(403, "Doctor profile is inactive or suspended");
  }
}

function isDoctorPubliclyBookable(doctor: DoctorProfileDocument | null): doctor is DoctorProfileDocument {
  return Boolean(
    doctor &&
      doctor.verificationStatus === "approved" &&
      doctor.status === "approved" &&
      doctor.isActive === true,
  );
}

function parseQueryDateRange(query: Record<string, unknown>): Filter<SlotDocument> {
  const dateFilter: Filter<SlotDocument> = {};

  if (query.date !== undefined) {
    const date = validateDateInput(query.date);
    dateFilter.date = date;
  }

  const from = query.from !== undefined ? validateDateInput(query.from, "from") : undefined;
  const to = query.to !== undefined ? validateDateInput(query.to, "to") : undefined;

  if (from && to && from > to) {
    throw badRequest("from date cannot be after to date");
  }

  if (dateFilter.date === undefined && (from || to)) {
    const range: { $gte?: string; $lte?: string } = {};
    if (from) range.$gte = from;
    if (to) range.$lte = to;
    dateFilter.date = range;
  }

  return dateFilter;
}

async function getOwnedSlotOrThrow(
  userId: string,
  slotId: string,
): Promise<{ doctor: DoctorProfileDocument; slot: SlotDocument }> {
  if (!userId) throw new AppError(401, "Unauthorized");
  const doctor = await doctorModel.findByUserId(userId);
  if (!doctor) {
    throw new AppError(404, "Doctor profile not found");
  }

  const slot = await slotModel.findById(slotId);
  if (!slot) {
    throw new AppError(404, "Slot not found");
  }
  if (slot.doctorId !== doctor._id.toString()) {
    throw new AppError(403, "You can only manage slots belonging to your own doctor profile");
  }

  return { doctor, slot };
}

export const slotService = {
  /**
   * Create an availability slot. doctorId is derived exclusively from the authenticated
   * operator's doctorProfiles document — never from the request body.
   */
  async createMySlot(userId: string, body: unknown) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const doctor = await doctorModel.findByUserId(userId);
    if (!doctor) {
      throw new AppError(404, "Doctor profile not found. Create your professional profile before adding slots.");
    }
    assertDoctorCanManageSchedule(doctor);

    const record = assertBodyObject(body);

    const date = validateDateInput(record.date);
    const startTime = validateTimeInput(record.startTime, "startTime");
    const endTime = validateTimeInput(record.endTime, "endTime");
    const window = validateSlotTimes(date, startTime, endTime);

    const todayKey = getTodayKeyInZone();
    if (date < todayKey) {
      throw badRequest("date cannot be in the past");
    }
    assertFutureStart(window.startAt);

    const rawFee =
      record.consultationFee !== undefined ? record.consultationFee : record.fee;
    const consultationFee =
      rawFee !== undefined ? validateFee(rawFee) : doctor.consultationFee;

    const rawMode =
      record.consultationMode !== undefined
        ? record.consultationMode
        : record.consultationType;
    const doctorModes =
      Array.isArray(doctor.consultationModes) && doctor.consultationModes.length > 0
        ? doctor.consultationModes
        : ["in-person"];
    const consultationMode =
      rawMode !== undefined
        ? resolveDoctorConsultationMode(rawMode, doctorModes)
        : doctorModes[0];

    // Operators may create open availability ("available") or a pre-blocked break ("blocked").
    // Checkout-managed states (held, booked) can never be set directly.
    let status: SlotStatus = "available";
    const requestedStatus = record.kind !== undefined ? record.kind : record.status;
    if (requestedStatus !== undefined) {
      if (typeof requestedStatus !== "string" || !SLOT_STATUSES.includes(requestedStatus as SlotStatus)) {
        throw badRequest("Invalid slot status");
      }
      if (requestedStatus === "booked" || requestedStatus === "held") {
        throw badRequest("held and booked statuses are managed by the booking flow only");
      }
      status = requestedStatus as SlotStatus;
    }

    const doctorProfileId = doctor._id.toString();

    try {
      const created = await runSerializedDoctorWrite(doctorProfileId, async (session) => {
        // 1. Acquire per-doctor write lock inside the transaction first.
        await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

        // 2. Re-check overlap & active appointments in the serialized context.
        await assertNoConflicts(doctor, window, undefined, session);

        const fields: SlotInsertFields = {
          doctorId: doctorProfileId,
          date,
          startTime,
          endTime,
          startAt: window.startAt,
          endAt: window.endAt,
          consultationFee,
          consultationMode,
          status,
          holdExpiresAt: null,
        };
        return slotModel.insert(fields, session);
      });

      return toSlotDto(created);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "A slot already exists at this start time for this doctor");
      }
      throw error;
    }
  },

  async listMySlots(userId: string, query: Record<string, unknown>) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const doctor = await doctorModel.findByUserId(userId);

    const filter: Filter<SlotDocument> = {
      ...parseQueryDateRange(query),
      doctorId: doctor ? doctor._id.toString() : "__none__",
    };

    if (query.status !== undefined) {
      if (
        typeof query.status !== "string" ||
        !SLOT_STATUSES.includes(query.status as SlotStatus)
      ) {
        throw badRequest("status must be one of available, held, booked, blocked");
      }
      filter.status = query.status as SlotStatus;
    }

    const docs = await slotModel.findMany(filter, {
      sort: { startAt: 1, _id: 1 },
      limit: MAX_OPERATOR_SLOTS_RETURNED,
    });

    return {
      slots: docs.map(toSlotDto),
      total: docs.length,
    };
  },

  async getSlotForActor(
    actor: { id: string; role: "patient" | "operator" | "admin" },
    slotId: string,
  ) {
    if (!actor?.id) throw new AppError(401, "Unauthorized");
    const slot = await slotModel.findById(slotId);
    if (!slot) throw new AppError(404, "Slot not found");

    if (actor.role === "admin") {
      return toSlotDto(slot);
    }
    if (actor.role !== "operator") {
      throw new AppError(403, "Forbidden");
    }

    const doctor = await doctorModel.findByUserId(actor.id);
    if (!doctor || slot.doctorId !== doctor._id.toString()) {
      throw new AppError(403, "You can only access your own slots");
    }
    return toSlotDto(slot);
  },

  async updateMySlot(userId: string, slotId: string, body: unknown) {
    const { doctor } = await getOwnedSlotOrThrow(userId, slotId);
    assertDoctorCanManageSchedule(doctor);
    const record = assertBodyObject(body);

    if (record.status === "booked" || record.status === "held") {
      throw new AppError(409, "Slots cannot be moved to held or booked status manually");
    }

    const doctorProfileId = doctor._id.toString();

    try {
      const updated = await runSerializedDoctorWrite(doctorProfileId, async (session) => {
        await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

        const current = await slotModel.findById(slotId, session);
        if (!current) throw new AppError(404, "Slot not found");
        if (current.doctorId !== doctorProfileId) {
          throw new AppError(403, "You can only manage your own slots");
        }
        if (current.status !== "available") {
          throw new AppError(
            409,
            `${current.status.charAt(0).toUpperCase() + current.status.slice(1)} slots cannot be modified`,
          );
        }

        await assertSlotHasNoActiveAppointment(slotId, session);

        const date =
          record.date !== undefined ? validateDateInput(record.date) : current.date;
        const startTime =
          record.startTime !== undefined
            ? validateTimeInput(record.startTime, "startTime")
            : current.startTime;
        const endTime =
          record.endTime !== undefined
            ? validateTimeInput(record.endTime, "endTime")
            : current.endTime;

        const window = validateSlotTimes(date, startTime, endTime);
        assertFutureStart(window.startAt);

        const rawFee =
          record.consultationFee !== undefined ? record.consultationFee : record.fee;
        const consultationFee =
          rawFee !== undefined ? validateFee(rawFee) : current.consultationFee;

        const rawMode =
          record.consultationMode !== undefined
            ? record.consultationMode
            : record.consultationType;
        const doctorModes =
          Array.isArray(doctor.consultationModes) && doctor.consultationModes.length > 0
            ? doctor.consultationModes
            : ["in-person"];
        const consultationMode =
          rawMode !== undefined
            ? resolveDoctorConsultationMode(rawMode, doctorModes)
            : current.consultationMode;

        const nextStatus: SlotStatus =
          record.status === "blocked" ? "blocked" : current.status;

        await assertNoConflicts(doctor, window, slotId, session);

        const fields: SlotUpdateFields = {
          date,
          startTime,
          endTime,
          startAt: window.startAt,
          endAt: window.endAt,
          consultationFee,
          consultationMode,
          status: nextStatus,
          holdExpiresAt: null,
        };

        const result = await slotModel.updateById(slotId, fields, session);
        if (!result) throw new AppError(404, "Slot not found");
        return result;
      });

      return toSlotDto(updated);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "A slot already exists at this start time for this doctor");
      }
      throw error;
    }
  },

  async deleteMySlot(userId: string, slotId: string) {
    const { doctor } = await getOwnedSlotOrThrow(userId, slotId);
    const doctorProfileId = doctor._id.toString();

    await runSerializedDoctorWrite(doctorProfileId, async (session) => {
      await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

      const current = await slotModel.findById(slotId, session);
      if (!current) throw new AppError(404, "Slot not found");
      if (current.doctorId !== doctorProfileId) {
        throw new AppError(403, "You can only manage your own slots");
      }
      if (current.status === "booked") {
        throw new AppError(409, "Booked slots cannot be deleted");
      }
      if (current.status === "held") {
        throw new AppError(409, "Held slots cannot be deleted");
      }

      await assertSlotHasNoActiveAppointment(slotId, session);

      const deleted = await slotModel.deleteById(slotId, session);
      if (!deleted) throw new AppError(404, "Slot not found");
    });

    return { id: slotId, _id: slotId, deleted: true };
  },

  async blockMySlot(userId: string, slotId: string) {
    const { doctor } = await getOwnedSlotOrThrow(userId, slotId);
    const doctorProfileId = doctor._id.toString();

    const updated = await runSerializedDoctorWrite(doctorProfileId, async (session) => {
      await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

      const current = await slotModel.findById(slotId, session);
      if (!current) throw new AppError(404, "Slot not found");
      if (current.doctorId !== doctorProfileId) {
        throw new AppError(403, "You can only manage your own slots");
      }
      if (current.status === "booked") {
        throw new AppError(409, "Booked slots cannot be blocked");
      }
      if (current.status === "held") {
        throw new AppError(409, "Held slots cannot be blocked");
      }
      if (current.status === "blocked") {
        return current;
      }

      await assertSlotHasNoActiveAppointment(slotId, session);

      const result = await slotModel.updateById(
        slotId,
        { status: "blocked", holdExpiresAt: null },
        session,
      );
      if (!result) throw new AppError(404, "Slot not found");
      return result;
    });

    return toSlotDto(updated);
  },

  async unblockMySlot(userId: string, slotId: string) {
    const { doctor } = await getOwnedSlotOrThrow(userId, slotId);
    assertDoctorCanManageSchedule(doctor);
    const doctorProfileId = doctor._id.toString();

    const updated = await runSerializedDoctorWrite(doctorProfileId, async (session) => {
      await slotModel.acquireDoctorScheduleLock(doctorProfileId, session);

      const current = await slotModel.findById(slotId, session);
      if (!current) throw new AppError(404, "Slot not found");
      if (current.doctorId !== doctorProfileId) {
        throw new AppError(403, "You can only manage your own slots");
      }
      if (current.status === "available") {
        return current;
      }
      if (current.status !== "blocked") {
        throw new AppError(409, `Only blocked slots can be unblocked (current status: ${current.status})`);
      }

      const window = validateSlotTimes(current.date, current.startTime, current.endTime);
      await assertNoConflicts(doctor, window, slotId, session);

      const result = await slotModel.updateById(
        slotId,
        { status: "available", holdExpiresAt: null },
        session,
      );
      if (!result) throw new AppError(404, "Slot not found");
      return result;
    });

    return toSlotDto(updated);
  },

  /**
   * Public availability for approved and active doctors only.
   * Unapproved, rejected, pending, suspended, or inactive doctors never expose public slots.
   */
  async listPublicDoctorSlots(doctorIdentifier: string, query: Record<string, unknown>) {
    if (typeof doctorIdentifier !== "string" || !doctorIdentifier.trim()) {
      throw new AppError(404, "Doctor not found");
    }

    const doctor = await doctorModel.findByIdOrUserId(doctorIdentifier.trim());
    if (!isDoctorPubliclyBookable(doctor)) {
      throw new AppError(404, "Doctor not found");
    }
    const owner = await doctorModel.findUserById(doctor.userId);
    if (owner?.isBlocked) {
      throw new AppError(404, "Doctor not found");
    }

    const filter: Filter<SlotDocument> = {
      doctorId: doctor._id.toString(),
      status: "available",
      ...parseQueryDateRange(query),
    };

    const docs = await slotModel.findMany(filter, {
      sort: { startAt: 1, _id: 1 },
      limit: MAX_OPERATOR_SLOTS_RETURNED,
    });

    return docs.map(toPublicSlotDto);
  },
};
