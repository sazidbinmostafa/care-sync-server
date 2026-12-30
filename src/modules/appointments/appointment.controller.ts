import { type NextFunction, type Request, type Response } from "express";
import { sendSuccess } from "../../utils/api-response.ts";
import { appointmentService } from "./appointment.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

export const appointmentController = {
  async listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { appointments, pagination } = await appointmentService.listForAdmin(
        queryObject(req),
      );
      res.status(200).json({
        ...sendSuccess(appointments, "Appointments retrieved successfully"),
        appointments,
        pagination,
        meta: pagination,
      });
    } catch (error) {
      next(error);
    }
  },

  async getAdminById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const appointment = await appointmentService.getAdminById(String(req.params.id ?? ""));
      res.status(200).json(sendSuccess(appointment, "Appointment retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },
};
