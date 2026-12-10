/**
 * Provider-agnostic LLM runner registry.
 *
 * Keeps `startAgentTurn` 100% backward compatible while exposing a uniform registry of
 * LLM providers (`claude-code`, `api-key`, `openai-compatible`, plus any custom provider
 * registered at runtime).
 */
import { startAgentTurn, type AgentDeps } from "../run"
import {
  ANTIGRAVITY_MODELS,
  DEFAULT_ANTIGRAVITY_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MODEL,
  GEMINI_MODELS,
  KNOWN_MODELS,
  type AgentBackend,
  type AgentEvent,
  type AgentTurnHandlers,
  type AgentTurnRequest,
} from "../types"

export interface LlmProviderRunRequest {
  prompt: string
  model?: string
  systemPrompt?: string
  apiKey?: string
  baseUrl?: string
  headers?: Record<string, string>
  temperature?: number
  maxTokens?: number
  /** Full River turn context when invoking claude-code / api-key through the provider interface. */
  turn?: Omit<AgentTurnRequest, "backend">
  handlers?: Partial<Pick<AgentTurnHandlers, "onPermission">>
  deps?: AgentDeps
  /** Injectable fetch implementation for deterministic tests or custom transports. */
  fetch?: typeof fetch
  signal?: AbortSignal
}

export interface LlmProviderInfo {
  id: string
  label: string
  defaultModel: string
  models: readonly string[]
  envKeys: readonly string[]
  supportsTools: boolean
  supportsStreaming: boolean
}

export interface LlmProvider extends LlmProviderInfo {
  run(req: LlmProviderRunRequest): AsyncIterable<AgentEvent>
}

/** Bridge a callback-driven turn into an AsyncIterable<AgentEvent>. */
async function* runRiverBackend(backend: AgentBackend, req: LlmProviderRunRequest): AsyncIterable<AgentEvent> {
  if (!req.turn) {
    yield { type: "error", message: `Provider "${backend}" requires a River turn request (req.turn with root and mode).` }
    yield { type: "done" }
    return
  }
  const queue: AgentEvent[] = []
  let wake: (() => void) | undefined
  let finished = false
  const push = (event: AgentEvent) => {
    queue.push(event)
    wake?.()
    wake = undefined
  }
  const turnReq: AgentTurnRequest = {
    ...req.turn,
    backend,
    model: req.model ?? req.turn.model,
    prompt: req.prompt || req.turn.prompt,
    ...(req.apiKey !== undefined ? (backend === "gemini-api" ? { geminiApiKey: req.apiKey } : { apiKey: req.apiKey }) : {}),
    ...(req.baseUrl !== undefined && backend === "gemini-api" ? { geminiBaseUrl: req.baseUrl } : {}),
  }
  const deps: AgentDeps = {
    ...(req.deps ?? {}),
    ...(req.fetch && backend === "gemini-api" ? { fetchImpl: req.fetch } : {}),
  }
  const runner = startAgentTurn(
    turnReq,
    {
      onEvent: push,
      onPermission:
        req.handlers?.onPermission ??
        (async () => ({ behavior: "deny", message: "No permission handler configured for provider run." })),
      ...(req.signal ? { signal: req.signal } : {}),
    },
    deps,
  ).finally(() => {
    finished = true
    wake?.()
    wake = undefined
  })

  while (!finished || queue.length > 0) {
    if (queue.length === 0) {
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
    while (queue.length > 0) {
      yield queue.shift()!
    }
  }
  await runner
}

export const claudeCodeLlmProvider: LlmProvider = {
  id: "claude-code",
  label: "Claude Code CLI",
  defaultModel: DEFAULT_MODEL,
  models: [...KNOWN_MODELS],
  envKeys: [],
  supportsTools: true,
  supportsStreaming: true,
  run(req) {
    return runRiverBackend("claude-code", req)
  },
}

export const apiKeyLlmProvider: LlmProvider = {
  id: "api-key",
  label: "Anthropic API (Agent SDK)",
  defaultModel: DEFAULT_MODEL,
  models: [...KNOWN_MODELS],
  envKeys: ["ANTHROPIC_API_KEY"],
  supportsTools: true,
  supportsStreaming: true,
  run(req) {
    return runRiverBackend("api-key", req)
  },
}

export const geminiApiLlmProvider: LlmProvider = {
  id: "gemini-api",
  label: "Google Gemini API (Interactions)",
  defaultModel: DEFAULT_GEMINI_MODEL,
  models: [...GEMINI_MODELS],
  envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  supportsTools: true,
  supportsStreaming: true,
  run(req) {
    return runRiverBackend("gemini-api", req)
  },
}

export const geminiCliLlmProvider: LlmProvider = {
  id: "gemini-cli",
  label: "Gemini CLI (Google AI Pro / Ultra)",
  defaultModel: DEFAULT_GEMINI_MODEL,
  models: [...GEMINI_MODELS],
  envKeys: [],
  supportsTools: true,
  supportsStreaming: true,
  run(req) {
    return runRiverBackend("gemini-cli", req)
  },
}

export const antigravityCliLlmProvider: LlmProvider = {
  id: "antigravity-cli",
  label: "Antigravity CLI (agy)",
  defaultModel: DEFAULT_ANTIGRAVITY_MODEL,
  models: [...ANTIGRAVITY_MODELS],
  envKeys: [],
  supportsTools: true,
  supportsStreaming: true,
  run(req) {
    return runRiverBackend("antigravity-cli", req)
  },
}

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini"

interface OpenAiStreamChunk {
  id?: string
  choices?: {
    delta?: { content?: string | null }
    message?: { content?: string | null }
    finish_reason?: string | null
  }[]
  error?: { message?: string }
}

/**
 * OpenAI-compatible SSE chat completions provider.
 * Works with OpenAI, Google Gemini OpenAI-compat endpoint, OpenRouter, Ollama, and LM Studio.
 */
export const openAiCompatibleLlmProvider: LlmProvider = {
  id: "openai-compatible",
  label: "OpenAI-Compatible (OpenAI / Gemini / Ollama / LM Studio)",
  defaultModel: DEFAULT_OPENAI_MODEL,
  models: ["gpt-4o-mini", "gpt-4o", "gemini-2.5-flash", "llama3.2"],
  envKeys: ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
  supportsTools: false,
  supportsStreaming: true,
  async *run(req: LlmProviderRunRequest): AsyncIterable<AgentEvent> {
    if (!req.prompt.trim()) {
      yield { type: "error", message: "Prompt cannot be empty." }
      yield { type: "done" }
      return
    }
    if (req.signal?.aborted) {
      yield { type: "error", message: "Turn aborted." }
      yield { type: "done" }
      return
    }

    const baseUrl = (req.baseUrl?.trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "")
    const apiKey = req.apiKey?.trim() || process.env.OPENAI_API_KEY?.trim()
    const model = req.model?.trim() || DEFAULT_OPENAI_MODEL
    const fetchFn = req.fetch ?? globalThis.fetch
    if (!fetchFn) {
      yield { type: "error", message: "No fetch implementation available." }
      yield { type: "done" }
      return
    }

    const messages: { role: "system" | "user"; content: string }[] = []
    if (req.systemPrompt?.trim()) messages.push({ role: "system", content: req.systemPrompt.trim() })
    messages.push({ role: "user", content: req.prompt })

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(req.headers ?? {}),
    }

    const body: Record<string, unknown> = {
      model,
      stream: true,
      messages,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
    }

    let res: Response
    try {
      res = await fetchFn(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(req.signal ? { signal: req.signal } : {}),
      })
    } catch (err) {
      const aborted = req.signal?.aborted || (err instanceof Error && err.name === "AbortError")
      yield { type: "error", message: aborted ? "Turn aborted." : `OpenAI-compatible request failed: ${err instanceof Error ? err.message : String(err)}` }
      yield { type: "done" }
      return
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      yield { type: "error", message: `OpenAI-compatible HTTP ${res.status}${detail.trim() ? `: ${detail.trim().slice(0, 400)}` : ""}` }
      yield { type: "done" }
      return
    }

    const contentType = res.headers.get("content-type")?.toLowerCase() ?? ""
    if (contentType.includes("application/json")) {
      try {
        const json = (await res.json()) as OpenAiStreamChunk
        if (json.error?.message) {
          yield { type: "error", message: json.error.message }
          yield { type: "done" }
          return
        }
        yield { type: "session", sessionId: json.id ?? "openai-compat" }
        const text = json.choices?.[0]?.message?.content ?? ""
        if (text) {
          yield { type: "text-delta", text }
          yield { type: "text", text }
        }
        yield { type: "done", turns: 1 }
        return
      } catch (err) {
        yield { type: "error", message: `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}` }
        yield { type: "done" }
        return
      }
    }

    if (!res.body) {
      yield { type: "error", message: "OpenAI-compatible response had no body stream." }
      yield { type: "done" }
      return
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder("utf-8")
    let buffer = ""
    let fullText = ""
    let emittedSession = false

    const handleDataLine = (payload: string): { events: AgentEvent[]; done?: boolean; errored?: boolean } => {
      const trimmed = payload.trim()
      if (!trimmed) return { events: [] }
      if (trimmed === "[DONE]") return { events: [], done: true }
      let chunk: OpenAiStreamChunk
      try {
        chunk = JSON.parse(trimmed) as OpenAiStreamChunk
      } catch {
        return { events: [] }
      }
      const events: AgentEvent[] = []
      if (chunk.error?.message) {
        events.push({ type: "error", message: chunk.error.message })
        return { events, errored: true }
      }
      if (!emittedSession) {
        emittedSession = true
        events.push({ type: "session", sessionId: chunk.id ?? "openai-compat" })
      }
      const delta = chunk.choices?.[0]?.delta?.content
      if (typeof delta === "string" && delta.length > 0) {
        fullText += delta
        events.push({ type: "text-delta", text: delta })
      }
      return { events }
    }

    try {
      let streamDone = false
      while (!streamDone) {
        if (req.signal?.aborted) {
          yield { type: "error", message: "Turn aborted." }
          yield { type: "done" }
          return
        }
        const { value, done } = await reader.read()
        if (done) {
          buffer += decoder.decode()
          streamDone = true
        } else {
          buffer += decoder.decode(value, { stream: true })
        }

        const lines = buffer.split(/\r?\n/)
        buffer = streamDone ? "" : (lines.pop() ?? "")

        for (const line of lines) {
          if (!line.startsWith("data:")) continue
          const resLine = handleDataLine(line.slice(5))
          for (const ev of resLine.events) yield ev
          if (resLine.errored) {
            yield { type: "done", turns: 1 }
            return
          }
          if (resLine.done) {
            streamDone = true
            break
          }
        }
      }
      if (!emittedSession) {
        yield { type: "session", sessionId: "openai-compat" }
      }
      if (fullText.length > 0) {
        yield { type: "text", text: fullText }
      }
      yield { type: "done", turns: 1 }
    } catch (err) {
      const aborted = req.signal?.aborted || (err instanceof Error && err.name === "AbortError")
      yield { type: "error", message: aborted ? "Turn aborted." : `Stream read failed: ${err instanceof Error ? err.message : String(err)}` }
      yield { type: "done" }
    } finally {
      reader.releaseLock()
    }
  },
}

const llmProviders = new Map<string, LlmProvider>([
  [claudeCodeLlmProvider.id, claudeCodeLlmProvider],
  [apiKeyLlmProvider.id, apiKeyLlmProvider],
  [geminiApiLlmProvider.id, geminiApiLlmProvider],
  [geminiCliLlmProvider.id, geminiCliLlmProvider],
  [antigravityCliLlmProvider.id, antigravityCliLlmProvider],
  [openAiCompatibleLlmProvider.id, openAiCompatibleLlmProvider],
])

function providerInfo(p: LlmProvider): LlmProviderInfo {
  return {
    id: p.id,
    label: p.label,
    defaultModel: p.defaultModel,
    models: [...p.models],
    envKeys: [...p.envKeys],
    supportsTools: p.supportsTools,
    supportsStreaming: p.supportsStreaming,
  }
}

export function registerLlmProvider(provider: LlmProvider): void {
  llmProviders.set(provider.id.trim().toLowerCase(), provider)
}

export function getLlmProvider(id: string): LlmProvider {
  const key = id.trim().toLowerCase()
  const found = llmProviders.get(key)
  if (!found) {
    const known = [...llmProviders.keys()].join(", ")
    throw new Error(`Unknown LLM provider ${JSON.stringify(id)}. Available providers: ${known}.`)
  }
  return found
}

export function listLlmProviders(): LlmProviderInfo[] {
  return [...llmProviders.values()].map(providerInfo)
}
