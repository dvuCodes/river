/**
 * concept_request and writing_request start a River job in its own detached process (`river job start`,
 * `river write-job start`), so the MCP call returns in seconds and the job outlives this server. That
 * process owns the job: it writes the job's heartbeat (.river/jobs/<id>/owner.json), so recoverJobs
 * elsewhere leaves it alone, and once it is gone recoverJobs fails the job. Its output goes to
 * .river/logs/<job>.log.
 */
import { spawn } from "node:child_process"
import { existsSync, openSync, closeSync } from "node:fs"
import { mkdir, readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type {
  AssetCategory,
  AssetOutputFormat,
  ImageAspectRatio,
  ImageBackground,
  ImageSizePreset,
  SceneLightingMode,
  SceneReflectionMode,
  SceneShadowMode,
} from "@river/core"

export interface JobLaunch {
  root: string
  board: string
  markId: string
  /** The id the job gets, chosen by the caller so it can be returned at once. */
  jobId: string
  /** Who asks: the server's author. A mark another agent holds is refused. */
  by: string
  backend: "claude-code" | "api-key"
  model: string
}

export interface AssetJobLaunch {
  root: string
  board: string
  markId: string
  jobId: string
  by: string
  provider?: string
  model?: string
  count?: number
  aspectRatio?: ImageAspectRatio
  size?: ImageSizePreset
  background?: ImageBackground
  format?: AssetOutputFormat
  category?: AssetCategory
  palette?: string[]
  outlineColor?: string
  fontFamily?: string
  typographyStyle?: string
  lighting?: SceneLightingMode
  shadows?: SceneShadowMode
  reflections?: SceneReflectionMode
  surfaceConformance?: boolean
  atmosphere?: string
  targetDir?: string
  baseUrl?: string
  apiMode?: "interactions" | "generateContent"
}

export type AssetStudioSubcommand = "list" | "show" | "generate" | "edit-svg" | "save"
export type AudioCliSubcommand = "providers" | "generate"

/** Runs `river asset-studio <subcommand> --root=... --json ...` and returns the parsed JSON payload. */
export type AssetStudioRunner = (
  root: string,
  subcommand: AssetStudioSubcommand,
  args: readonly string[],
) => Promise<unknown>

/** Runs `river audio <subcommand> --root=... --json ...` and returns the parsed JSON payload. */
export type AudioCliRunner = (
  root: string,
  subcommand: AudioCliSubcommand,
  args: readonly string[],
) => Promise<unknown>

/** Starts the job and resolves once its file exists. Throws, with the runner's output, when it could not start. */
export type JobLauncher = (launch: JobLaunch) => Promise<{ log: string }>
export type AssetJobLauncher = (launch: AssetJobLaunch) => Promise<{ log: string }>

const START_WAIT_MS = 45_000

/** packages/cli/src/main.ts, found from this file, run with this Node and the tsx loader. */
export function cliEntryPath(): string {
  return fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url))
}

/** The tsx loader as a file URL found from this file: the runner's cwd is the game folder, where a bare "tsx" does not resolve. */
const tsxLoader = () => pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href

const jobFile = (root: string, jobId: string) => path.join(root, ".river", "jobs", `${jobId}.json`)

/** Run `river <command...> --root=... --job=<id> ...` as a detached process that survives this server. */
async function launchJob(
  root: string,
  jobId: string,
  command: readonly string[],
  values: Record<string, string>,
  noun: string,
  boolFlags: readonly string[] = [],
): Promise<{ log: string }> {
  const log = path.join(root, ".river", "logs", `${jobId}.log`)
  await mkdir(path.dirname(log), { recursive: true })
  const out = openSync(log, "a")
  // --name=value throughout: a board or mark id may start with "-", which the runner's strict parseArgs would refuse as a flag.
  const args = [
    "--import",
    tsxLoader(),
    cliEntryPath(),
    ...command,
    ...Object.entries(values).map(([name, value]) => `--${name}=${value}`),
    ...boolFlags.map((flag) => `--${flag}`),
  ]
  const child = spawn(process.execPath, args, { cwd: root, detached: true, stdio: ["ignore", out, out], windowsHide: true })
  closeSync(out)
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code))
    child.once("error", () => resolve(-1))
  })
  child.unref()
  const until = Date.now() + START_WAIT_MS
  while (Date.now() < until) {
    if (existsSync(jobFile(root, jobId))) return { log }
    const code = await Promise.race([exited, new Promise<"wait">((r) => setTimeout(() => r("wait"), 100))])
    if (code !== "wait") {
      if (existsSync(jobFile(root, jobId))) return { log }
      const text = (await readFile(log, "utf8").catch(() => "")).trim().split("\n").slice(-12).join("\n")
      throw new Error(`river: the ${noun} job did not start (exit ${code}):\n${text || "(no output)"}`)
    }
  }
  throw new Error(`river: the ${noun} job runner has not started job ${jobId} after ${START_WAIT_MS / 1000} s; see ${log}`)
}

const jobFlags = (l: JobLaunch) => ({
  root: l.root,
  board: l.board,
  mark: l.markId,
  job: l.jobId,
  by: l.by,
  backend: l.backend,
  model: l.model,
})

/** The default launcher of concept_request: `river job start --job <id>`. */
export function launchConceptJob(l: JobLaunch): Promise<{ log: string }> {
  return launchJob(l.root, l.jobId, ["job", "start"], jobFlags(l), "concept")
}

/** The default launcher of writing_request: `river write-job start --job <id>`. */
export function launchWritingJob(l: JobLaunch): Promise<{ log: string }> {
  return launchJob(l.root, l.jobId, ["write-job", "start"], jobFlags(l), "writing")
}

/** CLI flags for `river asset-job start` from an AssetJobLaunch request. */
export function assetJobFlags(l: AssetJobLaunch): { values: Record<string, string>; boolFlags: string[] } {
  const values: Record<string, string> = {
    root: l.root,
    board: l.board,
    mark: l.markId,
    job: l.jobId,
    by: l.by,
    ...(l.provider ? { provider: l.provider } : {}),
    ...(l.model ? { model: l.model } : {}),
    ...(l.count !== undefined ? { count: String(l.count) } : {}),
    ...(l.aspectRatio ? { aspect: l.aspectRatio } : {}),
    ...(l.size ? { size: l.size } : {}),
    ...(l.background ? { background: l.background } : {}),
    ...(l.format ? { format: l.format } : {}),
    ...(l.category ? { category: l.category } : {}),
    ...(l.palette?.length ? { palette: l.palette.join(",") } : {}),
    ...(l.outlineColor ? { outline: l.outlineColor } : {}),
    ...(l.fontFamily ? { font: l.fontFamily } : {}),
    ...(l.typographyStyle ? { typography: l.typographyStyle } : {}),
    ...(l.lighting ? { lighting: l.lighting } : {}),
    ...(l.shadows ? { shadows: l.shadows } : {}),
    ...(l.reflections ? { reflections: l.reflections } : {}),
    ...(l.atmosphere ? { atmosphere: l.atmosphere } : {}),
    ...(l.targetDir ? { "target-dir": l.targetDir } : {}),
    ...(l.baseUrl ? { "base-url": l.baseUrl } : {}),
    ...(l.apiMode ? { "api-mode": l.apiMode } : {}),
  }
  const boolFlags = l.surfaceConformance ? ["surface-conform"] : []
  return { values, boolFlags }
}

/** The default launcher of asset_request: `river asset-job start --job <id>`. */
export function launchAssetJob(l: AssetJobLaunch): Promise<{ log: string }> {
  const { values, boolFlags } = assetJobFlags(l)
  return launchJob(l.root, l.jobId, ["asset-job", "start"], values, "asset", boolFlags)
}

/** Run `river asset-studio <subcommand> --root=<root> --json ...` and parse its JSON stdout. */
export function runAssetStudioCli(
  root: string,
  subcommand: AssetStudioSubcommand,
  extraArgs: readonly string[] = [],
): Promise<unknown> {
  const timeoutMs = subcommand === "generate" ? 180_000 : 30_000
  const args = [
    "--import",
    tsxLoader(),
    cliEntryPath(),
    "asset-studio",
    subcommand,
    `--root=${root}`,
    "--json",
    ...extraArgs,
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    timer.unref()
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.once("error", (err) => {
      clearTimeout(timer)
      reject(new Error(`river asset-studio ${subcommand} failed to launch: ${err.message}`))
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`river asset-studio ${subcommand} timed out after ${timeoutMs / 1000}s`))
        return
      }
      if (code !== 0) {
        const msg = stderr.trim() || stdout.trim() || `exit ${code}`
        reject(new Error(msg))
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch (err) {
        reject(new Error(`river asset-studio ${subcommand} returned invalid JSON: ${(err as Error).message}`))
      }
    })
  })
}

/** Run `river audio <subcommand> --root=<root> --json ...` and parse its JSON stdout. */
export function runAudioCli(
  root: string,
  subcommand: AudioCliSubcommand,
  extraArgs: readonly string[] = [],
): Promise<unknown> {
  const timeoutMs = subcommand === "generate" ? 120_000 : 30_000
  const args = [
    "--import",
    tsxLoader(),
    cliEntryPath(),
    "audio",
    subcommand,
    `--root=${root}`,
    "--json",
    ...extraArgs,
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    timer.unref()
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.once("error", (err) => {
      clearTimeout(timer)
      reject(new Error(`river audio ${subcommand} failed to launch: ${err.message}`))
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`river audio ${subcommand} timed out after ${timeoutMs / 1000}s`))
        return
      }
      if (code !== 0) {
        const msg = stderr.trim() || stdout.trim() || `exit ${code}`
        reject(new Error(msg))
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch (err) {
        reject(new Error(`river audio ${subcommand} returned invalid JSON: ${(err as Error).message}`))
      }
    })
  })
}
