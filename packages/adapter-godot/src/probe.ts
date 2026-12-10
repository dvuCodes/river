import { execFile, type ExecFileException } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

/** Absolute path to the bundled scene runtime probe script (`runtime/tools/probe.gd`). */
export const GODOT_PROBE_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "runtime", "tools", "probe.gd")

export type ProbeStep =
  | { op: "wait_frames"; count: number }
  | { op: "action_press"; action: string; strength?: number }
  | { op: "action_release"; action: string }
  | { op: "set_prop"; node: string; prop: string; value: unknown }
  | { op: "call"; node: string; method: string; args?: readonly unknown[] }
  | { op: "snapshot"; label?: string; screenshot?: boolean; watch?: Record<string, readonly string[]> }

export interface ProbeSpec {
  /** Scene resource path (`res://...tscn`). */
  scene: string
  /** Ordered probe steps to execute against the instantiated scene. */
  steps: readonly ProbeStep[]
  /** Optional nodePath -> property names to include in every snapshot. */
  watch?: Record<string, readonly string[]>
  /** Output directory for PNG screenshots when any snapshot requests `screenshot: true`. */
  outDir?: string
}

export interface ProbeOptions {
  /** Godot executable. Defaults to `process.env.GODOT_BIN`. */
  bin?: string
  /** Output directory for PNG screenshots (overrides `spec.outDir`). */
  outDir?: string
  /** Run Godot in `--headless` mode. Defaults to `true` unless a snapshot step requests `screenshot: true`. */
  headless?: boolean
  /** Timeout in seconds. Defaults to `60`. */
  timeoutS?: number
}

export interface ProbeNodeDigest {
  path: string
  name: string
  class: string
  script?: string
  visible?: boolean
  position?: [number, number]
  globalPosition?: [number, number]
  text?: string
  props?: Record<string, unknown>
}

export interface ProbeSnapshot {
  label: string
  nodes: ProbeNodeDigest[]
  screenshot?: string
}

export interface ProbeStepResult {
  index: number
  op: string
  ok: boolean
  error?: string
  value?: unknown
  returnValue?: unknown
  screenshot?: string
}

export interface ProbeResult {
  ok: boolean
  scene: string
  snapshots: ProbeSnapshot[]
  steps: ProbeStepResult[]
  warnings: string[]
  errors: string[]
  stderr: string
  stdout: string
}

const ANSI_ESCAPE = /\x1b\[[0-9;]*m/g
const GODOT_WARNING_LINE = /^(?:USER\s+)?(?:WARNING|ERROR|SCRIPT ERROR):\s*(.+)$/
const GODOT_AT_LINE = /^\s+at:\s*(.+)$/
const GODOT_GD_FRAME = /^\s+\[0\]\s*(.+)$/

const godotPath = (p: string) => p.replace(/\\/g, "/")

function extractProbeStderrIssues(stderr: string): string[] {
  if (!stderr) return []
  const lines = stderr.replace(ANSI_ESCAPE, "").split(/\r?\n/)
  const out: string[] = []
  const seen = new Set<string>()
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()
    if (!GODOT_WARNING_LINE.test(trimmed)) {
      i++
      continue
    }
    let atLoc = ""
    let gdLoc = ""
    let j = i + 1
    while (j < lines.length) {
      const next = lines[j]!
      if (!/^\s+/.test(next) || next.trim() === "") break
      const atMatch = GODOT_AT_LINE.exec(next)
      if (atMatch && !atLoc) atLoc = atMatch[1]!.trim()
      const gdMatch = GODOT_GD_FRAME.exec(next)
      if (gdMatch && !gdLoc) gdLoc = gdMatch[1]!.trim()
      j++
    }
    const loc = gdLoc || atLoc
    // Skip Godot's user://logs engine boilerplate in sandboxed environments.
    if (!trimmed.includes("user://logs") && !loc.includes("core/io/dir_access.cpp") && !loc.includes("core/io/logger.cpp")) {
      const formatted = loc ? `${trimmed} (at: ${loc})` : trimmed
      if (!seen.has(formatted)) {
        seen.add(formatted)
        out.push(formatted)
      }
    }
    i = j
  }
  return out
}

function runGodotProbe(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: ExecFileException }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        ...(err ? { error: err } : {}),
      })
    })
  })
}

interface RawProbeFile {
  ok: boolean
  scene: string
  snapshots: ProbeSnapshot[]
  steps: ProbeStepResult[]
  errors: string[]
}

/**
 * Boot a Godot scene (`res://...tscn`), execute a scripted plan of probe steps,
 * capture live `SceneTree` snapshots (and optional PNG screenshots), and return a structured `ProbeResult`.
 */
export async function probeGodotScene(
  projectRoot: string,
  spec: ProbeSpec,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const bin = options.bin ?? process.env.GODOT_BIN
  if (!bin) {
    throw new Error("river: Godot executable is required (pass options.bin or set GODOT_BIN)")
  }
  const root = path.resolve(projectRoot)
  const wantsScreenshot = spec.steps.some((s) => s.op === "snapshot" && s.screenshot === true)
  const headless = options.headless ?? !wantsScreenshot
  const timeoutMs = (options.timeoutS ?? 60) * 1000
  const outDir = options.outDir ?? spec.outDir

  if (wantsScreenshot && outDir) {
    await mkdir(path.resolve(outDir), { recursive: true })
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "river-godot-probe-"))
  try {
    const planPath = path.join(workDir, "plan.json")
    const resultPath = path.join(workDir, "result.json")
    const planPayload = {
      scene: spec.scene,
      outDir: outDir ? godotPath(path.resolve(outDir)) : "",
      watch: spec.watch ?? {},
      steps: spec.steps,
    }
    await writeFile(planPath, `${JSON.stringify(planPayload, null, 2)}\n`, "utf8")

    const args = [
      "--path",
      root,
      ...(headless ? ["--headless"] : ["--disable-vsync"]),
      "-s",
      godotPath(GODOT_PROBE_SCRIPT),
      "--",
      `--plan=${godotPath(planPath)}`,
      `--result=${godotPath(resultPath)}`,
    ]

    const run = await runGodotProbe(bin, args, timeoutMs)
    const stderrIssues = extractProbeStderrIssues(run.stderr)
    const warnings = stderrIssues.filter((w) => /^(?:USER\s+)?WARNING:/i.test(w))
    const stderrErrors = stderrIssues.filter((w) => !/^(?:USER\s+)?WARNING:/i.test(w))

    let parsed: RawProbeFile | null = null
    try {
      const rawText = await readFile(resultPath, "utf8")
      parsed = JSON.parse(rawText) as RawProbeFile
    } catch {
      parsed = null
    }

    const errors: string[] = [...(parsed?.errors ?? []), ...stderrErrors]
    if (!run.ok && errors.length === 0) {
      errors.push(
        run.error?.killed
          ? `probe timed out after ${timeoutMs / 1000}s`
          : run.error?.message ?? "Godot probe exited with non-zero status",
      )
    }
    if (!parsed && errors.length === 0) {
      errors.push("probe did not write a result file")
    }

    return {
      ok: run.ok && Boolean(parsed?.ok) && errors.length === 0,
      scene: parsed?.scene ?? spec.scene,
      snapshots: parsed?.snapshots ?? [],
      steps: parsed?.steps ?? [],
      warnings,
      errors,
      stderr: run.stderr,
      stdout: run.stdout,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}
