import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ANTIGRAVITY_MODELS,
  AgyStreamMapper,
  DEFAULT_ANTIGRAVITY_MODEL,
  buildAgyArgs,
  getAntigravityCliStatus,
  getLlmProvider,
  listLlmProviders,
  parseAgyModelsOutput,
  resolveAgyCommand,
  startAgentTurn,
  type AgentEvent,
  type AgentTurnRequest,
} from "../src/index"
import { removeDir, tempGame } from "./helpers"

const FAKE = fileURLToPath(new URL("./fake-agy.mjs", import.meta.url))

const req = (over: Partial<AgentTurnRequest> = {}): AgentTurnRequest => ({
  root: "/game",
  mode: "plan",
  model: DEFAULT_ANTIGRAVITY_MODEL,
  prompt: "check the pond",
  backend: "antigravity-cli",
  ...over,
})

describe("antigravity-cli models, status, args, and provider", () => {
  it("parses agy models tab-delimited output and ignores header lines", () => {
    const out = [
      "Fetching available models...",
      "",
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "gemini-4-neon-high\tDuplicate Should Be Ignored",
      "not a model line without tab",
      "\tMissing id",
      "missing-label\t",
    ].join("\r\n")

    expect(parseAgyModelsOutput(out)).toEqual([
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
      { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    ])
  })

  it("reports status for logged-in, auth-failed, and missing agy binary", async () => {
    const ok = await getAntigravityCliStatus(FAKE)
    expect(ok).toEqual({
      installed: true,
      loggedIn: true,
      models: [
        { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
        { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
        { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
      ],
    })

    const unauth = await getAntigravityCliStatus(FAKE, { ...process.env, FAKE_AGY_AUTH_ERROR: "1" })
    expect(unauth.installed).toBe(true)
    expect(unauth.loggedIn).toBe(false)
    expect(unauth.error).toContain("Authentication required")

    const missing = await getAntigravityCliStatus(path.join(tmpdir(), "no-such-agy.exe"))
    expect(missing.installed).toBe(false)
    expect(missing.loggedIn).toBe(false)
    expect(missing.error).toContain("not found")

    expect(resolveAgyCommand(FAKE)).toMatchObject({ command: process.execPath, prefixArgs: [FAKE] })
  })

  it("builds headless args with mode mapping and slash-command gating", () => {
    const planArgs = buildAgyArgs(req({ mode: "plan", sessionId: "conv-123" }), "plan prompt")
    expect(planArgs).toEqual([
      "-p",
      "plan prompt",
      "--output-format",
      "stream-json",
      "--model",
      "gemini-4-neon-high",
      "--conversation",
      "conv-123",
      "--mode",
      "plan",
    ])
    expect(planArgs).not.toContain("--disable-slash-commands")

    for (const mode of ["build", "story", "implement"] as const) {
      const editArgs = buildAgyArgs(req({ mode, model: "claude-opus-5-5-high" }), "edit prompt")
      expect(editArgs).toEqual([
        "-p",
        "edit prompt",
        "--output-format",
        "stream-json",
        "--model",
        "claude-opus-5-5-high",
        "--mode",
        "accept-edits",
        "--disable-slash-commands",
      ])
    }

    const conceptArgs = buildAgyArgs(req({ mode: "concept" }), "concept prompt")
    expect(conceptArgs).not.toContain("--mode")
    expect(conceptArgs).toContain("--disable-slash-commands")
  })

  it("registers antigravity-cli in the LLM provider registry", () => {
    const ids = listLlmProviders().map((p) => p.id)
    expect(ids).toContain("antigravity-cli")
    const provider = getLlmProvider("antigravity-cli")
    expect(provider.defaultModel).toBe(DEFAULT_ANTIGRAVITY_MODEL)
    expect(provider.models).toEqual([...ANTIGRAVITY_MODELS])
    expect(provider.envKeys).toEqual([])
  })
})

describe("AgyStreamMapper", () => {
  it("maps init, streaming agent_response deltas, tool step updates, and result", () => {
    const events: AgentEvent[] = []
    const mapper = new AgyStreamMapper((e) => events.push(e), { checkpointRef: "refs/river/checkpoints/1" })

    mapper.handle({
      event: "init",
      conversation_id: "conv-abc",
      init: { model: "gemini-4-neon-high", cwd: "/game", tools: ["read_file"] },
    })
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-abc",
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "Hello ",
      },
    })
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-abc",
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "world.",
      },
    })
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-abc",
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
      },
    })
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-abc",
        step_index: 2,
        state: "ACTIVE",
        step_type: "mcp_tool",
        tool_name: "mcp__river__story_lint",
        parameters: { file: "stories/intro.twee" },
      },
    })
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-abc",
        step_index: 2,
        state: "DONE",
        step_type: "mcp_tool",
        tool_name: "mcp__river__story_lint",
        error: "syntax error at line 4",
      },
    })
    mapper.handle({
      event: "result",
      result: {
        conversation_id: "conv-abc",
        status: "SUCCESS",
        response: "Hello world.",
        num_turns: 2,
      },
    })

    expect(events).toEqual([
      { type: "session", sessionId: "conv-abc", checkpointRef: "refs/river/checkpoints/1" },
      { type: "text-delta", text: "Hello " },
      { type: "text-delta", text: "world." },
      { type: "text", text: "Hello world." },
      { type: "tool", tool: "story_lint", summary: "story_lint stories/intro.twee" },
      { type: "tool-result", tool: "story_lint", ok: false, summary: "syntax error at line 4" },
      { type: "done", turns: 2 },
    ])
  })

  it("emits result.response when no text_delta streamed, and emits error on ERROR result", () => {
    const okEvents: AgentEvent[] = []
    const okMapper = new AgyStreamMapper((e) => okEvents.push(e))
    okMapper.handle({
      event: "result",
      result: { conversation_id: "conv-2", status: "SUCCESS", response: "Direct reply.", num_turns: 1 },
    })
    expect(okEvents).toEqual([
      { type: "session", sessionId: "conv-2" },
      { type: "text", text: "Direct reply." },
      { type: "done", turns: 1 },
    ])

    const errEvents: AgentEvent[] = []
    const errMapper = new AgyStreamMapper((e) => errEvents.push(e))
    errMapper.handle({
      event: "result",
      result: { conversation_id: "conv-3", status: "ERROR", error: "Quota exceeded", num_turns: 1 },
    })
    expect(errEvents).toEqual([
      { type: "session", sessionId: "conv-3" },
      { type: "error", message: "Quota exceeded" },
      { type: "done", turns: 1 },
    ])
  })
})

describe("antigravity-cli turn with fake-agy", () => {
  let root: string
  let record: string
  beforeEach(() => {
    root = tempGame()
    record = path.join(mkdtempSync(path.join(tmpdir(), "river-agy-rec-")), "rec.json")
  })
  afterEach(() => {
    removeDir(root)
    removeDir(path.dirname(record))
  })

  it("runs headless agy in project root with system+user prompt and maps stream-json events", async () => {
    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ root, agyPath: FAKE, mode: "plan" }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      { baseEnv: { ...process.env, FAKE_AGY_RECORD: record } },
    )

    expect(events).toEqual([
      { type: "session", sessionId: "11111111-2222-3333-4444-555555555555" },
      { type: "text-delta", text: "Checking " },
      { type: "text-delta", text: "the pond." },
      { type: "text", text: "Checking the pond." },
      { type: "tool", tool: "read_file", summary: "Read stories/park_walk.twee" },
      { type: "tool-result", tool: "read_file", ok: true, summary: "Read 42 lines" },
      { type: "done", turns: 2 },
    ])

    const rec = JSON.parse(readFileSync(record, "utf8")) as { argv: string[]; cwd: string; envKeys: string[] }
    expect(path.resolve(rec.cwd).toLowerCase()).toBe(path.resolve(root).toLowerCase())
    const promptIndex = rec.argv.indexOf("-p")
    expect(promptIndex).toBeGreaterThanOrEqual(0)
    expect(rec.argv[promptIndex + 1]).toContain("check the pond")
    expect(rec.argv).toContain("--mode")
    expect(rec.argv).toContain("plan")
    expect(rec.argv).not.toContain("--disable-slash-commands")
  })

  it("checkpoints story and build turns automatically", async () => {
    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ root, mode: "story", agyPath: FAKE }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
    )
    expect(events[0]).toMatchObject({
      type: "session",
      sessionId: "11111111-2222-3333-4444-555555555555",
      checkpointRef: "refs/river/checkpoints/1",
    })
    expect(events.at(-1)).toEqual({ type: "done", turns: 2 })
    expect(execFileSync("git", ["for-each-ref", "refs/river/"], { cwd: root, encoding: "utf8" }).trim()).toContain(
      "refs/river/checkpoints/1",
    )
  })

  it("kills the agy process tree on AbortSignal", async () => {
    const events: AgentEvent[] = []
    const ac = new AbortController()
    const started = Date.now()
    await startAgentTurn(
      req({ root, agyPath: FAKE }),
      {
        onEvent: (e) => {
          events.push(e)
          if (e.type === "session") ac.abort()
        },
        onPermission: vi.fn(),
        signal: ac.signal,
      },
      { baseEnv: { ...process.env, FAKE_AGY_HANG: "1" } },
    )
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(events.at(-2)).toEqual({ type: "error", message: "Turn aborted." })
    expect(events.at(-1)).toEqual({ type: "done" })
  }, 20_000)
})
