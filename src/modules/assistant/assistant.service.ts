import { randomUUID } from "node:crypto";
import { env } from "../../config/env.ts";
import {
  generateGroqHealthResponse,
  isGroqConfigured,
  type GroqChatMessage,
} from "../../integrations/groq.ts";
import { AppError } from "../../utils/app-error.ts";
import { hasControlCharacters } from "../../utils/helpers.ts";
import { departmentModel } from "../departments/department.model.ts";
import { doctorModel } from "../doctors/doctor.model.ts";
import { assistantModel, type AiConversationDocument } from "./assistant.model.ts";

const MAX_MESSAGE_LENGTH = 1500;
const SESSION_ID_MAX_LENGTH = 128;

function sanitizeSessionId(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return randomUUID();
  const trimmed = raw.trim();
  if (trimmed.length > SESSION_ID_MAX_LENGTH || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new AppError(400, "Invalid sessionId format", { field: "sessionId" });
  }
  return trimmed;
}

function toConversationDto(doc: AiConversationDocument) {
  return {
    id: doc._id.toString(),
    sessionId: doc.sessionId,
    title: doc.title,
    recommendedDepartments: doc.recommendedDepartments ?? [],
    messages: (doc.messages ?? []).map((msg) => ({
      role: msg.role,
      text: msg.text,
      createdAt: msg.createdAt instanceof Date ? msg.createdAt.toISOString() : String(msg.createdAt),
      recommendedDepartments: msg.recommendedDepartments ?? [],
    })),
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
  };
}

export const assistantService = {
  getStatus() {
    return {
      configured: isGroqConfigured(),
      provider: "groq",
      model: env.groqModel,
      message: isGroqConfigured()
        ? "CareSync AI Health Assistant is ready."
        : "AI Health Assistant is not configured on this server (missing GROQ_API_KEY).",
    };
  },

  async chat(actor: { id: string } | undefined, body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError(400, "Request body must be a JSON object");
    }
    const record = body as Record<string, unknown>;
    const rawMessage = record.message;
    if (typeof rawMessage !== "string" || !rawMessage.trim()) {
      throw new AppError(400, "message is required", { field: "message" });
    }
    const message = rawMessage.trim();
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw new AppError(400, `message must be at most ${MAX_MESSAGE_LENGTH} characters`, {
        field: "message",
      });
    }
    if (hasControlCharacters(message, true)) {
      throw new AppError(400, "message contains invalid characters", { field: "message" });
    }

    const sessionId = sanitizeSessionId(record.sessionId);
    const existing = await assistantModel.findBySessionId(sessionId);

    // Prevent another user from hijacking someone else's persisted conversation.
    if (existing && existing.userId && (!actor?.id || existing.userId !== actor.id)) {
      throw new AppError(403, "Forbidden");
    }

    const activeDepartments = await departmentModel
      .findMany({ isActive: true }, { sort: { name: 1 }, limit: 50 })
      .then((docs) => docs.map((d) => d.name).filter(Boolean))
      .catch(() => [] as string[]);

    const history: GroqChatMessage[] = (existing?.messages ?? [])
      .slice(-10)
      .map((m) => ({
        role: m.role === "model" ? "assistant" : "user",
        text: m.text,
      }));

    const aiResult = await generateGroqHealthResponse({
      history,
      message,
      availableDepartments: activeDepartments,
    });

    // Fetch real approved, active doctors matching the recommended departments (if any).
    let recommendedDoctors: Array<{
      id: string;
      fullName: string;
      specialization: string;
      department: string;
      consultationFee: number;
      city: string;
      profileImage: string;
    }> = [];

    if (aiResult.recommendedDepartments.length > 0) {
      try {
        const blockedUserIds = await doctorModel.findBlockedUserIds();
        const docs = await doctorModel.findMany(
          {
            verificationStatus: "approved",
            status: "approved",
            isActive: true,
            department: { $in: aiResult.recommendedDepartments },
            ...(blockedUserIds.length > 0 ? { userId: { $nin: blockedUserIds } } : {}),
          },
          { sort: { featured: -1, rating: -1, experienceYears: -1 }, limit: 4 },
        );
        recommendedDoctors = docs.map((d) => ({
          id: d._id.toString(),
          fullName: d.fullName,
          specialization: d.specialization,
          department: d.department || "",
          consultationFee: Number(d.consultationFee ?? 0),
          city: d.city || d.location || d.practiceLocation || "",
          profileImage: d.profileImage || "",
        }));
      } catch {
        recommendedDoctors = [];
      }
    }

    const now = new Date();
    const title = existing?.title || (message.length > 60 ? `${message.slice(0, 57)}...` : message);

    await assistantModel.appendMessages({
      sessionId,
      userId: actor?.id ?? null,
      title,
      newMessages: [
        { role: "user", text: message, createdAt: now },
        {
          role: "model",
          text: aiResult.reply,
          createdAt: new Date(),
          recommendedDepartments: aiResult.recommendedDepartments,
        },
      ],
      recommendedDepartments: aiResult.recommendedDepartments,
    });

    return {
      sessionId,
      reply: aiResult.reply,
      model: aiResult.model,
      recommendedDepartments: aiResult.recommendedDepartments,
      recommendedDoctors,
      disclaimer:
        "This AI assistant provides general informational guidance only and is not a substitute for professional medical advice, diagnosis, or emergency care.",
    };
  },

  async listConversations(userId: string) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const docs = await assistantModel.findByUserId(userId, 25);
    return docs.map((doc) => ({
      id: doc._id.toString(),
      sessionId: doc.sessionId,
      title: doc.title,
      messageCount: doc.messages?.length ?? 0,
      recommendedDepartments: doc.recommendedDepartments ?? [],
      updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
      createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
    }));
  },

  async getConversation(userId: string, sessionIdParam: string) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const sessionId = sanitizeSessionId(sessionIdParam);
    const doc = await assistantModel.findBySessionId(sessionId);
    if (!doc) throw new AppError(404, "Conversation not found");
    if (doc.userId !== userId) throw new AppError(403, "Forbidden");
    return toConversationDto(doc);
  },

  async deleteConversation(userId: string, sessionIdParam: string) {
    if (!userId) throw new AppError(401, "Unauthorized");
    const sessionId = sanitizeSessionId(sessionIdParam);
    const deleted = await assistantModel.deleteBySessionAndUser(sessionId, userId);
    if (!deleted) throw new AppError(404, "Conversation not found");
    return { sessionId, deleted: true };
  },
};
