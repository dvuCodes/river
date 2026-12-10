import { randomBytes } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { access, chmod, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import path from "node:path"
import picomatch from "picomatch"
import { assertConceptFile, conceptPath } from "../concepts/concepts"
import { safePath } from "../project/project"
import { normalizeRel } from "../review/review"
import { unifiedDiff } from "../util/diff"
import { checkpoint, snapshotCommit } from "./checkpoint"
import { git, gitBytes, gitTry, identityEnv, RAW, withTempIndex, type GitOptions } from "./exec"

/** Where a job works: its own branch and worktree, started from a snapshot of the user's tree. */
export interface JobWorktree {
  baseSha: string
  /** river/job/<jobId> */
  branch: string
  /** Absolute path of the worktree's top level when it was made: <git common dir>/river/worktrees/<jobId>. */
  worktree: string
  /** The project root relative to the git top level, with forward slashes ("" at the top). */
  projectSub: string
}

const SAFE_JOB_ID = /^[A-Za-z0-9_-]{1,64}$/

function jobBranch(jobId: string): string {
  if (typeof jobId !== "string" || !SAFE_JOB_ID.test(jobId)) throw new Error(`river: invalid job id ${JSON.stringify(jobId)}`)
  return `river/job/${jobId}`
}

/** The git top level that holds `dir`. */
export async function gitTop(dir: string): Promise<string> {
  return path.resolve((await git(dir, ["rev-parse", "--show-toplevel"])).trim())
}

/**
 * River's places in the repo that holds `dir`, worked out from where the repo is now (an absolute
 * path saved earlier goes stale when the user moves the folder), and git with the user's hooks off.
 */
async function riverGit(dir: string) {
  const common = path.resolve((await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim())
  const noHooks = path.join(common, "river", "no-hooks")
  await mkdir(noHooks, { recursive: true })
  // Every job call, not only those that move refs: even a temporary index write runs post-index-change.
  const hooksOff = ["-c", `core.hooksPath=${noHooks}`]
  return {
    common,
    worktrees: path.join(common, "river", "worktrees"),
    hooksOff,
    git: (args: string[], opts?: GitOptions) => git(dir, [...hooksOff, ...args], opts),
  }
}

/**
 * Snapshot the user's working tree (uncommitted edits included) and check it out on a new branch
 * in a worktree inside the git common dir, where neither the game nor `git add` can see it.
 */
export async function createJobWorktree(workspaceRoot: string, jobId: string): Promise<JobWorktree> {
  const branch = jobBranch(jobId)
  const projectSub = (await git(workspaceRoot, ["rev-parse", "--show-prefix"])).trim().replace(/\/$/, "")
  const repo = await riverGit(workspaceRoot)
  // The branch keeps the snapshot alive, so no checkpoint ref lists job bases among the user's checkpoints.
  const baseSha = await snapshotCommit(workspaceRoot, `job ${jobId}`, repo.hooksOff)
  const worktree = path.join(repo.worktrees, jobId)
  await mkdir(repo.worktrees, { recursive: true })
  await repo.git([...RAW, "worktree", "add", "-q", "-b", branch, worktree, baseSha])
  return { baseSha, branch, worktree, projectSub }
}

/**
 * Commit `bytes` as `file` (relative to the git top level) on top of the job's branch, byte for byte:
 * no filters, no hooks and no worktree, so it works from any checkout of the repo, wherever it has
 * moved. Returns the new tip, or the current one when the file already holds these bytes.
 */
export async function commitJobFile(dir: string, jobId: string, file: string, bytes: Buffer, message: string): Promise<string> {
  const ref = `refs/heads/${jobBranch(jobId)}`
  const repo = await riverGit(dir)
  const head = (await repo.git(["rev-parse", "--verify", "-q", `${ref}^{commit}`])).trim()
  const blob = (await repo.git(["hash-object", "-w", "--no-filters", "--stdin"], { input: bytes })).trim()
  const tree = await withTempIndex(async (env) => {
    await repo.git(["read-tree", head], { env })
    await repo.git(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], { env })
    return (await repo.git(["write-tree"], { env })).trim()
  })
  if (tree === (await repo.git(["rev-parse", `${head}^{tree}`])).trim()) return head
  const sha = (await repo.git(["commit-tree", tree, "-p", head, "-m", message], { env: await identityEnv(dir) })).trim()
  await repo.git(["update-ref", "-m", message, ref, sha, head])
  return sha
}

/** The bytes of `file` (relative to the git top level) in commit `sha`, exactly as stored. Works from any checkout of the repo. */
export async function readCommittedFile(dir: string, sha: string, file: string): Promise<Buffer> {
  return gitBytes(dir, ["cat-file", "blob", `${sha}:${file}`])
}

const exists = (file: string) => access(file).then(
  () => true,
  () => false,
)

const COMMIT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/**
 * Write the files `names` of concepts/<conceptId>/ (under `projectRoot`) in commit `sha` into the user's working
 * tree as the committed bytes, so no .gitattributes filter or line-ending rule can change them, and the index
 * stays as it is. The commit and the job file that names it may come from a cloned repo, so nothing in them is
 * trusted: each name must be a plain file name the agent could have written there, the project's place in the
 * repo comes from git, every listed entry must be exactly one of those files, and each target must resolve
 * inside the project (no link out of it). Only creates files: one that is already there must hold the same
 * bytes, which makes a second run a no-op. On any failure it removes the files and folders it created and
 * throws. Returns undo(), which removes them later, for when the step after this fails.
 */
export async function applyJobFiles(projectRoot: string, sha: string, conceptId: string, names: readonly string[]): Promise<() => Promise<void>> {
  if (names.length === 0) throw new Error("river: no job files to apply")
  if (!COMMIT_ID.test(sha)) throw new Error(`river: refused: ${JSON.stringify(sha)} is not a commit id`)
  const wanted = names.map((name) => {
    if (name.includes("/") || name.includes("\\")) throw new Error(`river: refused: ${JSON.stringify(name)} is not a file name`)
    return assertConceptFile(conceptId, conceptPath(conceptId, name))
  })
  const top = await gitTop(projectRoot)
  const prefix = (await git(projectRoot, ["rev-parse", "--show-prefix"])).trim()
  const pathspecs = wanted.map((rel) => prefix + rel)
  const listing = await git(top, ["--literal-pathspecs", "-c", "core.quotepath=false", "ls-tree", "-r", "-z", "--full-tree", sha, "--", ...pathspecs])
  const files: { file: string; abs: string; bytes: Buffer }[] = []
  for (const entry of listing.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t")
    const [mode, type, object] = entry.slice(0, tab).split(" ")
    const file = entry.slice(tab + 1)
    if (!pathspecs.includes(file)) throw new Error(`river: refused: ${JSON.stringify(file)} on the job branch is not one of the files to apply`)
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) throw new Error(`river: ${file} on the job branch is not a plain file`)
    const abs = safePath({ root: projectRoot }, file.slice(prefix.length))
    files.push({ file, abs, bytes: await gitBytes(top, ["cat-file", "blob", object!]) })
  }
  const missing = pathspecs.filter((p) => !files.some((f) => f.file === p))
  if (missing.length > 0) throw new Error(`river: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not on the job branch`)
  const created: string[] = []
  const madeDirs: string[] = []
  const undo = async () => {
    for (const abs of created) await rm(abs, { force: true })
    for (const dir of madeDirs.sort((a, b) => b.length - a.length)) await rmdir(dir).catch(() => {})
  }
  try {
    for (const { file, abs, bytes } of files) {
      for (let dir = path.dirname(abs); dir !== path.dirname(dir) && !(await exists(dir)); dir = path.dirname(dir)) madeDirs.push(dir)
      await mkdir(path.dirname(abs), { recursive: true })
      try {
        await writeFile(abs, bytes, { flag: "wx" })
        created.push(abs)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
        if (!(await readFile(abs)).equals(bytes)) throw new Error(`river: ${file} is already in your project with other content; move it away, then accept again`)
      }
    }
    for (const { file, abs, bytes } of files) {
      if (!(await readFile(abs)).equals(bytes)) throw new Error(`river: ${file} did not arrive byte for byte`)
    }
  } catch (err) {
    await undo()
    throw err
  }
  return undo
}

/** Ids of the jobs that still have a branch. */
export async function listJobBranches(dir: string): Promise<string[]> {
  const out = await gitTry(dir, ["for-each-ref", "--format=%(refname:lstrip=4)", "refs/heads/river/job/"])
  return (out ?? "").split(/\r?\n/).filter(Boolean)
}

/**
 * Remove a job's worktree folder, git's record of it and its branch, found from the job id in the repo
 * as it is now. Missing pieces are fine, so it can run again after a partial run. Other worktrees,
 * the user's included, are left alone.
 */
export async function removeJobWorktree(dir: string, jobId: string): Promise<void> {
  const branch = jobBranch(jobId)
  const repo = await riverGit(dir)
  await rm(path.join(repo.worktrees, jobId), { recursive: true, force: true, maxRetries: 3 })
  // After a move git's record still names the old path, so it is found by the branch it has checked out.
  const records = path.join(repo.common, "worktrees")
  for (const name of await readdir(records).catch(() => [])) {
    const head = await readFile(path.join(records, name, "HEAD"), "utf8").catch(() => "")
    if (head.trim() === `ref: refs/heads/${branch}`) await rm(path.join(records, name), { recursive: true, force: true, maxRetries: 3 })
  }
  if (await gitTry(dir, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`])) await repo.git(["branch", "-D", branch])
}

/** One file changed on a worktree branch relative to its base. */
export interface WorktreeFileChange {
  /** Project-relative posix path. */
  path: string
  status: "added" | "modified" | "deleted"
  /** Unified diff text (or binary summary when either side contains NUL bytes). */
  diff: string
}

export interface ApplyWorktreeChangesOptions {
  /** Base commit/ref to diff `branch` against. Defaults to `HEAD` (or empty tree on an unborn repo). */
  baseRef?: string
  /** Optional subset of project-relative paths to apply. */
  files?: string[]
  /** Optional picomatch globs restricting which paths may be applied. */
  allowedGlobs?: string[]
}

export interface ApplyWorktreeChangesResult {
  applied: string[]
  deleted: string[]
  checkpoint?: string
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
const WINDOWS = process.platform === "win32"

interface RawDiffEntry {
  gitPath: string
  relPath: string
  status: "added" | "modified" | "deleted"
  oldMode: string
  newMode: string
  oldSha: string
  newSha: string
}

function assertSafeRef(ref: string, label: string): string {
  if (typeof ref !== "string" || ref.trim() === "" || ref.startsWith("-") || /[\s\0]/.test(ref)) {
    throw new Error(`river: invalid ${label} ref ${JSON.stringify(ref)}`)
  }
  return ref
}

function isRiverPath(rel: string): boolean {
  const norm = WINDOWS ? rel.toLowerCase() : rel
  return norm === ".river" || norm.startsWith(".river/")
}

function allowsRiverExplicitly(globs: readonly string[] | undefined): boolean {
  if (!globs) return false
  return globs.some((g) => {
    const cleaned = g.replace(/\\/g, "/").replace(/^\.\//, "")
    const norm = WINDOWS ? cleaned.toLowerCase() : cleaned
    return norm === ".river" || norm.startsWith(".river/")
  })
}

function hasGitSegment(rel: string): boolean {
  return rel.split("/").some((seg) => (WINDOWS ? seg.toLowerCase() : seg) === ".git")
}

function assertNoSymlinkInsideRoot(root: string, absTarget: string, rel: string): void {
  const realRoot = realpathSync(root)
  const relFromRoot = path.relative(realRoot, absTarget)
  if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    throw new Error(`river: refused: path "${rel}" escapes the project root`)
  }
  const parts = relFromRoot.split(path.sep).filter(Boolean)
  let cur = realRoot
  for (const part of parts) {
    cur = path.join(cur, part)
    try {
      const st = lstatSync(cur)
      if (st.isSymbolicLink()) {
        throw new Error(`river: refused: path "${rel}" traverses a symbolic link`)
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") break
      throw err
    }
  }
}

async function resolveBaseAndBranch(root: string, branch: string, baseRef?: string): Promise<{ top: string; prefix: string; base: string; target: string }> {
  assertSafeRef(branch, "branch")
  if (baseRef !== undefined) assertSafeRef(baseRef, "base")
  const top = await gitTop(root)
  const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim()
  const target = (await gitTry(top, ["rev-parse", "--verify", "-q", `${branch}^{commit}`]))?.trim()
  if (!target) throw new Error(`river: branch or commit ${JSON.stringify(branch)} does not exist`)
  let base: string
  if (baseRef !== undefined) {
    const resolved = (await gitTry(top, ["rev-parse", "--verify", "-q", `${baseRef}^{commit}`]))?.trim()
    if (!resolved) throw new Error(`river: base ref ${JSON.stringify(baseRef)} does not exist`)
    base = resolved
  } else {
    const head = (await gitTry(top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]))?.trim()
    base = head ?? EMPTY_TREE
  }
  return { top, prefix, base, target }
}

async function rawDiffEntries(top: string, prefix: string, base: string, target: string): Promise<RawDiffEntry[]> {
  const args = ["-c", "core.quotepath=false", "diff-tree", "-r", "-z", "--no-renames", "--raw", base, target]
  if (prefix) args.push("--", prefix)
  const raw = await git(top, args)
  if (!raw) return []
  const tokens = raw.split("\0")
  const entries: RawDiffEntry[] = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const meta = tokens[i]!
    const gitPath = tokens[i + 1]!
    if (!meta || !gitPath) continue
    const clean = meta.startsWith(":") ? meta.slice(1) : meta
    const [oldMode, newMode, oldSha, newSha, rawStatus] = clean.split(/\s+/)
    if (!oldMode || !newMode || !oldSha || !newSha || !rawStatus) continue
    const code = rawStatus[0]
    const status: RawDiffEntry["status"] = code === "A" ? "added" : code === "D" ? "deleted" : "modified"
    if (prefix && !gitPath.startsWith(prefix)) continue
    const relPath = prefix ? gitPath.slice(prefix.length) : gitPath
    entries.push({ gitPath, relPath, status, oldMode, newMode, oldSha, newSha })
  }
  return entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
}

const isBinaryBuffer = (buf: Buffer) => buf.includes(0)

/**
 * Diff a job branch (or commit) against `baseRef` (default `HEAD`) scoped to the project at `root`.
 * Returns project-relative file changes with unified diffs.
 */
export async function diffJobWorktree(root: string, branch: string, baseRef?: string): Promise<WorktreeFileChange[]> {
  const { top, prefix, base, target } = await resolveBaseAndBranch(root, branch, baseRef)
  const entries = await rawDiffEntries(top, prefix, base, target)
  const out: WorktreeFileChange[] = []
  for (const entry of entries) {
    const beforeBuf = entry.status === "added" ? Buffer.alloc(0) : await gitBytes(top, ["show", `${base}:${entry.gitPath}`])
    const afterBuf = entry.status === "deleted" ? Buffer.alloc(0) : await gitBytes(top, ["show", `${target}:${entry.gitPath}`])
    const diff =
      isBinaryBuffer(beforeBuf) || isBinaryBuffer(afterBuf)
        ? `Binary files a/${entry.relPath} and b/${entry.relPath} differ\n`
        : unifiedDiff(beforeBuf.toString("utf8"), afterBuf.toString("utf8"), entry.relPath)
    out.push({ path: entry.relPath, status: entry.status, diff })
  }
  return out
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function writeBytesAtomic(file: string, bytes: Buffer, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
  await writeFile(tmp, bytes)
  if (mode !== undefined && !WINDOWS) await chmod(tmp, mode)
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (attempt < 20 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await sleep(5 + attempt * 5)
        continue
      }
      await rm(tmp, { force: true })
      throw err
    }
  }
}

async function removeEmptyParents(root: string, file: string): Promise<void> {
  const realRoot = realpathSync(root)
  let dir = path.dirname(file)
  while (dir !== realRoot && dir.startsWith(realRoot)) {
    try {
      if ((await readdir(dir)).length > 0) return
      await rmdir(dir)
    } catch {
      return
    }
    dir = path.dirname(dir)
  }
}

/**
 * Safely apply file changes from `branch` (relative to `opts.baseRef`, default `HEAD`) into the working
 * tree at `root`. Validates every path with `safePath`, rejects escapes and symlinks, enforces optional
 * `allowedGlobs`, creates a checkpoint before writing, applies added/modified files atomically, removes
 * deleted files, and leaves `.river/` untouched unless explicitly allowed via `allowedGlobs`.
 */
export async function applyWorktreeChanges(
  root: string,
  branch: string,
  opts?: ApplyWorktreeChangesOptions,
): Promise<ApplyWorktreeChangesResult> {
  const { top, prefix, base, target } = await resolveBaseAndBranch(root, branch, opts?.baseRef)
  const allEntries = await rawDiffEntries(top, prefix, base, target)

  const keyOf = (rel: string) => (WINDOWS ? rel.toLowerCase() : rel)
  let wantedKeys: Set<string> | undefined
  if (opts?.files !== undefined) {
    wantedKeys = new Set<string>()
    for (const rawFile of opts.files) {
      const norm = normalizeRel(rawFile)
      if (!norm) throw new Error(`river: refused: unsafe path ${JSON.stringify(rawFile)}`)
      wantedKeys.add(keyOf(norm))
    }
  }

  const riverAllowed = allowsRiverExplicitly(opts?.allowedGlobs)
  const selected: RawDiffEntry[] = []
  for (const entry of allEntries) {
    const norm = normalizeRel(entry.relPath)
    if (!norm || hasGitSegment(norm)) {
      throw new Error(`river: refused: unsafe path ${JSON.stringify(entry.relPath)} on branch ${branch}`)
    }
    const explicitlyRequested = wantedKeys !== undefined && wantedKeys.has(keyOf(norm))
    if (wantedKeys !== undefined && !explicitlyRequested) continue

    if (isRiverPath(norm)) {
      if (!riverAllowed) {
        if (explicitlyRequested) {
          throw new Error(`river: refused: "${norm}" is inside .river/ and not explicitly allowed`)
        }
        continue
      }
    }

    if (opts?.allowedGlobs !== undefined) {
      if (opts.allowedGlobs.length === 0 || !picomatch.isMatch(norm, opts.allowedGlobs, { dot: true, nocase: WINDOWS })) {
        throw new Error(`river: refused: "${norm}" is not matched by allowedGlobs ${JSON.stringify(opts.allowedGlobs)}`)
      }
    }

    selected.push({ ...entry, relPath: norm })
  }

  if (selected.length === 0) return { applied: [], deleted: [] }

  // Validate every target path and preload blobs before mutating the working tree.
  const writes: { rel: string; abs: string; bytes: Buffer; executable: boolean }[] = []
  const removals: { rel: string; abs: string }[] = []
  for (const entry of selected) {
    const abs = safePath({ root }, entry.relPath)
    assertNoSymlinkInsideRoot(root, abs, entry.relPath)
    if (entry.status === "deleted") {
      removals.push({ rel: entry.relPath, abs })
    } else {
      if (entry.newMode !== "100644" && entry.newMode !== "100755") {
        throw new Error(`river: refused: "${entry.relPath}" on branch ${branch} is not a plain file (mode ${entry.newMode})`)
      }
      const bytes = await gitBytes(top, ["cat-file", "blob", entry.newSha])
      writes.push({ rel: entry.relPath, abs, bytes, executable: entry.newMode === "100755" })
    }
  }

  const cp = await checkpoint(root, `apply ${branch}`)
  const applied: string[] = []
  const deleted: string[] = []

  for (const item of writes) {
    await writeBytesAtomic(item.abs, item.bytes, item.executable ? 0o755 : undefined)
    applied.push(item.rel)
  }
  for (const item of removals) {
    await rm(item.abs, { force: true })
    await removeEmptyParents(root, item.abs)
    deleted.push(item.rel)
  }

  return {
    applied: applied.sort(),
    deleted: deleted.sort(),
    checkpoint: cp.ref,
  }
}
