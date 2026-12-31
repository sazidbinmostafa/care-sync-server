import {
  ObjectId,
  type ClientSession,
  type Collection,
  type Filter,
  type Sort,
  type UpdateFilter,
} from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

export type AppointmentStatusValue =
  | "pending"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "rejected"
  | "expired";

/**
 * Appointment record shape in the `appointments` collection.
 * Canonical references are string forms of `users._id` and `doctorProfiles._id`
 * (ObjectId refs are tolerated when reading legacy/external fixtures).
 */
export type AppointmentDocument = {
  _id: ObjectId;
  patientId?: string | ObjectId;
  doctorId?: string | ObjectId;
  slotId?: string | ObjectId;
  paymentId?: string | ObjectId;
  status?: string;
  paymentStatus?: string;
  consultationFee?: number;
  fee?: number;
  amount?: number;
  currency?: string;
  appointmentDate?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  appointmentTime?: string;
  startAt?: Date | string;
  endAt?: Date | string;
  consultationType?: string;
  consultationMode?: string;
  reason?: string;
  cancellationReason?: string;
  rejectionReason?: string;
  releasedSlotId?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

export type AppointmentInsertFields = Omit<AppointmentDocument, "_id" | "createdAt" | "updatedAt">;

export type PatientSummaryRecord = {
  userId: string;
  name: string;
  email: string;
  image: string;
  isBlocked: boolean;
};

export type DoctorSummaryRecord = {
  id: string;
  userId: string;
  fullName: string;
  specialization: string;
  department: string;
  profileImage: string;
  status: string;
};

type UserSummaryDoc = {
  _id: ObjectId | string;
  id?: string;
  name?: string;
  email?: string;
  image?: string | null;
  isBlocked?: boolean;
};

function getAppointmentsCollection(): Collection<AppointmentDocument> {
  return getDB().collection<AppointmentDocument>(COLLECTIONS.appointments);
}

function sessionOption(session?: ClientSession) {
  return session ? { session } : {};
}

export const appointmentModel = {
  async insert(
    fields: AppointmentInsertFields & { _id?: ObjectId },
    session?: ClientSession,
  ): Promise<AppointmentDocument> {
    const now = new Date();
    const doc: AppointmentDocument = {
      _id: fields._id ?? new ObjectId(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    await getAppointmentsCollection().insertOne(doc, sessionOption(session));
    return doc;
  },

  async findMany(
    filter: Filter<AppointmentDocument>,
    options?: { sort?: Sort; skip?: number; limit?: number },
    session?: ClientSession,
  ): Promise<AppointmentDocument[]> {
    let cursor = getAppointmentsCollection()
      .find(filter, sessionOption(session))
      .sort(options?.sort ?? { createdAt: -1, _id: -1 });

    if (typeof options?.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }
    return cursor.toArray();
  },

  async count(
    filter: Filter<AppointmentDocument>,
    session?: ClientSession,
  ): Promise<number> {
    return getAppointmentsCollection().countDocuments(filter, sessionOption(session));
  },

  async findById(id: string, session?: ClientSession): Promise<AppointmentDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getAppointmentsCollection().findOne({ _id: new ObjectId(id) }, sessionOption(session));
  },

  /**
   * Atomically updates an appointment only when the caller-supplied precondition filter still holds.
   * When unsetSlotId is true, removes slotId so sparse unique slotId indexes do not block rebooking a
   * released slot.
   */
  async transitionById(
    id: string,
    filter: Filter<AppointmentDocument>,
    set: Partial<AppointmentDocument>,
    session?: ClientSession,
    unsetSlotId = false,
  ): Promise<AppointmentDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    const update: UpdateFilter<AppointmentDocument> = {
      $set: { ...set, updatedAt: new Date() },
    };
    if (unsetSlotId) {
      update.$unset = { slotId: "" };
    }
    return getAppointmentsCollection().findOneAndUpdate(
      { ...filter, _id: new ObjectId(id) },
      update,
      { returnDocument: "after", ...sessionOption(session) },
    );
  },

  /**
   * Batch fetch safe patient display/contact summaries for admin appointment views.
   * Never selects credentials, password hashes, or tokens.
   */
  async findPatientSummaries(patientIds: string[]): Promise<PatientSummaryRecord[]> {
    const ids = [...new Set(patientIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) return [];
    const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const filters: Filter<UserSummaryDoc>[] = [{ id: { $in: ids } }];
    if (objectIds.length > 0) filters.push({ _id: { $in: objectIds } });

    const docs = await getDB()
      .collection<UserSummaryDoc>(COLLECTIONS.betterAuthUsersModel)
      .find(
        { $or: filters },
        { projection: { name: 1, email: 1, image: 1, isBlocked: 1, id: 1 } },
      )
      .toArray();

    return docs.map((doc) => ({
      userId: String(doc._id),
      name: typeof doc.name === "string" ? doc.name : "",
      email: typeof doc.email === "string" ? doc.email : "",
      image: typeof doc.image === "string" ? doc.image : "",
      isBlocked: doc.isBlocked === true,
    }));
  },

  async findDoctorSummaries(doctorIds: string[]): Promise<DoctorSummaryRecord[]> {
    const ids = [...new Set(doctorIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) return [];
    const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));

    const docs = await getDB()
      .collection(COLLECTIONS.doctorProfiles)
      .find(
        {
          $or: [
            { userId: { $in: ids } },
            ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
          ],
        },
        {
          projection: {
            userId: 1,
            fullName: 1,
            specialization: 1,
            department: 1,
            profileImage: 1,
            status: 1,
          },
        },
      )
      .toArray();

    return docs.map((doc) => ({
      id: String(doc._id),
      userId: typeof doc.userId === "string" ? doc.userId : "",
      fullName: typeof doc.fullName === "string" ? doc.fullName : "",
      specialization: typeof doc.specialization === "string" ? doc.specialization : "",
      department: typeof doc.department === "string" ? doc.department : "",
      profileImage: typeof doc.profileImage === "string" ? doc.profileImage : "",
      status: typeof doc.status === "string" ? doc.status : "",
    }));
  },
};
