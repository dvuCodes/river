import {
  type AgentBackend,
  type AgentModel,
  DEFAULT_ANTIGRAVITY_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MODEL,
  type ThinkingLevel,
  isValidModel,
} from "@river/agent"

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh"]
export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "high"

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value)
}

/** Default model for a given backend. */
export function defaultModelForBackend(backend?: AgentBackend): AgentModel {
  if (backend === "antigravity-cli") return DEFAULT_ANTIGRAVITY_MODEL
  return backend === "gemini-api" || backend === "gemini-cli" ? DEFAULT_GEMINI_MODEL : DEFAULT_MODEL
}

/** The saved model, or the default when none is saved or the saved one is not a safe model id. */
export function storedModel(saved: unknown, backend?: AgentBackend): AgentModel {
  return isValidModel(saved) ? saved : defaultModelForBackend(backend)
}

/** The saved self-check model, or undefined (the job's own model) when none is saved or it is not a safe model id. */
export function storedSelfCheckModel(saved: unknown): AgentModel | undefined {
  return isValidModel(saved) ? saved : undefined
}

/** The saved thinking level, or "high" when none is saved or invalid. */
export function storedThinkingLevel(saved: unknown): ThinkingLevel {
  return isThinkingLevel(saved) ? saved : DEFAULT_THINKING_LEVEL
}

/** A model the user typed or picked, trimmed. Throws unless it is a safe model id (KNOWN_MODELS or any custom id). */
export function parseModel(value: unknown): AgentModel {
  const t = typeof value === "string" ? value.trim() : value
  if (!isValidModel(t)) throw new Error(`Not a model id: ${JSON.stringify(String(value).slice(0, 80))}`)
  return t
}

/** A self-check model from the settings form: empty (or only spaces) clears it, else it must be a safe model id. */
export function parseSelfCheckModel(value: unknown): AgentModel | undefined {
  if (typeof value === "string" && value.trim() === "") return undefined
  return parseModel(value)
}

/** A thinking level from the settings form or IPC. Throws unless it is one of low/medium/high/xhigh. */
export function parseThinkingLevel(value: unknown): ThinkingLevel {
  const t = typeof value === "string" ? value.trim().toLowerCase() : value
  if (!isThinkingLevel(t)) {
    throw new Error(`Not a thinking level: ${JSON.stringify(String(value).slice(0, 40))} (expected ${THINKING_LEVELS.join(", ")})`)
  }
  return t
}
