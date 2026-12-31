import { env } from "../config/env.ts";
import { AppError } from "../utils/app-error.ts";

export type GeminiChatMessage = {
  role: "user" | "model";
  text: string;
};

export type GeminiResponse = {
  reply: string;
  model: string;
  recommendedDepartments: string[];
};

export function isGeminiConfigured(): boolean {
  return Boolean(env.geminiApiKey);
}

function buildSystemInstruction(availableDepartments: string[]): string {
  const deptList =
    availableDepartments.length > 0
      ? availableDepartments.join(", ")
      : "Cardiology, Neurology, Pediatrics, Dermatology, Orthopedics, Psychiatry, General Medicine";

  return [
    "You are the CareSync AI Health Assistant for a healthcare specialist discovery and appointment booking platform.",
    "STRICT SAFETY RULES:",
    "1. You are NOT a doctor. Never provide a definitive medical diagnosis, prescribe medications, or specify dosages.",
    "2. If the user describes emergency red-flag symptoms (e.g., severe chest pain, trouble breathing, stroke signs, heavy bleeding, loss of consciousness, self-harm), immediately advise them to call local emergency services (999 in Bangladesh) or visit the nearest emergency room right away.",
    "3. Keep answers calm, empathetic, concise, and structured with clear bullet points when helpful.",
    "4. Help the user understand which CareSync medical department or specialist to consult, and suggest useful questions to ask their doctor.",
    `5. Only recommend departments from this list when applicable: ${deptList}.`,
    "6. Always include a brief reminder that your guidance is informational and not a substitute for a qualified clinician.",
  ].join("\n");
}

function detectRecommendedDepartments(
  reply: string,
  userMessage: string,
  availableDepartments: string[],
): string[] {
  const haystack = `${reply}\n${userMessage}`.toLowerCase();
  const matched: string[] = [];

  for (const dept of availableDepartments) {
    const normalized = dept.trim().toLowerCase();
    if (!normalized) continue;
    if (haystack.includes(normalized)) {
      matched.push(dept);
    }
  }

  return [...new Set(matched)].slice(0, 4);
}

/**
 * Calls Google Gemini from the backend only. Never exposes GEMINI_API_KEY to clients.
 */
export async function generateGeminiHealthResponse(input: {
  history: GeminiChatMessage[];
  message: string;
  availableDepartments: string[];
}): Promise<GeminiResponse> {
  if (!isGeminiConfigured()) {
    throw new AppError(
      503,
      "AI Health Assistant is not configured on this server (missing GEMINI_API_KEY).",
    );
  }

  const model = env.geminiModel || "gemini-3.5-flash-lite";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

  const contents = [
    ...input.history.slice(-10).map((item) => ({
      role: item.role,
      parts: [{ text: item.text }],
    })),
    {
      role: "user",
      parts: [{ text: input.message }],
    },
  ];

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: buildSystemInstruction(input.availableDepartments) }],
        },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 700,
        },
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    throw new AppError(
      502,
      "Unable to reach the Gemini AI service right now. Please try again shortly.",
      error instanceof Error ? error.message : undefined,
    );
  }

  const data = (await response.json().catch(() => null)) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    error?: { message?: string; status?: string };
  } | null;

  if (!response.ok) {
    const providerMessage = data?.error?.message?.trim() || "Gemini AI request failed.";
    if (response.status === 429) {
      throw new AppError(429, "AI service rate limit reached. Please wait a moment and try again.");
    }
    if (response.status === 401 || response.status === 403 || response.status === 400) {
      throw new AppError(
        503,
        "AI Health Assistant credentials or configuration need attention on the server.",
        providerMessage,
      );
    }
    throw new AppError(502, providerMessage);
  }

  const reply =
    data?.candidates?.[0]?.content?.parts
      ?.map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim() || "";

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
