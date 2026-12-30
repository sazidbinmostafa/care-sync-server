import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { slotService } from "./slot.service.ts";

function queryObject(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function requireUserId(req: Request): string {
  if (!req.user?.id) {
    throw new AppError(401, "Unauthorized");
  }
  return req.user.id;
}

export const slotController = {
  async createMySlot(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slot = await slotService.createMySlot(requireUserId(req), req.body);
      res.status(201).json(sendSuccess(slot, "Slot created successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listMySlots(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slots, total } = await slotService.listMySlots(requireUserId(req), queryObject(req));
      res.status(200).json({
        ...sendSuccess(slots, "Slots retrieved successfully"),
        slots,
        total,
      });
    } catch (error) {
      next(error);
    }
  },

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new AppError(401, "Unauthorized");
      const slot = await slotService.getSlotForActor(
        { id: req.user.id, role: req.user.role },
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(slot, "Slot retrieved successfully"));
    } catch (error) {
      next(error);
    }
  },

  async updateMySlot(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slot = await slotService.updateMySlot(
        requireUserId(req),
        String(req.params.id ?? ""),
        req.body,
      );
      res.status(200).json(sendSuccess(slot, "Slot updated successfully"));
    } catch (error) {
      next(error);
    }
  },

  async deleteMySlot(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await slotService.deleteMySlot(
        requireUserId(req),
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(result, "Slot deleted successfully"));
    } catch (error) {
      next(error);
    }
  },

  async blockMySlot(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slot = await slotService.blockMySlot(
        requireUserId(req),
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(slot, "Slot blocked successfully"));
    } catch (error) {
      next(error);
    }
  },

  async unblockMySlot(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slot = await slotService.unblockMySlot(
        requireUserId(req),
        String(req.params.id ?? ""),
      );
      res.status(200).json(sendSuccess(slot, "Slot unblocked successfully"));
    } catch (error) {
      next(error);
    }
  },

  async listPublicDoctorSlots(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const doctorParam = req.params.doctorId ?? req.params.id ?? "";
      const slots = await slotService.listPublicDoctorSlots(
        String(doctorParam),
        queryObject(req),
      );
      res.status(200).json({
        ...sendSuccess(slots, "Available slots retrieved successfully"),
        slots,
      });
    } catch (error) {
      next(error);
    }
  },
};
