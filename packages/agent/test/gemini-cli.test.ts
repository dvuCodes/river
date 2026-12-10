import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODELS,
  buildGeminiCliArgs,
  geminiCliEnv,
  getGeminiCliStatus,
  getLlmProvider,
  listLlmProviders,
  resolveGeminiCommand,
  startAgentTurn,
  type AgentEvent,
  type AgentTurnRequest,
} from "../src/index"
import { removeDir, tempGame } from "./helpers"

const FAKE = fileURLToPath(new URL("./fake-gemini.mjs", import.meta.url))
const launch = { command: "node", args: ["fake-mcp.js"] }

const req = (over: Partial<AgentTurnRequest> = {}): AgentTurnRequest => ({
  root: "/game",
  mode: "plan",
  model: DEFAULT_GEMINI_MODEL,
  prompt: "check the pond",
  backend: "gemini-cli",
  ...over,
})

describe("gemini-cli env, args, and status", () => {
  it("strips GEMINI_API_KEY, GOOGLE_API_KEY, and ELECTRON_RUN_AS_NODE without mutating baseEnv", () => {
    const base = {
      PATH: "/bin",
      HOME: "/home/u",
      GEMINI_API_KEY: "gm-secret",
      gemini_api_key: "gm-lower",
      GOOGLE_API_KEY: "goog-secret",
      ELECTRON_RUN_AS_NODE: "1",
      OTHER_VAR: "keep",
    }
    const env = geminiCliEnv(base)
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/u", OTHER_VAR: "keep" })
    expect(base.GEMINI_API_KEY).toBe("gm-secret")
    expect(base.GOOGLE_API_KEY).toBe("goog-secret")
  })

  it("builds headless args with stream-json, model, resume, plan approval-mode, and allowed-mcp-server-names", () => {
    const planArgs = buildGeminiCliArgs(req({ mode: "plan", sessionId: "gem-prev" }))
    expect(planArgs).toEqual([
      "-p",
      "check the pond",
      "-o",
      "stream-json",
      "-m",
      "gemini-4-neon",
      "--allowed-mcp-server-names",
      "river",
      "-r",
      "gem-prev",
      "--approval-mode",
      "plan",
    ])

    const storyArgs = buildGeminiCliArgs(req({ mode: "story", model: "gemini-4-argon" }))
    expect(storyArgs).not.toContain("--approval-mode")
    expect(storyArgs).not.toContain("-r")
    expect(storyArgs[storyArgs.indexOf("-m") + 1]).toBe("gemini-4-argon")
  })

  it("reports status from fake-gemini and resolves Windows .cmd and .ps1 npm shims cleanly", async () => {
    const status = await getGeminiCliStatus(FAKE)
    expect(status).toEqual({
      installed: true,
      version: "1.4.2",
      loggedIn: true,
      models: [...GEMINI_MODELS],
    })

    const missing = await getGeminiCliStatus(path.join(tmpdir(), "no-such-gemini.exe"))
    expect(missing.installed).toBe(false)
    expect(missing.loggedIn).toBe(false)
    expect(missing.error).toContain("not found")

    // Simulate Windows npm global shims: gemini.cmd and gemini.ps1 pointing to node_modules/@google/gemini-cli/dist/index.mjs
    const dir = mkdtempSync(path.join(tmpdir(), "river-gem-shim-"))
    try {
      const entryDir = path.join(dir, "node_modules", "@google", "gemini-cli", "dist")
      mkdirSync(entryDir, { recursive: true })
      const entryFile = path.join(entryDir, "index.mjs")
      writeFileSync(entryFile, readFileSync(FAKE, "utf8"))

      const cmdShim = path.join(dir, "gemini.cmd")
      writeFileSync(cmdShim, `@ECHO off\r\n"%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.mjs" %*\r\n`)
      const ps1Shim = path.join(dir, "gemini.ps1")
      writeFileSync(ps1Shim, `#!/usr/bin/env pwsh\n$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& "node" "$basedir/node_modules/@google/gemini-cli/dist/index.mjs" $args\n`)

      expect(resolveGeminiCommand(cmdShim)).toMatchObject({ command: process.execPath, prefixArgs: [entryFile] })
      expect(resolveGeminiCommand(ps1Shim)).toMatchObject({ command: process.execPath, prefixArgs: [entryFile] })

      const ps1Status = await getGeminiCliStatus(ps1Shim)
      expect(ps1Status).toMatchObject({ installed: true, version: "1.4.2", loggedIn: true })
    } finally {
      removeDir(dir)
    }
  })

  it("registers gemini-cli in the LLM provider registry", () => {
    const ids = listLlmProviders().map((p) => p.id)
    expect(ids).toContain("gemini-cli")
    const provider = getLlmProvider("gemini-cli")
    expect(provider.defaultModel).toBe(DEFAULT_GEMINI_MODEL)
    expect(provider.models).toEqual([...GEMINI_MODELS])
    expect(provider.envKeys).toEqual([])
  })
})

describe("gemini-cli turn with fake-gemini", () => {
  let root: string
  let record: string
  beforeEach(() => {
    root = tempGame()
    record = path.join(mkdtempSync(path.join(tmpdir(), "river-gem-rec-")), "rec.json")
  })
  afterEach(() => {
    removeDir(root)
    removeDir(path.dirname(record))
  })

  it("strips API keys, passes temp MCP config, maps stream-json events, and cleans up temp files", async () => {
    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ root, geminiPath: FAKE, mode: "plan" }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      {
        mcpLaunch: launch,
        baseEnv: {
          ...process.env,
          GEMINI_API_KEY: "should-be-stripped",
          GOOGLE_API_KEY: "also-stripped",
          FAKE_GEMINI_RECORD: record,
        },
      },
    )

    expect(events).toEqual([
      { type: "session", sessionId: "gem-session-1" },
      { type: "text-delta", text: "Inspecting " },
      { type: "text-delta", text: "the story." },
      { type: "text", text: "Inspecting the story." },
      { type: "tool", tool: "story_lint", summary: "story_lint stories/park_walk.twee" },
      { type: "tool-result", tool: "story_lint", ok: true, summary: "0 errors, 1 warning in 8 passages" },
      { type: "text", text: "All clean except one warning." },
      { type: "done", turns: 2 },
    ])

    const rec = JSON.parse(readFileSync(record, "utf8")) as {
      argv: string[]
      cwd: string
      envKeys: string[]
      settingsPath?: string
      settingsContent?: string
      systemMdPath?: string
      systemMdContent?: string
    }
    expect(path.resolve(rec.cwd).toLowerCase()).toBe(path.resolve(root).toLowerCase())
    expect(rec.envKeys).not.toContain("GEMINI_API_KEY")
    expect(rec.envKeys).not.toContain("GOOGLE_API_KEY")
    expect(rec.argv).toContain("--allowed-mcp-server-names")
    expect(rec.argv).toContain("river")
    expect(rec.argv).toContain("--approval-mode")
    expect(rec.argv).toContain("plan")

    // Temp MCP config had river-mcp pointing to game root and was cleaned up after turn
    const cfg = JSON.parse(rec.settingsContent ?? "{}") as { mcpServers?: { river?: { command: string; args: string[] } } }
    expect(cfg.mcpServers?.river?.command).toBe("node")
    expect(cfg.mcpServers?.river?.args).toContain("--root")
    expect(rec.settingsPath).toBeTruthy()
    expect(existsSync(rec.settingsPath!)).toBe(false)
    expect(rec.systemMdPath).toBeTruthy()
    expect(existsSync(rec.systemMdPath!)).toBe(false)
  })

  it("checkpoints story and build turns without needing an API key", async () => {
    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ root, mode: "story", geminiPath: FAKE }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      { mcpLaunch: launch },
    )
    expect(events[0]).toMatchObject({
      type: "session",
      sessionId: "gem-session-1",
      checkpointRef: "refs/river/checkpoints/1",
    })
    expect(events.at(-1)).toEqual({ type: "done", turns: 2 })
    expect(execFileSync("git", ["for-each-ref", "refs/river/"], { cwd: root, encoding: "utf8" }).trim()).toContain(
      "refs/river/checkpoints/1",
    )
  })

  it("forwards googleCloudProject as GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_PROJECT_ID to the gemini subprocess", async () => {
    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ root, geminiPath: FAKE, mode: "plan", googleCloudProject: "my-gcp-project-42" }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      { mcpLaunch: launch, baseEnv: { ...process.env, FAKE_GEMINI_RECORD: record } },
    )
    expect(events.at(-1)).toEqual({ type: "done", turns: 2 })
    const rec = JSON.parse(readFileSync(record, "utf8")) as {
      googleCloudProject?: string
      googleCloudProjectId?: string
    }
    expect(rec.googleCloudProject).toBe("my-gcp-project-42")
    expect(rec.googleCloudProjectId).toBe("my-gcp-project-42")
  })

  it("kills the gemini CLI process tree on AbortSignal", async () => {
    const events: AgentEvent[] = []
    const ac = new AbortController()
    const started = Date.now()
    await startAgentTurn(
      req({ root, geminiPath: FAKE }),
      {
        onEvent: (e) => {
          events.push(e)
          if (e.type === "session") ac.abort()
        },
        onPermission: vi.fn(),
        signal: ac.signal,
      },
      { mcpLaunch: launch, baseEnv: { ...process.env, FAKE_GEMINI_HANG: "1" } },
    )
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(events.at(-2)).toEqual({ type: "error", message: "Turn aborted." })
    expect(events.at(-1)).toEqual({ type: "done" })
  }, 20_000)
})
