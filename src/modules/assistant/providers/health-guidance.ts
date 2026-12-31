export const AI_HISTORY_LIMIT = 10;
export const MAX_HISTORY_TEXT_LENGTH = 1500;

/**
 * Production Groq chat model with public developer-plan limits.
 * Verified against https://console.groq.com/docs/models (openai/gpt-oss-120b).
 * llama-3.3-70b-versatile is still documented, but listed as an enterprise model.
 */
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export type HealthChatMessage = {
  role: "user" | "model";
  text: string;
};

export function buildHealthSystemInstruction(availableDepartments: string[]): string {
  const deptList =
    availableDepartments.length > 0
      ? availableDepartments.join(", ")
      : "Cardiology, Neurology, Pediatrics, Dermatology, Orthopedics, Psychiatry, General Medicine";

  return [
    "You are the CareSync AI Health Assistant for a healthcare specialist discovery and appointment booking platform.",
    "Provide general health information in clear, empathetic language.",
    "Explain symptoms and common conditions at a high level, without claiming certainty about an individual.",
    "Help the user understand which medical specialty or CareSync department may be appropriate.",
    "Suggest practical questions the user can ask during a doctor consultation.",
    "Use prior messages in this conversation when the user asks a follow-up.",
    "STRICT SAFETY RULES:",
    "1. You are not a doctor and you must never claim to diagnose a patient.",
    "2. Never prescribe medications, recommend a specific drug as treatment, or invent dosage instructions.",
    "3. Never present your answer as a replacement for professional medical consultation.",
    "4. If the user describes possible emergency symptoms (severe chest pain, trouble breathing, signs of stroke, heavy bleeding, loss of consciousness, severe allergic reaction, or self-harm), tell them to call local emergency services immediately (999 in Bangladesh) or go to the nearest emergency department. Do not continue with routine self-care advice for that situation.",
    "5. Do not invent unsupported medical claims, statistics, or test results.",
    "6. Keep answers calm and concise. Use short paragraphs or bullet points when they make the answer easier to follow.",
    `7. When a specialty is relevant, recommend only departments from this list and use the exact names: ${deptList}.`,
    "8. Close with a brief reminder that this is general information and a qualified clinician should make medical decisions.",
  ].join("\n");
}

export function detectRecommendedDepartments(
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

export function limitChatHistory(history: HealthChatMessage[]): HealthChatMessage[] {
  return history.slice(-AI_HISTORY_LIMIT).map((item) => ({
    role: item.role,
    text: item.text.slice(0, MAX_HISTORY_TEXT_LENGTH),
  }));
}
