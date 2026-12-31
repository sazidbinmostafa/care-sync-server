import { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../utils/app-error.ts";
import { sendSuccess } from "../../utils/api-response.ts";
import { assistantService } from "./assistant.service.ts";

function requireUserId(req: Request): string {
  if (!req.user?.id) throw new AppError(401, "Unauthorized");
  return req.user.id;
}

export const assistantController = {
  getStatus(_req: Request, res: Response, next: NextFunction): void {
    try {
      const status = assistantService.getStatus();
      res.status(200).json(sendSuccess(status, "Assistant status retrieved"));
    } catch (error) {
      next(error);
    }
  },

  async chat(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await assistantService.chat(req.user, req.body);
      res.status(200).json(sendSuccess(result, "Assistant response generated"));
    } catch (error) {
      next(error);
    }
  },

  async listConversations(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const conversations = await assistantService.listConversations(requireUserId(req));
      res.status(200).json(sendSuccess(conversations, "Conversations retrieved"));
    } catch (error) {
      next(error);
    }
  },

  async getConversation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const conversation = await assistantService.getConversation(
        requireUserId(req),
        String(req.params.sessionId ?? ""),
      );
      res.status(200).json(sendSuccess(conversation, "Conversation retrieved"));
    } catch (error) {
      next(error);
    }
  },

  async deleteConversation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await assistantService.deleteConversation(
        requireUserId(req),
        String(req.params.sessionId ?? ""),
      );
      res.status(200).json(sendSuccess(result, "Conversation deleted"));
    } catch (error) {
      next(error);
    }
  },
};
