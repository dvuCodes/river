/**
 * The "antigravity-cli" backend: River runs the user's own installed `agy` (Antigravity) CLI
 * in headless mode (`agy -p <prompt> --output-format stream-json --model <model>`).
 * River never reads, stores, or forwards credentials; it only starts the CLI.
 */
import { execFile, spawn } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
import { killTree } from "./claude-code"
import { resolveNpmShimEntrypoint } from "./gemini-cli"
import { MCP_PREFIX, riverToolName, summarizeToolCall } from "./policy"
import { composeUserPrompt, systemPrompt } from "./prompts"
import {
  DEFAULT_ANTIGRAVITY_MODEL,
  MODEL_ID,
  isValidModel,
  type AgentEvent,
  type AgentTurnHandlers,
  type AgentTurnRequest,
  type AntigravityCliStatus,
} from "./types"

type Env = Record<string, string | undefined>
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

const SCRIPT_EXT = new Set([".js", ".mjs", ".cjs"])
const STATUS_TIMEOUT_MS = 15_000
const UNSAFE_FOR_CMD = /["%^&|<>!\r\n]/

export interface AgyCommand {
  command: string
  prefixArgs: string[]
  /** Extra env for the child (e.g. ELECTRON_RUN_AS_NODE when running a JS entrypoint via Electron). */
  env: Env
  /** Original resolved path. */
  resolvedPath: string
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function cleanEnv(base: Env = process.env): Env {
  const env: Env = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    if (k === "ELECTRON_RUN_AS_NODE") continue
    env[k] = v
  }
  return env
}

function nodeScriptCommand(scriptPath: string): AgyCommand {
  return {
    command: process.execPath,
    prefixArgs: [scriptPath],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
    resolvedPath: scriptPath,
  }
}

/** Find `agy` on PATH. On Windows checks `.exe`, `.com`, `.cmd`, `.ps1`. */
export function findAgyOnPath(env: Env = process.env): string | undefined {
  const pathVar = env.PATH ?? env.Path ?? env.path ?? ""
  const dirs = pathVar.split(path.delimiter).filter(Boolean)
  const exts = process.platform === "win32" ? [".exe", ".com", ".cmd", ".ps1"] : [""]
  for (const ext of exts) {
    for (const dir of dirs) {
      const p = path.join(dir, `agy${ext}`)
      if (isFile(p)) return p
    }
  }
  return undefined
}

/**
 * Resolve the `agy` CLI into a directly spawnable command.
 * Supports native binaries (`.exe`/PATH), `.js`/`.mjs`/`.cjs` scripts via `process.execPath`,
 * and Windows `.cmd`/`.ps1` shims.
 */
export function resolveAgyCommand(agyPath?: string, baseEnv: Env = process.env): AgyCommand {
  const target = agyPath?.trim() ? agyPath.trim() : findAgyOnPath(baseEnv)
  if (!target) throw new Error("Antigravity CLI (agy) not found on PATH. Install Antigravity CLI, or set its path in Settings.")
  if (agyPath?.trim() && !existsSync(target)) throw new Error(`Antigravity CLI not found at ${target}.`)

  const ext = path.extname(target).toLowerCase()
  if (SCRIPT_EXT.has(ext)) {
    return nodeScriptCommand(target)
  }

  if (ext === ".cmd" || ext === ".bat") {
    const jsEntry = resolveNpmShimEntrypoint(target)
    if (jsEntry) return nodeScriptCommand(jsEntry)
    const comspec = baseEnv.ComSpec ?? baseEnv.COMSPEC ?? "cmd.exe"
    return { command: comspec, prefixArgs: ["/d", "/s", "/c", target], env: {}, resolvedPath: target }
  }

  if (ext === ".ps1") {
    const jsEntry = resolveNpmShimEntrypoint(target)
    if (jsEntry) return nodeScriptCommand(jsEntry)
    const base = target.slice(0, -4)
    for (const alt of [".exe", ".cmd"]) {
      const sibling = base + alt
      if (isFile(sibling)) return resolveAgyCommand(sibling, baseEnv)
    }
    return {
      command: "powershell.exe",
      prefixArgs: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", target],
      env: {},
      resolvedPath: target,
    }
  }

  return { command: target, prefixArgs: [], env: {}, resolvedPath: target }
}

/**
 * Parse `agy models` stdout lines of `<model_id>\t<Display Label>`,
 * ignoring non-tab header or status lines such as `Fetching available models...`.
 */
export function parseAgyModelsOutput(stdout: string): { id: string; label: string }[] {
  const models: { id: string; label: string }[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const tab = rawLine.indexOf("\t")
    if (tab === -1) continue
    const id = rawLine.slice(0, tab).trim()
    const label = rawLine.slice(tab + 1).trim()
    if (!id || !label) continue
    if (!MODEL_ID.test(id)) continue
    if (seen.has(id)) continue
    seen.add(id)
    models.push({ id, label })
  }
  return models
}

function firstLine(text: string, max = 160): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function runAgyProbe(
  cmd: AgyCommand,
  args: string[],
  env: Env,
): Promise<{ code: number; stdout: string; stderr: string; failed?: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd.command,
      [...cmd.prefixArgs, ...args],
      { env: { ...env, ...cmd.env }, timeout: STATUS_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) })
        const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean }
        if (typeof e.code === "number") {
          return resolve({ code: e.code, stdout: String(stdout), stderr: String(stderr) })
        }
        resolve({
          code: -1,
          stdout: String(stdout),
          stderr: String(stderr),
          failed: e.killed ? "timed out" : (e.code ?? "failed").toString(),
        })
      },
    )
  })
}

/**
 * Check whether the `agy` CLI is installed and signed in by running `agy models`.
 * Never throws and never reads or stores credentials.
 */
export async function getAntigravityCliStatus(agyPath?: string, baseEnv: Env = process.env): Promise<AntigravityCliStatus> {
  let cmd: AgyCommand
  try {
    cmd = resolveAgyCommand(agyPath, baseEnv)
  } catch (err) {
    return { installed: false, loggedIn: false, error: (err as Error).message }
  }
  const env = cleanEnv(baseEnv)
  const probe = await runAgyProbe(cmd, ["models"], env)
  const models = parseAgyModelsOutput(probe.stdout)
  if (probe.code === 0 && models.length > 0) {
    return { installed: true, loggedIn: true, models }
  }
  const detail = firstLine(probe.stderr) || firstLine(probe.stdout) || probe.failed || `exit ${probe.code}`
  return {
    installed: true,
    loggedIn: false,
    error: detail ? `Not signed in to Antigravity CLI: ${detail}` : "Not signed in to Antigravity CLI.",
  }
}

function findOnPath(name: string, env: Env): string | undefined {
  for (const dir of (env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, name)
    if (isFile(p)) return p
  }
  return undefined
}

/**
 * Open a NEW terminal window running `agy` so the user can sign in interactively.
 * River never sees or stores credentials.
 */
export async function openAntigravitySignIn(agyPath?: string, baseEnv: Env = process.env): Promise<void> {
  const cmd = resolveAgyCommand(agyPath, baseEnv)
  const env = { ...cleanEnv(baseEnv), ...cmd.env }
  const detach = (command: string, args: string[], extra: { windowsVerbatimArguments?: boolean } = {}) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, { env, detached: true, stdio: "ignore", ...extra })
      child.once("error", reject)
      child.once("spawn", () => {
        child.unref()
        resolve()
      })
    })

  const launchParts = [cmd.command, ...cmd.prefixArgs]
  if (process.platform === "win32") {
    for (const part of launchParts) {
      if (UNSAFE_FOR_CMD.test(part)) {
        throw new Error("The Antigravity CLI path has characters the sign-in window cannot use.")
      }
    }
    const quoted = launchParts.map((p) => `"${p}"`).join(" ")
    const comspec = env.ComSpec ?? env.COMSPEC ?? "cmd.exe"
    return detach(comspec, ["/d", "/c", `start "Antigravity sign-in" cmd /k ${quoted}`], { windowsVerbatimArguments: true })
  }
  if (process.platform === "darwin") {
    const joined = launchParts.map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(" ")
    const script = `tell application "Terminal" to do script "${joined.replace(/["\\]/g, "\\$&")}"`
    return detach("osascript", ["-e", script, "-e", 'tell application "Terminal" to activate'])
  }
  for (const term of ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]) {
    const found = findOnPath(term, env)
    if (found) {
      return detach(found, term === "gnome-terminal" ? ["--", ...launchParts] : ["-e", ...launchParts])
    }
  }
  throw new Error("No terminal found. Run `agy` in a terminal to sign in, then press Refresh.")
}

/**
 * Build headless `agy` CLI arguments for one turn.
 * Only passes `--disable-slash-commands` when NOT using `--mode plan`, because `agy`
 * warns that `--mode plan` has no effect while slash command expansion is disabled.
 */
export function buildAgyArgs(req: AgentTurnRequest, promptText?: string): string[] {
  const prompt = promptText ?? composeUserPrompt(req)
  const model = req.model?.trim() || DEFAULT_ANTIGRAVITY_MODEL
  if (!isValidModel(model)) {
    throw new Error(`Invalid model ${JSON.stringify(String(model).slice(0, 80))}: use a safe model id.`)
  }
  const args = ["-p", prompt, "--output-format", "stream-json", "--model", model]
  if (req.sessionId) args.push("--conversation", req.sessionId)
  if (req.mode === "plan") {
    args.push("--mode", "plan")
  } else {
    if (req.mode === "build" || req.mode === "story" || req.mode === "implement") {
      args.push("--mode", "accept-edits")
    }
    args.push("--disable-slash-commands")
  }
  return args
}

function normalizeAgyToolName(rawName: string): { display: string; riverName?: string } {
  const cleaned = rawName.startsWith(MCP_PREFIX)
    ? rawName
    : rawName.startsWith("river__")
      ? `${MCP_PREFIX}${rawName.slice("river__".length)}`
      : rawName.startsWith("river:")
        ? `${MCP_PREFIX}${rawName.slice("river:".length)}`
        : `${MCP_PREFIX}${rawName}`
  const river = riverToolName(cleaned)
  return river ? { display: river, riverName: river } : { display: rawName }
}

function stringField(obj: Obj, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === "string" && val.length > 0) return val
  }
  return undefined
}

function isToolStep(step: Obj, stepType: string): boolean {
  if (stepType === "agent_response") return false
  const lower = stepType.toLowerCase()
  if (lower.includes("tool") || lower.includes("mcp")) return true
  if (typeof step.tool_name === "string" || typeof step.name === "string") return true
  return false
}

/**
 * Maps real `agy` CLI `stream-json` NDJSON events (`init`, `step_update`, `result`)
 * into River `AgentEvent`s.
 */
export class AgyStreamMapper {
  private readonly activeTools = new Map<string, { display: string }>()
  private bufferedText = ""
  private streamedAnyText = false
  private sessionEmitted = false
  sessionId: string | undefined
  sawResult = false

  constructor(
    private readonly emit: (e: AgentEvent) => void,
    private readonly sessionExtra: { checkpointRef?: string } = {},
  ) {}

  get hasEmittedSession(): boolean {
    return this.sessionEmitted
  }

  emitSession(sessionId: string): void {
    if (this.sessionEmitted) return
    this.sessionEmitted = true
    this.sessionId = sessionId
    const ev: AgentEvent = { type: "session", sessionId }
    if (this.sessionExtra.checkpointRef) ev.checkpointRef = this.sessionExtra.checkpointRef
    this.emit(ev)
  }

  private flushBufferedText(): void {
    if (!this.bufferedText.trim()) {
      this.bufferedText = ""
      return
    }
    const text = this.bufferedText
    this.bufferedText = ""
    this.emit({ type: "text", text })
  }

  handle(msg: unknown): void {
    if (!isObj(msg) || typeof msg.event !== "string") return

    switch (msg.event) {
      case "init": {
        const initObj = isObj(msg.init) ? msg.init : undefined
        const sid =
          (typeof msg.conversation_id === "string" ? msg.conversation_id : undefined) ??
          (initObj && typeof initObj.conversation_id === "string" ? initObj.conversation_id : undefined) ??
          ""
        this.emitSession(sid)
        return
      }

      case "step_update": {
        const step = isObj(msg.step_update) ? msg.step_update : undefined
        if (!step) return
        const sid =
          (typeof step.conversation_id === "string" ? step.conversation_id : undefined) ??
          (typeof msg.conversation_id === "string" ? msg.conversation_id : undefined)
        if (sid && !this.sessionEmitted) this.emitSession(sid)

        const stepType = typeof step.step_type === "string" ? step.step_type : ""
        const state = typeof step.state === "string" ? step.state.toUpperCase() : ""

        if (stepType === "agent_response" || (!stepType && typeof step.text_delta === "string")) {
          if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
            this.bufferedText += step.text_delta
            this.streamedAnyText = true
            this.emit({ type: "text-delta", text: step.text_delta })
          }
          if (state === "DONE") {
            if (this.bufferedText.trim()) {
              this.flushBufferedText()
            } else {
              this.bufferedText = ""
              const full = stringField(step, "text", "response", "content")
              if (full?.trim()) {
                this.streamedAnyText = true
                this.emit({ type: "text", text: full })
              }
            }
          }
          return
        }

        if (isToolStep(step, stepType)) {
          this.flushBufferedText()
          const rawName = stringField(step, "tool_name", "name") ?? (stepType || "tool")
          const { display, riverName } = normalizeAgyToolName(rawName)
          const stepKey =
            stringField(step, "tool_call_id", "call_id", "id") ??
            (typeof step.step_index === "number" ? `step:${step.step_index}` : `tool:${display}`)
          const params = isObj(step.parameters)
            ? step.parameters
            : isObj(step.input)
              ? step.input
              : isObj(step.arguments)
                ? step.arguments
                : {}

          if (!this.activeTools.has(stepKey)) {
            this.activeTools.set(stepKey, { display })
            const explicitSummary = stringField(step, "summary")
            const summary = explicitSummary
              ? firstLine(explicitSummary)
              : riverName
                ? summarizeToolCall(riverName, params)
                : display
            this.emit({ type: "tool", tool: display, summary })
          }

          const errText =
            typeof step.error === "string"
              ? step.error
              : isObj(step.error) && typeof step.error.message === "string"
                ? step.error.message
                : undefined
          const isTerminal = state === "DONE" || state === "ERROR" || state === "FAILED" || Boolean(errText)
          if (isTerminal) {
            this.activeTools.delete(stepKey)
            const ok = state !== "ERROR" && state !== "FAILED" && !errText && step.is_error !== true
            const outputText = stringField(step, "output", "result", "summary", "text")
            const summary = firstLine(errText ?? outputText ?? "") || (ok ? "ok" : "failed")
            this.emit({ type: "tool-result", tool: display, ok, summary })
          }
          return
        }
        return
      }

      case "result": {
        this.flushBufferedText()
        this.sawResult = true
        const res = isObj(msg.result) ? msg.result : {}
        const sid =
          (typeof res.conversation_id === "string" ? res.conversation_id : undefined) ??
          (typeof msg.conversation_id === "string" ? msg.conversation_id : undefined)
        if (sid && !this.sessionEmitted) this.emitSession(sid)

        if (!this.streamedAnyText && typeof res.response === "string" && res.response.trim()) {
          this.streamedAnyText = true
          this.emit({ type: "text", text: res.response })
        }

        const status = typeof res.status === "string" ? res.status : "SUCCESS"
        const errText =
          typeof res.error === "string" && res.error.trim()
            ? res.error.trim()
            : isObj(res.error) && typeof res.error.message === "string" && res.error.message.trim()
              ? res.error.message.trim()
              : undefined
        if (status.toUpperCase() !== "SUCCESS" || errText) {
          const message = errText ?? `Antigravity CLI turn ended with ${status}.`
          this.emit({ type: "error", message })
        }

        const turns = typeof res.num_turns === "number" ? res.num_turns : undefined
        const done: AgentEvent = { type: "done" }
        if (turns !== undefined) done.turns = turns
        this.emit(done)
        return
      }

      default:
        return
    }
  }
}

export interface AntigravityCliRunDeps {
  agyPath?: string
  baseEnv?: Env
  checkpointRef?: string
}

export interface AntigravityCliRunResult {
  code: number | null
  stderr: string
  sawResult: boolean
  hasEmittedSession: boolean
  sessionId?: string
}

/**
 * Run the user's `agy` CLI for one headless turn, mapping `stream-json` NDJSON events to
 * River `AgentEvent`s and killing the subprocess tree cleanly on `AbortSignal`.
 */
export async function runAntigravityCliTurn(
  req: AgentTurnRequest,
  handlers: Pick<AgentTurnHandlers, "onEvent">,
  signal: AbortSignal,
  deps: AntigravityCliRunDeps = {},
): Promise<AntigravityCliRunResult> {
  const base = deps.baseEnv ?? process.env
  const cmd = resolveAgyCommand(deps.agyPath ?? req.agyPath, base)
  const promptText = `${systemPrompt(req)}\n\n${composeUserPrompt(req)}`
  const args = [...cmd.prefixArgs, ...buildAgyArgs(req, promptText)]
  const env: Env = { ...cleanEnv(base), ...cmd.env }

  const mapper = new AgyStreamMapper(
    (e) => handlers.onEvent(e),
    deps.checkpointRef ? { checkpointRef: deps.checkpointRef } : {},
  )

  const child = spawn(cmd.command, args, {
    cwd: req.root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  })

  let stderr = ""
  child.stderr!.setEncoding("utf8")
  child.stderr!.on("data", (d: string) => {
    stderr = (stderr + d).slice(-4000)
  })

  const onAbort = () => killTree(child)
  if (signal.aborted) onAbort()
  else signal.addEventListener("abort", onAbort, { once: true })

  const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
  lines.on("line", (line) => {
    const t = line.trim()
    if (!t.startsWith("{")) return
    let msg: unknown
    try {
      msg = JSON.parse(t)
    } catch {
      return
    }
    mapper.handle(msg)
  })

  try {
    const { code } = await new Promise<{ code: number | null }>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", (c) => resolve({ code: c }))
    })
    return {
      code,
      stderr,
      sawResult: mapper.sawResult,
      hasEmittedSession: mapper.hasEmittedSession,
      ...(mapper.sessionId ? { sessionId: mapper.sessionId } : {}),
    }
  } finally {
    signal.removeEventListener("abort", onAbort)
    lines.close()
  }
}
