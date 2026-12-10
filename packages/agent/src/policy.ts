import { existsSync, realpathSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk"
import {
  assertConceptFile,
  assertEditAllowed,
  BRIEF_FILE,
  loadSchema,
  loadStory,
  normalizeRel,
  passageById,
  safePath,
  updatePassageText,
  writeTwee3,
  type ChangePlan,
  type Project,
} from "@river/core"
import { unifiedDiff } from "./diff"
import { applyStoryEdits, newPassage, StoryEditsSchema, type StoryEdit } from "./story-edits"
import {
  AUTO_ALLOWED_WRITES,
  MODE_TOOLS,
  READ_TOOLS,
  WRITE_TOOLS,
  type AgentMode,
  type PermissionDecision,
  type PermissionRequest,
  type RiverToolName,
} from "./types"

export const MCP_PREFIX = "mcp__river__"
/** Built-in SDK tools River allows, and only on paths inside the game root. */
export const BUILTIN_READ_TOOLS = ["Read", "Glob", "Grep"] as const

export interface PolicyContext {
  mode: AgentMode
  project: Project
  /** The approved plan (mode "implement"). */
  plan?: ChangePlan
  /** The job's concept folder (mode "concept"). */
  conceptId?: string
  /** The writing job the turn writes takes for (mode "writer"). */
  writingId?: string
  onPermission(request: PermissionRequest): Promise<PermissionDecision>
}

const WINDOWS = process.platform === "win32"

function isInside(root: string, p: string): boolean {
  const r = path.relative(WINDOWS ? root.toLowerCase() : root, WINDOWS ? p.toLowerCase() : p)
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r))
}

/** True when `p` (absolute or relative to root) resolves inside root, symlinks included. */
export function pathInsideRoot(root: string, p: string): boolean {
  const abs = path.resolve(root, p)
  if (!isInside(root, abs)) return false
  if (!existsSync(abs)) return true
  try {
    return isInside(realpathSync(root), realpathSync(abs))
  } catch {
    return false
  }
}

function str(input: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = input[k]
    if (typeof v === "string" && v.length > 0) return v
  }
  return undefined
}

/** Strip the MCP prefix. Returns undefined for any tool that is not a River tool. */
export function riverToolName(toolName: string): RiverToolName | undefined {
  if (!toolName.startsWith(MCP_PREFIX)) return undefined
  const name = toolName.slice(MCP_PREFIX.length)
  return ([...READ_TOOLS, ...WRITE_TOOLS] as readonly string[]).includes(name) ? (name as RiverToolName) : undefined
}

/** One line for the approval card. */
export function summarizeToolCall(tool: string, input: Record<string, unknown>): string {
  const file = str(input, "file", "storyFile", "path")
  const passage = str(input, "passageId", "id", "passage", "name")
  switch (tool) {
    case "story_write_passage":
      return `Rewrite passage ${passage ?? "?"}${file ? ` in ${file}` : ""}`
    case "story_add_passage":
      return `Add passage ${str(input, "name", "passage", "id") ?? "?"}${file ? ` to ${file}` : ""}`
    case "review_reply":
      return `Reply on review thread ${str(input, "threadId", "thread") ?? "?"}`
    case "plan_save":
      return `Save change plan "${str(input, "title") ?? "untitled"}"`
    case "implement_edit":
      return `Edit ${file ?? "?"}${str(input, "planId") ? ` (plan ${str(input, "planId")})` : ""}`
    case "plan_mark_implemented":
      return `Mark plan ${str(input, "planId", "id") ?? "?"} implemented`
    case "frames_capture": {
      if (input.all === true) return "Capture all shots"
      if (Array.isArray(input.shotIds) && input.shotIds.length > 0) {
        const ids = input.shotIds.map(String)
        const joined = ids.join(", ")
        const list = joined.length > 80 ? `${joined.slice(0, 77).trimEnd()}...` : joined
        return `Capture ${ids.length} shot${ids.length === 1 ? "" : "s"}: ${list}`
      }
      return `Capture shot ${str(input, "shotId", "shot", "id") ?? "?"}`
    }
    case "concept_write":
      return `Write ${file ?? "?"}`
    case "story_rename_passage":
      return `Rename passage ${str(input, "passageId", "id", "passage") ?? "?"} to "${str(input, "newName") ?? "?"}"${file ? ` in ${file}` : ""}`
    case "story_delete_passage":
      return `Delete passage ${str(input, "passageId", "id", "passage") ?? "?"}${file ? ` from ${file}` : ""}`
    case "story_batch_edit": {
      const n = Array.isArray(input.edits) ? input.edits.length : 0
      return `Edit ${n} passage${n === 1 ? "" : "s"}${file ? ` in ${file}` : ""}${str(input, "title", "summary") ? `: ${str(input, "title", "summary")}` : ""}`
    }
    case "voice_note":
      return `Add to the voice bible (.river/voice.md): ${(str(input, "text", "note") ?? "?").replace(/\s+/g, " ").slice(0, 80)}`
    case "writing_write":
      return `Write take ${(str(input, "variant") ?? "?").toUpperCase()}${str(input, "caption") ? `: ${str(input, "caption")}` : ""}`
    case "game_export":
      return file ? `Export story ${file}` : "Export all stories"
    case "file_create":
      return `Create ${file ?? "?"}`
    case "file_edit":
      return `Edit ${file ?? "?"}`
    case "file_delete":
      return `Delete ${file ?? "?"}`
    case "state_schema_edit": {
      const v = str(input, "variable") ?? "?"
      return input.remove === true ? `Remove state variable ${v}` : `Update state variable ${v}`
    }
    case "manifest_edit": {
      const keys = ["shots", "editable", "copyBudgets", "imageGen"].filter((k) => input[k] !== undefined)
      return `Update river.json${keys.length > 0 ? ` (${keys.join(", ")})` : ""}`
    }
    case "story_create":
      return `Create story ${file ?? "?"}${str(input, "title") ? ` ("${str(input, "title")}")` : ""}`
    case "brief_edit":
      return `Update brief (${BRIEF_FILE})${str(input, "section") ? ` [${str(input, "section")}]` : ""}`
    case "audio_generate":
      return `Generate ${str(input, "kind") ?? "sfx"} audio -> ${str(input, "outFile", "out") ?? "?"}`
    case "runtime_probe": {
      const scene = str(input, "scene") ?? "?"
      const n = Array.isArray(input.steps) ? input.steps.length : 0
      return `Probe Godot scene ${scene} (${n} step${n === 1 ? "" : "s"})`
    }
    default:
      return `${tool}${file ? ` ${file}` : ""}`
  }
}

async function readRel(project: Project, rel: string): Promise<string> {
  try {
    return await readFile(safePath(project, rel), "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw err
  }
}

function previewBriefUpdate(
  current: string,
  opts: { section?: string; content: string; mode: "replace" | "append" },
): string {
  const norm = current.replace(/\r\n?/g, "\n")
  const body = opts.content.replace(/\r\n?/g, "\n").trim()
  if (!opts.section) {
    const base = norm.replace(/\n+$/, "")
    return base ? `${base}\n\n${body}\n` : `${body}\n`
  }
  const trimmed = opts.section.trim()
  const heading = /^#{1,6}\s+/.test(trimmed) ? trimmed : `## ${trimmed}`
  const m = /^(#{1,6})\s+(.+)$/.exec(heading)!
  const level = m[1]!.length
  const titleLower = m[2]!.trim().toLowerCase()
  const lines = norm ? norm.replace(/\n+$/, "").split("\n") : []
  const start = lines.findIndex((ln) => {
    const hm = /^(#{1,6})\s+(.+)$/.exec(ln.trim())
    return hm !== null && hm[1]!.length === level && hm[2]!.trim().toLowerCase() === titleLower
  })
  if (start === -1) {
    const base = norm.replace(/\n+$/, "")
    return base ? `${base}\n\n${heading}\n\n${body}\n` : `${heading}\n\n${body}\n`
  }
  let end = lines.findIndex((ln, i) => {
    if (i <= start) return false
    const hm = /^(#{1,6})\s+/.exec(ln.trim())
    return hm !== null && hm[1]!.length <= level
  })
  if (end === -1) end = lines.length
  const bodyLines = body.split("\n")
  if (opts.mode === "append") {
    let insertAt = end
    while (insertAt > start + 1 && lines[insertAt - 1]!.trim() === "") insertAt--
    return `${[...lines.slice(0, insertAt), "", ...bodyLines, ...(end < lines.length ? [""] : []), ...lines.slice(end)].join("\n").replace(/\n+$/, "")}\n`
  }
  return `${[...lines.slice(0, start + 1), "", ...bodyLines, ...(end < lines.length ? [""] : []), ...lines.slice(end)].join("\n").replace(/\n+$/, "")}\n`
}

/**
 * Diff of the change a write tool proposes, when it can be computed. Never throws: a bad input
 * (unknown passage, path outside root) just yields no diff; the MCP server is the real guard.
 */
export async function proposedDiff(project: Project, tool: string, input: Record<string, unknown>): Promise<string | undefined> {
  try {
    if (tool === "story_write_passage") {
      const file = str(input, "file", "storyFile", "path")
      const id = str(input, "passageId", "id", "passage", "name")
      // river-mcp takes { file, passageId, rawText }.
      const text = typeof input.rawText === "string" ? input.rawText : typeof input.text === "string" ? input.text : undefined
      if (!file || !id || text === undefined) return undefined
      const before = await readRel(project, file)
      const { story } = await loadStory(project, file)
      const target = passageById(story, id) ?? story.passages.find((p) => p.name === id)
      if (!target) return undefined
      const after = writeTwee3(updatePassageText(story, target.id, text))
      return unifiedDiff(before, after, file) || undefined
    }
    if (tool === "story_add_passage") {
      // Mirrors river-mcp: { file, name, rawText, tags? } appended as a new passage.
      const file = str(input, "file")
      const name = str(input, "name")
      const text = typeof input.rawText === "string" ? input.rawText : undefined
      if (!file || !name || text === undefined || /[\r\n]/.test(name)) return undefined
      const tags = Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === "string") : []
      const before = await readRel(project, file)
      const { story } = await loadStory(project, file)
      const passage = newPassage(name, tags, text, file)
      return unifiedDiff(before, writeTwee3({ ...story, passages: [...story.passages, passage] }), file) || undefined
    }
    if (tool === "story_rename_passage" || tool === "story_delete_passage" || tool === "story_batch_edit") {
      // Mirrors river-mcp: { file, passageId, newName } / { file, passageId } / { file, edits: StoryEdit[] }.
      const file = str(input, "file", "storyFile", "path")
      if (!file) return undefined
      let edits: StoryEdit[]
      if (tool === "story_batch_edit") {
        const parsed = StoryEditsSchema.safeParse(input.edits)
        if (!parsed.success) return undefined
        edits = parsed.data
      } else {
        const id = str(input, "passageId", "id", "passage")
        const newName = str(input, "newName")
        if (!id || (tool === "story_rename_passage" && !newName)) return undefined
        edits = [tool === "story_rename_passage" ? { op: "rename", passageId: id, newName: newName! } : { op: "delete", passageId: id }]
      }
      const { story } = await loadStory(project, file)
      // Both sides through writeTwee3, so the diff shows the edits and nothing the writer normalises.
      return unifiedDiff(writeTwee3(story), writeTwee3(applyStoryEdits(story, edits)), file) || undefined
    }
    if (tool === "implement_edit" || tool === "file_edit") {
      // Mirrors river-mcp: { file, oldText, newText }, oldText must occur exactly once.
      const file = str(input, "file")
      if (!file || typeof input.oldText !== "string" || input.oldText === "" || typeof input.newText !== "string") return undefined
      const before = await readRel(project, file)
      let find = input.oldText
      let put = input.newText
      if (before.includes("\r\n") && !find.includes("\r\n")) {
        find = find.replace(/\n/g, "\r\n")
        put = put.replace(/\r?\n/g, "\r\n")
      }
      const at = before.indexOf(find)
      if (at === -1 || before.indexOf(find, at + find.length) !== -1) return undefined
      const after = before.slice(0, at) + put + before.slice(at + find.length)
      return unifiedDiff(before, after, file) || undefined
    }
    if (tool === "file_create") {
      const file = str(input, "file")
      if (!file || typeof input.content !== "string") return undefined
      return unifiedDiff("", input.content, file) || undefined
    }
    if (tool === "file_delete") {
      const file = str(input, "file")
      if (!file) return undefined
      const before = await readRel(project, file)
      return before ? unifiedDiff(before, "", file) || undefined : undefined
    }
    if (tool === "state_schema_edit") {
      const variable = str(input, "variable")
      if (!variable) return undefined
      const stateRel = normalizeRel(project.manifest.state) ?? project.manifest.state
      const before = await readRel(project, stateRel)
      const current = await loadSchema(project)
      const next: Record<string, unknown> = { ...current }
      if (input.remove === true) {
        if (!(variable in current)) return undefined
        delete next[variable]
      } else {
        if (typeof input.decl !== "object" || input.decl === null) return undefined
        next[variable] = input.decl
      }
      return unifiedDiff(before, `${JSON.stringify(next, null, 2)}\n`, stateRel) || undefined
    }
    if (tool === "manifest_edit") {
      const before = await readRel(project, "river.json")
      if (!before) return undefined
      const parsed = JSON.parse(before.replace(/^\uFEFF/, "")) as Record<string, unknown>
      const next: Record<string, unknown> = { ...parsed }
      for (const k of ["shots", "editable", "copyBudgets", "imageGen"] as const) {
        if (input[k] !== undefined) next[k] = input[k]
      }
      return unifiedDiff(before, `${JSON.stringify(next, null, 2)}\n`, "river.json") || undefined
    }
    if (tool === "story_create") {
      const file = str(input, "file")
      const title = str(input, "title")
      if (!file || !title) return undefined
      const start = str(input, "startPassage") ?? "Start"
      const body = typeof input.rawText === "string" ? input.rawText.replace(/\r\n?/g, "\n").replace(/\n+$/, "") : "@end\n--\nThe story begins here."
      const tags = Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === "string") : []
      const tagPart = tags.length > 0 ? ` [${tags.join(" ")}]` : ""
      const preview = `:: StoryTitle\n${title}\n\n:: StoryData\n{\n  "ifid": "<generated>",\n  "start": ${JSON.stringify(start)}\n}\n\n:: ${start}${tagPart}\n${body}\n`
      return unifiedDiff("", preview, file) || undefined
    }
    if (tool === "brief_edit") {
      const content = typeof input.content === "string" ? input.content : undefined
      if (!content) return undefined
      const section = str(input, "section")
      const mode = input.mode === "append" ? "append" : "replace"
      const before = await readRel(project, BRIEF_FILE)
      const after = previewBriefUpdate(before, { ...(section ? { section } : {}), content, mode })
      return unifiedDiff(before, after, BRIEF_FILE) || undefined
    }
  } catch {
    return undefined
  }
  return undefined
}

/** The outcome of the River policy for one tool call. Same shape the SDK and Claude Code's prompt tool expect. */
export type PolicyResult = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }

export interface ToolCallInfo {
  /** The tool_use id, when the caller knows it. Becomes the PermissionRequest id. */
  toolUseId?: string
  /** Path Claude Code flagged as outside the allowed directories (SDK only). */
  blockedPath?: string
  signal?: AbortSignal
}

const deny = (message: string): PolicyResult => ({ behavior: "deny", message })

let requestSeq = 0

/**
 * The River permission policy, shared by both backends (SDK canUseTool and the Claude Code
 * permission prompt tool). Read-only River tools and AUTO_ALLOWED_WRITES are pre-allowed by the
 * backend, so they usually do not get here; they are allowed here too in case they do.
 * - Read/Glob/Grep: allowed only on paths inside the game root.
 * - River write tools of the current mode: ask the user through onPermission (with a diff).
 * - Anything else (including the approval_prompt tool itself): denied.
 */
export async function decideToolCall(ctx: PolicyContext, toolName: string, input: Record<string, unknown>, info: ToolCallInfo = {}): Promise<PolicyResult> {
  if ((BUILTIN_READ_TOOLS as readonly string[]).includes(toolName)) {
    const p = str(input, toolName === "Read" ? "file_path" : "path")
    if (p === undefined && toolName === "Read") return deny("Read needs a file_path")
    const outside = `River only reads inside the game repo (${ctx.project.root})`
    if (p !== undefined && !pathInsideRoot(ctx.project.root, p)) return deny(outside)
    if (info.blockedPath && !pathInsideRoot(ctx.project.root, info.blockedPath)) return deny(outside)
    // A pathless Glob/Grep searches the root, but a glob can still reach out ("C:/Users/**", "../**").
    for (const key of ["pattern", "glob"] as const) {
      if (toolName === "Grep" && key === "pattern") continue // Grep's pattern is a regex, not a path
      const g = str(input, key)
      if (g !== undefined && (path.isAbsolute(g) || /^[A-Za-z]:/.test(g) || g.startsWith("~") || /(^|[\\/])\.\.([\\/]|$)/.test(g))) {
        return deny(outside)
      }
    }
    return { behavior: "allow", updatedInput: input }
  }

  const allowedInMode = new Set<string>(MODE_TOOLS[ctx.mode])
  const tool = riverToolName(toolName)
  if (!tool) return deny(`${toolName} is not available in River`)
  if (!allowedInMode.has(tool)) return deny(`${tool} is not available in ${ctx.mode} mode`)
  // Above the auto-allow below: river-mcp guards concept_write too, this is the second check.
  if (tool === "concept_write") {
    if (!ctx.conceptId) return deny("concept_write needs a concept job")
    try {
      assertConceptFile(ctx.conceptId, str(input, "file") ?? "")
    } catch (err) {
      return deny((err as Error).message)
    }
  }
  if (tool === "writing_write") {
    if (!ctx.writingId) return deny("writing_write needs a writing job")
    const variant = str(input, "variant")
    if (variant !== undefined && !/^[a-e]$/i.test(variant)) return deny(`writing_write: variant must be one of a..e, not ${JSON.stringify(variant)}`)
  }
  if ((READ_TOOLS as readonly string[]).includes(tool) || AUTO_ALLOWED_WRITES.includes(tool)) {
    return { behavior: "allow", updatedInput: input }
  }

  if (tool === "implement_edit" || tool === "plan_mark_implemented") {
    if (!ctx.plan) return deny(`${tool} needs an approved plan`)
    if (input.planId !== undefined && input.planId !== ctx.plan.id) {
      return deny(`This turn runs plan ${ctx.plan.id}; ${tool} must use that planId`)
    }
  }
  if (tool === "implement_edit") {
    if (!ctx.plan) return deny("implement_edit needs an approved plan")
    const file = str(input, "file", "path")
    if (!file) return deny("implement_edit needs a file")
    try {
      assertEditAllowed(ctx.project, ctx.plan, file)
    } catch (err) {
      return deny((err as Error).message)
    }
  }
  if (tool === "file_create" || tool === "file_edit" || tool === "file_delete") {
    const file = str(input, "file", "path")
    if (!file) return deny(`${tool} needs a file`)
    const rel = normalizeRel(file)
    if (!rel) return deny(`path "${file}" must be relative to the project root, without '..'`)
    const relLower = rel.toLowerCase()
    if (relLower === ".git" || relLower.startsWith(".git/")) return deny(`river: edit of ${JSON.stringify(rel)} denied: .git is protected`)
    const syntheticPlan: ChangePlan = {
      id: "build",
      title: "build",
      rationale: "build",
      status: "approved",
      createdAt: "",
      recapture: [],
      steps: [{ file: rel, change: tool }],
    }
    try {
      assertEditAllowed(ctx.project, syntheticPlan, rel)
    } catch (err) {
      return deny((err as Error).message)
    }
  }

  const request: PermissionRequest = {
    id: info.toolUseId ?? `river-perm-${Date.now().toString(36)}-${++requestSeq}`,
    tool,
    summary: summarizeToolCall(tool, input),
    input,
  }
  const diff = await proposedDiff(ctx.project, tool, input)
  if (diff) request.diff = diff

  if (info.signal?.aborted) return deny("Turn aborted")
  let decision: PermissionDecision
  try {
    decision = await ctx.onPermission(request)
  } catch (err) {
    return deny(`Permission request failed: ${(err as Error).message}`)
  }
  if (decision.behavior === "allow") return { behavior: "allow", updatedInput: input }
  return deny(decision.message || "The user denied this change")
}

/** The SDK backend's canUseTool: a thin wrapper over decideToolCall. */
export function createCanUseTool(ctx: PolicyContext): (...args: Parameters<CanUseTool>) => Promise<PermissionResult> {
  return (toolName, input, options) =>
    decideToolCall(ctx, toolName, input, {
      toolUseId: options.toolUseID,
      ...(options.blockedPath ? { blockedPath: options.blockedPath } : {}),
      signal: options.signal,
    })
}
