import { execFile, type ExecFileException } from "node:child_process"
import { access, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { inspectGodotProject } from "./inspect"

export interface GodotDiagnostic {
  file: string
  line: number
  column?: number
  severity: "error" | "warning"
  message: string
}

export interface CheckGodotProjectOptions {
  /** Godot executable. Defaults to `process.env.GODOT_BIN`. */
  bin?: string
  /** Specific scripts to check (`res://...`, project-relative, or absolute paths). Defaults to all `.gd` files in the project. */
  scripts?: readonly string[]
  /** Include `.gd` files inside `addons/` when scanning the project. Defaults to `false`. */
  includeAddons?: boolean
  /** Timeout per script invocation in seconds. Defaults to `30`. */
  timeoutS?: number
  /** Clean up `.godot/global_script_class_cache.cfg` after checking when this call created it. Defaults to `false`. */
  cleanupCache?: boolean
}

export interface GodotClassCacheHandle {
  /** True when `.godot/global_script_class_cache.cfg` did not exist before `ensureGodotClassCache` ran and was created by it. */
  created: boolean
  /** Undo any file write made by `ensureGodotClassCache` (idempotent). */
  cleanup(): Promise<void>
}

export interface GodotCheckResult {
  ok: boolean
  checked: string[]
  diagnostics: GodotDiagnostic[]
}

const ANSI_ESCAPE = /\x1b\[[0-9;]*m/g
const IGNORED_DIRS = new Set([".godot", ".git", ".import", "node_modules"])
const HEADER_LINE = /^(?:USER\s+)?(SCRIPT\s+ERROR|SCRIPT\s+WARNING|ERROR|WARNING):\s*(.+)$/
const AT_RES_LOC = /\((res:\/\/[^():]+):(\d+)(?::(\d+))?\)/
const AT_CPP_LOC = /\(([^():]+\.(?:cpp|h|hpp)):(\d+)\)/
const INLINE_RES_LINE = /^(res:\/\/[^:\s]+):(\d+)(?::(\d+))?\s*-\s*(.+)$/

function isEngineLogBoilerplate(message: string, atLine: string): boolean {
  if (message.includes("user://logs")) return true
  if (atLine.includes("core/io/dir_access.cpp") || atLine.includes("core/io/logger.cpp")) return true
  return false
}

function isScriptLoadWrapper(message: string, atLine: string): boolean {
  return message.startsWith("Failed to load script ") && atLine.includes("gdscript_resource_format.cpp")
}

/** Parse Godot stderr/stdout text into structured `GodotDiagnostic` records. */
export function parseGodotDiagnostics(output: string, fallbackFile?: string): GodotDiagnostic[] {
  if (!output) return []
  const lines = output.replace(ANSI_ESCAPE, "").split(/\r?\n/)
  const diagnostics: GodotDiagnostic[] = []
  const fallbackErrors: GodotDiagnostic[] = []
  const seen = new Set<string>()

  const pushUnique = (list: GodotDiagnostic[], diag: GodotDiagnostic) => {
    const key = `${diag.severity}|${diag.file}|${diag.line}|${diag.column ?? ""}|${diag.message}`
    if (seen.has(key)) return
    seen.add(key)
    list.push(diag)
  }

  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i]!.trim()

    const inlineMatch = INLINE_RES_LINE.exec(trimmed)
    if (inlineMatch) {
      const file = inlineMatch[1]!
      const line = Number.parseInt(inlineMatch[2]!, 10)
      const column = inlineMatch[3] ? Number.parseInt(inlineMatch[3], 10) : undefined
      const msg = inlineMatch[4]!.trim()
      const severity: "error" | "warning" = /warning/i.test(msg) && !/treated as error/i.test(msg) ? "warning" : "error"
      pushUnique(diagnostics, {
        file,
        line,
        ...(column !== undefined ? { column } : {}),
        severity,
        message: msg,
      })
      i++
      continue
    }

    const headerMatch = HEADER_LINE.exec(trimmed)
    if (!headerMatch) {
      i++
      continue
    }

    const kind = headerMatch[1]!
    const message = headerMatch[2]!.trim()
    const severity: "error" | "warning" = kind.includes("WARNING") ? "warning" : "error"

    let atBlock = ""
    let resFile: string | undefined
    let resLine: number | undefined
    let resCol: number | undefined
    let isCppOnly = false

    let j = i + 1
    while (j < lines.length) {
      const next = lines[j]!
      if (!/^\s+/.test(next) || next.trim() === "") break
      atBlock += `${next}\n`
      if (resFile === undefined) {
        const resMatch = AT_RES_LOC.exec(next)
        if (resMatch) {
          resFile = resMatch[1]!
          resLine = Number.parseInt(resMatch[2]!, 10)
          resCol = resMatch[3] ? Number.parseInt(resMatch[3], 10) : undefined
        } else if (AT_CPP_LOC.test(next)) {
          isCppOnly = true
        }
      }
      j++
    }

    i = j

    if (isEngineLogBoilerplate(message, atBlock)) continue
    if (isScriptLoadWrapper(message, atBlock)) {
      if (fallbackFile) {
        pushUnique(fallbackErrors, { file: fallbackFile, line: 1, severity: "error", message })
      }
      continue
    }

    if (resFile !== undefined && resLine !== undefined) {
      pushUnique(diagnostics, {
        file: resFile,
        line: resLine,
        ...(resCol !== undefined ? { column: resCol } : {}),
        severity,
        message,
      })
    } else if (!isCppOnly && fallbackFile) {
      pushUnique(fallbackErrors, { file: fallbackFile, line: 1, severity, message })
    }
  }

  if (diagnostics.length > 0) return diagnostics
  return fallbackErrors
}

async function discoverGdScripts(root: string, includeAddons: boolean): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        if (!includeAddons && dir === root && entry.name === "addons") continue
        await walk(path.join(dir, entry.name))
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gd")) {
        const rel = path.relative(root, path.join(dir, entry.name)).replace(/\\/g, "/")
        found.push(`res://${rel}`)
      }
    }
  }
  await walk(root)
  found.sort((a, b) => a.localeCompare(b))
  return found
}

function normalizeResScriptPath(projectRoot: string, input: string): string {
  const trimmed = input.trim()
  if (trimmed.startsWith("res://")) return trimmed.replace(/\\/g, "/")
  if (path.isAbsolute(trimmed)) {
    const rel = path.relative(projectRoot, trimmed).replace(/\\/g, "/")
    return `res://${rel}`
  }
  const clean = trimmed.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "")
  return `res://${clean}`
}

function runGodotCheck(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: ExecFileException }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        ...(err ? { error: err } : {}),
      })
    })
  })
}

/**
 * Ensure `.godot/global_script_class_cache.cfg` lists every `class_name` script in `projectRoot`
 * so headless Godot `--check-only` and `probe.gd` can resolve project/addon `class_name` types
 * even before the Godot editor has been opened.
 */
export async function ensureGodotClassCache(projectRoot: string): Promise<GodotClassCacheHandle> {
  const noop: GodotClassCacheHandle = { created: false, cleanup: async () => {} }
  const inspection = await inspectGodotProject(projectRoot)
  const entries = inspection.scripts
    .filter((s): s is typeof s & { className: string } => Boolean(s.className))
    .sort((a, b) => a.className.localeCompare(b.className))
  if (entries.length === 0) return noop

  const dotGodotDir = path.join(projectRoot, ".godot")
  const cachePath = path.join(dotGodotDir, "global_script_class_cache.cfg")
  const dotGodotExisted = await access(dotGodotDir).then(
    () => true,
    () => false,
  )
  let previousContent: string | null = null
  try {
    previousContent = await readFile(cachePath, "utf8")
  } catch {
    previousContent = null
  }
  if (
    previousContent !== null &&
    entries.every(
      (e) =>
        previousContent!.includes(`&${JSON.stringify(e.className)}`) &&
        previousContent!.includes(JSON.stringify(e.path)),
    )
  ) {
    return noop
  }

  const body = entries
    .map((e) =>
      [
        "{",
        `"base": &${JSON.stringify(e.extends ?? "RefCounted")},`,
        `"class": &${JSON.stringify(e.className)},`,
        `"icon": "",`,
        `"is_abstract": false,`,
        `"is_tool": ${e.isTool ? "true" : "false"},`,
        `"language": &"GDScript",`,
        `"path": ${JSON.stringify(e.path)}`,
        "}",
      ].join("\n"),
    )
    .join(", ")
  await mkdir(dotGodotDir, { recursive: true })
  await writeFile(cachePath, `list=[${body}]\n`, "utf8")

  const created = previousContent === null
  let cleaned = false
  return {
    created,
    async cleanup() {
      if (cleaned) return
      cleaned = true
      if (created) {
        await rm(cachePath, { force: true })
        if (!dotGodotExisted) {
          await rmdir(dotGodotDir).catch(() => {})
        }
      } else if (previousContent !== null) {
        await writeFile(cachePath, previousContent, "utf8")
      }
    },
  }
}

/**
 * Run headless Godot `--check-only --script` across project `.gd` files (or specified scripts)
 * and return structured diagnostics.
 */
export async function checkGodotProject(
  projectRoot: string,
  options: CheckGodotProjectOptions = {},
): Promise<GodotCheckResult> {
  const bin = options.bin ?? process.env.GODOT_BIN
  if (!bin) {
    throw new Error("river: Godot executable is required (pass options.bin or set GODOT_BIN)")
  }
  const root = path.resolve(projectRoot)
  const cache = await ensureGodotClassCache(root)
  try {
    const includeAddons = options.includeAddons ?? false
    const timeoutMs = (options.timeoutS ?? 30) * 1000

    const scripts = options.scripts
      ? options.scripts.map((s) => normalizeResScriptPath(root, s))
      : await discoverGdScripts(root, includeAddons)

    const checked: string[] = []
    const diagnostics: GodotDiagnostic[] = []
    let allOk = true

    for (const resPath of scripts) {
      checked.push(resPath)
      const args = ["--headless", "--path", root, "--check-only", "--script", resPath]
      const result = await runGodotCheck(bin, args, timeoutMs)
      const parsed = parseGodotDiagnostics(`${result.stderr}\n${result.stdout}`, resPath)
      diagnostics.push(...parsed)

      if (!result.ok) {
        allOk = false
        if (!parsed.some((d) => d.severity === "error")) {
          const msg = result.error?.killed
            ? `Godot check timed out after ${timeoutMs / 1000}s`
            : result.error?.message ?? "Godot check failed"
          diagnostics.push({ file: resPath, line: 1, severity: "error", message: msg })
        }
      } else if (parsed.some((d) => d.severity === "error")) {
        allOk = false
      }
    }

    return { ok: allOk, checked, diagnostics }
  } finally {
    if (options.cleanupCache) {
      await cache.cleanup()
    }
  }
}
