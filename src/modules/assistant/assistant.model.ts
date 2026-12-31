import { ObjectId, type Collection } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";

export type AssistantMessage = {
  role: "user" | "model";
  text: string;
  createdAt: Date;
  recommendedDepartments?: string[];
};

export type AiConversationDocument = {
  _id: ObjectId;
  sessionId: string;
  userId: string | null;
  title: string;
  messages: AssistantMessage[];
  recommendedDepartments: string[];
  createdAt: Date;
  updatedAt: Date;
};

function getCollection(): Collection<AiConversationDocument> {
  return getDB().collection<AiConversationDocument>(COLLECTIONS.aiConversations);
}

export const assistantModel = {
  async findBySessionId(sessionId: string): Promise<AiConversationDocument | null> {
    return getCollection().findOne({ sessionId });
  },

  async findByUserId(userId: string, limit = 20): Promise<AiConversationDocument[]> {
    return getCollection()
      .find({ userId })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();
  },

  async appendMessages(input: {
    sessionId: string;
    userId: string | null;
    title: string;
    newMessages: AssistantMessage[];
    recommendedDepartments: string[];
  }): Promise<AiConversationDocument | null> {
    const now = new Date();
    const result = await getCollection().findOneAndUpdate(
      { sessionId: input.sessionId },
      {
        $setOnInsert: {
          _id: new ObjectId(),
          sessionId: input.sessionId,
          userId: input.userId,
          title: input.title,
          createdAt: now,
        },
        $push: {
          messages: { $each: input.newMessages },
        },
        ...(input.recommendedDepartments.length > 0
          ? {
              $addToSet: {
                recommendedDepartments: { $each: input.recommendedDepartments },
              },
            }
          : {}),
        $set: {
          updatedAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    return result;
  },

  async deleteBySessionAndUser(sessionId: string, userId: string): Promise<boolean> {
    const res = await getCollection().deleteOne({ sessionId, userId });
    return res.deletedCount === 1;
  },
};
