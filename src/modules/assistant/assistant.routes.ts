import { Router } from "express";
import { authenticate, optionalAuthenticate } from "../../middlewares/authenticate.ts";
import { assistantController } from "./assistant.controller.ts";

export const assistantRouter = Router();

assistantRouter.get("/status", assistantController.getStatus);
assistantRouter.post("/chat", optionalAuthenticate, assistantController.chat);

assistantRouter.get("/conversations", authenticate, assistantController.listConversations);
assistantRouter.get(
  "/conversations/:sessionId",
  authenticate,
  assistantController.getConversation,
);
assistantRouter.delete(
  "/conversations/:sessionId",
  authenticate,
  assistantController.deleteConversation,
);
