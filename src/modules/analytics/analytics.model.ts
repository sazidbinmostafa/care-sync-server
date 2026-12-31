import { ObjectId, type Collection, type Document, type Filter } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";
import { VERIFIED_PAID_PAYMENT_FILTER } from "../payments/payment.model.ts";

export const TERMINAL_APPOINTMENT_STATUSES = [
  "completed",
  "cancelled",
  "rejected",
  "expired",
] as const;

export type OperatorAppointmentTotalsRow = {
  _id: null;
  totalAppointments: number;
  completedAppointments: number;
  activeAppointments: number;
};

export type MonthlyCountRow = {
  month: string;
  count: number;
};

export type RevenueTotalsRow = {
  _id: null;
  revenue: number;
  paidCount: number;
  explicitFeeSum: number;
  feeRecords: number;
};

export type RevenueMonthRow = {
  month: string;
  revenue: number;
  amount: number;
};

export type OperatorRevenueFacetRow = {
  totals: RevenueTotalsRow[];
  monthly: RevenueMonthRow[];
};

export type RatingSummaryRow = {
  _id: null;
  averageRating: number | null;
  reviewCount: number;
};

export type AdminUserStatsRow = {
  _id: null;
  totalRegisteredUsers: number;
  patientUsers: number;
  operatorUsers: number;
  adminUsers: number;
  blockedUsers: number;
};

export type AdminDoctorStatsRow = {
  _id: null;
  totalDoctors: number;
  totalApprovedDoctors: number;
  activeApprovedDoctors: number;
  pendingDoctors: number;
  rejectedDoctors: number;
  suspendedDoctors: number;
};

export type AdminAppointmentSummaryRow = {
  _id: null;
  totalAppointments: number;
  activeAppointments: number;
  completedAppointments: number;
  cancelledAppointments: number;
  pendingAppointments: number;
};

export type StatusCountRow = {
  _id: unknown;
  count: number;
};

export type AdminAppointmentFacetRow = {
  summary: AdminAppointmentSummaryRow[];
  byStatus: StatusCountRow[];
};

export type PaymentAmountSummaryRow = {
  _id: null;
  totalAmount: number;
  paidAmount: number;
  pendingAmount: number;
  failedAmount: number;
  refundedAmount: number;
};

export type AdminPaymentStatsFacetRow = {
  amounts: PaymentAmountSummaryRow[];
  byStatus: StatusCountRow[];
};

export type TopSpecialtyRow = {
  specialty: string;
  specialization: string;
  name: string;
  department: string | null;
  appointments: number;
  count: number;
  bookings: number;
};

function getCollection<T extends Document>(name: string): Collection<T> {
  return getDB().collection<T>(name);
}

/**
 * Builds a month key ("YYYY-MM") for an appointment-like document:
 * prefers explicit YYYY-MM-DD date strings, then startAt/createdAt timestamps.
 */
function monthKeyExpression(preferScheduledDate: boolean): Document {
  const timestampExpr: Document = {
    $dateToString: {
      format: "%Y-%m",
      date: {
        $convert: {
          input: preferScheduledDate
            ? { $ifNull: ["$startAt", "$createdAt"] }
            : { $ifNull: ["$createdAt", "$startAt"] },
          to: "date",
          onError: null,
          onNull: null,
        },
      },
      onNull: null,
    },
  };

  if (!preferScheduledDate) {
    return timestampExpr;
  }

  return {
    $cond: [
      {
        $and: [
          { $eq: [{ $type: "$appointmentDate" }, "string"] },
          { $regexMatch: { input: "$appointmentDate", regex: "^[0-9]{4}-[0-9]{2}" } },
        ],
      },
      { $substrBytes: ["$appointmentDate", 0, 7] },
      timestampExpr,
    ],
  };
}

function buildRevenueFacetPipeline(scope?: { doctorScopeIds: string[] }): Document[] {
  const stages: Document[] = [
    { $match: VERIFIED_PAID_PAYMENT_FILTER },
    {
      $project: {
        amount: 1,
        status: 1,
        paymentStatus: 1,
        verified: 1,
        commission: 1,
        commissionAmount: 1,
        platformFee: 1,
        doctorId: 1,
        appointmentId: 1,
        paidAt: 1,
        verifiedAt: 1,
        createdAt: 1,
      },
    },
  ];

  if (scope) {
    stages.push(
      {
        $lookup: {
          from: COLLECTIONS.appointments,
          let: { apptRef: "$appointmentId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: [{ $toString: "$_id" }, { $toString: "$$apptRef" }],
                },
              },
            },
            { $project: { doctorId: 1 } },
          ],
          as: "appointmentDoc",
        },
      },
      { $unwind: { path: "$appointmentDoc", preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          effectiveDoctorId: {
            $toString: {
              $ifNull: ["$appointmentDoc.doctorId", { $ifNull: ["$doctorId", ""] }],
            },
          },
        },
      },
      { $match: { effectiveDoctorId: { $in: scope.doctorScopeIds } } },
    );
  }

  stages.push(
    {
      $addFields: {
        amountNum: {
          $convert: { input: "$amount", to: "double", onError: 0, onNull: 0 },
        },
        explicitFee: {
          $convert: {
            input: {
              $ifNull: ["$platformFee", { $ifNull: ["$commission", "$commissionAmount"] }],
            },
            to: "double",
            onError: null,
            onNull: null,
          },
        },
        revenueDateObj: {
          $convert: {
            input: { $ifNull: ["$paidAt", { $ifNull: ["$verifiedAt", "$createdAt"] }] },
            to: "date",
            onError: null,
            onNull: null,
          },
        },
      },
    },
    {
      $addFields: {
        monthKey: {
          $cond: [
            { $ne: ["$revenueDateObj", null] },
            { $dateToString: { format: "%Y-%m", date: "$revenueDateObj" } },
            null,
          ],
        },
      },
    },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              revenue: { $sum: "$amountNum" },
              paidCount: { $sum: 1 },
              explicitFeeSum: { $sum: { $ifNull: ["$explicitFee", 0] } },
              feeRecords: {
                $sum: { $cond: [{ $ne: ["$explicitFee", null] }, 1, 0] },
              },
            },
          },
        ],
        monthly: [
          { $match: { monthKey: { $ne: null } } },
          { $group: { _id: "$monthKey", revenue: { $sum: "$amountNum" } } },
          { $sort: { _id: 1 } },
          {
            $project: {
              _id: 0,
              month: "$_id",
              revenue: { $round: ["$revenue", 2] },
              amount: { $round: ["$revenue", 2] },
            },
          },
        ],
      },
    },
  );

  return stages;
}

export const analyticsModel = {
  async getOperatorAppointmentTotals(
    doctorScopeValues: Array<string | ObjectId>,
  ): Promise<OperatorAppointmentTotalsRow | null> {
    const rows = await getCollection(COLLECTIONS.appointments)
      .aggregate<OperatorAppointmentTotalsRow>([
        { $match: { doctorId: { $in: doctorScopeValues } } },
        {
          $group: {
            _id: null,
            totalAppointments: { $sum: 1 },
            completedAppointments: {
              $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
            },
            activeAppointments: {
              $sum: {
                $cond: [
                  {
                    $not: [
                      {
                        $in: [
                          { $ifNull: ["$status", "pending"] },
                          [...TERMINAL_APPOINTMENT_STATUSES],
                        ],
                      },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray();
    return rows[0] ?? null;
  },

  async getOperatorMonthlyVolume(
    doctorScopeValues: Array<string | ObjectId>,
  ): Promise<MonthlyCountRow[]> {
    return getCollection(COLLECTIONS.appointments)
      .aggregate<MonthlyCountRow>([
        { $match: { doctorId: { $in: doctorScopeValues } } },
        { $addFields: { monthKey: monthKeyExpression(true) } },
        { $match: { monthKey: { $ne: null } } },
        { $group: { _id: "$monthKey", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, month: "$_id", count: "$count" } },
      ])
      .toArray();
  },

  async getOperatorRevenue(doctorScopeIds: string[]): Promise<OperatorRevenueFacetRow> {
    const rows = await getCollection(COLLECTIONS.payments)
      .aggregate<OperatorRevenueFacetRow>(buildRevenueFacetPipeline({ doctorScopeIds }))
      .toArray();
    return rows[0] ?? { totals: [], monthly: [] };
  },

  async getOperatorRatingSummary(doctorProfileId: string): Promise<RatingSummaryRow | null> {
    const rows = await getCollection(COLLECTIONS.reviews)
      .aggregate<RatingSummaryRow>([
        { $match: { doctorId: doctorProfileId } },
        {
          $group: {
            _id: null,
            averageRating: { $avg: "$rating" },
            reviewCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: null,
            averageRating: { $round: ["$averageRating", 2] },
            reviewCount: 1,
          },
        },
      ])
      .toArray();
    return rows[0] ?? null;
  },

  async getAdminUserStats(): Promise<AdminUserStatsRow | null> {
    const rows = await getCollection(COLLECTIONS.betterAuthUsersModel)
      .aggregate<AdminUserStatsRow>([
        {
          $group: {
            _id: null,
            totalRegisteredUsers: { $sum: 1 },
            patientUsers: {
              $sum: { $cond: [{ $eq: ["$role", "patient"] }, 1, 0] },
            },
            operatorUsers: {
              $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] },
            },
            adminUsers: {
              $sum: { $cond: [{ $eq: ["$role", "admin"] }, 1, 0] },
            },
            blockedUsers: {
              $sum: { $cond: [{ $eq: ["$isBlocked", true] }, 1, 0] },
            },
          },
        },
      ])
      .toArray();
    return rows[0] ?? null;
  },

  async getAdminDoctorStats(): Promise<AdminDoctorStatsRow | null> {
    const rows = await getCollection(COLLECTIONS.doctorProfiles)
      .aggregate<AdminDoctorStatsRow>([
        {
          $group: {
            _id: null,
            totalDoctors: { $sum: 1 },
            totalApprovedDoctors: {
              $sum: { $cond: [{ $eq: ["$verificationStatus", "approved"] }, 1, 0] },
            },
            activeApprovedDoctors: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$verificationStatus", "approved"] },
                      { $eq: ["$status", "approved"] },
                      { $eq: ["$isActive", true] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            pendingDoctors: {
              $sum: { $cond: [{ $eq: ["$verificationStatus", "pending"] }, 1, 0] },
            },
            rejectedDoctors: {
              $sum: { $cond: [{ $eq: ["$verificationStatus", "rejected"] }, 1, 0] },
            },
            suspendedDoctors: {
              $sum: { $cond: [{ $eq: ["$status", "suspended"] }, 1, 0] },
            },
          },
        },
      ])
      .toArray();
    return rows[0] ?? null;
  },

  async getAdminAppointmentStats(): Promise<AdminAppointmentFacetRow> {
    const rows = await getCollection(COLLECTIONS.appointments)
      .aggregate<AdminAppointmentFacetRow>([
        {
          $facet: {
            summary: [
              {
                $group: {
                  _id: null,
                  totalAppointments: { $sum: 1 },
                  activeAppointments: {
                    $sum: {
                      $cond: [
                        {
                          $not: [
                            {
                              $in: [
                                { $ifNull: ["$status", "pending"] },
                                [...TERMINAL_APPOINTMENT_STATUSES],
                              ],
                            },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                  completedAppointments: {
                    $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
                  },
                  cancelledAppointments: {
                    $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] },
                  },
                  pendingAppointments: {
                    $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
                  },
                },
              },
            ],
            byStatus: [{ $sortByCount: { $ifNull: ["$status", "unknown"] } }],
          },
        },
      ])
      .toArray();
    return rows[0] ?? { summary: [], byStatus: [] };
  },

  async getAdminPaymentStats(): Promise<AdminPaymentStatsFacetRow> {
    const rows = await getCollection(COLLECTIONS.payments)
      .aggregate<AdminPaymentStatsFacetRow>([
        {
          $project: {
            amount: 1,
            status: 1,
            paymentStatus: 1,
          },
        },
        {
          $addFields: {
            statusKey: { $ifNull: ["$status", { $ifNull: ["$paymentStatus", "unknown"] }] },
            amountNum: {
              $convert: { input: "$amount", to: "double", onError: 0, onNull: 0 },
            },
          },
        },
        {
          $facet: {
            amounts: [
              {
                $group: {
                  _id: null,
                  totalAmount: { $sum: "$amountNum" },
                  paidAmount: {
                    $sum: {
                      $cond: [{ $eq: ["$statusKey", "paid"] }, "$amountNum", 0],
                    },
                  },
                  pendingAmount: {
                    $sum: {
                      $cond: [
                        { $in: ["$statusKey", ["pending", "initiated"]] },
                        "$amountNum",
                        0,
                      ],
                    },
                  },
                  failedAmount: {
                    $sum: {
                      $cond: [{ $eq: ["$statusKey", "failed"] }, "$amountNum", 0],
                    },
                  },
                  refundedAmount: {
                    $sum: {
                      $cond: [{ $eq: ["$statusKey", "refunded"] }, "$amountNum", 0],
                    },
                  },
                },
              },
            ],
            byStatus: [{ $sortByCount: "$statusKey" }],
          },
        },
      ])
      .toArray();
    return rows[0] ?? { amounts: [], byStatus: [] };
  },

  async getAdminVerifiedPaidRevenue(): Promise<OperatorRevenueFacetRow> {
    const rows = await getCollection(COLLECTIONS.payments)
      .aggregate<OperatorRevenueFacetRow>(buildRevenueFacetPipeline())
      .toArray();
    return rows[0] ?? { totals: [], monthly: [] };
  },

  async getAdminTopSpecialties(limit = 10): Promise<TopSpecialtyRow[]> {
    return getCollection(COLLECTIONS.appointments)
      .aggregate<TopSpecialtyRow>([
        {
          $lookup: {
            from: COLLECTIONS.doctorProfiles,
            let: { docId: "$doctorId" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: [{ $toString: "$_id" }, { $toString: "$$docId" }],
                  },
                },
              },
              { $project: { specialization: 1, department: 1 } },
            ],
            as: "doctor",
          },
        },
        { $unwind: { path: "$doctor", preserveNullAndEmptyArrays: true } },
        {
          $addFields: {
            specialtyName: {
              $ifNull: ["$doctor.specialization", "$specialization"],
            },
            departmentName: {
              $ifNull: ["$doctor.department", "$department"],
            },
          },
        },
        {
          $match: {
            specialtyName: { $type: "string", $ne: "" },
          },
        },
        {
          $group: {
            _id: "$specialtyName",
            appointments: { $sum: 1 },
            department: { $first: "$departmentName" },
          },
        },
        { $sort: { appointments: -1, _id: 1 } },
        { $limit: limit },
        {
          $project: {
            _id: 0,
            specialty: "$_id",
            specialization: "$_id",
            name: "$_id",
            department: {
              $cond: [
                { $eq: [{ $type: "$department" }, "string"] },
                "$department",
                null,
              ],
            },
            appointments: "$appointments",
            count: "$appointments",
            bookings: "$appointments",
          },
        },
      ])
      .toArray();
  },

  async getAdminMonthlyBookingTrends(): Promise<MonthlyCountRow[]> {
    return getCollection(COLLECTIONS.appointments)
      .aggregate<MonthlyCountRow>([
        { $addFields: { monthKey: monthKeyExpression(false) } },
        { $match: { monthKey: { $ne: null } } },
        { $group: { _id: "$monthKey", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, month: "$_id", count: "$count" } },
      ])
      .toArray();
  },

  async getPublicPlatformStats(blockedUserIds: string[]): Promise<{
    activeDepartments: number;
    approvedDoctors: number;
    totalAppointments: number;
    completedAppointments: number;
    totalReviews: number;
    averageRating: number;
  }> {
    const doctorFilter: Filter<Document> = {
      verificationStatus: "approved",
      status: "approved",
      isActive: true,
      ...(blockedUserIds.length > 0 ? { userId: { $nin: blockedUserIds } } : {}),
    };

    const [activeDepartments, approvedDoctors, totalAppointments, completedAppointments, reviewRows] =
      await Promise.all([
        getCollection(COLLECTIONS.departments).countDocuments({ isActive: true }),
        getCollection(COLLECTIONS.doctorProfiles).countDocuments(doctorFilter),
        getCollection(COLLECTIONS.appointments).countDocuments({}),
        getCollection(COLLECTIONS.appointments).countDocuments({ status: "completed" }),
        getCollection(COLLECTIONS.reviews)
          .aggregate<{ _id: null; averageRating: number | null; totalReviews: number }>([
            {
              $group: {
                _id: null,
                averageRating: { $avg: "$rating" },
                totalReviews: { $sum: 1 },
              },
            },
          ])
          .toArray(),
      ]);

    const reviewRow = reviewRows[0];
    return {
      activeDepartments,
      approvedDoctors,
      totalAppointments,
      completedAppointments,
      totalReviews: Number(reviewRow?.totalReviews ?? 0),
      averageRating: Number(reviewRow?.averageRating ?? 0),
    };
  },

  async getAdminDepartmentStats(): Promise<{
    totalDepartments: number;
    activeDepartments: number;
  }> {
    const [totalDepartments, activeDepartments] = await Promise.all([
      getCollection(COLLECTIONS.departments).countDocuments({}),
      getCollection(COLLECTIONS.departments).countDocuments({ isActive: true }),
    ]);
    return { totalDepartments, activeDepartments };
  },
};
