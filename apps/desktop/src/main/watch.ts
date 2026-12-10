import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, relative, resolve, sep } from "node:path"
import { type FSWatcher, watch } from "chokidar"
import type { Project } from "@river/core"
import type { FsChange, FsChangeKind } from "../shared/api"

/** How long a write by River itself is remembered; a change event for it in this window is dropped. */
const OWN_WRITE_MS = 2000
const ownWrites = new Map<string, { hash: string; until: number }>()
const caseInsensitive = process.platform === "win32" || process.platform === "darwin"
const keyOf = (abs: string) => (caseInsensitive ? resolve(abs).toLowerCase() : resolve(abs))
const hashOf = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const logEvents = Boolean(process.env["RIVER_SMOKE_DIR"])

/**
 * Remember that River is about to write `text` to `abs`, so the watcher does not report it back as an outside
 * change (which would reload the story and reset the view). Kept for 2 s, since one write can raise several events.
 */
export function noteOwnWrite(abs: string, text: string): void {
  ownWrites.set(keyOf(abs), { hash: hashOf(text), until: Date.now() + OWN_WRITE_MS })
}

/** True when the file now holds exactly what River wrote there in the last 2 s. */
async function isOwnWrite(abs: string): Promise<boolean> {
  const key = keyOf(abs)
  const own = ownWrites.get(key)
  if (!own) return false
  if (Date.now() > own.until) {
    ownWrites.delete(key)
    return false
  }
  try {
    return hashOf(await readFile(abs)) === own.hash
  } catch {
    return false
  }
}

export interface ProjectWatch {
  /** Start watching one more folder (e.g. a board folder River just created). */
  add(abs: string): void
  /** Stop watching a folder `add` started (before River renames or deletes it: a watched folder can be locked on Windows). */
  remove(abs: string): Promise<void>
  stop(): Promise<void>
}

function normalizeRelDir(dir: string | undefined): string | undefined {
  if (!dir) return undefined
  const clean = dir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "")
  if (!clean || clean === "." || clean.startsWith("..") || clean.includes("/../") || clean.endsWith("/..")) return undefined
  if (/^[a-zA-Z]:/.test(clean)) return undefined
  return clean
}

/**
 * Map a project-relative file path to its typed FsChangeKind, or undefined if the path is ignored
 * (temp dotfiles, escapes, .git internals, or unrelated files).
 */
export function classifyProjectPath(rawRel: string, rawStateRel: string, extraAssetsDir?: string): FsChangeKind | undefined {
  const rel = rawRel.replace(/\\/g, "/").replace(/^\.\//, "")
  if (!rel || rel === ".." || rel.startsWith("../") || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) return undefined
  if (rel === ".git" || rel.startsWith(".git/") || rel.includes("/.git/")) return undefined
  const base = rel.slice(rel.lastIndexOf("/") + 1)
  if (!base || base.startsWith(".")) return undefined

  if (rel === "river.json") return "manifest"
  if (rel === ".river/brief.md") return "brief"
  if (rel === ".river/voice.md") return "voice"
  if (rel.startsWith(".river/review/")) return "review"
  if (rel.startsWith(".river/plans/")) return "plans"
  if (rel.startsWith(".river/captures/")) return "captures"
  if (rel.startsWith(".river/assets/")) return "assets"
  if (rel.startsWith("assets/")) return "assets"
  const customAssets = normalizeRelDir(extraAssetsDir)
  if (customAssets && rel.startsWith(`${customAssets}/`)) return "assets"
  // One file per card, mark or edge; temp files of atomic writes start with a dot.
  if (/^\.river\/boards\/[a-z0-9_-]{1,64}\/(cards|marks|edges)\/[^./][^/]*\.json$/.test(rel)) return "board"
  if (/^\.river\/jobs\/[^./][^/]*\.json$/.test(rel)) return "job"
  const stateRel = rawStateRel.replace(/\\/g, "/").replace(/^\.\//, "")
  if (rel === stateRel) return "state"
  if (/\.(twee|tw)$/i.test(rel)) return "story"
  return undefined
}

/**
 * Watch the parts of a project the app shows: the stories folder, river.json,
 * .river/review, .river/plans, .river/jobs, .river/captures, .river/assets, assets,
 * .river/brief.md and .river/voice.md, plus folders added with `add`. Changes are batched and handed to `emit`.
 * Nothing is created on disk; missing folders are simply not watched until they exist.
 */
export function watchProject(project: Project, emit: (changes: FsChange[]) => void): ProjectWatch {
  const root = project.root
  const customAssetsDir = normalizeRelDir(project.manifest.imageGen?.assetsDir)
  const targets = [
    join(root, project.manifest.stories),
    join(root, "river.json"),
    join(root, ".river", "review"),
    join(root, ".river", "plans"),
    join(root, ".river", "jobs"),
    join(root, ".river", "captures"),
    join(root, ".river", "assets"),
    join(root, "assets"),
    join(root, ".river", "brief.md"),
    join(root, ".river", "voice.md"),
  ]
  if (customAssetsDir && customAssetsDir !== "assets" && !customAssetsDir.startsWith("assets/")) {
    targets.push(join(root, ...customAssetsDir.split("/")))
  }
  const stateRel = project.manifest.state.split(/[\\/]/).join("/")

  const classify = (abs: string): FsChangeKind | undefined => {
    const rel = relative(root, abs).split(sep).join("/")
    return classifyProjectPath(rel, stateRel, customAssetsDir)
  }

  let pending: FsChange[] = []
  let timer: NodeJS.Timeout | undefined
  const queue = (change: FsChange) => {
    const { rel } = change
    if (!pending.some((c) => c.rel === rel)) pending.push(change)
    clearTimeout(timer)
    timer = setTimeout(() => {
      const batch = pending
      pending = []
      emit(batch)
    }, 150)
  }
  const watcher: FSWatcher = watch(targets, {
    ignoreInitial: true,
    ignored: /(^|[\\/])(\.git|node_modules)([\\/]|$)/,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
  })
  watcher.on("all", (_event, path) => {
    const kind = classify(path)
    if (!kind) return
    void (async () => {
      const rel = relative(root, path).split(sep).join("/")
      if (await isOwnWrite(path)) {
        if (logEvents) console.log(`river watch: dropped own write ${rel}`)
        return
      }
      if (logEvents) console.log(`river watch: change ${kind} ${rel}`)
      queue({ kind, rel })
    })()
  })
  watcher.on("error", (err) => console.warn("river: watcher error", err))
  const added = new Set<string>()
  return {
    add(abs) {
      const key = keyOf(abs)
      if (added.has(key)) return
      added.add(key)
      watcher.add(abs)
    },
    async remove(abs) {
      if (!added.delete(keyOf(abs))) return
      watcher.unwatch(abs)
    },
    async stop() {
      clearTimeout(timer)
      await watcher.close()
    },
  }
}
