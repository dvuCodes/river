import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ensureBoard, loadProject, saveCard, saveMark, type Project } from "@river/core"
import {
  CONCEPT_REPAIR_ASK,
  MODE_TOOLS,
  READ_TOOLS,
  SYSTEM_PROMPTS,
  WRITING_REPAIR_ASK,
  createCanUseTool,
  startAgentTurn,
  startConceptJob,
  startWritingJob,
  takePath,
  type AgentDeps,
  type AgentEvent,
  type AgentTurnRequest,
  type PermissionDecision,
  type PermissionRequest,
  type RunTurn,
  type WritingTakeData,
} from "../src/index"
import { TABLE_READ_ASK } from "../src/writing-jobs"
import { EXAMPLE, removeDir, tempGame } from "./helpers"

describe("build mode policy, prompts, and checkpointing", () => {
  let root: string
  let project: Project

  beforeEach(async () => {
    root = tempGame()
    project = await loadProject(root)
    mkdirSync(path.join(root, "data"), { recursive: true })
    writeFileSync(path.join(root, "data", "config.json"), '{\n  "speed": 10\n}\n')
  })
  afterEach(() => removeDir(root))

  const opts = (id = "toolu_b1") => ({ signal: new AbortController().signal, toolUseID: id, requestId: "r1" }) as never

  it("exposes full authoring tools in MODE_TOOLS.build and documents build + implement frame inspection in prompts", () => {
    for (const tool of [
      ...READ_TOOLS,
      "file_create",
      "file_edit",
      "file_delete",
      "state_schema_edit",
      "manifest_edit",
      "story_create",
      "brief_edit",
      "game_export",
      "frames_capture",
      "runtime_probe",
      "scene_inspect",
      "game_check",
      "asset_studio_list",
      "asset_studio_generate",
      "asset_studio_edit_svg",
      "asset_studio_save",
      "audio_providers",
      "audio_generate",
    ]) {
      expect(MODE_TOOLS.build, tool).toContain(tool)
    }
    expect(SYSTEM_PROMPTS.build).toContain("Mode: build.")
    expect(SYSTEM_PROMPTS.build).toContain("file_create")
    expect(SYSTEM_PROMPTS.build).toContain("state_schema_edit")
    expect(SYSTEM_PROMPTS.build).toContain("scene_inspect")
    expect(SYSTEM_PROMPTS.build).toContain("game_check")
    expect(SYSTEM_PROMPTS.build).toContain("runtime_probe")
    expect(SYSTEM_PROMPTS.implement).toContain("scene_inspect")
    expect(SYSTEM_PROMPTS.implement).toContain("game_check")
    expect(SYSTEM_PROMPTS.implement).toContain("runtime_probe")
    expect(SYSTEM_PROMPTS.implement).toMatch(/inspect the captured frames/i)
  })

  it("asks permission with clear summaries and diffs for build mode tools and enforces manifest.editable", async () => {
    const seen: PermissionRequest[] = []
    const onPermission = async (r: PermissionRequest): Promise<PermissionDecision> => {
      seen.push(r)
      return { behavior: "allow" }
    }
    const can = createCanUseTool({ mode: "build", project, onPermission })

    // Editable file operations produce unified diffs and ask user
    const createRes = await can("mcp__river__file_create", { file: "data/new.txt", content: "hello\n" }, opts("b1"))
    expect(createRes.behavior).toBe("allow")
    expect(seen.at(-1)).toMatchObject({ tool: "file_create", summary: "Create data/new.txt" })
    expect(seen.at(-1)!.diff).toContain("+hello")

    const editRes = await can(
      "mcp__river__file_edit",
      { file: "data/config.json", oldText: '"speed": 10', newText: '"speed": 20' },
      opts("b2"),
    )
    expect(editRes.behavior).toBe("allow")
    expect(seen.at(-1)).toMatchObject({ tool: "file_edit", summary: "Edit data/config.json" })
    expect(seen.at(-1)!.diff).toContain('-  "speed": 10')
    expect(seen.at(-1)!.diff).toContain('+  "speed": 20')

    const delRes = await can("mcp__river__file_delete", { file: "data/config.json" }, opts("b3"))
    expect(delRes.behavior).toBe("allow")
    expect(seen.at(-1)).toMatchObject({ tool: "file_delete", summary: "Delete data/config.json" })
    expect(seen.at(-1)!.diff).toContain('-  "speed": 10')

    const stateRes = await can(
      "mcp__river__state_schema_edit",
      { variable: "score", decl: { type: "int", min: 0, max: 100, initial: 0 } },
      opts("b4"),
    )
    expect(stateRes.behavior).toBe("allow")
    expect(seen.at(-1)!.summary).toBe("Update state variable score")
    expect(seen.at(-1)!.diff).toContain('+  "score"')

    const manifestRes = await can("mcp__river__manifest_edit", { editable: ["data/**", "scripts/**"] }, opts("b5"))
    expect(manifestRes.behavior).toBe("allow")
    expect(seen.at(-1)!.summary).toBe("Update river.json (editable)")
    expect(seen.at(-1)!.diff).toContain('+    "scripts/**"')

    const storyRes = await can("mcp__river__story_create", { file: "stories/ch2.twee", title: "Ch 2" }, opts("b6"))
    expect(storyRes.behavior).toBe("allow")
    expect(seen.at(-1)!.summary).toBe('Create story stories/ch2.twee ("Ch 2")')
    expect(seen.at(-1)!.diff).toContain("+:: StoryTitle")

    const briefRes = await can("mcp__river__brief_edit", { section: "Tone", content: "Crisp and wry." }, opts("b7"))
    expect(briefRes.behavior).toBe("allow")
    expect(seen.at(-1)!.summary).toBe("Update brief (.river/brief.md) [Tone]")
    expect(seen.at(-1)!.diff).toContain("+## Tone")

    const audioRes = await can(
      "mcp__river__audio_generate",
      { prompt: "coin", kind: "sfx", outFile: "audio/coin.wav" },
      opts("b8"),
    )
    expect(audioRes.behavior).toBe("allow")
    expect(seen.at(-1)!.summary).toBe("Generate sfx audio -> audio/coin.wav")

    // Non-editable file rejected before prompting user
    const beforeCount = seen.length
    const denied = await can("mcp__river__file_edit", { file: "river.json", oldText: "x", newText: "y" }, opts("b9"))
    expect(denied).toMatchObject({ behavior: "deny", message: expect.stringMatching(/not matched by editable globs/) })
    expect(seen).toHaveLength(beforeCount)

    // Non-build modes cannot call file_edit
    const storyCan = createCanUseTool({ mode: "story", project, onPermission: vi.fn() })
    expect((await storyCan("mcp__river__file_edit", { file: "data/config.json", oldText: "a", newText: "b" }, opts())).behavior).toBe("deny")
  })

  it("takes a git checkpoint before running a build mode turn", async () => {
    const query = (() =>
      (async function* () {
        yield { type: "system", subtype: "init", session_id: "s-build" }
        yield { type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.01, result: "", session_id: "s-build" }
      })()) as unknown as NonNullable<AgentDeps["query"]>
    const events: AgentEvent[] = []
    await startAgentTurn(
      {
        root,
        mode: "build",
        model: "claude-sonnet-5-5",
        prompt: "add a coin variable and update data config",
        backend: "api-key",
        apiKey: "sk-test-not-real",
      },
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      { query, mcpLaunch: { command: "node", args: ["fake-mcp.js"] } },
    )
    expect(events[0]).toMatchObject({ type: "session", sessionId: "s-build", checkpointRef: "refs/river/checkpoints/1" })
    const label = execFileSync("git", ["log", "-1", "--format=%s", "refs/river/checkpoints/1"], { cwd: root, encoding: "utf8" }).trim()
    expect(label).toContain("river checkpoint: build:")
  })
})

describe("bounded self-repair in writing and concept jobs", { timeout: 120_000 }, () => {
  let top: string
  let game: string
  let markId: string

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: top,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" },
    })

  beforeEach(async () => {
    top = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-repair-")))
    game = path.join(top, "game")
    cpSync(EXAMPLE, game, { recursive: true })
    git("init", "-q", "-b", "main")
    git("add", "-A")
    git("commit", "-q", "-m", "init")
    await ensureBoard(game, "main")
    const passage = await saveCard(game, "main", { kind: "passage", x: 100, y: 50, w: 240, ref: "stories/park_walk.twee#pond", madeBy: "you" })
    const mark = await saveMark(game, "main", {
      shape: "circle",
      path: [80, 30, 360, 30, 360, 260, 80, 260],
      anchors: [passage.id],
      thread: [{ by: "you", at: new Date().toISOString(), text: "rewrite pond cleanly" }],
      madeBy: "you",
    })
    markId = mark.id
  })
  afterEach(() => removeDir(top))

  it("repairs a writing take with a lint error before running Table Read, and skips repair when takes are clean", async () => {
    const brokenTake: WritingTakeData = {
      variant: "a",
      storyFile: "stories/park_walk.twee",
      caption: "Ducks scatter",
      summary: "Shorter pond beat.",
      edits: [{ op: "write", passageId: "pond", rawText: "@id pond\n--\nThe ducks scatter.\n\n[[Chase them->Missing passage]]" }],
    }
    const fixedTake: WritingTakeData = {
      variant: "a",
      storyFile: "stories/park_walk.twee",
      caption: "Ducks scatter",
      summary: "Shorter pond beat with valid links.",
      edits: [{ op: "write", passageId: "pond", rawText: "@id pond\n--\nThe ducks scatter.\n\n[[Hold the leash tight->Calm down]]" }],
    }

    const turns: AgentTurnRequest[] = []
    const runTurn: RunTurn = async (req, h) => {
      turns.push(req)
      h.onEvent({ type: "session", sessionId: "s-repair" })
      if (req.prompt.includes(TABLE_READ_ASK)) {
        h.onEvent({ type: "text", text: JSON.stringify({ note: "A: clean after repair. Pick A.", captions: { a: "Clean ducks" } }) })
      } else if (req.prompt.includes(WRITING_REPAIR_ASK)) {
        const file = path.join(req.root, ...takePath(req.writingId!, "a").split("/"))
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(fixedTake, null, 2))
        h.onEvent({ type: "text", text: "Fixed the broken link in take A." })
      } else {
        const file = path.join(req.root, ...takePath(req.writingId!, "a").split("/"))
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(brokenTake, null, 2))
        h.onEvent({ type: "text", text: "Initial draft." })
      }
      h.onEvent({ type: "done" })
    }

    const job = await startWritingJob(
      { workspaceRoot: game, board: "main", markId, model: "claude-sonnet-5-5", backend: "claude-code" },
      { runTurn, selfCheck: { model: "claude-sonnet-5-5", backend: "claude-code" }, env: {} },
    )

    // Turn 1: initial writer, Turn 2: bounded repair (resumed session), Turn 3: table read AFTER repair
    expect(turns).toHaveLength(3)
    expect(turns[1]!.sessionId).toBe("s-repair")
    expect(turns[1]!.prompt).toContain(WRITING_REPAIR_ASK)
    expect(turns[1]!.prompt).toContain("broken-link")
    expect(turns[2]!.prompt).toContain(TABLE_READ_ASK)
    expect(job.status).toBe("answered")
    expect(job.takes![0]).toMatchObject({ variant: "a", lintErrors: 0, caption: "Clean ducks" })
    expect(job.summary).toBe("A: clean after repair. Pick A.")
  })

  it("does zero repair turns when initial writing takes have no lint errors", async () => {
    const cleanTake: WritingTakeData = {
      variant: "a",
      storyFile: "stories/park_walk.twee",
      caption: "Quiet pond",
      summary: "Calm pond beat.",
      edits: [{ op: "write", passageId: "pond", rawText: "@id pond\n--\nStill water.\n\n[[Hold the leash tight->Calm down]]" }],
    }
    const turns: AgentTurnRequest[] = []
    const runTurn: RunTurn = async (req, h) => {
      turns.push(req)
      h.onEvent({ type: "session", sessionId: "s-clean" })
      const file = path.join(req.root, ...takePath(req.writingId!, "a").split("/"))
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(cleanTake, null, 2))
      h.onEvent({ type: "text", text: "A: calm. Pick A." })
      h.onEvent({ type: "done" })
    }
    const job = await startWritingJob(
      { workspaceRoot: game, board: "main", markId, model: "claude-sonnet-5-5", backend: "claude-code" },
      { runTurn, selfCheck: false },
    )
    expect(turns).toHaveLength(1)
    expect(job.status).toBe("answered")
    expect(job.takes![0]!.lintErrors).toBe(0)
  })

  it("repairs a concept job script when maxRepairRounds is enabled while preserving human approval gate", async () => {
    const badScript = 'extends RefCounted\n\nfunc draw(img: Image) -> void:\n\tOS.execute("calc", [])\n'
    const goodScript = "extends RefCounted\n\nfunc draw(img: Image) -> void:\n\timg.fill(Color(0.2, 0.3, 0.4))\n"
    const turns: AgentTurnRequest[] = []
    const render = vi.fn()
    const runTurn: RunTurn = async (req, h) => {
      turns.push(req)
      h.onEvent({ type: "session", sessionId: "s-concept" })
      const file = path.join(req.root, "concepts", req.conceptId!, "draw.gd")
      mkdirSync(path.dirname(file), { recursive: true })
      if (req.prompt.includes(CONCEPT_REPAIR_ASK)) {
        writeFileSync(file, goodScript)
        h.onEvent({ type: "text", text: "A calm blue sky." })
      } else {
        writeFileSync(file, badScript)
        h.onEvent({ type: "text", text: "First try." })
      }
      h.onEvent({ type: "done" })
    }

    const job = await startConceptJob(
      { workspaceRoot: game, board: "main", markId, model: "claude-sonnet-5-5", backend: "claude-code" },
      { runTurn, render, maxRepairRounds: 1 },
    )
    expect(turns).toHaveLength(2)
    expect(turns[1]!.sessionId).toBe("s-concept")
    expect(turns[1]!.prompt).toContain(CONCEPT_REPAIR_ASK)
    expect(turns[1]!.prompt).toContain("does not pass the concept lint")
    // Strict SHA-256 human approval gate preserved: status is "approval", render was NEVER called!
    expect(job.status).toBe("approval")
    expect(job.scripts![0]!.approved).toBe(false)
    expect(render).not.toHaveBeenCalled()
  })
})
