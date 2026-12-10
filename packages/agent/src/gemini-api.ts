/**
 * Native Google Gemini Interactions API backend ("gemini-api").
 *
 * Targets `<baseUrl>/v1beta/interactions?alt=sse` with May 2026+ SSE events
 * (`interaction.created`, `step.start`, `step.delta`, `interaction.complete`),
 * thinking_level config, server-side multi-turn state via `previous_interaction_id`,
 * and full River MCP tool calling through `decideToolCall` (approval diffs + auto-allowed reads).
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createInterface, type Interface } from "node:readline"
import { killTree } from "./claude-code"
import { defaultMcpLaunch, riverMcpServer, type McpLaunch } from "./options"
import { decideToolCall, MCP_PREFIX, riverToolName, summarizeToolCall, type PolicyContext } from "./policy"
import { composeUserPrompt, systemPrompt } from "./prompts"
import { DEFAULT_GEMINI_MODEL, type AgentEvent, type AgentTurnRequest } from "./types"

export const GEMINI_API_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"
export const GEMINI_API_VERSION = "2026-05-20"
export const GEMINI_MAX_TURNS = 40

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

export interface McpToolDefinition {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType?: string; mime_type?: string }
  | { type: string; [key: string]: unknown }

export interface McpToolCallResult {
  content: McpContentBlock[]
  isError?: boolean
}

/** Injectable tool bridge (defaults to spawning river-mcp over stdio JSON-RPC 2.0). */
export interface GeminiToolBridge {
  listTools(signal?: AbortSignal): Promise<McpToolDefinition[]>
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult>
  close(): Promise<void>
}

export interface GeminiApiRunDeps {
  fetchImpl?: typeof fetch
  toolBridge?: GeminiToolBridge
  mcpLaunch?: McpLaunch
  baseEnv?: Record<string, string | undefined>
  maxTurns?: number
  checkpointRef?: string
}

export interface GeminiApiRunResult {
  sessionId?: string
  turns: number
  completed: boolean
}

function sanitizeMessage(text: string, apiKey?: string): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 400)
  return apiKey ? clean.split(apiKey).join("[redacted]") : clean
}

function normalizeBaseUrl(raw?: string): string {
  const value = raw?.trim() || GEMINI_API_DEFAULT_BASE_URL
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`Invalid Gemini base URL: ${JSON.stringify(value)}`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Gemini base URL must use http or https: ${JSON.stringify(value)}`)
  }
  return url.toString().replace(/\/+$/, "")
}

function firstLine(text: string, max = 160): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function parseJsonObject(text: string): Obj | undefined {
  const tryParse = (s: string): Obj | undefined => {
    try {
      const v = JSON.parse(s)
      return isObj(v) ? v : undefined
    } catch {
      return undefined
    }
  }
  const whole = tryParse(text.trim())
  if (whole) return whole
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  return start >= 0 && end > start ? tryParse(text.slice(start, end + 1)) : undefined
}

function findString(o: Obj | undefined, ...keys: string[]): string | undefined {
  if (!o) return undefined
  for (const k of keys) if (typeof o[k] === "string") return o[k] as string
  for (const nest of ["plan", "shot", "result", "capture"]) {
    const inner = o[nest]
    if (isObj(inner)) for (const k of keys) if (typeof inner[k] === "string") return inner[k] as string
  }
  return undefined
}

function findFiles(o: Obj | undefined): string[] {
  if (!o) return []
  for (const k of ["files", "frames", "paths"]) {
    const v = o[k]
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string")
  }
  const inner = o.capture ?? o.result
  return isObj(inner) ? findFiles(inner) : []
}

// ---- Lightweight zero-dependency newline-delimited JSON-RPC 2.0 stdio MCP client

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

export class McpStdioToolBridge implements GeminiToolBridge {
  private child: ChildProcess | undefined
  private lines: Interface | undefined
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private initialized = false
  private closed = false
  private stderr = ""

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly cwd: string,
    private readonly env: Record<string, string | undefined>,
  ) {}

  private ensureStarted(): void {
    if (this.child) return
    if (this.closed) throw new Error("MCP tool bridge is already closed.")
    const child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    })
    this.child = child

    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-2000)
    })

    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity })
    this.lines = rl
    rl.on("line", (line) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith("{")) return
      let msg: unknown
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isObj(msg) || typeof msg.id !== "number") return
      const req = this.pending.get(msg.id)
      if (!req) return
      this.pending.delete(msg.id)
      if (isObj(msg.error)) {
        const message = typeof msg.error.message === "string" ? msg.error.message : JSON.stringify(msg.error)
        req.reject(new Error(`MCP error: ${message}`))
      } else {
        req.resolve(msg.result)
      }
    })

    const failAll = (reason: string) => {
      for (const [, p] of this.pending) p.reject(new Error(reason))
      this.pending.clear()
    }
    child.once("error", (err) => failAll(`Failed to start river-mcp: ${err.message}`))
    child.once("exit", (code) => {
      if (this.pending.size > 0) {
        const tail = this.stderr.trim().split(/\r?\n/).slice(-2).join(" ")
        failAll(`river-mcp exited (code ${String(code)})${tail ? `: ${tail}` : ""}`)
      }
    })
  }

  private request(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    this.ensureStarted()
    if (signal?.aborted) return Promise.reject(new Error("Turn aborted."))
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.pending.delete(id)) reject(new Error("Turn aborted."))
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener("abort", onAbort)
          resolve(v)
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort)
          reject(err)
        },
      })
      try {
        this.child!.stdin!.write(payload, "utf8")
      } catch (err) {
        signal?.removeEventListener("abort", onAbort)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) return
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n", "utf8")
    } catch {
      // ignore write errors during shutdown
    }
  }

  private async ensureInitialized(signal?: AbortSignal): Promise<void> {
    if (this.initialized) return
    await this.request(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "river-gemini-api", version: "0.1.0" },
      },
      signal,
    )
    this.notify("notifications/initialized", {})
    this.initialized = true
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDefinition[]> {
    await this.ensureInitialized(signal)
    const res = await this.request("tools/list", {}, signal)
    if (!isObj(res) || !Array.isArray(res.tools)) return []
    const out: McpToolDefinition[] = []
    for (const item of res.tools) {
      if (!isObj(item) || typeof item.name !== "string") continue
      out.push({
        name: item.name,
        ...(typeof item.description === "string" ? { description: item.description } : {}),
        ...(isObj(item.inputSchema) ? { inputSchema: item.inputSchema } : {}),
      })
    }
    return out
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult> {
    await this.ensureInitialized(signal)
    const res = await this.request("tools/call", { name, arguments: args }, signal)
    if (!isObj(res)) return { content: [{ type: "text", text: String(res ?? "") }] }
    const rawContent = Array.isArray(res.content) ? res.content : []
    const content: McpContentBlock[] = []
    for (const block of rawContent) {
      if (isObj(block) && typeof block.type === "string") {
        content.push(block as McpContentBlock)
      }
    }
    return {
      content,
      ...(res.isError === true ? { isError: true } : {}),
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.lines?.close()
    this.lines = undefined
    const child = this.child
    this.child = undefined
    for (const [, p] of this.pending) p.reject(new Error("MCP tool bridge closed."))
    this.pending.clear()
    if (!child) return
    try {
      child.stdin?.end()
    } catch {
      // ignore
    }
    if (child.exitCode === null && child.signalCode === null) {
      killTree(child, 2_000)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_500)
        timer.unref()
        child.once("exit", () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
}

export function createRiverMcpBridge(
  req: Pick<AgentTurnRequest, "mode" | "conceptId" | "writingId">,
  root: string,
  launch: McpLaunch = defaultMcpLaunch(),
  baseEnv: Record<string, string | undefined> = process.env,
): McpStdioToolBridge {
  const server = riverMcpServer(req, root, launch)
  const env: Record<string, string | undefined> = { ...baseEnv, ...server.env }
  return new McpStdioToolBridge(server.command, server.args, root, env)
}

// ---- Interactions API request & SSE parser

interface PendingFunctionCall {
  callId: string
  name: string
  argsText: string
  argsObj?: Record<string, unknown>
}

interface ParsedTurnStream {
  interactionId?: string
  text: string
  functionCalls: { callId: string; name: string; arguments: Record<string, unknown> }[]
}

function mapMcpToolsToInteractions(tools: McpToolDefinition[]): Obj[] {
  return tools.map((t) => ({
    type: "function",
    name: t.name,
    ...(t.description ? { description: t.description } : {}),
    parameters: t.inputSchema ?? { type: "object", properties: {} },
  }))
}

function normalizeCallArguments(fc: PendingFunctionCall): Record<string, unknown> {
  if (fc.argsObj && !fc.argsText.trim()) return fc.argsObj
  if (fc.argsText.trim()) {
    try {
      const parsed = JSON.parse(fc.argsText)
      if (isObj(parsed)) return parsed
    } catch {
      // Fall back to argsObj if partial/non-JSON
    }
  }
  return fc.argsObj ?? {}
}

function mapMcpContentToGeminiBlocks(content: McpContentBlock[], isError: boolean): Obj[] {
  const blocks: Obj[] = []
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") {
      blocks.push({ type: "text", text: block.text })
    } else if (block.type === "image" && typeof block.data === "string") {
      const mimeType =
        typeof block.mime_type === "string"
          ? block.mime_type
          : typeof block.mimeType === "string"
            ? block.mimeType
            : "image/png"
      blocks.push({ type: "image", data: block.data, mime_type: mimeType })
    }
  }
  if (blocks.length === 0) {
    blocks.push({ type: "text", text: isError ? "Tool execution failed." : "ok" })
  }
  return blocks
}

function extractTextFromMcpContent(content: McpContentBlock[]): string {
  return content
    .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
}

function extractStepsFallback(
  root: Obj,
  alreadyHasText: boolean,
  alreadyHasCalls: boolean,
  onTextDelta: (text: string) => void,
  outCalls: PendingFunctionCall[],
): void {
  const list = Array.isArray(root.steps) ? root.steps : Array.isArray(root.outputs) ? root.outputs : []
  const takeItem = (item: unknown, idx: number) => {
    if (!isObj(item)) return
    if (!alreadyHasText && item.type === "text" && typeof item.text === "string" && item.text.length > 0) {
      onTextDelta(item.text)
    } else if (!alreadyHasCalls && item.type === "function_call" && typeof item.name === "string") {
      const callId =
        typeof item.id === "string" && item.id
          ? item.id
          : typeof item.call_id === "string" && item.call_id
            ? item.call_id
            : `call_${idx}`
      outCalls.push({
        callId,
        name: item.name,
        argsText: typeof item.arguments === "string" ? item.arguments : "",
        ...(isObj(item.arguments) ? { argsObj: item.arguments } : {}),
      })
    } else if (Array.isArray(item.content)) {
      item.content.forEach((c, ci) => takeItem(c, idx * 100 + ci))
    }
  }
  list.forEach((step, idx) => takeItem(step, idx))
}

async function consumeInteractionsResponse(
  res: Response,
  apiKey: string,
  signal: AbortSignal,
  onInteractionId: (id: string) => void,
  onTextDelta: (text: string) => void,
): Promise<ParsedTurnStream> {
  let interactionId: string | undefined
  let fullText = ""
  const callsByIndex = new Map<number, PendingFunctionCall>()
  let lastCallIndex = -1

  const recordId = (id: unknown) => {
    if (typeof id === "string" && id.trim()) {
      interactionId = id.trim()
      onInteractionId(interactionId)
    }
  }

  const pushText = (t: string) => {
    if (!t) return
    fullText += t
    onTextDelta(t)
  }

  const ensureCall = (index: number): PendingFunctionCall => {
    let existing = callsByIndex.get(index)
    if (!existing) {
      existing = { callId: `call_${index}`, name: "", argsText: "" }
      callsByIndex.set(index, existing)
    }
    lastCallIndex = index
    return existing
  }

  const handleEvent = (ev: Obj) => {
    const eventType = typeof ev.event_type === "string" ? ev.event_type : typeof ev.type === "string" ? ev.type : ""

    if (eventType === "error") {
      const errObj = isObj(ev.error) ? ev.error : undefined
      const msg =
        (typeof errObj?.message === "string" ? errObj.message : undefined) ??
        (typeof ev.message === "string" ? ev.message : undefined) ??
        "Gemini Interactions stream error."
      throw new Error(`Google Gemini error: ${sanitizeMessage(msg, apiKey)}`)
    }

    if (eventType === "interaction.created" || eventType === "interaction.start") {
      const inter = isObj(ev.interaction) ? ev.interaction : ev
      recordId(inter.id ?? ev.interaction_id)
      return
    }

    if (eventType === "step.start" || eventType === "content.start") {
      const step = isObj(ev.step) ? ev.step : isObj(ev.content) ? ev.content : undefined
      const idx = typeof ev.index === "number" ? ev.index : callsByIndex.size
      if (!step) return
      if (step.type === "function_call") {
        const fc = ensureCall(idx)
        if (typeof step.id === "string" && step.id) fc.callId = step.id
        else if (typeof step.call_id === "string" && step.call_id) fc.callId = step.call_id
        if (typeof step.name === "string" && step.name) fc.name = step.name
        if (typeof step.arguments === "string") fc.argsText += step.arguments
        else if (isObj(step.arguments)) fc.argsObj = step.arguments
      } else if (step.type === "text" && typeof step.text === "string" && step.text) {
        pushText(step.text)
      }
      return
    }

    if (eventType === "step.delta" || eventType === "content.delta") {
      const delta = isObj(ev.delta) ? ev.delta : undefined
      if (!delta) return
      if (delta.type === "text" && typeof delta.text === "string") {
        pushText(delta.text)
        return
      }
      if (
        delta.type === "arguments_delta" ||
        delta.type === "function_call" ||
        typeof delta.arguments_delta === "string" ||
        delta.arguments !== undefined
      ) {
        const idx = typeof ev.index === "number" ? ev.index : lastCallIndex >= 0 ? lastCallIndex : 0
        const fc = ensureCall(idx)
        if (typeof delta.id === "string" && delta.id) fc.callId = delta.id
        else if (typeof delta.call_id === "string" && delta.call_id) fc.callId = delta.call_id
        if (typeof delta.name === "string" && delta.name) fc.name = delta.name
        if (typeof delta.arguments_delta === "string") fc.argsText += delta.arguments_delta
        else if (typeof delta.delta === "string" && delta.type === "arguments_delta") fc.argsText += delta.delta
        else if (typeof delta.arguments === "string") fc.argsText += delta.arguments
        else if (isObj(delta.arguments)) fc.argsObj = { ...(fc.argsObj ?? {}), ...delta.arguments }
      }
      return
    }

    if (eventType === "interaction.complete" || eventType === "interaction.completed") {
      const inter = isObj(ev.interaction) ? ev.interaction : ev
      recordId(inter.id ?? ev.interaction_id)
      const status = typeof inter.status === "string" ? inter.status : undefined
      if (status === "failed" || status === "cancelled") {
        const errText =
          isObj(inter.error) && typeof inter.error.message === "string"
            ? inter.error.message
            : typeof inter.error === "string"
              ? inter.error
              : status
        throw new Error(`Google Gemini interaction ${status}: ${sanitizeMessage(errText, apiKey)}`)
      }
      const fallbackCalls: PendingFunctionCall[] = []
      extractStepsFallback(inter, fullText.length > 0, callsByIndex.size > 0, pushText, fallbackCalls)
      for (let i = 0; i < fallbackCalls.length; i++) {
        callsByIndex.set(callsByIndex.size + i, fallbackCalls[i]!)
      }
    }
  }

  const contentType = res.headers.get("content-type")?.toLowerCase() ?? ""
  if (contentType.includes("application/json")) {
    const raw = (await res.json()) as unknown
    if (!isObj(raw)) throw new Error("Google Gemini returned a non-object JSON response.")
    if (isObj(raw.error)) {
      const msg = typeof raw.error.message === "string" ? raw.error.message : JSON.stringify(raw.error)
      throw new Error(`Google Gemini error: ${sanitizeMessage(msg, apiKey)}`)
    }
    const inter = isObj(raw.interaction) ? raw.interaction : raw
    recordId(inter.id)
    const fallbackCalls: PendingFunctionCall[] = []
    extractStepsFallback(inter, false, false, pushText, fallbackCalls)
    fallbackCalls.forEach((fc, i) => callsByIndex.set(i, fc))
  } else {
    if (!res.body) throw new Error("Google Gemini response had no body stream.")
    const reader = res.body.getReader()
    const decoder = new TextDecoder("utf-8")
    let buffer = ""
    try {
      let done = false
      while (!done) {
        if (signal.aborted) throw new Error("Turn aborted.")
        const chunk = await reader.read()
        if (chunk.done) {
          buffer += decoder.decode()
          done = true
        } else {
          buffer += decoder.decode(chunk.value, { stream: true })
        }
        const lines = buffer.split(/\r?\n/)
        buffer = done ? "" : (lines.pop() ?? "")
        for (const line of lines) {
          if (!line.startsWith("data:")) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === "[DONE]") continue
          let parsed: unknown
          try {
            parsed = JSON.parse(payload)
          } catch {
            continue
          }
          if (isObj(parsed)) handleEvent(parsed)
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  const functionCalls = [...callsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, fc]) => fc)
    .filter((fc) => fc.name.length > 0)
    .map((fc) => ({
      callId: fc.callId,
      name: fc.name,
      arguments: normalizeCallArguments(fc),
    }))

  return {
    ...(interactionId ? { interactionId } : {}),
    text: fullText,
    functionCalls,
  }
}

export function buildGeminiInteractionsRequest(opts: {
  baseUrl: string
  apiKey: string
  model: string
  systemInstruction: string
  thinkingLevel: string
  tools: Obj[]
  input: string | Obj[]
  previousInteractionId?: string
}): { url: string; headers: Record<string, string>; body: Obj } {
  const body: Obj = {
    model: opts.model,
    system_instruction: opts.systemInstruction,
    generation_config: {
      thinking_level: opts.thinkingLevel,
    },
    stream: true,
    input: opts.input,
    ...(opts.tools.length > 0 ? { tools: opts.tools } : {}),
    ...(opts.previousInteractionId ? { previous_interaction_id: opts.previousInteractionId } : {}),
  }
  return {
    url: `${opts.baseUrl}/v1beta/interactions?alt=sse`,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-goog-api-key": opts.apiKey,
      "x-goog-api-version": GEMINI_API_VERSION,
    },
    body,
  }
}

/**
 * Run one complete agent turn against Google Gemini's Interactions API.
 * Spawns river-mcp (unless a custom `toolBridge` is injected), executes tool calls
 * through River's `decideToolCall` policy, and streams `AgentEvent`s.
 */
export async function runGeminiApiTurn(
  req: AgentTurnRequest,
  policy: PolicyContext,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal,
  deps: GeminiApiRunDeps = {},
): Promise<GeminiApiRunResult> {
  const apiKey = (req.geminiApiKey ?? req.apiKey)?.trim()
  if (!apiKey) throw new Error("No Gemini API key configured.")
  if (signal.aborted) throw new Error("Turn aborted.")

  const fetchFn = deps.fetchImpl ?? globalThis.fetch
  if (!fetchFn) throw new Error("No fetch implementation available.")

  const baseUrl = normalizeBaseUrl(req.geminiBaseUrl)
  const model = req.model?.trim() || DEFAULT_GEMINI_MODEL
  const thinkingLevel = req.thinkingLevel ?? "high"
  const maxTurns = deps.maxTurns ?? GEMINI_MAX_TURNS
  const sysPrompt = systemPrompt(req)

  const ownsBridge = !deps.toolBridge
  const bridge =
    deps.toolBridge ??
    createRiverMcpBridge(req, policy.project.root, deps.mcpLaunch ?? defaultMcpLaunch(), deps.baseEnv ?? process.env)

  let emittedSession = false
  let lastEmittedSessionId: string | undefined
  let lastInteractionId = req.sessionId?.trim() || undefined
  let turns = 0

  const emitSession = (id: string) => {
    if (emittedSession && id === lastEmittedSessionId) return
    const first = !emittedSession
    emittedSession = true
    lastEmittedSessionId = id
    const ev: AgentEvent = { type: "session", sessionId: id }
    if (first && deps.checkpointRef) ev.checkpointRef = deps.checkpointRef
    onEvent(ev)
  }

  try {
    const mcpTools = await bridge.listTools(signal)
    const toolDefs = mapMcpToolsToInteractions(mcpTools)
    let currentInput: string | Obj[] = composeUserPrompt(req)

    while (turns < maxTurns) {
      if (signal.aborted) throw new Error("Turn aborted.")
      turns++

      const built = buildGeminiInteractionsRequest({
        baseUrl,
        apiKey,
        model,
        systemInstruction: sysPrompt,
        thinkingLevel,
        tools: toolDefs,
        input: currentInput,
        ...(lastInteractionId ? { previousInteractionId: lastInteractionId } : {}),
      })

      let res: Response
      try {
        res = await fetchFn(built.url, {
          method: "POST",
          headers: built.headers,
          body: JSON.stringify(built.body),
          signal,
        })
      } catch (err) {
        if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          throw new Error("Turn aborted.")
        }
        const msg = err instanceof Error ? err.message : String(err)
        throw new Error(`Could not reach Google Gemini: ${sanitizeMessage(msg, apiKey)}`)
      }

      if (!res.ok) {
        const rawErr = await res.text().catch(() => "")
        const parsedErr = parseJsonObject(rawErr)
        const errMsg =
          isObj(parsedErr?.error) && typeof parsedErr.error.message === "string"
            ? sanitizeMessage(parsedErr.error.message, apiKey)
            : sanitizeMessage(rawErr, apiKey)
        throw new Error(`Google Gemini request failed (HTTP ${res.status})${errMsg ? `: ${errMsg}` : ""}`)
      }

      const parsed = await consumeInteractionsResponse(
        res,
        apiKey,
        signal,
        (id) => {
          lastInteractionId = id
          emitSession(id)
        },
        (delta) => onEvent({ type: "text-delta", text: delta }),
      )

      if (parsed.interactionId) {
        lastInteractionId = parsed.interactionId
        emitSession(parsed.interactionId)
      }

      if (parsed.text.trim()) {
        onEvent({ type: "text", text: parsed.text })
      }

      if (parsed.functionCalls.length === 0) {
        if (!emittedSession) emitSession(lastInteractionId ?? "")
        onEvent({ type: "done", turns })
        return { ...(lastInteractionId ? { sessionId: lastInteractionId } : {}), turns, completed: true }
      }

      const functionResults: Obj[] = []
      for (const call of parsed.functionCalls) {
        if (signal.aborted) throw new Error("Turn aborted.")
        const fullName = call.name.startsWith(MCP_PREFIX) ? call.name : `${MCP_PREFIX}${call.name}`
        const riverName = riverToolName(fullName)
        const displayTool = riverName ?? call.name
        const mcpCallName = riverName ?? call.name
        const summary = riverName ? summarizeToolCall(riverName, call.arguments) : call.name

        onEvent({ type: "tool", tool: displayTool, summary })

        const decision = await decideToolCall(policy, fullName, call.arguments, {
          toolUseId: call.callId,
          signal,
        })

        if (decision.behavior === "deny") {
          onEvent({ type: "tool-result", tool: displayTool, ok: false, summary: firstLine(decision.message) || "denied" })
          functionResults.push({
            type: "function_result",
            name: call.name,
            call_id: call.callId,
            is_error: true,
            result: {
              content: [{ type: "text", text: `Denied: ${decision.message}` }],
            },
          })
          continue
        }

        let toolRes: McpToolCallResult
        try {
          toolRes = await bridge.callTool(mcpCallName, decision.updatedInput, signal)
        } catch (err) {
          if (signal.aborted) throw new Error("Turn aborted.")
          const errText = err instanceof Error ? err.message : String(err)
          onEvent({ type: "tool-result", tool: displayTool, ok: false, summary: firstLine(errText) || "failed" })
          functionResults.push({
            type: "function_result",
            name: call.name,
            call_id: call.callId,
            is_error: true,
            result: {
              content: [{ type: "text", text: `Tool error: ${errText}` }],
            },
          })
          continue
        }

        const ok = toolRes.isError !== true
        const text = extractTextFromMcpContent(toolRes.content)
        onEvent({ type: "tool-result", tool: displayTool, ok, summary: firstLine(text) || (ok ? "ok" : "failed") })

        if (ok) {
          if (displayTool === "plan_save") {
            const data = parseJsonObject(text)
            const planId =
              findString(data, "planId", "id") ??
              text.match(/\bplan (p_[A-Za-z0-9_-]+)/)?.[1] ??
              text.match(/\bp_[A-Za-z0-9_-]+/)?.[0]
            if (planId) onEvent({ type: "plan-saved", planId })
          } else if (displayTool === "frames_capture") {
            const data = parseJsonObject(text)
            const shotId =
              findString(data, "shotId", "shot", "id") ??
              (typeof decision.updatedInput.shotId === "string" ? decision.updatedInput.shotId : undefined)
            let files = findFiles(data)
            if (files.length === 0) {
              files = text
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => /\.png$/i.test(l))
            }
            if (shotId) onEvent({ type: "capture", shotId, files })
          }
        }

        functionResults.push({
          type: "function_result",
          name: call.name,
          call_id: call.callId,
          ...(ok ? {} : { is_error: true }),
          result: {
            content: mapMcpContentToGeminiBlocks(toolRes.content, !ok),
          },
        })
      }

      currentInput = functionResults
    }

    if (!emittedSession) emitSession(lastInteractionId ?? "")
    onEvent({ type: "error", message: `Gemini agent reached the maximum of ${maxTurns} turns.` })
    onEvent({ type: "done", turns })
    return { ...(lastInteractionId ? { sessionId: lastInteractionId } : {}), turns, completed: true }
  } finally {
    if (ownsBridge) await bridge.close().catch(() => {})
  }
}
