/**
 * The "gemini-cli" backend: River runs the user's own installed `gemini` CLI in headless mode
 * (`gemini -p <prompt> -o stream-json -m <model>`). The user signs in with Google's own OAuth
 * flow ("Login with Google" for Google AI Pro / Ultra); River never reads, stores, or forwards
 * OAuth tokens.
 *
 * - Strips GEMINI_API_KEY, GOOGLE_API_KEY, and ELECTRON_RUN_AS_NODE from the child env so the
 *   CLI uses the user's Google account sign-in instead of an API key.
 * - Resolves Windows npm `.cmd` / `.ps1` shims cleanly to their underlying JS entrypoint when
 *   present, or invokes them safely via execFile/spawn without ever failing on `gemini.ps1`.
 * - Passes River's `river-mcp` server via a temp MCP settings file + `--allowed-mcp-server-names river`.
 */
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createInterface } from "node:readline"
import { killTree } from "./claude-code"
import { defaultMcpLaunch, riverMcpServer, type McpLaunch } from "./options"
import { MCP_PREFIX, riverToolName, summarizeToolCall } from "./policy"
import { composeUserPrompt, systemPrompt } from "./prompts"
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODELS,
  isValidModel,
  type AgentEvent,
  type AgentTurnHandlers,
  type AgentTurnRequest,
  type GeminiCliStatus,
} from "./types"

type Env = Record<string, string | undefined>
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

/** Env vars that would make `gemini` CLI bill an API key instead of the user's Google AI Pro/Ultra OAuth sign-in. */
const STRIPPED_GEMINI_ENV = ["GEMINI_API_KEY", "GOOGLE_API_KEY"]

/**
 * A copy of `base` for the `gemini` CLI, never mutating `base`: strips GEMINI_API_KEY,
 * GOOGLE_API_KEY (any case), and ELECTRON_RUN_AS_NODE.
 */
export function geminiCliEnv(base: Env = process.env): Env {
  const env: Env = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    const up = k.toUpperCase()
    if (STRIPPED_GEMINI_ENV.includes(up)) continue
    if (k === "ELECTRON_RUN_AS_NODE") continue
    env[k] = v
  }
  return env
}

export interface GeminiCommand {
  command: string
  prefixArgs: string[]
  /** Extra env for the child (e.g. ELECTRON_RUN_AS_NODE when running a JS entrypoint via Electron). */
  env: Env
  /** Original resolved path (for sign-in terminal display / launching). */
  resolvedPath: string
}

const SCRIPT_EXT = new Set([".js", ".mjs", ".cjs"])

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function nodeScriptCommand(scriptPath: string): GeminiCommand {
  return {
    command: process.execPath,
    prefixArgs: [scriptPath],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
    resolvedPath: scriptPath,
  }
}

/**
 * Extract the underlying Node JS entrypoint from a Windows npm `.cmd` or `.ps1` shim.
 * Returns undefined if the shim does not point to an existing `.js`/`.mjs`/`.cjs` file.
 */
export function resolveNpmShimEntrypoint(shimPath: string): string | undefined {
  let text: string
  try {
    text = readFileSync(shimPath, "utf8")
  } catch {
    return undefined
  }
  const dir = path.dirname(shimPath)
  // Matches npm .cmd shims: "%dp0%\node_modules\...\index.js" or "%~dp0\..."
  // and npm .ps1 shims: "$basedir/node_modules/.../index.js"
  const patterns = [
    /"(?:%dp0%|%~dp0|\\?\$basedir)[\\/]([^"\r\n]+?\.(?:js|mjs|cjs))"/gi,
    /(?:%dp0%|%~dp0|\$basedir)[\\/]([^\s"'\r\n]+?\.(?:js|mjs|cjs))/gi,
  ]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const rel = m[1]
      if (!rel) continue
      const candidate = path.resolve(dir, rel)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

/** Find `gemini` on PATH. On Windows checks `.exe`, `.com`, `.cmd`, `.ps1`. */
export function findGeminiOnPath(env: Env = process.env): string | undefined {
  const pathVar = env.PATH ?? env.Path ?? env.path ?? ""
  const dirs = pathVar.split(path.delimiter).filter(Boolean)
  const exts = process.platform === "win32" ? [".exe", ".com", ".cmd", ".ps1"] : [""]
  for (const ext of exts) {
    for (const dir of dirs) {
      const p = path.join(dir, `gemini${ext}`)
      if (isFile(p)) return p
    }
  }
  return undefined
}

/**
 * Resolve the `gemini` CLI into a directly spawnable command.
 * Supports Windows npm `.cmd` and `.ps1` shims cleanly by resolving the underlying JS entrypoint
 * when possible, or invoking via cmd.exe / powershell.exe safely. Never fails on `gemini.ps1`.
 */
export function resolveGeminiCommand(geminiPath?: string, env: Env = process.env): GeminiCommand {
  const target = geminiPath?.trim() ? geminiPath.trim() : findGeminiOnPath(env)
  if (!target) throw new Error("Gemini CLI not found on PATH. Install @google/gemini-cli, or set its path in Settings.")
  if (geminiPath?.trim() && !existsSync(target)) throw new Error(`Gemini CLI not found at ${target}.`)

  const ext = path.extname(target).toLowerCase()
  if (SCRIPT_EXT.has(ext)) {
    return nodeScriptCommand(target)
  }

  if (ext === ".cmd" || ext === ".bat") {
    const jsEntry = resolveNpmShimEntrypoint(target)
    if (jsEntry) return nodeScriptCommand(jsEntry)
    const comspec = env.ComSpec ?? env.COMSPEC ?? "cmd.exe"
    return { command: comspec, prefixArgs: ["/d", "/s", "/c", target], env: {}, resolvedPath: target }
  }

  if (ext === ".ps1") {
    const jsEntry = resolveNpmShimEntrypoint(target)
    if (jsEntry) return nodeScriptCommand(jsEntry)
    const base = target.slice(0, -4)
    for (const alt of [".exe", ".cmd"]) {
      const sibling = base + alt
      if (isFile(sibling)) return resolveGeminiCommand(sibling, env)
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

// ---- Status and sign-in

const STATUS_TIMEOUT_MS = 15_000

function runCliProbe(cmd: GeminiCommand, args: string[], env: Env): Promise<{ code: number; stdout: string; failed?: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd.command,
      [...cmd.prefixArgs, ...args],
      { env: { ...env, ...cmd.env }, timeout: STATUS_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (!err) return resolve({ code: 0, stdout: String(stdout) })
        const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean }
        if (typeof e.code === "number") return resolve({ code: e.code, stdout: String(stdout) })
        resolve({ code: -1, stdout: String(stdout), failed: e.killed ? "timed out" : (e.code ?? "failed").toString() })
      },
    )
  })
}

/**
 * Check whether the `gemini` CLI is installed and available. Never throws.
 * Never reads or stores OAuth tokens or account credentials.
 */
export async function getGeminiCliStatus(geminiPath?: string, baseEnv: Env = process.env): Promise<GeminiCliStatus> {
  let cmd: GeminiCommand
  try {
    cmd = resolveGeminiCommand(geminiPath, baseEnv)
  } catch (err) {
    return { installed: false, loggedIn: false, error: (err as Error).message }
  }
  const env = geminiCliEnv(baseEnv)
  const ver = await runCliProbe(cmd, ["--version"], env)
  if (ver.code !== 0) {
    return {
      installed: false,
      loggedIn: false,
      error: `Could not run Gemini CLI (${ver.failed ?? `exit ${ver.code}`}).`,
    }
  }
  const version = ver.stdout.trim().match(/\d+\.\d+\.\d+/)?.[0]
  return {
    installed: true,
    ...(version ? { version } : {}),
    loggedIn: true,
    models: [...GEMINI_MODELS],
  }
}

const UNSAFE_FOR_CMD = /["%^&|<>!\r\n]/

function findOnPath(name: string, env: Env): string | undefined {
  for (const dir of (env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, name)
    if (isFile(p)) return p
  }
  return undefined
}

/**
 * Open a NEW terminal window running `gemini` so the user can complete Google's own
 * "Login with Google" OAuth flow. River never sees or stores credentials.
 */
export async function openGeminiSignIn(
  geminiPath?: string,
  baseEnv: Env = process.env,
  googleCloudProject?: string,
): Promise<void> {
  const cmd = resolveGeminiCommand(geminiPath, baseEnv)
  const project = googleCloudProject?.trim()
  const env: Env = {
    ...geminiCliEnv(baseEnv),
    ...cmd.env,
    ...(project ? { GOOGLE_CLOUD_PROJECT: project, GOOGLE_CLOUD_PROJECT_ID: project } : {}),
  }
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
        throw new Error("The Gemini CLI path has characters the sign-in window cannot use.")
      }
    }
    const quoted = launchParts.map((p) => `"${p}"`).join(" ")
    const comspec = env.ComSpec ?? env.COMSPEC ?? "cmd.exe"
    return detach(comspec, ["/d", "/c", `start "Gemini sign-in" cmd /k ${quoted}`], { windowsVerbatimArguments: true })
  }
  if (process.platform === "darwin") {
    const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
    const envPrefix = project ? `GOOGLE_CLOUD_PROJECT=${sq(project)} GOOGLE_CLOUD_PROJECT_ID=${sq(project)} ` : ""
    const joined = envPrefix + launchParts.map(sq).join(" ")
    const script = `tell application "Terminal" to do script "${joined.replace(/["\\]/g, "\\$&")}"`
    return detach("osascript", ["-e", script, "-e", 'tell application "Terminal" to activate'])
  }
  for (const term of ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]) {
    const found = findOnPath(term, env)
    if (found) {
      return detach(found, term === "gnome-terminal" ? ["--", ...launchParts] : ["-e", ...launchParts])
    }
  }
  throw new Error("No terminal found. Run `gemini` in a terminal to sign in with Google, then press Refresh.")
}

// ---- Args, MCP config, and stream-json mapping

export interface GeminiCliArgsOptions {
  /** Override prompt text (defaults to composeUserPrompt(req)). */
  prompt?: string
}

/** Build headless `gemini` CLI arguments for one turn. */
export function buildGeminiCliArgs(req: AgentTurnRequest, opts: GeminiCliArgsOptions = {}): string[] {
  const prompt = opts.prompt ?? composeUserPrompt(req)
  const model = req.model?.trim() || DEFAULT_GEMINI_MODEL
  if (!isValidModel(model)) {
    throw new Error(`Invalid model ${JSON.stringify(String(model).slice(0, 80))}: use a safe model id.`)
  }
  const args = ["-p", prompt, "-o", "stream-json", "-m", model, "--allowed-mcp-server-names", "river"]
  if (req.sessionId) args.push("-r", req.sessionId)
  if (req.mode === "plan") args.push("--approval-mode", "plan")
  return args
}

/** Build the temporary Gemini CLI settings JSON pointing to `river-mcp` with the mode's tools. */
export function geminiMcpSettingsJson(
  req: Pick<AgentTurnRequest, "mode" | "conceptId" | "writingId">,
  root: string,
  mcpLaunch: McpLaunch = defaultMcpLaunch(),
): string {
  const server = riverMcpServer(req, root, mcpLaunch)
  return JSON.stringify(
    {
      mcpServers: {
        river: {
          command: server.command,
          args: server.args,
          env: server.env,
        },
      },
    },
    null,
    2,
  )
}

function firstLine(text: string, max = 160): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function normalizeGeminiToolName(rawName: string): { display: string; riverName?: string } {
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

/**
 * Maps Gemini CLI `stream-json` JSONL events (`init`, `message`, `tool_use`, `tool_result`,
 * `error`, `result`) into River `AgentEvent`s.
 */
export class GeminiStreamMapper {
  private readonly toolUses = new Map<string, { display: string; input: Obj }>()
  private bufferedText = ""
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
    if (!isObj(msg) || typeof msg.type !== "string") return

    switch (msg.type) {
      case "init": {
        const sid = typeof msg.session_id === "string" ? msg.session_id : ""
        this.emitSession(sid)
        return
      }
      case "message": {
        const role = typeof msg.role === "string" ? msg.role : "assistant"
        if (role !== "assistant" && role !== "model") return
        const content = typeof msg.content === "string" ? msg.content : ""
        if (!content) return
        if (msg.delta === true) {
          this.bufferedText += content
          this.emit({ type: "text-delta", text: content })
        } else {
          this.bufferedText = ""
          if (content.trim()) this.emit({ type: "text", text: content })
        }
        return
      }
      case "tool_use": {
        this.flushBufferedText()
        const rawName = typeof msg.tool_name === "string" ? msg.tool_name : typeof msg.name === "string" ? msg.name : "unknown"
        const toolId = typeof msg.tool_id === "string" ? msg.tool_id : typeof msg.id === "string" ? msg.id : undefined
        const params = isObj(msg.parameters) ? msg.parameters : isObj(msg.input) ? msg.input : {}
        const { display, riverName } = normalizeGeminiToolName(rawName)
        if (toolId) this.toolUses.set(toolId, { display, input: params })
        const summary = riverName ? summarizeToolCall(riverName, params) : display
        this.emit({ type: "tool", tool: display, summary })
        return
      }
      case "tool_result": {
        const toolId = typeof msg.tool_id === "string" ? msg.tool_id : typeof msg.id === "string" ? msg.id : undefined
        const tracked = toolId ? this.toolUses.get(toolId) : undefined
        const tool = tracked?.display ?? (typeof msg.tool_name === "string" ? normalizeGeminiToolName(msg.tool_name).display : "unknown")
        const status = typeof msg.status === "string" ? msg.status : undefined
        const ok = status !== "error" && msg.is_error !== true
        const output =
          typeof msg.output === "string"
            ? msg.output
            : typeof msg.content === "string"
              ? msg.content
              : isObj(msg.error) && typeof msg.error.message === "string"
                ? msg.error.message
                : ""
        this.emit({ type: "tool-result", tool, ok, summary: firstLine(output) || (ok ? "ok" : "failed") })
        if (ok) {
          if (tool === "plan_save") {
            const planId = output.match(/\bplan (p_[A-Za-z0-9_-]+)/)?.[1] ?? output.match(/\bp_[A-Za-z0-9_-]+/)?.[0]
            if (planId) this.emit({ type: "plan-saved", planId })
          } else if (tool === "frames_capture") {
            const shotId = typeof tracked?.input.shotId === "string" ? tracked.input.shotId : undefined
            const files = output
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => /\.png$/i.test(l))
            if (shotId) this.emit({ type: "capture", shotId, files })
          }
        }
        return
      }
      case "error": {
        this.flushBufferedText()
        const message =
          typeof msg.message === "string"
            ? msg.message
            : isObj(msg.error) && typeof msg.error.message === "string"
              ? msg.error.message
              : "Gemini CLI error."
        this.emit({ type: "error", message })
        return
      }
      case "result": {
        this.flushBufferedText()
        this.sawResult = true
        if (typeof msg.session_id === "string" && !this.sessionEmitted) this.emitSession(msg.session_id)
        const status = typeof msg.status === "string" ? msg.status : "success"
        if (status !== "success" || msg.is_error === true) {
          const reason =
            (isObj(msg.error) && typeof msg.error.message === "string" ? msg.error.message : undefined) ??
            (typeof msg.message === "string" ? msg.message : undefined) ??
            status
          this.emit({ type: "error", message: `Gemini CLI turn ended with ${status}: ${reason}` })
        }
        const stats = isObj(msg.stats) ? msg.stats : undefined
        const turns =
          typeof stats?.turns === "number"
            ? stats.turns
            : typeof msg.num_turns === "number"
              ? msg.num_turns
              : undefined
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

export interface GeminiCliRunDeps {
  geminiPath?: string
  baseEnv?: Env
  mcpLaunch?: McpLaunch
  checkpointRef?: string
}

export interface GeminiCliRunResult {
  code: number | null
  stderr: string
  sawResult: boolean
  hasEmittedSession: boolean
  sessionId?: string
}

/**
 * Run the user's `gemini` CLI for one headless turn, mapping `stream-json` JSONL events to
 * River `AgentEvent`s and killing the subprocess tree cleanly on `AbortSignal`.
 */
export async function runGeminiCliTurn(
  req: AgentTurnRequest,
  handlers: Pick<AgentTurnHandlers, "onEvent">,
  signal: AbortSignal,
  deps: GeminiCliRunDeps = {},
): Promise<GeminiCliRunResult> {
  const base = deps.baseEnv ?? process.env
  const cmd = resolveGeminiCommand(deps.geminiPath ?? req.geminiPath, base)
  const root = req.root

  const rand = randomBytes(6).toString("hex")
  const tempSettingsFile = path.join(tmpdir(), `river-gemini-mcp-${process.pid}-${rand}.json`)
  const tempSystemFile = path.join(tmpdir(), `river-gemini-sys-${process.pid}-${rand}.md`)

  await writeFile(tempSettingsFile, geminiMcpSettingsJson(req, root, deps.mcpLaunch ?? defaultMcpLaunch()), {
    encoding: "utf8",
    mode: 0o600,
  })
  await writeFile(tempSystemFile, systemPrompt(req), { encoding: "utf8", mode: 0o600 })

  const mapper = new GeminiStreamMapper((e) => handlers.onEvent(e), deps.checkpointRef ? { checkpointRef: deps.checkpointRef } : {})

  try {
    const args = [...cmd.prefixArgs, ...buildGeminiCliArgs(req)]
    const project = req.googleCloudProject?.trim()
    const env: Env = {
      ...geminiCliEnv(base),
      ...cmd.env,
      ...(project ? { GOOGLE_CLOUD_PROJECT: project, GOOGLE_CLOUD_PROJECT_ID: project } : {}),
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: tempSettingsFile,
      GEMINI_SYSTEM_MD: tempSystemFile,
    }
    const child = spawn(cmd.command, args, {
      cwd: root,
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
  } finally {
    await rm(tempSettingsFile, { force: true }).catch(() => {})
    await rm(tempSystemFile, { force: true }).catch(() => {})
  }
}
