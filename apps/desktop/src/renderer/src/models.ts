import type { AgentModel } from "@river/agent"

/** Display names for the models River knows (main sends the list as AgentStatus.knownModels). Others show their id. */
const MODEL_LABEL: Record<string, string> = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-4-5": "Haiku 4.5",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-argon": "Gemini 4 Argon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-nano-banana-3": "Nano Banana 3",
  "gemini-3-pro-image-preview": "Nano Banana Pro",
  "gemini-2.5-flash-image": "Gemini 2.5 Flash Image",
}

export function modelLabel(id: AgentModel): string {
  return MODEL_LABEL[id] ?? id
}

/** The known models (empty until main's status arrives), plus `current` (a custom id set in Settings) when it is not one of them. */
export function modelOptions(known: readonly AgentModel[] | undefined, current?: AgentModel): AgentModel[] {
  const list = [...(known ?? [])]
  if (current && !list.includes(current)) list.push(current)
  return list
}
