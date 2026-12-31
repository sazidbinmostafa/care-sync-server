import Groq, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  RateLimitError,
} from "groq-sdk";
import { env } from "../../../config/env.ts";
import { AppError } from "../../../utils/app-error.ts";
import {
  buildHealthSystemInstruction,
  DEFAULT_GROQ_MODEL,
  detectRecommendedDepartments,
  limitChatHistory,
  type HealthChatMessage,
} from "./health-guidance.ts";

export type GroqHealthResponse = {
  reply: string;
  model: string;
  recommendedDepartments: string[];
};

type GroqCompletionResult = {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
};

export type GroqCompletionClient = {
  chat: {
    completions: {
      create: (body: {
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
        model: string;
        temperature?: number;
        max_completion_tokens?: number;
      }) => Promise<GroqCompletionResult>;
    };
  };
};

const REQUEST_TIMEOUT_MS = 25_000;

let cachedClient: Groq | null = null;
let cachedKey: string | null = null;

export function isGroqConfigured(apiKey: string = env.groqApiKey): boolean {
  return apiKey.trim().length > 0;
}

export function resolveGroqModel(model: string = env.groqModel): string {
  const trimmed = model.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_GROQ_MODEL;
}

function getGroqClient(apiKey: string): Groq {
  if (cachedClient && cachedKey === apiKey) return cachedClient;
  cachedClient = new Groq({
    apiKey,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: 0,
  });
  cachedKey = apiKey;
  return cachedClient;
}

function mapGroqError(error: unknown): AppError {
  if (error instanceof APIConnectionTimeoutError) {
    return new AppError(504, "The AI assistant timed out. Please try again shortly.");
  }
  if (error instanceof RateLimitError || (error instanceof APIError && error.status === 429)) {
    return new AppError(429, "AI service rate limit reached. Please wait a moment and try again.");
  }
  if (
    error instanceof APIError &&
    (error.status === 401 || error.status === 403 || error.status === 400)
  ) {
    return new AppError(
      503,
      "AI Health Assistant credentials or configuration need attention on the server.",
    );
  }
  if (error instanceof APIConnectionError || error instanceof APIError) {
    return new AppError(
      502,
      "Unable to reach the Groq AI service right now. Please try again shortly.",
    );
  }
  return new AppError(
    502,
    "Unable to reach the Groq AI service right now. Please try again shortly.",
  );
}

/**
 * Calls Groq from the backend only. The API key stays in server environment variables.
 */
export async function generateGroqHealthResponse(
  input: {
    history: HealthChatMessage[];
    message: string;
    availableDepartments: string[];
  },
  options?: {
    apiKey?: string;
    model?: string;
    client?: GroqCompletionClient;
  },
): Promise<GroqHealthResponse> {
  const apiKey = options?.apiKey ?? env.groqApiKey;
  if (!isGroqConfigured(apiKey)) {
    throw new AppError(
      503,
      "AI Health Assistant is not configured on this server (missing GROQ_API_KEY).",
    );
  }

  const model = resolveGroqModel(options?.model ?? env.groqModel);
  const client = options?.client ?? getGroqClient(apiKey);
  const messages = [
    {
      role: "system" as const,
      content: buildHealthSystemInstruction(input.availableDepartments),
    },
    ...limitChatHistory(input.history).map((item) => ({
      role: item.role === "model" ? ("assistant" as const) : ("user" as const),
      content: item.text,
    })),
    { role: "user" as const, content: input.message },
  ];

  let completion: GroqCompletionResult;
  try {
    completion = await client.chat.completions.create({
      model,
      messages,
      temperature: 0.4,
      max_completion_tokens: 900,
    });
  } catch (error) {
    throw mapGroqError(error);
  }

  const reply = completion.choices?.[0]?.message?.content?.trim() ?? "";
  if (!reply) {
    throw new AppError(502, "AI Health Assistant returned an empty response. Please try rephrasing.");
  }

  return {
    reply,
    model,
    recommendedDepartments: detectRecommendedDepartments(
      reply,
      input.message,
      input.availableDepartments,
    ),
  };
}
