import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { assertConceptId, checkpoint, loadPlan, loadProject, type ChangePlan, type Project } from "@river/core"
import { runAntigravityCliTurn } from "./antigravity-cli"
import { startApprovalServer, type ApprovalServer } from "./approval"
import { runClaudeCodeProcess } from "./claude-code"
import { MessageMapper } from "./events"
import { runGeminiApiTurn, type GeminiToolBridge } from "./gemini-api"
import { runGeminiCliTurn } from "./gemini-cli"
import { buildQueryOptions, type McpLaunch } from "./options"
import { createCanUseTool, decideToolCall, type PolicyContext } from "./policy"
import { composeUserPrompt } from "./prompts"
import { isValidModel, WRITING_ID, type AgentEvent, type AgentTurnHandlers, type AgentTurnRequest } from "./types"

/** Injection points: packaging (MCP command, CLI binary) and tests (query). */
export interface AgentDeps {
  query?: typeof sdkQuery
  /** How to start the River MCP server. Default: this Node + tsx + packages/mcp/src/main.ts. */
  mcpLaunch?: McpLaunch
  /** Claude Code binary for the "api-key" backend. Default: the one shipped in the SDK's platform package. */
  pathToClaudeCodeExecutable?: string
  /** Override `gemini` CLI binary path for the "gemini-cli" backend. */
  geminiPath?: string
  /** Override `agy` CLI binary path for the "antigravity-cli" backend. */
  agyPath?: string
  /** Injectable fetch implementation for the "gemini-api" backend. */
  fetchImpl?: typeof fetch
  /** Injectable MCP tool bridge for the "gemini-api" backend. */
  geminiToolBridge?: GeminiToolBridge
  baseEnv?: Record<string, string | undefined>
  maxTurns?: number
  effort?: "low" | "medium" | "high" | "xhigh" | "max"
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** What both backends share for one turn, after the checks and the checkpoint. */
interface Turn {
  project: Project
  policy: PolicyContext
  mapper: MessageMapper
  abortController: AbortController
}

/**
 * Run one agent turn. Never throws: problems are reported as { type: "error" } events.
 * A turn that reaches the model ends with a "done" event (after any error event).
 */
export async function startAgentTurn(req: AgentTurnRequest, h: AgentTurnHandlers, deps: AgentDeps = {}): Promise<void> {
  const emitError = (message: string) => h.onEvent({ type: "error", message })
  const backend = req.backend ?? "api-key"
  // The model id reaches the claude CLI as `--model=<id>` and the SDK as an option: refuse anything that is not a plain id.
  if (!isValidModel(req.model)) return emitError(`Invalid model ${JSON.stringify(String(req.model).slice(0, 80))}: use a model id such as "claude-opus-5-5" (letters, digits, . _ : - only).`)

  let project: Project
  try {
    project = await loadProject(req.root)
  } catch (err) {
    return emitError(`Not a River project: ${errMsg(err)}`)
  }

  let plan: ChangePlan | undefined
  if (req.mode === "implement") {
    if (!req.planId) return emitError("Implement mode needs an approved plan (planId).")
    try {
      plan = await loadPlan(project, req.planId)
    } catch (err) {
      return emitError(errMsg(err))
    }
    if (plan.status !== "approved") return emitError(`Plan ${plan.id} is ${plan.status}, not approved.`)
  }
  if (req.mode === "concept") {
    if (!req.conceptId) return emitError("Concept mode needs a conceptId.")
    try {
      assertConceptId(req.conceptId)
    } catch (err) {
      return emitError(errMsg(err))
    }
  }
  if (req.mode === "writer") {
    if (!req.writingId) return emitError("Writer mode needs a writingId.")
    if (!WRITING_ID.test(req.writingId)) return emitError(`Invalid writing id ${JSON.stringify(req.writingId)}.`)
  }
  if (
    backend !== "api-key" &&
    backend !== "claude-code" &&
    backend !== "gemini-api" &&
    backend !== "gemini-cli" &&
    backend !== "antigravity-cli"
  ) {
    return emitError(`Unknown agent backend: ${String(backend)}`)
  }
  if (backend === "api-key" && !req.apiKey) return emitError("No Anthropic API key.")
  if (backend === "gemini-api" && !(req.geminiApiKey ?? req.apiKey)) return emitError("No Gemini API key.")
  if (h.signal?.aborted) return emitError("Turn aborted.")

  let checkpointRef: string | undefined
  // "concept" and "writer" turns run in their job's own worktree, so only direct repo authoring modes need a checkpoint.
  if (req.mode === "story" || req.mode === "implement" || req.mode === "build") {
    try {
      checkpointRef = (await checkpoint(project.root, `${req.mode}: ${req.prompt.slice(0, 60)}`)).ref
    } catch (err) {
      return emitError(`Could not checkpoint the game repo: ${errMsg(err)}`)
    }
  }

  const mapper = new MessageMapper((e) => h.onEvent(e), checkpointRef ? { checkpointRef } : {})
  // The checkpoint happens before the backend has a session id, so it rides on the first session event.
  // If the turn fails before init, the app still learns the ref (with the session id it asked for, or "").
  const flushSession = () => {
    if (checkpointRef && !mapper.hasEmittedSession) mapper.emitSession(req.sessionId ?? "")
  }

  const abortController = new AbortController()
  const onAbort = () => abortController.abort()
  h.signal?.addEventListener("abort", onAbort, { once: true })

  const turn: Turn = {
    project,
    policy: {
      mode: req.mode,
      project,
      ...(plan ? { plan } : {}),
      ...(req.mode === "concept" && req.conceptId ? { conceptId: req.conceptId } : {}),
      ...(req.mode === "writer" && req.writingId ? { writingId: req.writingId } : {}),
      onPermission: (r) => h.onPermission(r),
    },
    mapper,
    abortController,
  }
  try {
    if (backend === "claude-code") await runClaudeCode(req, turn, deps)
    else if (backend === "gemini-api") await runGeminiApi(req, turn, h, deps)
    else if (backend === "gemini-cli") await runGeminiCli(req, turn, h, deps)
    else if (backend === "antigravity-cli") await runAntigravityCli(req, turn, h, deps)
    else await runSdk(req, turn, deps)
    flushSession()
    if (abortController.signal.aborted && !mapper.sawResult) {
      emitError("Turn aborted.")
      h.onEvent({ type: "done" })
    } else if (!mapper.sawResult) {
      emitError("The agent stopped without a result.")
      h.onEvent({ type: "done" })
    }
  } catch (err) {
    flushSession()
    emitError(abortController.signal.aborted ? "Turn aborted." : errMsg(err))
    h.onEvent({ type: "done" })
  } finally {
    h.signal?.removeEventListener("abort", onAbort)
  }
}

/** "api-key": the Agent SDK with the app's API key. */
async function runSdk(req: AgentTurnRequest, turn: Turn, deps: AgentDeps): Promise<void> {
  const options = buildQueryOptions(req, {
    canUseTool: createCanUseTool(turn.policy),
    abortController: turn.abortController,
    root: turn.project.root,
    ...(deps.mcpLaunch ? { mcpLaunch: deps.mcpLaunch } : {}),
    ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
    ...(deps.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: deps.pathToClaudeCodeExecutable } : {}),
    ...(deps.maxTurns ? { maxTurns: deps.maxTurns } : {}),
    ...(deps.effort ? { effort: deps.effort } : {}),
  })
  const q = (deps.query ?? sdkQuery)({ prompt: composeUserPrompt(req), options })
  for await (const msg of q) {
    turn.mapper.handle(msg)
    if (turn.abortController.signal.aborted) break
  }
}

/** "claude-code": the user's own `claude` CLI, with permission prompts answered over a local pipe. */
async function runClaudeCode(req: AgentTurnRequest, turn: Turn, deps: AgentDeps): Promise<void> {
  const signal = turn.abortController.signal
  let approvals: ApprovalServer | undefined
  try {
    approvals = await startApprovalServer((toolName, input, toolUseId) =>
      decideToolCall(turn.policy, toolName, input, { ...(toolUseId ? { toolUseId } : {}), signal }),
    )
    const { code, stderr } = await runClaudeCodeProcess(req, turn.project.root, approvals.pipe, turn.mapper, signal, {
      ...(deps.mcpLaunch ? { mcpLaunch: deps.mcpLaunch } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
      ...(deps.maxTurns ? { maxTurns: deps.maxTurns } : {}),
      ...(deps.effort ? { effort: deps.effort } : {}),
    })
    if (!turn.mapper.sawResult && !signal.aborted && code !== 0) {
      const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400)
      throw new Error(`Claude Code exited with code ${String(code)}${tail ? `: ${tail}` : ""}`)
    }
  } finally {
    await approvals?.close()
  }
}

/** Bridge direct backend events through the turn's mapper session/done tracking. */
function forwardBackendEvent(turn: Turn, h: AgentTurnHandlers): (ev: AgentEvent) => void {
  return (ev) => {
    if (ev.type === "session") {
      if (!turn.mapper.hasEmittedSession) {
        turn.mapper.emitSession(ev.sessionId)
      } else {
        h.onEvent({ type: "session", sessionId: ev.sessionId })
      }
      return
    }
    if (ev.type === "done") {
      turn.mapper.sawResult = true
    }
    h.onEvent(ev)
  }
}

/** "gemini-api": native Gemini Interactions API with River MCP tools and approval diffs. */
async function runGeminiApi(req: AgentTurnRequest, turn: Turn, h: AgentTurnHandlers, deps: AgentDeps): Promise<void> {
  await runGeminiApiTurn(
    req,
    turn.policy,
    forwardBackendEvent(turn, h),
    turn.abortController.signal,
    {
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.geminiToolBridge ? { toolBridge: deps.geminiToolBridge } : {}),
      ...(deps.mcpLaunch ? { mcpLaunch: deps.mcpLaunch } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
      ...(deps.maxTurns ? { maxTurns: deps.maxTurns } : {}),
    },
  )
}

/** "gemini-cli": the user's own `gemini` CLI signed in via Google AI Pro/Ultra OAuth. */
async function runGeminiCli(req: AgentTurnRequest, turn: Turn, h: AgentTurnHandlers, deps: AgentDeps): Promise<void> {
  const signal = turn.abortController.signal
  const { code, stderr } = await runGeminiCliTurn(
    { ...req, root: turn.project.root },
    { onEvent: forwardBackendEvent(turn, h) },
    signal,
    {
      ...(deps.geminiPath ? { geminiPath: deps.geminiPath } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
      ...(deps.mcpLaunch ? { mcpLaunch: deps.mcpLaunch } : {}),
    },
  )
  if (!turn.mapper.sawResult && !signal.aborted && code !== 0) {
    const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400)
    throw new Error(`Gemini CLI exited with code ${String(code)}${tail ? `: ${tail}` : ""}`)
  }
}

/** "antigravity-cli": the user's own `agy` CLI. */
async function runAntigravityCli(req: AgentTurnRequest, turn: Turn, h: AgentTurnHandlers, deps: AgentDeps): Promise<void> {
  const signal = turn.abortController.signal
  const { code, stderr } = await runAntigravityCliTurn(
    { ...req, root: turn.project.root },
    { onEvent: forwardBackendEvent(turn, h) },
    signal,
    {
      ...(deps.agyPath ? { agyPath: deps.agyPath } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
    },
  )
  if (!turn.mapper.sawResult && !signal.aborted && code !== 0) {
    const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400)
    throw new Error(`Antigravity CLI exited with code ${String(code)}${tail ? `: ${tail}` : ""}`)
  }
}
