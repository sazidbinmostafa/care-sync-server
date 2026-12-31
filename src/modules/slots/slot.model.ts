import {
  ObjectId,
  type ClientSession,
  type Collection,
  type Filter,
  type Sort,
} from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

export type SlotStatus = "available" | "held" | "booked" | "blocked";

export type SlotDocument = {
  _id: ObjectId;
  doctorId: string;
  date: string;
  startTime: string;
  endTime: string;
  startAt: Date;
  endAt: Date;
  consultationFee: number;
  consultationMode: string;
  status: SlotStatus;
  holdExpiresAt: Date | null;
  appointmentId?: string;
  createdAt: Date;
  updatedAt: Date;
};

export type SlotInsertFields = Omit<SlotDocument, "_id" | "createdAt" | "updatedAt">;

export type SlotUpdateFields = Partial<
  Pick<
    SlotDocument,
    | "date"
    | "startTime"
    | "endTime"
    | "startAt"
    | "endAt"
    | "consultationFee"
    | "consultationMode"
    | "status"
    | "holdExpiresAt"
  >
>;

export type AppointmentTimeRecord = {
  _id: ObjectId;
  slotId?: string;
  startAt?: Date | string;
  endAt?: Date | string;
  appointmentDate?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  status?: string;
};

function getSlotsCollection(): Collection<SlotDocument> {
  return getDB().collection<SlotDocument>(COLLECTIONS.slots);
}

function sessionOption(session?: ClientSession) {
  return session ? { session } : {};
}

function buildSlotSet(fields: SlotUpdateFields): Partial<SlotDocument> {
  const $set: Partial<SlotDocument> = { updatedAt: new Date() };
  if (fields.date !== undefined) $set.date = fields.date;
  if (fields.startTime !== undefined) $set.startTime = fields.startTime;
  if (fields.endTime !== undefined) $set.endTime = fields.endTime;
  if (fields.startAt !== undefined) $set.startAt = fields.startAt;
  if (fields.endAt !== undefined) $set.endAt = fields.endAt;
  if (fields.consultationFee !== undefined) $set.consultationFee = fields.consultationFee;
  if (fields.consultationMode !== undefined) $set.consultationMode = fields.consultationMode;
  if (fields.status !== undefined) $set.status = fields.status;
  if (fields.holdExpiresAt !== undefined) $set.holdExpiresAt = fields.holdExpiresAt;
  return $set;
}

export const slotModel = {
  async insert(fields: SlotInsertFields, session?: ClientSession): Promise<SlotDocument> {
    const now = new Date();
    const doc: SlotDocument = {
      _id: new ObjectId(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    await getSlotsCollection().insertOne(doc, sessionOption(session));
    return doc;
  },

  async findById(id: string, session?: ClientSession): Promise<SlotDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getSlotsCollection().findOne({ _id: new ObjectId(id) }, sessionOption(session));
  },

  async findMany(
    filter: Filter<SlotDocument>,
    options?: { sort?: Sort; skip?: number; limit?: number },
    session?: ClientSession,
  ): Promise<SlotDocument[]> {
    let cursor = getSlotsCollection()
      .find(filter, sessionOption(session))
      .sort(options?.sort ?? { startAt: 1, _id: 1 });

    if (typeof options?.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }

    return cursor.toArray();
  },

  async count(filter: Filter<SlotDocument>, session?: ClientSession): Promise<number> {
    return getSlotsCollection().countDocuments(filter, sessionOption(session));
  },

  async findOverlapping(
    doctorId: string,
    startAt: Date,
    endAt: Date,
    options?: { excludeSlotId?: string },
    session?: ClientSession,
  ): Promise<SlotDocument[]> {
    const filter: Filter<SlotDocument> = {
      doctorId,
      startAt: { $lt: endAt },
      endAt: { $gt: startAt },
    };
    if (options?.excludeSlotId && ObjectId.isValid(options.excludeSlotId)) {
      filter._id = { $ne: new ObjectId(options.excludeSlotId) };
    }
    return getSlotsCollection().find(filter, sessionOption(session)).limit(50).toArray();
  },

  async updateById(
    id: string,
    fields: SlotUpdateFields,
    session?: ClientSession,
  ): Promise<SlotDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getSlotsCollection().findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: buildSlotSet(fields) },
      { returnDocument: "after", ...sessionOption(session) },
    );
  },

  /**
   * Atomically claims an available future slot for a new appointment.
   * Only succeeds when the slot is still available and starts in the future.
   */
  async bookAvailableSlot(
    id: string,
    appointmentId: string,
    session?: ClientSession,
  ): Promise<SlotDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    const now = new Date();
    return getSlotsCollection().findOneAndUpdate(
      { _id: new ObjectId(id), status: "available", startAt: { $gt: now } },
      {
        $set: {
          status: "booked",
          appointmentId,
          holdExpiresAt: null,
          updatedAt: now,
        },
      },
      { returnDocument: "after", ...sessionOption(session) },
    );
  },

  /**
   * Releases a booked/held slot back to available and clears its appointment reference.
   * Never unblocks a manually blocked slot or alters an already available slot.
   */
  async releaseSlotForAppointment(
    id: string,
    session?: ClientSession,
  ): Promise<SlotDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getSlotsCollection().findOneAndUpdate(
      { _id: new ObjectId(id), status: { $in: ["booked", "held"] } },
      {
        $set: { status: "available", holdExpiresAt: null, updatedAt: new Date() },
        $unset: { appointmentId: "" },
      },
      { returnDocument: "after", ...sessionOption(session) },
    );
  },

  async deleteById(id: string, session?: ClientSession): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const result = await getSlotsCollection().deleteOne(
      { _id: new ObjectId(id) },
      sessionOption(session),
    );
    return result.deletedCount === 1;
  },

  /**
   * Serializes concurrent slot writes for a single doctor on a document lock inside a transaction.
   * Must be called as the FIRST database operation inside the transaction so the transaction's
   * snapshot is taken after any previously committed writer for this doctor.
   */
  async acquireDoctorScheduleLock(
    doctorProfileId: string,
    session?: ClientSession,
  ): Promise<boolean> {
    if (!ObjectId.isValid(doctorProfileId)) return false;
    const result = await getDB()
      .collection(COLLECTIONS.doctorProfiles)
      .updateOne(
        { _id: new ObjectId(doctorProfileId) },
        { $inc: { slotScheduleVersion: 1 }, $set: { lastSlotWriteAt: new Date() } },
        sessionOption(session),
      );
    return result.matchedCount === 1;
  },

  async findAppointmentsBySlotId(
    slotId: string,
    session?: ClientSession,
  ): Promise<AppointmentTimeRecord[]> {
    if (!slotId) return [];
    return getDB()
      .collection<AppointmentTimeRecord>(COLLECTIONS.appointments)
      .find(
        {
          slotId,
          status: { $nin: ["cancelled", "rejected", "expired"] },
        },
        {
          ...sessionOption(session),
          projection: {
            slotId: 1,
            startAt: 1,
            endAt: 1,
            appointmentDate: 1,
            date: 1,
            startTime: 1,
            endTime: 1,
            status: 1,
          },
        },
      )
      .limit(20)
      .toArray();
  },

  async findAppointmentsInRange(
    doctorIds: string[],
    startAt: Date,
    endAt: Date,
    dateKey: string,
    session?: ClientSession,
  ): Promise<AppointmentTimeRecord[]> {
    if (doctorIds.length === 0) return [];
    return getDB()
      .collection<AppointmentTimeRecord>(COLLECTIONS.appointments)
      .find(
        {
          doctorId: { $in: doctorIds },
          status: { $nin: ["cancelled", "rejected", "expired"] },
          $or: [
            { startAt: { $lt: endAt }, endAt: { $gt: startAt } },
            { appointmentDate: dateKey },
            { date: dateKey },
          ],
        },
        {
          ...sessionOption(session),
          projection: {
            slotId: 1,
            startAt: 1,
            endAt: 1,
            appointmentDate: 1,
            date: 1,
            startTime: 1,
            endTime: 1,
            status: 1,
          },
        },
      )
      .limit(100)
      .toArray();
  },
};
