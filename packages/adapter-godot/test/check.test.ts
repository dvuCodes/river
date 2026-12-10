import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { checkGodotProject, ensureGodotClassCache, parseGodotDiagnostics } from "../src/check"

const bin = process.env.GODOT_BIN
const scratch = mkdtempSync(path.join(tmpdir(), "river-godot-check-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

const MINIMAL_PROJECT = [
  "config_version=5",
  "",
  "[application]",
  'config/name="check-test"',
  "",
  "[debug]",
  "file_logging/enable_file_logging=false",
  "file_logging/enable_file_logging.pc=false",
  "",
].join("\n")

describe("parseGodotDiagnostics", () => {
  it("extracts script errors and warnings with file, line, optional column, and ignores log boilerplate", () => {
    const sample = [
      "ERROR: Could not create directory: 'user://logs'.",
      "   at: make_dir_recursive (core/io/dir_access.cpp:179)",
      'SCRIPT ERROR: Parse Error: Expected expression for variable initial value after "=".',
      "   at: GDScript::reload (res://scripts/broken.gd:7)",
      "WARNING: Unused variable 'temp'.",
      "   at: GDScript::reload (res://scripts/broken.gd:12:5)",
      'ERROR: Failed to load script "res://scripts/broken.gd" with error "Parse error".',
      "   at: load (modules/gdscript/gdscript_resource_format.cpp:46)",
    ].join("\n")

    expect(parseGodotDiagnostics(sample, "res://scripts/broken.gd")).toEqual([
      {
        file: "res://scripts/broken.gd",
        line: 7,
        severity: "error",
        message: 'Parse Error: Expected expression for variable initial value after "=".',
      },
      {
        file: "res://scripts/broken.gd",
        line: 12,
        column: 5,
        severity: "warning",
        message: "Unused variable 'temp'.",
      },
    ])
  })
})

describe("ensureGodotClassCache", () => {
  it("reports created: true and removes the generated cache file (and empty .godot dir) on cleanup()", async () => {
    const dir = path.join(scratch, "cache-cleanup-unit")
    mkdirSync(path.join(dir, "scripts"), { recursive: true })
    writeFileSync(path.join(dir, "project.godot"), MINIMAL_PROJECT, "utf8")
    writeFileSync(path.join(dir, "scripts", "hero.gd"), "class_name HeroActor\nextends Node2D\n", "utf8")

    const cachePath = path.join(dir, ".godot", "global_script_class_cache.cfg")
    expect(existsSync(cachePath)).toBe(false)

    const handle = await ensureGodotClassCache(dir)
    expect(handle.created).toBe(true)
    expect(existsSync(cachePath)).toBe(true)
    expect(readFileSync(cachePath, "utf8")).toContain('&"HeroActor"')

    // Second call sees existing complete cache and reports created: false.
    const second = await ensureGodotClassCache(dir)
    expect(second.created).toBe(false)
    await second.cleanup()
    expect(existsSync(cachePath)).toBe(true)

    // First handle's cleanup removes the cache file and empty .godot directory.
    await handle.cleanup()
    expect(existsSync(cachePath)).toBe(false)
    expect(existsSync(path.join(dir, ".godot"))).toBe(false)
  })
})

describe.skipIf(!bin)("checkGodotProject (GODOT_BIN)", { timeout: 60_000 }, () => {
  it("passes on valid GDScript and skips addons by default", async () => {
    const dir = path.join(scratch, "valid-project")
    mkdirSync(path.join(dir, "scripts"), { recursive: true })
    mkdirSync(path.join(dir, "addons", "thirdparty"), { recursive: true })
    writeFileSync(path.join(dir, "project.godot"), MINIMAL_PROJECT, "utf8")
    writeFileSync(
      path.join(dir, "scripts", "player.gd"),
      "extends Node2D\n\nvar speed: float = 120.0\n\nfunc _ready() -> void:\n\tspeed += 1.0\n",
      "utf8",
    )
    // Broken addon script should be skipped when includeAddons is false.
    writeFileSync(path.join(dir, "addons", "thirdparty", "broken.gd"), "extends Node\nfunc bad(\n", "utf8")

    const res = await checkGodotProject(dir, { bin: bin! })
    expect(res.ok).toBe(true)
    expect(res.checked).toEqual(["res://scripts/player.gd"])
    expect(res.diagnostics).toEqual([])

    const withAddons = await checkGodotProject(dir, { bin: bin!, includeAddons: true })
    expect(withAddons.ok).toBe(false)
    expect(withAddons.checked).toEqual(["res://addons/thirdparty/broken.gd", "res://scripts/player.gd"])
    expect(withAddons.diagnostics.some((d) => d.file === "res://addons/thirdparty/broken.gd" && d.severity === "error")).toBe(true)
  })

  it("catches a real GDScript syntax error with file and line number", async () => {
    const dir = path.join(scratch, "broken-project")
    mkdirSync(path.join(dir, "scripts"), { recursive: true })
    writeFileSync(path.join(dir, "project.godot"), MINIMAL_PROJECT, "utf8")
    writeFileSync(
      path.join(dir, "scripts", "bad.gd"),
      [
        "extends Node",
        "",
        "func _ready() -> void:",
        "\tvar broken = ",
        "",
      ].join("\n"),
      "utf8",
    )

    const res = await checkGodotProject(dir, { bin: bin!, scripts: ["scripts/bad.gd"] })
    expect(res.ok).toBe(false)
    expect(res.checked).toEqual(["res://scripts/bad.gd"])
    expect(res.diagnostics.length).toBeGreaterThanOrEqual(1)
    const err = res.diagnostics.find((d) => d.severity === "error")
    expect(err).toBeDefined()
    expect(err?.file).toBe("res://scripts/bad.gd")
    expect(err?.line).toBe(4)
    expect(err?.message.length).toBeGreaterThan(0)
  })

  it("cleanupCache: true leaves no .godot/global_script_class_cache.cfg after checking class_name scripts", async () => {
    const dir = path.join(scratch, "cleanup-cache-live")
    mkdirSync(path.join(dir, "scripts"), { recursive: true })
    writeFileSync(path.join(dir, "project.godot"), MINIMAL_PROJECT, "utf8")
    writeFileSync(path.join(dir, "scripts", "counter.gd"), "class_name LiveCounter\nextends RefCounted\nvar n: int = 0\n", "utf8")
    writeFileSync(
      path.join(dir, "scripts", "user.gd"),
      "extends Node\n\nfunc _ready() -> void:\n\tvar c: LiveCounter = LiveCounter.new()\n\tc.n += 1\n",
      "utf8",
    )

    const cachePath = path.join(dir, ".godot", "global_script_class_cache.cfg")
    expect(existsSync(cachePath)).toBe(false)

    const res = await checkGodotProject(dir, { bin: bin!, cleanupCache: true })
    expect(res.diagnostics).toEqual([])
    expect(res.ok).toBe(true)
    expect(existsSync(cachePath)).toBe(false)
  })
})
