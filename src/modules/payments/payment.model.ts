import { ObjectId, type Collection, type Filter, type Sort } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

export type PaymentStatusValue =
  | "initiated"
  | "pending"
  | "paid"
  | "failed"
  | "refunded";

/**
 * Only transactions that have been verified as paid count toward revenue.
 * Pending/initiated/unpaid, failed, cancelled, and refunded records are excluded.
 */
export const VERIFIED_PAID_PAYMENT_STATUSES = ["paid"] as const;

export const VERIFIED_PAID_PAYMENT_FILTER = {
  $expr: {
    $and: [
      { $in: [{ $ifNull: ["$status", "$paymentStatus"] }, [...VERIFIED_PAID_PAYMENT_STATUSES]] },
      { $ne: ["$verified", false] },
      { $ne: ["$paymentStatus", "refunded"] },
    ],
  },
} as const;

/**
 * Payment transaction record (SSLCommerz processing arrives in Prompt 12).
 * Raw gateway payloads / credentials are intentionally NOT part of read DTOs.
 */
export type PaymentDocument = {
  _id: ObjectId;
  transactionId?: string;
  providerTransactionId?: string;
  valId?: string;
  bankTranId?: string;
  sessionKey?: string;
  cardType?: string;
  appointmentId?: string | ObjectId;
  patientId?: string | ObjectId;
  doctorId?: string | ObjectId;
  amount?: number;
  currency?: string;
  status?: string;
  paymentStatus?: string;
  verified?: boolean;
  provider?: string;
  paidAt?: Date;
  verifiedAt?: Date;
  invoice?: {
    invoiceNumber?: string;
    invoiceUrl?: string;
    generatedAt?: Date | string;
  };
  createdAt?: Date;
  updatedAt?: Date;
};

/**
 * Safe projection: only non-sensitive transaction summary fields.
 * Excludes any gateway secrets, card info, IPN payloads, or raw init responses.
 */
export const SAFE_PAYMENT_PROJECTION = {
  _id: 1,
  transactionId: 1,
  appointmentId: 1,
  patientId: 1,
  doctorId: 1,
  amount: 1,
  currency: 1,
  status: 1,
  paymentStatus: 1,
  verified: 1,
  provider: 1,
  paidAt: 1,
  invoice: 1,
  verifiedAt: 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

function getPaymentsCollection(): Collection<PaymentDocument> {
  return getDB().collection<PaymentDocument>(COLLECTIONS.payments);
}

export const paymentModel = {
  async findMany(
    filter: Filter<PaymentDocument>,
    options?: { sort?: Sort; skip?: number; limit?: number },
  ): Promise<PaymentDocument[]> {
    let cursor = getPaymentsCollection()
      .find(filter, { projection: SAFE_PAYMENT_PROJECTION })
      .sort(options?.sort ?? { createdAt: -1, _id: -1 });

    if (typeof options?.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }
    return cursor.toArray();
  },

  async count(filter: Filter<PaymentDocument>): Promise<number> {
    return getPaymentsCollection().countDocuments(filter);
  },

  async findSafeById(id: string): Promise<PaymentDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getPaymentsCollection().findOne(
      { _id: new ObjectId(id) },
      { projection: SAFE_PAYMENT_PROJECTION },
    );
  },

  async findSafeByAppointmentIds(appointmentIds: string[]): Promise<PaymentDocument[]> {
    const ids = [...new Set(appointmentIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) return [];
    const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    return getPaymentsCollection()
      .find(
        {
          $or: [
            { appointmentId: { $in: ids } },
            ...(objectIds.length > 0
              ? [{ appointmentId: { $in: objectIds } } as Filter<PaymentDocument>]
              : []),
          ],
        },
        { projection: SAFE_PAYMENT_PROJECTION },
      )
      .toArray();
  },

  async findByTransactionId(transactionId: string): Promise<PaymentDocument | null> {
    if (!transactionId) return null;
    return getPaymentsCollection().findOne({ transactionId });
  },

  async findByAppointmentId(appointmentId: string): Promise<PaymentDocument | null> {
    if (!appointmentId) return null;
    const or: Filter<PaymentDocument>[] = [{ appointmentId }];
    if (ObjectId.isValid(appointmentId)) {
      or.push({ appointmentId: new ObjectId(appointmentId) });
    }
    return getPaymentsCollection().findOne({ $or: or });
  },

  async upsertInitiated(input: {
    appointmentId: string;
    patientId: string;
    doctorId: string;
    amount: number;
    currency: string;
    transactionId: string;
    sessionKey?: string | null;
    provider?: string;
  }): Promise<PaymentDocument> {
    const now = new Date();
    const doc = await getPaymentsCollection().findOneAndUpdate(
      { appointmentId: input.appointmentId, verified: { $ne: true }, status: { $ne: "paid" } },
      {
        $setOnInsert: {
          _id: new ObjectId(),
          appointmentId: input.appointmentId,
          patientId: input.patientId,
          doctorId: input.doctorId,
          createdAt: now,
        },
        $set: {
          transactionId: input.transactionId,
          amount: input.amount,
          currency: input.currency,
          status: "initiated",
          paymentStatus: "initiated",
          verified: false,
          provider: input.provider ?? "sslcommerz",
          sessionKey: input.sessionKey ?? undefined,
          updatedAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    if (!doc) {
      throw new Error("Failed to create payment initiation record");
    }
    return doc;
  },

  async markVerifiedPaid(input: {
    paymentId: ObjectId;
    valId: string;
    bankTranId?: string | null;
    cardType?: string | null;
    invoiceNumber: string;
  }): Promise<PaymentDocument | null> {
    const now = new Date();
    return getPaymentsCollection().findOneAndUpdate(
      { _id: input.paymentId, status: { $ne: "paid" } },
      {
        $set: {
          status: "paid",
          paymentStatus: "paid",
          verified: true,
          valId: input.valId,
          providerTransactionId: input.bankTranId ?? input.valId,
          bankTranId: input.bankTranId ?? undefined,
          cardType: input.cardType ?? undefined,
          paidAt: now,
          verifiedAt: now,
          invoice: {
            invoiceNumber: input.invoiceNumber,
            generatedAt: now,
          },
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
  },

  async markFailedIfNotPaid(
    paymentId: ObjectId,
    nextStatus: "failed" | "pending",
  ): Promise<PaymentDocument | null> {
    return getPaymentsCollection().findOneAndUpdate(
      { _id: paymentId, status: { $ne: "paid" }, verified: { $ne: true } },
      {
        $set: {
          status: nextStatus,
          paymentStatus: nextStatus,
          verified: false,
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );
  },
};
