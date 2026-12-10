import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Project, RiverManifest, ShotDef } from "@river/core"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

/** What the fake Godot does with one run: exit code, and which shot ids it writes frames for. */
type FakeRun = { code: number; frames: Record<string, number>; stderr?: string; singleFrames?: number }

const calls: { bin: string; args: string[]; timeout: number; manifest?: unknown; manifestPath?: string }[] = []
let next: FakeRun = { code: 0, frames: {} }

vi.mock("node:child_process", () => ({
  execFile: (bin: string, args: string[], opts: { timeout: number }, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
    const manifestArg = args.find((a) => a.startsWith("--manifest="))
    if (manifestArg) {
      const manifestPath = manifestArg.slice("--manifest=".length)
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { id: string; outDir: string }[]
      calls.push({ bin, args, timeout: opts.timeout, manifest, manifestPath })
      for (const shot of manifest) {
        for (let i = 0; i < (next.frames[shot.id] ?? 0); i++) {
          writeFileSync(path.join(shot.outDir, `frame_${String(i).padStart(2, "0")}.png`), "png")
        }
      }
      setImmediate(() => {
        if (next.code === 0) cb(null, `batch_capture: ok ${manifest.length} shots\n`, next.stderr ?? "")
        else cb(Object.assign(new Error(`Command failed: exit ${next.code}`), { code: next.code }), "", next.stderr ?? "ERROR: boom")
      })
      return
    }
    calls.push({ bin, args, timeout: opts.timeout })
    const outArg = args.find((a) => a.startsWith("--out="))
    if (outArg) {
      const target = outArg.slice("--out=".length)
      const count = next.singleFrames ?? 1
      if (target.endsWith(".png")) {
        if (count > 0) writeFileSync(target, "png")
      } else {
        for (let i = 0; i < count; i++) {
          writeFileSync(`${target}_${String(i).padStart(2, "0")}.png`, "png")
        }
      }
    }
    setImmediate(() => {
      if (next.code === 0) cb(null, "capture: ok\n", next.stderr ?? "")
      else cb(Object.assign(new Error(`Command failed: exit ${next.code}`), { code: next.code }), "", next.stderr ?? "ERROR: boom")
    })
  },
}))

const {
  GODOT_BATCH_SCRIPT,
  GODOT_CAPTURE_FRAMES_SCRIPT,
  GODOT_CAPTURE_SCRIPT,
  batchTimeoutMs,
  buildBatchCaptureCommand,
  buildCaptureCommand,
  createGodotAdapter,
  extractGodotWarnings,
  godotSettings,
  resolveCaptureScript,
} = await import("../src/index")

const scratch = mkdtempSync(path.join(tmpdir(), "river-godot-batch-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

const slash = (p: string) => p.replace(/\\/g, "/")

function project(godot: Record<string, string> = {}): Project {
  const manifest = { name: "t", engine: "godot", stories: "stories", shots: [], adapter: { godot: { bin: "/opt/godot", project: "game", ...godot } } } as unknown as RiverManifest
  return { root: scratch, manifest }
}

const shot = (id: string, extra: Partial<ShotDef> = {}): ShotDef => ({ id, scene: `res://scenes/${id}.tscn`, count: 1, ...extra })

let n = 0
const outDirFor = (id: string) => path.join(scratch, `run-${n}`, id)

beforeEach(() => {
  calls.length = 0
  n++
  next = { code: 0, frames: {} }
})

describe("buildBatchCaptureCommand", () => {
  it("defaults to the bundled batch script, so a project needs no tools/ script", () => {
    expect(existsSync(GODOT_BATCH_SCRIPT)).toBe(true)
    expect(godotSettings(project()).batchScript).toBe(slash(GODOT_BATCH_SCRIPT))
    const { bin, args } = buildBatchCaptureCommand(project(), path.join(scratch, "m.json"))
    expect(bin).toBe("/opt/godot")
    expect(args).toEqual([
      "--path", path.resolve(scratch, "game"), "--disable-vsync", "-s", slash(GODOT_BATCH_SCRIPT), "--",
      `--manifest=${slash(path.join(scratch, "m.json"))}`,
    ])
  })

  it("uses adapter.godot.batchScript, with $VAR expansion", () => {
    process.env.RIVER_TEST_TOOLS = "res://tools"
    try {
      const { args } = buildBatchCaptureCommand(project({ batchScript: "$RIVER_TEST_TOOLS/batch.gd" }), "m.json")
      expect(args[args.indexOf("-s") + 1]).toBe("res://tools/batch.gd")
    } finally {
      delete process.env.RIVER_TEST_TOOLS
    }
  })

  it("batch timeout is the sum of the shots' timeouts, and at least 60 s", () => {
    expect(batchTimeoutMs([shot("a", { timeoutS: 5 })])).toBe(60_000)
    expect(batchTimeoutMs([shot("a"), shot("b", { count: 8 }), shot("c", { timeoutS: 10 })])).toBe(60_500 + 64_000 + 10_000)
  })
})

describe("captureBatch", () => {
  it("runs Godot once with a manifest of every shot, returns frames per shot and removes the manifest", async () => {
    next = { code: 0, frames: { a: 1, b: 3 } }
    const items = [
      { shot: shot("a"), outDir: outDirFor("a") },
      { shot: shot("b", { setup: "res://tools/shots/b.gd", count: 3, ticks: 2 }), outDir: outDirFor("b") },
      { shot: shot("c", { count: 2, setup: "res://tools/shots/c.gd" }), outDir: outDirFor("c") },
    ]
    next.frames.c = 2
    const out = await createGodotAdapter().captureBatch!(project(), items)

    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.bin).toBe("/opt/godot")
    expect(call.args.slice(0, 6)).toEqual(["--path", path.resolve(scratch, "game"), "--disable-vsync", "-s", slash(GODOT_BATCH_SCRIPT), "--"])
    expect(call.timeout).toBe(60_500 + 61_500 + 61_000)
    expect(path.dirname(call.manifestPath!).startsWith(slash(tmpdir()))).toBe(true)
    expect(call.manifest).toEqual([
      { id: "a", scene: "res://scenes/a.tscn", setup: "", outDir: slash(path.resolve(outDirFor("a"))), count: 1, ticks: 3 },
      { id: "b", scene: "res://scenes/b.tscn", setup: "res://tools/shots/b.gd", outDir: slash(path.resolve(outDirFor("b"))), count: 3, ticks: 2 },
      { id: "c", scene: "res://scenes/c.tscn", setup: "res://tools/shots/c.gd", outDir: slash(path.resolve(outDirFor("c"))), count: 2, ticks: 3 },
    ])
    expect(Object.keys(out)).toEqual(["a", "b", "c"])
    expect(out.a!.map((f) => path.basename(f))).toEqual(["frame_00.png"])
    expect(out.b!.map((f) => path.basename(f))).toEqual(["frame_00.png", "frame_01.png", "frame_02.png"])
    expect(existsSync(call.manifestPath!)).toBe(false)
    expect(existsSync(path.dirname(call.manifestPath!))).toBe(false)
  })

  it("throws with Godot's output when Godot fails, and still removes the manifest", async () => {
    next = { code: 1, frames: { a: 1 }, stderr: "ERROR: batch_capture: shot b cannot load scene res://scenes/b.tscn" }
    const items = [{ shot: shot("a"), outDir: outDirFor("a") }, { shot: shot("b"), outDir: outDirFor("b") }]
    const err = await createGodotAdapter().captureBatch!(project(), items).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain("Godot batch capture of 2 shots (a, b) failed")
    expect((err as Error).message).toContain("cannot load scene res://scenes/b.tscn")
    expect(existsSync(calls[0]!.manifestPath!)).toBe(false)
  })

  it("throws naming every shot that wrote no frames, and still removes the manifest", async () => {
    next = { code: 0, frames: { a: 1 } }
    const items = [{ shot: shot("a"), outDir: outDirFor("a") }, { shot: shot("b"), outDir: outDirFor("b") }, { shot: shot("c"), outDir: outDirFor("c") }]
    const err = await createGodotAdapter().captureBatch!(project(), items).catch((e: Error) => e)
    expect((err as Error).message).toMatch(/wrote no frame_NN\.png for shots b \(.*\), c \(/)
    expect(existsSync(calls[0]!.manifestPath!)).toBe(false)
  })

  it("does nothing for no shots, and rejects a bad count or missing setup for count > 1 before starting Godot", async () => {
    expect(await createGodotAdapter().captureBatch!(project(), [])).toEqual({})
    const err = await createGodotAdapter().captureBatch!(project(), [{ shot: shot("a", { count: 0 }), outDir: outDirFor("a") }]).catch((e: Error) => e)
    expect((err as Error).message).toContain("shot a has count 0")
    const setupErr = await createGodotAdapter().captureBatch!(project(), [{ shot: shot("b", { count: 3 }), outDir: outDirFor("b") }]).catch((e: Error) => e)
    expect((setupErr as Error).message).toContain("needs a setup script")
    expect(calls).toHaveLength(0)
  })

  it("creates every outDir before Godot runs", async () => {
    next = { code: 0, frames: { deep: 1 } }
    const dir = path.join(outDirFor("x"), "nested", "deep")
    mkdirSync(path.dirname(path.dirname(dir)), { recursive: true })
    await createGodotAdapter().captureBatch!(project(), [{ shot: shot("deep"), outDir: dir }])
    expect(existsSync(path.join(dir, "frame_00.png"))).toBe(true)
  })
})

describe("bundled single-shot capture fallback", () => {
  it("bundles capture.gd and capture_frames.gd and falls back when project lacks custom scripts", async () => {
    expect(existsSync(GODOT_CAPTURE_SCRIPT)).toBe(true)
    expect(existsSync(GODOT_CAPTURE_FRAMES_SCRIPT)).toBe(true)

    const emptyProj = project({ project: `empty-proj-${n}` })
    expect(buildCaptureCommand(emptyProj, shot("still"), outDirFor("still")).args).toContain("res://tools/capture.gd")
    expect(buildCaptureCommand(emptyProj, shot("still"), outDirFor("still"), { fallbackToBundled: true }).args).toContain(slash(GODOT_CAPTURE_SCRIPT))

    next = { code: 0, frames: {}, singleFrames: 1 }
    const adapter = createGodotAdapter()
    const stillFiles = await adapter.capture(emptyProj, shot("still"), outDirFor("still"))
    expect(stillFiles.map((f) => path.basename(f))).toEqual(["frame_00.png"])
    expect(calls[0]!.args[calls[0]!.args.indexOf("-s") + 1]).toBe(slash(GODOT_CAPTURE_SCRIPT))

    next = { code: 0, frames: {}, singleFrames: 3 }
    const multiFiles = await adapter.capture(emptyProj, shot("anim", { count: 3, setup: "res://tools/shots/anim.gd" }), outDirFor("anim"))
    expect(multiFiles.map((f) => path.basename(f))).toEqual(["frame_00.png", "frame_01.png", "frame_02.png"])
    expect(calls[1]!.args[calls[1]!.args.indexOf("-s") + 1]).toBe(slash(GODOT_CAPTURE_FRAMES_SCRIPT))
  })

  it("honors custom capture.gd and capture_frames.gd when present in the Godot project", async () => {
    const customRel = `custom-proj-${n}`
    const customDir = path.join(scratch, customRel)
    mkdirSync(path.join(customDir, "tools"), { recursive: true })
    writeFileSync(path.join(customDir, "tools", "capture.gd"), "extends SceneTree\n", "utf8")
    writeFileSync(path.join(customDir, "tools", "capture_frames.gd"), "extends SceneTree\n", "utf8")

    expect(resolveCaptureScript(customDir, "res://tools/capture.gd", GODOT_CAPTURE_SCRIPT)).toBe("res://tools/capture.gd")
    expect(resolveCaptureScript(customDir, "res://tools/missing.gd", GODOT_CAPTURE_SCRIPT)).toBe(slash(GODOT_CAPTURE_SCRIPT))

    const customProj = project({ project: customRel })
    next = { code: 0, frames: {}, singleFrames: 1 }
    await createGodotAdapter().capture(customProj, shot("still"), outDirFor("custom-still"))
    expect(calls[0]!.args[calls[0]!.args.indexOf("-s") + 1]).toBe("res://tools/capture.gd")

    next = { code: 0, frames: {}, singleFrames: 2 }
    await createGodotAdapter().capture(customProj, shot("anim", { count: 2, setup: "res://tools/shots/a.gd" }), outDirFor("custom-anim"))
    expect(calls[1]!.args[calls[1]!.args.indexOf("-s") + 1]).toBe("res://tools/capture_frames.gd")
  })
})

describe("extractGodotWarnings and adapter stderr warning reporting", () => {
  it("extracts deduplicated warnings and errors with GDScript or C++ source locations", () => {
    const stderr = [
      "Some benign stderr line",
      "\x1b[33mWARNING: missing texture\x1b[0m",
      "   at: push_warning (core/variant/variant_utility.cpp:1033)",
      "   GDScript backtrace (most recent call first):",
      "       [0] _ready (res://scenes/park.gd:14)",
      "       [1] _enter (res://scenes/main.gd:5)",
      "WARNING: missing texture",
      "   at: push_warning (core/variant/variant_utility.cpp:1033)",
      "   GDScript backtrace (most recent call first):",
      "       [0] _ready (res://scenes/park.gd:14)",
      "USER WARNING: fallback font used",
      "   at: _load_font (res://ui/hud.gd:42)",
      "SCRIPT ERROR: Invalid get index 'hp' (on base: 'Nil').",
      "   at: _process (res://player.gd:88)",
      "ERROR: Standalone error without location",
    ].join("\r\n")

    expect(extractGodotWarnings(stderr)).toEqual([
      "WARNING: missing texture (at: _ready (res://scenes/park.gd:14))",
      "USER WARNING: fallback font used (at: _load_font (res://ui/hud.gd:42))",
      "SCRIPT ERROR: Invalid get index 'hp' (on base: 'Nil'). (at: _process (res://player.gd:88))",
      "ERROR: Standalone error without location",
    ])
    expect(extractGodotWarnings("")).toEqual([])
    expect(extractGodotWarnings("Godot Engine v4.7.2\nAll good\n")).toEqual([])
  })

  it("surfaces stderr warnings via lastWarnings and onWarnings on capture and captureBatch", async () => {
    const events: { shotIds: string[]; warnings: string[]; stderr: string }[] = []
    const adapter = createGodotAdapter({ onWarnings: (e) => events.push(e) })

    next = {
      code: 0,
      frames: {},
      singleFrames: 1,
      stderr: "WARNING: shader fallback\n   at: _ready (res://scenes/a.gd:7)\n",
    }
    await adapter.capture(project(), shot("a"), outDirFor("warn-a"))
    expect(adapter.lastWarnings).toEqual(["WARNING: shader fallback (at: _ready (res://scenes/a.gd:7))"])
    expect(events).toHaveLength(1)
    expect(events[0]!.shotIds).toEqual(["a"])

    next = {
      code: 0,
      frames: { a: 1, b: 1 },
      stderr: "SCRIPT ERROR: Nil access\n   at: _process (res://scenes/b.gd:19)\n",
    }
    await adapter.captureBatch!(project(), [
      { shot: shot("a"), outDir: outDirFor("wb-a") },
      { shot: shot("b"), outDir: outDirFor("wb-b") },
    ])
    expect(adapter.lastWarnings).toEqual(["SCRIPT ERROR: Nil access (at: _process (res://scenes/b.gd:19))"])
    expect(events).toHaveLength(2)
    expect(events[1]!.shotIds).toEqual(["a", "b"])

    next = { code: 0, frames: {}, singleFrames: 1, stderr: "" }
    await adapter.capture(project(), shot("clean"), outDirFor("clean"))
    expect(adapter.lastWarnings).toEqual([])
    expect(events).toHaveLength(2)
  })
})
