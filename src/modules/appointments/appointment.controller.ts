import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import {
  appointmentService,
  type OperatorTargetStatus,
} from "./appointment.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function requireUser(req: Request) {
  if (!req.user?.id) throw new AppError(401, "Unauthorized");
  return req.user;
}

function normalizeOperatorStatus(value: unknown): OperatorTargetStatus {
  if (value === "confirmed" || value === "confirm") return "confirmed";
  if (value === "rejected" || value === "reject") return "rejected";
  if (value === "completed" || value === "complete") return "completed";
  throw new AppError(400, "status must be one of confirmed, rejected, completed", {
    field: "status",
  });
}

async function runOperatorTransition(
  req: Request,
  res: Response,
  next: NextFunction,
  forcedStatus?: OperatorTargetStatus,
): Promise<void> {
  try {
    const user = requireUser(req);
    const rawStatus =
      forcedStatus ??
      (req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>).status
        : undefined);
    const status = normalizeOperatorStatus(rawStatus);
    const appointment = await appointmentService.changeStatusForOperator(
      user.id,
      String(req.params.id ?? ""),
      status,
      req.body,
    );
    const messages: Record<OperatorTargetStatus, string> = {
      confirmed: "Appointment confirmed successfully",
      rejected: "Appointment rejected successfully",
      completed: "Appointment completed successfully",
    };
    res.status(200).json(sendSuccess(appointment, messages[status]));
  } catch (error) {
    next(error);
  }
}

export const appointmentController = {
  async book(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const appointment = await appointmentService.bookForPatient(
        { id: user.id, role: user.role },
        req.body,
      );
      res.status(201).json(sendSuccess(appointment, "Appointment booked successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listMine(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const { appointments, pagination } = await appointmentService.listForPatient(
        user.id,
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

  async listOperator(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const { appointments, pagination } = await appointmentService.listForOperator(
        user.id,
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

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const appointment = await appointmentService.getForActor(
        { id: user.id, role: user.role },
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(appointment, "Appointment retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async cancel(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = requireUser(req);
      const appointment = await appointmentService.cancelForPatient(
        user.id,
        String(req.params.id ?? ""),
        req.body,
      );
      res.status(200).json(sendSuccess(appointment, "Appointment cancelled successfully"));
    } catch (error) {
      next(error);
    }
  },

  async updateStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    return runOperatorTransition(req, res, next);
  },

  async confirm(req: Request, res: Response, next: NextFunction): Promise<void> {
    return runOperatorTransition(req, res, next, "confirmed");
  },

  async reject(req: Request, res: Response, next: NextFunction): Promise<void> {
    return runOperatorTransition(req, res, next, "rejected");
  },

  async complete(req: Request, res: Response, next: NextFunction): Promise<void> {
    return runOperatorTransition(req, res, next, "completed");
  },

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
