import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { addThread, ensureBoard, loadProject, promoteThreadToBoardMark, saveMark } from "@river/core"
import { run } from "../src/run"

const GODOT_BIN = process.env.GODOT_BIN

function sink() {
  let text = ""
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += String(chunk)
      cb()
    },
  })
  return { stream, text: () => text }
}

async function cli(args: string[], cwd?: string) {
  const out = sink()
  const err = sink()
  const code = await run(args, { stdout: out.stream, stderr: err.stream, ...(cwd ? { cwd } : {}) })
  return { code, out: out.text(), err: err.text() }
}

describe("CLI init, tables check, and review unified", () => {
  let scratch: string
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "river-cli-w3a-"))
  })
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  })

  it("river init scaffolds godot-2d (with addons/river/), web-canvas, and story-only templates", async () => {
    const godotDir = path.join(scratch, "lantern-godot")
    const rGodot = await cli(["init", godotDir, "--name", "Lantern Gate", "--template", "godot-2d", "--json"])
    expect(rGodot.code).toBe(0)
    const godotPayload = JSON.parse(rGodot.out) as { root: string; name: string; template: string; files: string[] }
    expect(godotPayload.name).toBe("Lantern Gate")
    expect(godotPayload.template).toBe("godot-2d")
    expect(godotPayload.files).toEqual(
      expect.arrayContaining([
        "river.json",
        "project.godot",
        "scenes/main.tscn",
        "scripts/main.gd",
        "stories/main.twee",
        "stories/state.json",
        "addons/river/river_story.gd",
        "addons/river/river_runner.gd",
      ]),
    )
    expect(existsSync(path.join(godotDir, "addons/river/river_story.gd"))).toBe(true)
    expect(existsSync(path.join(godotDir, "addons/river/river_runner.gd"))).toBe(true)
    expect(existsSync(path.join(godotDir, "addons/river/river_bridge.gd"))).toBe(true)

    // Refuses to overwrite existing river.json without --force, succeeds with --force
    const rDup = await cli(["init", godotDir, "--name", "Lantern Gate", "--template", "godot-2d"])
    expect(rDup.code).toBe(1)
    expect(rDup.err).toContain("already exists")
    const rForce = await cli(["init", godotDir, "--name", "Lantern Gate 2", "--template", "godot-2d", "--force"])
    expect(rForce.code).toBe(0)
    expect(rForce.out).toContain("initialized Lantern Gate 2 (godot-2d)")

    // web-canvas template
    const webDir = path.join(scratch, "canvas-quest")
    const rWeb = await cli(["init", webDir, "--name", "Canvas Quest", "--template", "web-canvas", "--json"])
    expect(rWeb.code).toBe(0)
    const webPayload = JSON.parse(rWeb.out) as { template: string; files: string[] }
    expect(webPayload.template).toBe("web-canvas")
    expect(webPayload.files).toEqual(expect.arrayContaining(["river.json", "index.html", "game.js", "stories/main.twee"]))
    expect(existsSync(path.join(webDir, "addons/river"))).toBe(false)

    // story-only template
    const storyDir = path.join(scratch, "quiet-ink")
    const rStory = await cli(["init", storyDir, "--name", "Quiet Ink", "--template", "story-only", "--json"])
    expect(rStory.code).toBe(0)
    const storyPayload = JSON.parse(rStory.out) as { template: string; files: string[] }
    expect(storyPayload.template).toBe("story-only")
    expect(storyPayload.files).toEqual(expect.arrayContaining(["river.json", "stories/main.twee", "stories/state.json"]))
    expect(existsSync(path.join(storyDir, "project.godot"))).toBe(false)

    // Every scaffolded project passes river lint cleanly
    for (const dir of [godotDir, webDir, storyDir]) {
      const lintRes = await cli(["lint", dir])
      expect(lintRes.code).toBe(0)
    }

    // Usage errors for missing --name or bad --template
    expect((await cli(["init", path.join(scratch, "no-name")])).code).toBe(2)
    expect((await cli(["init", path.join(scratch, "bad-tpl"), "--name", "X", "--template", "unity"])).code).toBe(2)
  })

  it("river tables check validates data/tables/*.json and exits 1 on errors", async () => {
    const dir = path.join(scratch, "tables-proj")
    expect((await cli(["init", dir, "--name", "Tables", "--template", "story-only"])).code).toBe(0)

    // Passes when data/tables does not exist
    const emptyRes = await cli(["tables", "check", dir, "--json"])
    expect(emptyRes.code).toBe(0)
    expect(JSON.parse(emptyRes.out)).toEqual({ ok: true, diagnostics: [] })

    // Valid table passes
    mkdirSync(path.join(dir, "data", "tables"), { recursive: true })
    writeFileSync(
      path.join(dir, "data", "tables", "items.json"),
      JSON.stringify(
        {
          schema: {
            label: { type: "string", required: true },
            weight: { type: "int", min: 0, max: 10 },
            rarity: { type: "enum", values: ["common", "rare"] },
          },
          rows: [
            { id: "key", label: "Brass Key", weight: 1, rarity: "common" },
            { id: "lantern", label: "Lantern", weight: 3, rarity: "rare" },
          ],
        },
        null,
        2,
      ),
      "utf8",
    )
    const okRes = await cli(["tables", "check", dir])
    expect(okRes.code).toBe(0)
    expect(okRes.out).toContain("tables check: ok")

    // Invalid table fails with exit code 1
    writeFileSync(
      path.join(dir, "data", "tables", "items.json"),
      JSON.stringify(
        {
          schema: {
            label: { type: "string", required: true },
            weight: { type: "int", min: 0, max: 10 },
            rarity: { type: "enum", values: ["common", "rare"] },
          },
          rows: [
            { id: "key", weight: 25, rarity: "legendary" },
            { id: "key", label: "Duplicate", weight: 1, rarity: "common" },
          ],
        },
        null,
        2,
      ),
      "utf8",
    )
    const badRes = await cli(["tables", "check", dir, "--json"])
    expect(badRes.code).toBe(1)
    const badData = JSON.parse(badRes.out) as { ok: boolean; diagnostics: { code: string }[] }
    expect(badData.ok).toBe(false)
    expect(badData.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(["table-required", "table-bounds", "table-enum", "table-duplicate-id"]),
    )

    const badText = await cli(["tables", "check", dir])
    expect(badText.code).toBe(1)
    expect(badText.out).toContain("tables check: failed")
  })

  it("river review unified merges Frames review threads and Canvas board marks chronologically", async () => {
    const dir = path.join(scratch, "review-proj")
    expect((await cli(["init", dir, "--name", "Review Test", "--template", "story-only"])).code).toBe(0)

    const emptyRes = await cli(["review", "unified", dir])
    expect(emptyRes.code).toBe(0)
    expect(emptyRes.out).toContain("no review threads or board marks")

    const project = await loadProject(dir)
    const thread = await addThread(project, { shotId: "title", rev: "rev1", frame: 0 }, "you", "Brighten the lantern glow")
    await ensureBoard(project.root, "main")
    const mark = await saveMark(project.root, "main", {
      shape: "pin",
      path: [10, 10],
      anchors: [],
      thread: [{ by: "you", at: new Date().toISOString(), text: "Check courtyard pacing" }],
      madeBy: "you",
    })
    const promoted = await promoteThreadToBoardMark(project, "main", "title", thread.id)

    const jsonRes = await cli(["review", "unified", dir, "--json"])
    expect(jsonRes.code).toBe(0)
    const { items } = JSON.parse(jsonRes.out) as {
      items: { source: string; id: string; summary: string; promotedFromThreadId?: string }[]
    }
    expect(items).toHaveLength(3)
    expect(items.some((i) => i.source === "thread" && i.id === thread.id && i.summary === "Brighten the lantern glow")).toBe(true)
    expect(items.some((i) => i.source === "mark" && i.id === mark.id && i.summary === "Check courtyard pacing")).toBe(true)
    expect(items.some((i) => i.source === "mark" && i.id === promoted.mark.id && i.promotedFromThreadId === thread.id)).toBe(true)

    const textRes = await cli(["review", "unified", dir])
    expect(textRes.code).toBe(0)
    expect(textRes.out).toContain(`[thread] ${thread.id}`)
    expect(textRes.out).toContain(`[mark] ${mark.id}`)
    expect(textRes.out).toContain(`promoted from ${thread.id}`)
  })
})

describe.skipIf(!GODOT_BIN)("CLI godot inspect, check, and probe (GODOT_BIN)", { timeout: 90_000 }, () => {
  let scratch: string
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "river-cli-godot-"))
  })
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  })

  it("river init --template godot-2d passes river godot inspect, river godot check, and river godot probe", async () => {
    const dir = path.join(scratch, "starter-godot")
    const initRes = await cli(["init", dir, "--name", "Starter Godot", "--template", "godot-2d", "--json"])
    expect(initRes.code).toBe(0)

    const exportRes = await cli(["export", dir])
    expect(exportRes.code).toBe(0)

    const captureRes = await cli(["capture", dir, "title"])
    expect(captureRes.code).toBe(0)
    expect(captureRes.out).toContain("captured title")

    const inspectRes = await cli(["godot", "inspect", dir, "--json"])
    expect(inspectRes.code).toBe(0)
    const inspected = JSON.parse(inspectRes.out) as {
      applicationName?: string
      mainScene?: string
      scenes: { path: string }[]
      scripts: { path: string; className?: string }[]
    }
    expect(inspected.applicationName).toBe("Starter Godot")
    expect(inspected.mainScene).toBe("res://scenes/main.tscn")
    expect(inspected.scenes.map((s) => s.path)).toContain("res://scenes/main.tscn")
    expect(inspected.scripts.map((s) => s.path)).toEqual(
      expect.arrayContaining(["res://scripts/main.gd", "res://addons/river/river_story.gd", "res://addons/river/river_runner.gd"]),
    )

    const checkRes = await cli(["godot", "check", dir, "--json"])
    const checked = JSON.parse(checkRes.out) as { ok: boolean; checked: string[]; diagnostics: unknown[] }
    expect(checked.diagnostics).toEqual([])
    expect(checked.ok).toBe(true)
    expect(checkRes.code).toBe(0)
    expect(checked.checked).toContain("res://scripts/main.gd")

    const steps = JSON.stringify([
      { op: "wait_frames", count: 2 },
      { op: "snapshot", label: "boot" },
    ])
    const probeRes = await cli(["godot", "probe", dir, "--scene", "res://scenes/main.tscn", "--steps", steps, "--json"])
    const probed = JSON.parse(probeRes.out) as {
      ok: boolean
      errors: string[]
      snapshots: { label: string; nodes: { path: string; class: string; text?: string }[] }[]
    }
    expect(probed.errors).toEqual([])
    expect(probed.ok).toBe(true)
    expect(probeRes.code).toBe(0)
    expect(probed.snapshots).toHaveLength(1)
    expect(probed.snapshots[0]!.nodes.some((n) => n.path === "." && n.class === "Control")).toBe(true)
    expect(probed.snapshots[0]!.nodes.some((n) => n.path.endsWith("TitleLabel") && n.text === "Start")).toBe(true)

    // Breaking a script causes river godot check to exit 1
    writeFileSync(path.join(dir, "scripts", "broken.gd"), "extends Node\nfunc bad(\n", "utf8")
    const badCheck = await cli(["godot", "check", dir, "--json"])
    expect(badCheck.code).toBe(1)
    const badParsed = JSON.parse(badCheck.out) as { ok: boolean; diagnostics: { file: string; severity: string }[] }
    expect(badParsed.ok).toBe(false)
    expect(badParsed.diagnostics.some((d) => d.file === "res://scripts/broken.gd" && d.severity === "error")).toBe(true)
  })
})
