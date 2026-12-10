import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { installGodotRuntime, type GodotEngineAdapter } from "@river/adapter-godot"
import { exportStory, initProject, loadProject, loadSchema, loadStory, type Project } from "@river/core"
import { createRiverTools, type RiverTool } from "../src/index"
import { tempProject } from "./helpers"

const GODOT_BIN = process.env.GODOT_BIN

describe("MCP engine, data-table, audio-cue lint, and warning surfacing tools", () => {
  let dir: string
  let project: Project
  let tools: RiverTool[]

  const call = (name: string, input: unknown = {}) => {
    const t = tools.find((x) => x.name === name)
    if (!t) throw new Error(`no tool ${name}`)
    return t.handler(input)
  }

  beforeEach(async () => {
    dir = tempProject()
    project = await loadProject(dir)
    tools = createRiverTools(project)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it("story_lint reports missing-audio-cue when audio/cues.json exists", async () => {
    const storyPath = path.join(dir, "stories/park_walk.twee")
    const before = readFileSync(storyPath, "utf8")
    const withCues = before.replace(
      "The park gate creaks open.",
      "@cue sfx gate_creak\n@cue music missing_bgm\nThe park gate creaks open.",
    )
    writeFileSync(storyPath, withCues, "utf8")

    // Without audio/cues.json, no missing-audio-cue warning
    const withoutManifest = await call("story_lint", { file: "stories/park_walk.twee" })
    expect(withoutManifest.text).not.toContain("missing-audio-cue")

    // With audio/cues.json defining only gate_creak, missing_bgm is reported
    mkdirSync(path.join(dir, "audio"), { recursive: true })
    writeFileSync(
      path.join(dir, "audio/cues.json"),
      JSON.stringify({ cues: { gate_creak: { file: "audio/sfx/gate_creak.wav", kind: "sfx" } } }, null, 2),
      "utf8",
    )
    const withManifest = await call("story_lint", { file: "stories/park_walk.twee" })
    expect(withManifest.text).toContain("missing-audio-cue")
    expect(withManifest.text).toContain("missing_bgm")
    expect(withManifest.text).not.toContain('"gate_creak"')
  })

  it("frames_capture surfaces GodotEngineAdapter lastWarnings in both text and data.warnings on exit 0", async () => {
    const manifest = JSON.parse(readFileSync(path.join(dir, "river.json"), "utf8"))
    manifest.shots = [
      { id: "gate", scene: "res://gate.tscn", count: 1 },
      { id: "pond", scene: "res://pond.tscn", count: 1 },
    ]
    writeFileSync(path.join(dir, "river.json"), JSON.stringify(manifest, null, 2), "utf8")
    project = await loadProject(dir)

    let currentWarnings: readonly string[] = []
    const warningAdapter: GodotEngineAdapter = {
      id: "godot",
      get lastWarnings() {
        return currentWarnings
      },
      async capture(_p, _shot, outDir) {
        currentWarnings = ["WARNING: Unused variable 'x' (at: res://scripts/main.gd:14)"]
        const f = path.join(outDir, "frame_00.png")
        writeFileSync(f, "png")
        return [f]
      },
      async captureBatch(_p, items) {
        currentWarnings = ["WARNING: Deprecated node property (at: res://scenes/main.tscn:22)"]
        const out: Record<string, string[]> = {}
        for (const { shot, outDir } of items) {
          const f = path.join(outDir, "frame_00.png")
          writeFileSync(f, "png")
          out[shot.id] = [f]
        }
        return out
      },
    }

    tools = createRiverTools(project, { adapter: warningAdapter })

    const single = await call("frames_capture", { shotId: "gate" })
    expect(single.text).toContain("Warnings (1):")
    expect(single.text).toContain("Unused variable 'x'")
    expect((single.data as { warnings: string[] }).warnings).toEqual([
      "WARNING: Unused variable 'x' (at: res://scripts/main.gd:14)",
    ])

    const batch = await call("frames_capture", { shotIds: ["gate", "pond"] })
    expect(batch.text).toContain("Warnings (1):")
    expect(batch.text).toContain("Deprecated node property")
    expect((batch.data as { warnings: string[] }).warnings).toEqual([
      "WARNING: Deprecated node property (at: res://scenes/main.tscn:22)",
    ])
  })

  it("scene_inspect returns a clear message on non-Godot projects and runtime_probe rejects non-Godot projects", async () => {
    const ins = await call("scene_inspect", {})
    expect(ins.text).toContain('engine "none"')
    expect(ins.data).toEqual({ engine: "none", supported: false })

    await expect(
      call("runtime_probe", { scene: "res://scenes/main.tscn", steps: [{ op: "snapshot" }] }),
    ).rejects.toThrow(/requires engine "godot"/)
  })

  it("game_check validates data/tables/*.json on non-Godot projects", async () => {
    const clean = await call("game_check", {})
    expect((clean.data as { ok: boolean; tables: { ok: boolean; diagnostics: unknown[] } }).ok).toBe(true)
    expect(clean.text).toContain("game_check: ok")

    mkdirSync(path.join(dir, "data", "tables"), { recursive: true })
    writeFileSync(
      path.join(dir, "data", "tables", "weapons.json"),
      JSON.stringify({
        schema: { damage: { type: "int", min: 1, max: 50, required: true } },
        rows: [{ id: "sword", damage: 999 }],
      }),
      "utf8",
    )
    const bad = await call("game_check", {})
    const badData = bad.data as { ok: boolean; tables: { ok: boolean; diagnostics: { code: string }[] } }
    expect(badData.ok).toBe(false)
    expect(badData.tables.ok).toBe(false)
    expect(badData.tables.diagnostics.some((d) => d.code === "table-bounds")).toBe(true)
    expect(bad.text).toContain("game_check: failed")
  })
})

describe.skipIf(!GODOT_BIN)("MCP scene_inspect, game_check, and runtime_probe (GODOT_BIN)", { timeout: 90_000 }, () => {
  let scratch: string
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "river-mcp-godot-"))
  })
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  })

  it("inspects, checks, and probes a scaffolded godot-2d project live", async () => {
    const projDir = path.join(scratch, "lantern")
    const init = await initProject(projDir, { name: "Lantern MCP", template: "godot-2d" })
    await installGodotRuntime(init.root)
    const project = await loadProject(init.root)
    const schema = await loadSchema(project)
    const { story } = await loadStory(project, "stories/main.twee")
    mkdirSync(path.join(project.root, "stories", "export"), { recursive: true })
    writeFileSync(
      path.join(project.root, "stories", "export", "main.json"),
      JSON.stringify(exportStory(story, schema, "main"), null, 2) + "\n",
      "utf8",
    )

    const tools = createRiverTools(project)
    const call = (name: string, input: unknown = {}) => tools.find((t) => t.name === name)!.handler(input)

    // scene_inspect
    const inspected = await call("scene_inspect", {})
    expect(inspected.text).toContain("Lantern MCP")
    expect(inspected.text).toContain("res://scenes/main.tscn")
    const insData = inspected.data as { mainScene?: string; scenes: { path: string }[]; scripts: { path: string }[] }
    expect(insData.mainScene).toBe("res://scenes/main.tscn")
    expect(insData.scenes.map((s) => s.path)).toContain("res://scenes/main.tscn")
    expect(insData.scripts.map((s) => s.path)).toContain("res://scripts/main.gd")

    // game_check (clean)
    const checked = await call("game_check", {})
    const chkData = checked.data as { ok: boolean; tables: { ok: boolean }; godot?: { ok: boolean; diagnostics: unknown[] } }
    expect(chkData.godot?.diagnostics).toEqual([])
    expect(chkData.godot?.ok).toBe(true)
    expect(chkData.tables.ok).toBe(true)
    expect(chkData.ok).toBe(true)

    // runtime_probe (headless SceneTree + watched props)
    const probed = await call("runtime_probe", {
      scene: "res://scenes/main.tscn",
      watch: { ".": ["story_path"] },
      steps: [
        { op: "wait_frames", count: 2 },
        { op: "snapshot", label: "loaded" },
      ],
    })
    const probeData = probed.data as {
      ok: boolean
      errors: string[]
      snapshots: { label: string; nodes: { path: string; class: string; text?: string; props?: Record<string, unknown> }[] }[]
    }
    expect(probeData.errors).toEqual([])
    expect(probeData.ok).toBe(true)
    expect(probeData.snapshots).toHaveLength(1)
    expect(probeData.snapshots[0]!.nodes.find((n) => n.path === ".")?.props?.story_path).toBe("res://stories/export/main.json")
    expect(probeData.snapshots[0]!.nodes.some((n) => n.path.endsWith("TitleLabel") && n.text === "Start")).toBe(true)

    // runtime_probe with screenshot writes PNG under .river/captures/probes/<timestamp>/
    const shotProbe = await call("runtime_probe", {
      scene: "res://scenes/main.tscn",
      steps: [
        { op: "wait_frames", count: 2 },
        { op: "snapshot", label: "title_shot", screenshot: true },
      ],
    })
    const shotData = shotProbe.data as {
      ok: boolean
      errors: string[]
      steps: { ok: boolean }[]
      screenshots: string[]
      outDir?: string
    }
    const nonEnvErrors = shotData.errors.filter((e) => !e.includes("shader cache folder"))
    expect(nonEnvErrors).toEqual([])
    expect(shotData.steps.every((s) => s.ok)).toBe(true)
    expect(shotData.outDir?.replace(/\\/g, "/")).toContain("/.river/captures/probes/")
    expect(shotData.screenshots).toHaveLength(1)
    expect(existsSync(shotData.screenshots[0]!)).toBe(true)

    // game_check reports GDScript errors cleanly
    writeFileSync(path.join(project.root, "scripts", "broken.gd"), "extends Node\nfunc bad(\n", "utf8")
    const badCheck = await call("game_check", {})
    const badChkData = badCheck.data as { ok: boolean; godot?: { ok: boolean; diagnostics: { file: string; severity: string }[] } }
    expect(badChkData.ok).toBe(false)
    expect(badChkData.godot?.ok).toBe(false)
    expect(badChkData.godot?.diagnostics.some((d) => d.file === "res://scripts/broken.gd" && d.severity === "error")).toBe(true)
  })

  it("game_check creates no leftover .godot/global_script_class_cache.cfg on a clean project", async () => {
    const projDir = path.join(scratch, "clean-check")
    const init = await initProject(projDir, { name: "Clean Check", template: "godot-2d" })
    await installGodotRuntime(init.root)
    const project = await loadProject(init.root)
    const tools = createRiverTools(project)
    const call = (name: string, input: unknown = {}) => tools.find((t) => t.name === name)!.handler(input)

    const cachePath = path.join(project.root, ".godot", "global_script_class_cache.cfg")
    expect(existsSync(cachePath)).toBe(false)

    const checked = await call("game_check", {})
    const chkData = checked.data as { ok: boolean; godot?: { ok: boolean; diagnostics: unknown[] } }
    expect(chkData.godot?.diagnostics).toEqual([])
    expect(chkData.godot?.ok).toBe(true)
    expect(chkData.ok).toBe(true)
    expect(existsSync(cachePath)).toBe(false)
  })
})
