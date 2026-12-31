import { ObjectId } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import { analyticsModel } from "./analytics.model.ts";

function roundMoney(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function roundRating(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export const analyticsService = {
  async getPublicStats() {
    const blockedUserIds = await doctorModel.findBlockedUserIds();
    const stats = await analyticsModel.getPublicPlatformStats(blockedUserIds);
    const averageRating = roundRating(stats.averageRating);

    return {
      activeDepartments: stats.activeDepartments,
      departments: stats.activeDepartments,
      approvedDoctors: stats.approvedDoctors,
      verifiedDoctors: stats.approvedDoctors,
      totalDoctors: stats.approvedDoctors,
      totalAppointments: stats.totalAppointments,
      completedAppointments: stats.completedAppointments,
      totalReviews: stats.totalReviews,
      reviewCount: stats.totalReviews,
      averageRating,
      currency: "BDT",
    };
  },

  async getOperatorAnalytics(userId: string) {
    if (!userId) {
      throw new AppError(401, "Unauthorized");
    }

    // Identity and ownership come strictly from the verified authenticated user.
    // Any client-supplied doctorId query/body parameter is ignored.
    const doctor = await doctorModel.findByUserId(userId);
    if (!doctor) {
      throw new AppError(404, "Doctor profile not found. Create your professional profile first.");
    }

    const profileId = doctor._id.toString();
    const doctorScopeIds = [...new Set([profileId, doctor.userId].filter(Boolean))];
    const doctorScopeValues: Array<string | ObjectId> = [...doctorScopeIds];
    for (const id of doctorScopeIds) {
      if (ObjectId.isValid(id)) {
        doctorScopeValues.push(new ObjectId(id));
      }
    }

    const [totalsRow, monthlyRows, revenueResult, ratingRow] = await Promise.all([
      analyticsModel.getOperatorAppointmentTotals(doctorScopeValues),
      analyticsModel.getOperatorMonthlyVolume(doctorScopeValues),
      analyticsModel.getOperatorRevenue(doctorScopeIds),
      analyticsModel.getOperatorRatingSummary(profileId),
    ]);

    const totalAppointments = Number(totalsRow?.totalAppointments ?? 0);
    const completedAppointments = Number(totalsRow?.completedAppointments ?? 0);
    const activeAppointments = Number(totalsRow?.activeAppointments ?? 0);

    const revenueTotals = revenueResult.totals[0];
    const revenueGenerated = roundMoney(revenueTotals?.revenue ?? 0);
    const averageRating = roundRating(ratingRow?.averageRating ?? 0);
    const reviewCount = Number(ratingRow?.reviewCount ?? 0);

    const monthlyAppointmentVolume = monthlyRows.map((row) => ({
      month: row.month,
      appointments: Number(row.count ?? 0),
      bookings: Number(row.count ?? 0),
      count: Number(row.count ?? 0),
    }));

    const revenueTrends = revenueResult.monthly.map((row) => ({
      month: row.month,
      revenue: roundMoney(Number(row.revenue ?? 0)),
      amount: roundMoney(Number(row.revenue ?? 0)),
    }));

    return {
      doctorId: profileId,
      totalAppointments,
      completedAppointments,
      activeAppointments,
      revenueGenerated,
      totalRevenue: revenueGenerated,
      revenue: revenueGenerated,
      paidTransactions: Number(revenueTotals?.paidCount ?? 0),
      averagePatientRating: averageRating,
      averageRating,
      reviewCount,
      totalReviews: reviewCount,
      monthlyAppointmentVolume,
      monthlyAppointments: monthlyAppointmentVolume,
      monthlyVolume: monthlyAppointmentVolume,
      revenueTrends,
      currency: "BDT",
      revenueBasis: "verified_paid_payments_only",
    };
  },

  async getAdminAnalytics() {
    const [
      userStats,
      doctorStats,
      departmentStats,
      appointmentStats,
      paymentStats,
      paidRevenue,
      topSpecialties,
      monthlyBookings,
    ] = await Promise.all([
      analyticsModel.getAdminUserStats(),
      analyticsModel.getAdminDoctorStats(),
      analyticsModel.getAdminDepartmentStats(),
      analyticsModel.getAdminAppointmentStats(),
      analyticsModel.getAdminPaymentStats(),
      analyticsModel.getAdminVerifiedPaidRevenue(),
      analyticsModel.getAdminTopSpecialties(10),
      analyticsModel.getAdminMonthlyBookingTrends(),
    ]);

    const totalRegisteredUsers = Number(userStats?.totalRegisteredUsers ?? 0);
    const totalApprovedDoctors = Number(doctorStats?.totalApprovedDoctors ?? 0);

    const apptSummary = appointmentStats.summary[0];
    const totalAppointments = Number(apptSummary?.totalAppointments ?? 0);
    const activeAppointments = Number(apptSummary?.activeAppointments ?? 0);

    const byAppointmentStatus = appointmentStats.byStatus.map((row) => ({
      status: String(row._id ?? "unknown"),
      count: Number(row.count ?? 0),
    }));
    const appointmentStatusCounts: Record<string, number> = {};
    for (const item of byAppointmentStatus) {
      appointmentStatusCounts[item.status] = item.count;
    }

    const revenueTotals = paidRevenue.totals[0];
    const grossPaidRevenue = roundMoney(revenueTotals?.revenue ?? 0);
    const feeRecordCount = Number(revenueTotals?.feeRecords ?? 0);
    const platformEarnings =
      feeRecordCount > 0 ? roundMoney(revenueTotals?.explicitFeeSum ?? 0) : null;

    const paymentAmounts = paymentStats.amounts[0];
    const byPaymentStatus = paymentStats.byStatus.map((row) => ({
      status: String(row._id ?? "unknown"),
      count: Number(row.count ?? 0),
    }));
    const paymentStatusCounts: Record<string, number> = {};
    let totalTransactions = 0;
    for (const item of byPaymentStatus) {
      paymentStatusCounts[item.status] = item.count;
      totalTransactions += item.count;
    }

    const paymentTransactionStats = {
      totalTransactions,
      paidTransactions: paymentStatusCounts.paid ?? 0,
      pendingTransactions: paymentStatusCounts.pending ?? 0,
      initiatedTransactions: paymentStatusCounts.initiated ?? 0,
      failedTransactions: paymentStatusCounts.failed ?? 0,
      refundedTransactions: paymentStatusCounts.refunded ?? 0,
      statusCounts: paymentStatusCounts,
      byStatus: byPaymentStatus,
      totalTransactionVolume: roundMoney(paymentAmounts?.totalAmount ?? 0),
      paidAmount: grossPaidRevenue,
      pendingAmount: roundMoney(paymentAmounts?.pendingAmount ?? 0),
      failedAmount: roundMoney(paymentAmounts?.failedAmount ?? 0),
      refundedAmount: roundMoney(paymentAmounts?.refundedAmount ?? 0),
      currency: "BDT",
    };

    const monthlyBookingTrends = monthlyBookings.map((row) => ({
      month: row.month,
      bookings: Number(row.count ?? 0),
      appointments: Number(row.count ?? 0),
      count: Number(row.count ?? 0),
    }));

    const monthlyRevenueTrends = paidRevenue.monthly.map((row) => ({
      month: row.month,
      revenue: roundMoney(Number(row.revenue ?? 0)),
      amount: roundMoney(Number(row.revenue ?? 0)),
    }));

    return {
      totalRegisteredUsers,
      totalUsers: totalRegisteredUsers,
      usersByRole: {
        patient: Number(userStats?.patientUsers ?? 0),
        operator: Number(userStats?.operatorUsers ?? 0),
        admin: Number(userStats?.adminUsers ?? 0),
      },
      blockedUsers: Number(userStats?.blockedUsers ?? 0),

      totalApprovedDoctors,
      approvedDoctors: totalApprovedDoctors,
      activeApprovedDoctors: Number(doctorStats?.activeApprovedDoctors ?? 0),
      totalDoctors: Number(doctorStats?.totalDoctors ?? 0),
      pendingDoctors: Number(doctorStats?.pendingDoctors ?? 0),
      totalDepartments: Number(departmentStats.totalDepartments ?? 0),
      activeDepartments: Number(departmentStats.activeDepartments ?? 0),

      totalAppointments,
      totalActiveAppointments: activeAppointments,
      activeAppointments,
      completedAppointments: Number(apptSummary?.completedAppointments ?? 0),
      cancelledAppointments: Number(apptSummary?.cancelledAppointments ?? 0),
      pendingAppointments: Number(apptSummary?.pendingAppointments ?? 0),
      appointmentStatusCounts,

      platformRevenue: grossPaidRevenue,
      grossPaidRevenue,
      grossRevenue: grossPaidRevenue,
      platformEarnings,
      commissionRevenue: platformEarnings,
      commissionRate: null,
      revenueNote:
        "platformRevenue, grossRevenue, and grossPaidRevenue represent gross verified paid consultation revenue (status='paid' only; unpaid, pending, initiated, failed, and refunded transactions are excluded). platformEarnings sums explicit per-payment fee fields when present and is otherwise null; no commission percentage is assumed.",
      currency: "BDT",

      topSpecialties,
      paymentTransactionStats,
      paymentStatistics: paymentTransactionStats,
      monthlyBookingTrends,
      monthlyBookings: monthlyBookingTrends,
      monthlyRevenueTrends,
    };
  },
};
