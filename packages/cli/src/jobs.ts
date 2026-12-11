import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  applySvgEdits,
  assertAssetTargetPath,
  ASSET_CATEGORIES,
  ASSET_OUTPUT_FORMATS,
  ASSET_VARIANTS,
  BOARD_GAP,
  cardHeight,
  DEFAULT_BOARD,
  ensureBoard,
  formatBoard,
  frameCardFiles,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_CARD_W,
  IMAGE_SIZES,
  jobKind,
  jobRenderName,
  listBoards,
  loadBoard,
  loadJob,
  loadProject,
  loadStory,
  normalizeHexColor,
  normalizeRel,
  NOTE_CARD_W,
  occupiedRects,
  passageById,
  PIXEL_SNAP_SAMPLE_MODES,
  pixelSnapPng,
  placeRow,
  POSE_DIRECTIONS,
  POSE_PRESETS,
  replyToMark,
  safePath,
  saveCard,
  saveMark,
  SCENE_LIGHTING_MODES,
  SCENE_REFLECTION_MODES,
  SCENE_SHADOW_MODES,
  type AssetCategory,
  type AssetOutputFormat,
  type Board,
  type Card,
  type ImageAspectRatio,
  type ImageBackground,
  type ImageSizePreset,
  type Job,
  type MarkStatusChange,
  type PixelSnapOptions,
  type PixelSnapSampleMode,
  type PoseDirection,
  type PosePreset,
  type SceneLightingMode,
  type SceneReflectionMode,
  type SceneShadowMode,
  type SvgLayerEdits,
} from "@river/core"
import type { AgentBackend, AgentEvent, AgentModel, AssetJobSettings, AssetStudioSession, AssetStudioTurn, GeminiApiMode, WritingTakeView } from "@river/agent"

interface Out {
  line(s?: string): void
  write(s: string): void
}

export interface JobArgs {
  root: string
  board?: string | undefined
  mark?: string | undefined
  job?: string | undefined
  backend?: string | undefined
  model?: string | undefined
  yes?: boolean | undefined
  /**
   * The sha256 of each script, as `job approve` without --yes printed them: "<hex>" for a single draw.gd,
   * "<letter>=<hex>" per option. --yes runs the scripts only if every one still matches.
   */
  sha256?: string[] | undefined
  /** `job accept`: the options to keep, e.g. "a,c". Default: every option that rendered. */
  variants?: string | undefined
  /** `job dismiss`: why, added to the project brief. */
  reason?: string | undefined
  /** `job start`: who asks, "you" by default (concept_request passes its agent). */
  by?: string | undefined
  /** `job approve --yes`: skip the agent's look at its renders. */
  "skip-self-check"?: boolean | undefined
  /** `job start|revise|approve`: a different model for the look at the renders. */
  "self-check-model"?: string | undefined
}

export interface WriteJobArgs {
  root: string
  board?: string | undefined
  mark?: string | undefined
  job?: string | undefined
  story?: string | undefined
  backend?: string | undefined
  model?: string | undefined
  /** `write-job accept`: the take variant to keep ("a".."e"). */
  variant?: string | undefined
  /** `write-job accept`: do not append a line of the take to .river/voice.md. */
  "no-exemplar"?: boolean | undefined
  /** `write-job dismiss`: why, added to .river/voice.md under "Lines we cut". */
  reason?: string | undefined
  /** `write-job start`: who asks, "you" by default (writing_request passes its agent). */
  by?: string | undefined
  /** `write-job start|revise`: skip the table read turn. */
  "skip-self-check"?: boolean | undefined
  /** `write-job start|revise`: a different model for the table read. */
  "self-check-model"?: string | undefined
}

export interface AssetJobArgs {
  root: string
  board?: string | undefined
  mark?: string | undefined
  job?: string | undefined
  by?: string | undefined
  provider?: string | undefined
  model?: string | undefined
  count?: string | undefined
  aspect?: string | undefined
  size?: string | undefined
  background?: string | undefined
  format?: string | undefined
  category?: string | undefined
  palette?: string | undefined
  outline?: string | undefined
  font?: string | undefined
  typography?: string | undefined
  lighting?: string | undefined
  shadows?: string | undefined
  reflections?: string | undefined
  "surface-conform"?: boolean | undefined
  atmosphere?: string | undefined
  "target-dir"?: string | undefined
  "base-url"?: string | undefined
  "api-mode"?: string | undefined
  "from-variant"?: string | undefined
  variants?: string | undefined
  out?: string | undefined
  overwrite?: boolean | undefined
  reason?: string | undefined
}

export interface AssetArgs {
  root: string
  prompt?: string | undefined
  out?: string | undefined
  ref?: string[] | undefined
  provider?: string | undefined
  model?: string | undefined
  aspect?: string | undefined
  size?: string | undefined
  background?: string | undefined
  format?: string | undefined
  category?: string | undefined
  palette?: string | undefined
  outline?: string | undefined
  font?: string | undefined
  typography?: string | undefined
  lighting?: string | undefined
  shadows?: string | undefined
  reflections?: string | undefined
  "surface-conform"?: boolean | undefined
  atmosphere?: string | undefined
  "base-url"?: string | undefined
  "api-mode"?: string | undefined
  "style-key"?: string | undefined
  "no-style-key"?: boolean | undefined
  "cell-size"?: string | undefined
  "snap-width"?: string | undefined
  "snap-height"?: string | undefined
  "snap-mode"?: string | undefined
  upscale?: boolean | undefined
  "no-brief"?: boolean | undefined
  overwrite?: boolean | undefined
  json?: boolean | undefined
  cwd?: string | undefined
  session?: string | undefined
  turn?: string | undefined
  source?: string | undefined
  hint?: string | undefined
  frame?: string[] | undefined
  "frames-file"?: string | undefined
  cols?: string | undefined
  fps?: string | undefined
  "godot-tres"?: string | undefined
  "with-normal"?: boolean | undefined
  "normal-out"?: string | undefined
  views?: string | undefined
  "design-sheet"?: string | undefined
  "pose-guide"?: string | undefined
  "pose-preset"?: string | undefined
  direction?: string | undefined
  "frame-count"?: string | undefined
  plan?: string | undefined
  legend?: string | undefined
  "legend-file"?: string | undefined
  "tile-width"?: string | undefined
  "tile-height"?: string | undefined
  overlap?: string | undefined
  "tiles-dir"?: string | undefined
}

export interface AssetStudioArgs extends AssetArgs {
  cwd?: string | undefined
  json?: boolean | undefined
  session?: string | undefined
  turn?: string | undefined
  "from-turn"?: string | undefined
  title?: string | undefined
  "target-dir"?: string | undefined
  edits?: string | undefined
  "edits-file"?: string | undefined
  svg?: string | undefined
  "svg-file"?: string | undefined
}

export interface AudioArgs {
  root: string
  prompt?: string | undefined
  kind?: string | undefined
  out?: string | undefined
  provider?: string | undefined
  duration?: string | undefined
  seed?: string | undefined
  voice?: string | undefined
  model?: string | undefined
  "base-url"?: string | undefined
  source?: string | undefined
  "min-hz"?: string | undefined
  "max-hz"?: string | undefined
  "bottom-quarter"?: boolean | undefined
  overwrite?: boolean | undefined
  json?: boolean | undefined
}
const BACKENDS: readonly AgentBackend[] = ["claude-code", "api-key"]
const DEFAULT_JOB_MODEL = "claude-sonnet-5-5"
const MODEL_HINT = "a model id: letters, digits and . _ : - only, starting with a letter or digit (for example claude-sonnet-5-5, claude-opus-5-5, claude-haiku-4-5)"
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** Points around an ellipse, the outline of a circle mark. */
function ellipse(cx: number, cy: number, rx: number, ry: number, n = 24): number[] {
  const points: number[] = []
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n
    points.push(Math.round(cx + rx * Math.cos(a)), Math.round(cy + ry * Math.sin(a)))
  }
  return points
}

/** Where something new goes on a board that has no place for it: under everything, at the left edge. */
function freeStart(board: Board): { x: number; y: number } {
  const rects = occupiedRects(board)
  return { x: Math.min(0, ...rects.map((r) => r.x)), y: rects.length > 0 ? Math.max(...rects.map((r) => r.y + r.h)) + BOARD_GAP : 0 }
}

const MARK_STATUS: Record<string, MarkStatusChange> = { dismiss: "dismissed", accept: "accepted" }

/**
 * `river mark add`: a circle mark with one message, around a card or at a free spot under the board. Prints the mark id.
 * `river mark reply`: add the user's message to a mark's thread (then `job revise` answers it).
 * `river mark dismiss|accept`: close a mark an agent answered (or will not), with an optional message.
 */
export async function cmdMark(
  sub: string | undefined,
  o: { root: string; board: string; text?: string | undefined; anchor?: string | undefined; mark?: string | undefined },
  out: Out,
  err: Out,
): Promise<number> {
  if (sub !== "add" && sub !== "reply" && sub !== "dismiss" && sub !== "accept") {
    err.line('river mark: use "mark add --text ...", "mark reply --mark <id> --text ...", or "mark dismiss|accept --mark <id> [--text ...]"')
    return 2
  }
  const text = o.text?.trim()
  const status = MARK_STATUS[sub]
  if (!text && !status) {
    err.line(`river mark ${sub}: --text is required`)
    return 2
  }
  const root = (await loadProject(o.root)).root
  if (status) {
    if (!o.mark) {
      err.line(`river mark ${sub}: --mark <id> is required`)
      return 2
    }
    const mark = await replyToMark(root, o.board, o.mark, "you", text ?? "", status)
    out.line(`${mark.id}  ${mark.status}  ${mark.thread.length} messages`)
    return 0
  }
  if (!text) return 2
  if (sub === "reply") {
    if (!o.mark) {
      err.line("river mark reply: --mark <id> is required")
      return 2
    }
    const mark = await replyToMark(root, o.board, o.mark, "you", text)
    out.line(`${mark.id}  ${mark.status}  ${mark.thread.length} messages${mark.jobId ? `  job ${mark.jobId}` : ""}`)
    if (mark.jobId && ["answered", "accepted", "open"].includes(mark.status)) {
      const linked = await loadJob(root, mark.jobId).catch(() => undefined)
      const kind = linked ? jobKind(linked) : "concept"
      const revCmd = kind === "writing" ? "write-job" : kind === "asset" ? "asset-job" : "job"
      out.line(`next: river ${revCmd} revise --root ${root} --job ${mark.jobId}`)
    }
    return 0
  }
  await ensureBoard(root, o.board)
  const spot = freeStart(await loadBoard(root, o.board))
  let outline = ellipse(spot.x + 40, spot.y + 40, 40, 40)
  if (o.anchor) {
    const card = (await loadBoard(root, o.board)).cards.find((c) => c.id === o.anchor)
    if (!card) {
      err.line(`river mark add: no card ${o.anchor} on board ${o.board}`)
      return 1
    }
    // Card height follows its content; three quarters of the width is a fair guess for the circle.
    const h = card.w * 0.75
    outline = ellipse(card.x + card.w / 2, card.y + h / 2, card.w / 2 + 20, h / 2 + 20)
  }
  const mark = await saveMark(root, o.board, {
    shape: "circle",
    path: outline,
    anchors: o.anchor ? [o.anchor] : [],
    thread: [{ by: "you", at: new Date().toISOString(), text }],
    madeBy: "you",
  })
  out.line(mark.id)
  return 0
}

const indent = (text: string, by: string) => text.split("\n").join(`\n${by}`)

/**
 * Agent text as it may be printed: escape sequences, bidi controls and control characters other than tab and
 * newline removed, so a model's words cannot move the cursor, retitle the terminal or hide a line.
 */
export function terminalText(text: string): string {
  return text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g, "")
}

/** Every line goes through terminalText: the job file and the text in it may be the agent's. */
function printJob(root: string, job: Job, sink: Out): void {
  const out = { line: (s: string) => sink.line(terminalText(s)) }
  const kind = jobKind(job)
  out.line(`job ${job.id}  ${job.status}${kind === "concept" ? "" : `  (${kind})`}`)
  if (kind === "writing") {
    out.line(`  mark ${job.markId} on board ${job.board}${job.storyFile ? `, story ${job.storyFile}` : ""}${job.parentJobId ? `, revises ${job.parentJobId}` : ""}`)
  } else if (kind === "asset") {
    const spec = job.assetSpec
    const details = spec ? `${spec.provider}/${spec.model} ${spec.aspectRatio} ${spec.size} ${spec.background}` : job.model
    out.line(`  mark ${job.markId} on board ${job.board}, ${details}${job.parentJobId ? `, revises ${job.parentJobId}` : ""}`)
  } else {
    out.line(`  mark ${job.markId} on board ${job.board}, concept concepts/${job.conceptId}/${job.parentJobId ? `, revises ${job.parentJobId}` : ""}`)
  }
  if (job.summary) out.line(`  summary: ${indent(job.summary, "           ")}`)
  if (job.error) out.line(`  error: ${indent(job.error, "         ")}`)
  for (const s of job.scripts ?? []) {
    const option = s.variant ? `  option ${s.variant.toUpperCase()}${s.caption ? ` "${s.caption}"` : ""}` : ""
    const render = !s.render ? "" : s.render.ok ? "  rendered" : "  render failed"
    out.line(`  script: ${s.file}  sha256 ${s.sha256}  ${s.approved ? "approved" : "not approved"}${s.accepted ? "  accepted" : ""}${option}${render}`)
    const png = path.join(root, ".river", "jobs", job.id, jobRenderName(s.variant))
    if (existsSync(png)) out.line(`  render: ${png}`)
  }
  for (const t of job.takes ?? []) {
    const caption = t.caption ? ` "${t.caption}"` : ""
    const lint = `${plural(t.lintErrors ?? 0, "error")}, ${plural(t.lintWarnings ?? 0, "warning")}`
    out.line(`  take ${t.variant.toUpperCase()}${caption}  ${t.file}  ${lint}${t.accepted ? "  accepted" : ""}`)
    if (t.summary) out.line(`    summary: ${indent(t.summary, "             ")}`)
  }
  for (const a of job.assets ?? []) {
    const dims = a.width && a.height ? `  ${a.width}x${a.height}` : ""
    const status = !a.render ? "" : a.render.ok ? "  ok" : `  failed: ${a.render.error}`
    const caption = a.caption ? ` "${a.caption}"` : ""
    out.line(`  option ${a.variant.toUpperCase()}${caption}  ${a.file}${dims}${status}${a.accepted ? `  accepted -> ${a.acceptedPath ?? ""}` : ""}`)
    const pending = path.join(root, ".river", "jobs", job.id, a.file)
    if (existsSync(pending)) out.line(`    file: ${pending}`)
    else if (a.acceptedPath) out.line(`    saved: ${a.acceptedPath}`)
  }
}

/** Full take details (diff, new diagnostics or staleness error), sanitized for the terminal. */
function printWritingTakes(views: WritingTakeView[], sink: Out): void {
  const out = { line: (s = "") => sink.line(terminalText(s)) }
  for (const v of views) {
    out.line()
    out.line(`--- take ${v.variant.toUpperCase()}${v.caption ? ` "${v.caption}"` : ""} (${v.storyFile}) ---`)
    if (v.error) {
      out.line(`  error: ${indent(v.error, "         ")}`)
      continue
    }
    if (v.diagnostics.length > 0) {
      out.line("  new diagnostics:")
      for (const d of v.diagnostics) out.line(`    ${d.severity.padEnd(6)} ${d.message}  (${d.code})`)
    }
    if (v.diff) {
      out.line("  diff:")
      for (const l of v.diff.trimEnd().split("\n")) out.line(`    ${l}`)
    }
  }
}

/** An error message when --self-check-model is given and is not a model id, else undefined. */
function selfCheckModelError(a: { "self-check-model"?: string | undefined }, isValidModel: (v: unknown) => boolean): string | undefined {
  const m = a["self-check-model"]
  if (m !== undefined && !isValidModel(m)) return `--self-check-model is ${MODEL_HINT}`
  return undefined
}

/** `{ selfCheckModel }` for JobDeps / WritingJobDeps when --self-check-model was given (already validated), else nothing. */
const selfCheckModelDep = (a: { "self-check-model"?: string | undefined }): { selfCheckModel?: AgentModel } => {
  const m = a["self-check-model"]
  return m !== undefined ? { selfCheckModel: m } : {}
}

function jobSettings(
  a: { backend?: string | undefined; model?: string | undefined; "self-check-model"?: string | undefined },
  isValidModel: (v: unknown) => boolean,
): { model: AgentModel; backend: AgentBackend; apiKey?: string } | string {
  const backend = (a.backend ?? "claude-code") as AgentBackend
  const model: AgentModel = a.model ?? DEFAULT_JOB_MODEL
  if (!BACKENDS.includes(backend)) return `--backend is ${BACKENDS.join(" or ")}`
  if (!isValidModel(model)) return `--model is ${MODEL_HINT}`
  const bad = selfCheckModelError(a, isValidModel)
  if (bad) return bad
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (backend === "api-key" && !apiKey) return "the api-key backend reads ANTHROPIC_API_KEY"
  return { model, backend, ...(backend === "api-key" && apiKey ? { apiKey } : {}) }
}

/** --sha256 values as approveJobScripts takes them: a bare hex for a job with one script, "<letter>=<hex>" per option. */
function shaMap(job: Job, values: string[]): Record<string, string> | string {
  const scripts = job.scripts ?? []
  const map: Record<string, string> = {}
  for (const value of values) {
    const [, letter, hex] = /^(?:([a-eA-E])=)?([0-9a-fA-F]{64})$/.exec(value.trim()) ?? []
    if (!hex) return `--sha256 takes <hex>, or <letter>=<hex> for an option; got ${JSON.stringify(value)}`
    const script = letter ? scripts.find((s) => s.variant === letter.toLowerCase()) : scripts.length === 1 ? scripts[0] : undefined
    if (!script) return letter ? `job ${job.id} has no option ${letter}` : `job ${job.id} has ${scripts.length} scripts: pass --sha256 <letter>=<hex> for each`
    map[script.file] = hex.toLowerCase()
  }
  return map
}

const shaArgs = (scripts: { variant?: string; sha256: string }[]) => scripts.map((s) => `--sha256 ${s.variant ? `${s.variant}=` : ""}${s.sha256}`).join(" ")

/** Turn progress on stderr. Sums the cost of each turn's "done" event into `spent`. */
function progress(e: AgentEvent, sink: Out, spent: { usd: number }): void {
  const err = { line: (s: string) => sink.line(terminalText(s)) }
  if (e.type === "done" && e.costUsd !== undefined) spent.usd += e.costUsd
  if (e.type === "text") err.line(`agent: ${e.text.trim()}`)
  else if (e.type === "tool") err.line(`  > ${e.tool}: ${e.summary}`)
  else if (e.type === "tool-result" && !e.ok) err.line(`  ! ${e.tool}: ${e.summary}`)
  else if (e.type === "error") err.line(`  error: ${e.message}`)
}

/** `river job start|revise|show|approve|accept|dismiss`. Loads @river/agent (and the SDK) only here. */
export async function cmdJob(sub: string | undefined, a: JobArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river job: ${msg}`)
    return 2
  }
  const root = (await loadProject(a.root)).root
  const agent = await import("@river/agent")
  const spent = { usd: 0 }
  const onEvent = (e: AgentEvent) => progress(e, err, spent)
  const cost = () => {
    if (spent.usd > 0) out.line(`cost: $${spent.usd.toFixed(4)} (as Claude reported it; a resumed session reports its earlier turns too)`)
  }

  const afterTurn = (job: Job) => {
    printJob(root, job, out)
    cost()
    if (job.status === "approval") out.line(`next: river job approve --root ${root} --job ${job.id}`)
    return job.status === "approval" ? 0 : 1
  }

  if (sub === "start") {
    if (!a.mark) return usage("start needs --mark <id>")
    const s = jobSettings(a, agent.isValidModel)
    if (typeof s === "string") return usage(s)
    const request = { workspaceRoot: root, board: a.board ?? DEFAULT_BOARD, markId: a.mark, ...(a.job ? { jobId: a.job } : {}), ...(a.by ? { by: a.by } : {}), ...s }
    return afterTurn(await agent.startConceptJob(request, { onEvent, ...selfCheckModelDep(a) }))
  }

  if (!a.job) return usage(`${sub ?? "job"} needs --job <id>`)
  switch (sub) {
    case "revise": {
      const s = jobSettings(a, agent.isValidModel)
      if (typeof s === "string") return usage(s)
      return afterTurn(await agent.reviseJob(root, a.job, s, { onEvent, ...selfCheckModelDep(a) }))
    }
    case "show": {
      printJob(root, await loadJob(root, a.job), out)
      return 0
    }
    case "approve": {
      // Two steps, so what runs is what the user read: the run step takes the sha256 printed by the read step.
      if (a.yes) {
        if (!a.sha256?.length) {
          return usage("approve --yes needs --sha256 for every script: run `river job approve --job <id>` first, read the scripts, then pass the sha256 values it printed")
        }
        const badModel = selfCheckModelError(a, agent.isValidModel)
        if (badModel) return usage(badModel)
        const shas = shaMap(await loadJob(root, a.job), a.sha256)
        if (typeof shas === "string") return usage(shas)
        const before = await loadJob(root, a.job)
        const apiKey = process.env.ANTHROPIC_API_KEY
        const lookModel = a["self-check-model"] ?? (before.model as AgentModel)
        // The look at the renders runs as the job ran; an api-key job needs the key from the environment again.
        const selfCheck = a["skip-self-check"] ? false : before.backend === "api-key" && apiKey ? { model: lookModel, backend: before.backend, apiKey } : undefined
        const job = await agent.approveJobScripts(root, a.job, shas, { onEvent, ...(selfCheck !== undefined ? { selfCheck } : {}), ...selfCheckModelDep(a) })
        printJob(root, job, out)
        cost()
        return job.status === "answered" ? 0 : 1
      }
      const scripts = await agent.readJobScripts(root, a.job)
      for (const script of scripts) {
        out.line(terminalText(`${script.file}  sha256 ${script.sha256}${script.variant ? `  option ${script.variant.toUpperCase()}${script.caption ? ` "${script.caption}"` : ""}` : ""}`))
        out.line("-".repeat(60))
        // Every line after its number: a row the terminal wraps is then the only kind that starts without one.
        const lines = script.text.split("\n")
        const width = Math.max(3, String(lines.length).length)
        lines.forEach((line, i) => out.line(terminalText(`${String(i + 1).padStart(width)} | ${line}`)))
        out.line("-".repeat(60))
      }
      out.line("Each numbered row is one line of the script; a row without a number is the line above it, wrapped by the terminal.")
      out.line("Not run. Every line is the agent's code and runs on this computer with your permissions once you approve.")
      out.line("Kit.name(...) calls use River's drawing helpers, but River cannot prove that a line only draws.")
      out.line(`Read ${scripts.length === 1 ? "all of it" : `all ${scripts.length}`}; to run exactly these bytes:`)
      out.line(`  river job approve --root ${root} --job ${a.job} ${shaArgs(scripts)} --yes`)
      return 0
    }
    case "accept": {
      const variants = a.variants?.split(",").map((v) => v.trim()).filter(Boolean)
      const job = await agent.acceptJob(root, a.job, variants ? { variants } : {})
      printJob(root, job, out)
      return job.status === "accepted" ? 0 : 1
    }
    case "dismiss": {
      printJob(root, await agent.dismissJob(root, a.job, a.reason), out)
      return 0
    }
    default:
      return usage("use start, revise, show, approve, accept or dismiss")
  }
}

/** `river write-job start|revise|show|accept|dismiss`. Loads @river/agent only here. */
export async function cmdWriteJob(sub: string | undefined, a: WriteJobArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river write-job: ${msg}`)
    return 2
  }
  if (!sub || !["start", "revise", "show", "accept", "dismiss"].includes(sub)) {
    return usage("use start, revise, show, accept or dismiss")
  }
  if (sub === "start" && !a.mark) return usage("start needs --mark <id>")
  if (sub !== "start" && !a.job) return usage(`${sub} needs --job <id>`)
  if (sub === "accept") {
    if (!a.variant?.trim()) return usage("accept needs --variant <a|b|c|d|e>")
    if (!/^[a-eA-E]$/.test(a.variant.trim())) return usage(`--variant is one of a, b, c, d, e; got ${JSON.stringify(a.variant)}`)
  }
  const root = (await loadProject(a.root)).root
  const agent = await import("@river/agent")
  const spent = { usd: 0 }
  const onEvent = (e: AgentEvent) => progress(e, err, spent)
  const cost = () => {
    if (spent.usd > 0) out.line(`cost: $${spent.usd.toFixed(4)} (as Claude reported it; a resumed session reports its earlier turns too)`)
  }
  const afterTurn = (job: Job) => {
    printJob(root, job, out)
    cost()
    if (job.status === "answered") out.line(`next: river write-job show --root ${root} --job ${job.id}`)
    return job.status === "answered" ? 0 : 1
  }
  const selfCheckFor = (s: { model: AgentModel; backend: AgentBackend; apiKey?: string }) => {
    if (a["skip-self-check"]) return false as const
    if (s.backend === "api-key" && s.apiKey && process.env.RIVER_SELF_CHECK !== "off") return { ...s, model: a["self-check-model"] ?? s.model }
    return undefined
  }

  switch (sub) {
    case "start": {
      const s = jobSettings(a, agent.isValidModel)
      if (typeof s === "string") return usage(s)
      const selfCheck = selfCheckFor(s)
      const request = {
        workspaceRoot: root,
        board: a.board ?? DEFAULT_BOARD,
        markId: a.mark!,
        ...(a.job ? { jobId: a.job } : {}),
        ...(a.by ? { by: a.by } : {}),
        ...(a.story ? { storyFile: a.story } : {}),
        ...s,
      }
      return afterTurn(await agent.startWritingJob(request, { onEvent, ...(selfCheck !== undefined ? { selfCheck } : {}), ...selfCheckModelDep(a) }))
    }
    case "revise": {
      const s = jobSettings(a, agent.isValidModel)
      if (typeof s === "string") return usage(s)
      const selfCheck = selfCheckFor(s)
      return afterTurn(await agent.reviseWritingJob(root, a.job!, s, { onEvent, ...(selfCheck !== undefined ? { selfCheck } : {}), ...selfCheckModelDep(a) }))
    }
    case "show": {
      const job = await loadJob(root, a.job!)
      if (jobKind(job) !== "writing") {
        err.line(`river write-job: job ${a.job} is not a writing job; inspect it with \`river job show --job ${a.job}\``)
        return 1
      }
      printJob(root, job, out)
      if ((job.takes?.length ?? 0) > 0 && job.headSha) {
        const views = await agent.readWritingTakes(root, a.job!).catch(() => undefined)
        if (views && views.length > 0) printWritingTakes(views, out)
      }
      if (job.status === "answered" && (job.takes?.length ?? 0) > 0) {
        out.line(`next: river write-job accept --root ${root} --job ${job.id} --variant ${job.takes![0]!.variant}`)
      }
      return 0
    }
    case "accept": {
      const variant = a.variant!.trim().toLowerCase()
      const job = await agent.acceptWritingJob(root, a.job!, { variant, saveExemplar: !a["no-exemplar"] })
      printJob(root, job, out)
      return job.status === "accepted" ? 0 : 1
    }
    case "dismiss": {
      printJob(root, await agent.dismissWritingJob(root, a.job!, a.reason), out)
      return 0
    }
    default:
      return usage("use start, revise, show, accept or dismiss")
  }
}

const START_HINT = [
  "Put something on it first:",
  "  river card add --passage stories/<file>.twee#<passage id>   a passage of a story",
  '  river card add --note "..."                               a note',
  '  river mark add --text "..." [--anchor <cardId>]           a request for an agent',
]

/** `river board show`: the board as compact text, the way agents read it with board_read. */
export async function cmdBoard(sub: string | undefined, o: { root: string; board: string }, out: Out, err: Out): Promise<number> {
  if (sub !== "show") {
    err.line('river board: the only command is "board show [--board <name>]"')
    return 2
  }
  const root = (await loadProject(o.root)).root
  const boards = await listBoards(root)
  if (!boards.includes(o.board)) {
    err.line(`river board show: no board ${o.board} yet. Boards: ${boards.join(", ") || "(none yet)"}`)
    for (const l of START_HINT) err.line(l)
    return 1
  }
  const board = await loadBoard(root, o.board)
  out.line(terminalText(formatBoard(board, await frameCardFiles(root, board))))
  if (board.cards.length + board.marks.length === 0) for (const l of START_HINT) out.line(l)
  return 0
}

export interface CardArgs {
  root: string
  board: string
  passage?: string | undefined
  note?: string | undefined
  image?: string | undefined
  caption?: string | undefined
  licence?: string | undefined
  /** Put the card right of this card or mark. Default: under everything. */
  anchor?: string | undefined
}

/** `river card add --passage <file#id> | --note "..." | --image <file> --licence "..."`: one card at a free spot. Prints its id. */
export async function cmdCard(sub: string | undefined, a: CardArgs, out: Out, err: Out): Promise<number> {
  const given = [a.passage, a.note, a.image].filter((v) => v !== undefined).length
  if (sub !== "add" || given !== 1) {
    err.line('river card: use "card add" with one of --passage <file>#<passage id>, --note "...", or --image <file> --licence "..."')
    return 2
  }
  const project = await loadProject(a.root)
  const root = project.root
  let card: Omit<Card, "id" | "createdAt" | "x" | "y" | "madeBy">
  if (a.passage !== undefined) {
    const [file = "", id = ""] = a.passage.split("#")
    const story = await loadStory(project, file).catch(() => undefined)
    if (!story) return (err.line(`river card add: no story file ${file}`), 1)
    if (!passageById(story.story, id)) return (err.line(`river card add: ${file} has no passage with id "${id}" (river paths and story_read list them)`), 1)
    card = { kind: "passage", ref: `${normalizeRel(file)}#${id}`, w: 280 }
  } else if (a.note !== undefined) {
    if (!a.note.trim()) return (err.line("river card add: --note needs text"), 2)
    card = { kind: "note", ref: "", text: a.note, w: NOTE_CARD_W }
  } else {
    const rel = normalizeRel(a.image!)
    if (!rel || !/\.(png|jpe?g|webp|gif|svg)$/i.test(rel) || !existsSync(safePath(project, rel))) return (err.line(`river card add: ${a.image} is not an image file under the project`), 1)
    if (!a.licence?.trim()) return (err.line('river card add: an image card needs --licence, such as "own work" or "CC BY 4.0"'), 2)
    card = { kind: "ref", ref: rel, w: IMAGE_CARD_W, source: { licence: a.licence.trim() } }
  }
  if (a.caption && card.kind !== "note") card = { ...card, caption: a.caption }
  await ensureBoard(root, a.board)
  const board = await loadBoard(root, a.board)
  let start = freeStart(board)
  if (a.anchor) {
    const at = board.cards.find((c) => c.id === a.anchor)
    if (!at) return (err.line(`river card add: no card ${a.anchor} on board ${a.board}`), 1)
    start = { x: at.x + at.w + BOARD_GAP, y: at.y }
  }
  const [spot] = placeRow(start, [{ w: card.w, h: cardHeight(card) }], occupiedRects(board))
  const saved = await saveCard(root, a.board, { ...card, ...spot!, madeBy: "you" })
  out.line(saved.id)
  return 0
}

function parseAssetOptions(
  a: {
    provider?: string | undefined
    model?: string | undefined
    count?: string | undefined
    aspect?: string | undefined
    size?: string | undefined
    background?: string | undefined
    format?: string | undefined
    category?: string | undefined
    palette?: string | undefined
    outline?: string | undefined
    font?: string | undefined
    typography?: string | undefined
    lighting?: string | undefined
    shadows?: string | undefined
    reflections?: string | undefined
    "surface-conform"?: boolean | undefined
    atmosphere?: string | undefined
    "target-dir"?: string | undefined
    "base-url"?: string | undefined
    "api-mode"?: string | undefined
    "style-key"?: string | undefined
    "no-style-key"?: boolean | undefined
    "cell-size"?: string | undefined
    "snap-width"?: string | undefined
    "snap-height"?: string | undefined
    "snap-mode"?: string | undefined
    upscale?: boolean | undefined
  },
  agent: typeof import("@river/agent"),
): AssetJobSettings | string {
  const settings: AssetJobSettings = {}
  if (a.provider !== undefined) {
    try {
      settings.provider = agent.getImageProvider(a.provider).id
    } catch (e) {
      return (e as Error).message
    }
  }
  if (a.model !== undefined) {
    if (!agent.isValidModel(a.model)) return `--model is ${MODEL_HINT}`
    settings.model = a.model
  }
  if (a.count !== undefined) {
    const n = Number(a.count)
    if (!/^\d+$/.test(a.count) || !Number.isInteger(n) || n < 1 || n > ASSET_VARIANTS.length) {
      return `--count must be 1 to ${ASSET_VARIANTS.length}`
    }
    settings.count = n
  }
  if (a.aspect !== undefined) {
    if (!IMAGE_ASPECT_RATIOS.includes(a.aspect as ImageAspectRatio)) {
      return `--aspect must be one of ${IMAGE_ASPECT_RATIOS.join(", ")}`
    }
    settings.aspectRatio = a.aspect as ImageAspectRatio
  }
  if (a.size !== undefined) {
    if (!IMAGE_SIZES.includes(a.size as ImageSizePreset)) {
      return `--size must be one of ${IMAGE_SIZES.join(", ")}`
    }
    settings.size = a.size as ImageSizePreset
  }
  if (a.background !== undefined) {
    if (!IMAGE_BACKGROUNDS.includes(a.background as ImageBackground)) {
      return `--background must be one of ${IMAGE_BACKGROUNDS.join(", ")}`
    }
    settings.background = a.background as ImageBackground
  }
  if (a.format !== undefined) {
    if (!ASSET_OUTPUT_FORMATS.includes(a.format as AssetOutputFormat)) {
      return `--format must be one of ${ASSET_OUTPUT_FORMATS.join(", ")}`
    }
    settings.format = a.format as AssetOutputFormat
    if (a.format === "svg") settings.svgLayers = true
  }
  if (a.category !== undefined) {
    if (!ASSET_CATEGORIES.includes(a.category as AssetCategory)) {
      return `--category must be one of ${ASSET_CATEGORIES.join(", ")}`
    }
    settings.category = a.category as AssetCategory
  }
  const colorFont: NonNullable<AssetJobSettings["colorFont"]> = {}
  if (a.palette !== undefined) {
    const parts = a.palette.split(",").map((s) => s.trim()).filter(Boolean)
    const normalized: string[] = []
    for (const p of parts) {
      const h = normalizeHexColor(p)
      if (!h) return `--palette entry ${JSON.stringify(p)} must be a HEX color like #00f5d4`
      normalized.push(h)
    }
    if (normalized.length > 0) colorFont.palette = normalized
  }
  if (a.outline !== undefined) {
    const h = normalizeHexColor(a.outline)
    if (!h) return `--outline must be a HEX color like #121622`
    colorFont.outlineColor = h
  }
  if (a.font?.trim()) colorFont.fontFamily = a.font.trim()
  if (a.typography?.trim()) colorFont.typographyStyle = a.typography.trim()
  if (Object.keys(colorFont).length > 0) settings.colorFont = colorFont

  const sceneEffects: NonNullable<AssetJobSettings["sceneEffects"]> = {}
  if (a.lighting !== undefined) {
    if (!SCENE_LIGHTING_MODES.includes(a.lighting as SceneLightingMode)) {
      return `--lighting must be one of ${SCENE_LIGHTING_MODES.join(", ")}`
    }
    sceneEffects.lighting = a.lighting as SceneLightingMode
  }
  if (a.shadows !== undefined) {
    if (!SCENE_SHADOW_MODES.includes(a.shadows as SceneShadowMode)) {
      return `--shadows must be one of ${SCENE_SHADOW_MODES.join(", ")}`
    }
    sceneEffects.shadows = a.shadows as SceneShadowMode
  }
  if (a.reflections !== undefined) {
    if (!SCENE_REFLECTION_MODES.includes(a.reflections as SceneReflectionMode)) {
      return `--reflections must be one of ${SCENE_REFLECTION_MODES.join(", ")}`
    }
    sceneEffects.reflections = a.reflections as SceneReflectionMode
  }
  if (a["surface-conform"]) sceneEffects.surfaceConformance = true
  if (a.atmosphere?.trim()) sceneEffects.atmosphere = a.atmosphere.trim()
  if (Object.keys(sceneEffects).length > 0) settings.sceneEffects = sceneEffects

  if (a["target-dir"] !== undefined) settings.targetDir = a["target-dir"]
  if (a["base-url"] !== undefined) settings.baseUrl = a["base-url"]
  if (a["api-mode"] !== undefined) {
    if (a["api-mode"] !== "interactions" && a["api-mode"] !== "generateContent") {
      return '--api-mode must be "interactions" or "generateContent"'
    }
    settings.apiMode = a["api-mode"] as GeminiApiMode
  }
  if (a["no-style-key"]) {
    settings.styleKey = false
  } else if (a["style-key"]?.trim()) {
    settings.styleKey = a["style-key"].trim()
  }
  const pixelSnap: PixelSnapOptions = {}
  if (a["cell-size"] !== undefined) {
    const n = Number(a["cell-size"])
    if (!Number.isFinite(n) || n <= 0) return "--cell-size must be a positive number"
    pixelSnap.cellSize = n
  }
  if (a["snap-width"] !== undefined) {
    const n = Number(a["snap-width"])
    if (!/^\d+$/.test(a["snap-width"]) || n < 1) return "--snap-width must be a positive integer"
    pixelSnap.targetWidth = n
  }
  if (a["snap-height"] !== undefined) {
    const n = Number(a["snap-height"])
    if (!/^\d+$/.test(a["snap-height"]) || n < 1) return "--snap-height must be a positive integer"
    pixelSnap.targetHeight = n
  }
  if (a["snap-mode"] !== undefined) {
    if (!PIXEL_SNAP_SAMPLE_MODES.includes(a["snap-mode"] as PixelSnapSampleMode)) {
      return `--snap-mode must be one of ${PIXEL_SNAP_SAMPLE_MODES.join(", ")}`
    }
    pixelSnap.sampleMode = a["snap-mode"] as PixelSnapSampleMode
  }
  if (a.upscale) pixelSnap.upscaleToSource = true
  if (Object.keys(pixelSnap).length > 0) settings.pixelSnap = pixelSnap
  return settings
}

/** `river asset-job start|revise|show|accept|dismiss`. */
export async function cmdAssetJob(sub: string | undefined, a: AssetJobArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river asset-job: ${msg}`)
    return 2
  }
  if (!sub || !["start", "revise", "show", "accept", "dismiss"].includes(sub)) {
    return usage("use start, revise, show, accept or dismiss")
  }
  if (sub === "start" && !a.mark) return usage("start needs --mark <id>")
  if (sub !== "start" && !a.job) return usage(`${sub} needs --job <id>`)
  if (sub === "revise" && a["from-variant"] !== undefined && !/^[a-eA-E]$/.test(a["from-variant"].trim())) {
    return usage(`--from-variant is one of a, b, c, d, e; got ${JSON.stringify(a["from-variant"])}`)
  }

  const root = (await loadProject(a.root)).root
  const agent = await import("@river/agent")
  const afterTurn = (job: Job) => {
    printJob(root, job, out)
    const firstOk = job.assets?.find((item) => item.render?.ok)
    if (job.status === "answered" && firstOk) {
      out.line(`next: river asset-job accept --root ${root} --job ${job.id} --variants ${firstOk.variant}`)
    }
    return job.status === "answered" ? 0 : 1
  }

  switch (sub) {
    case "start": {
      const s = parseAssetOptions(a, agent)
      if (typeof s === "string") return usage(s)
      const job = await agent.startAssetJob({
        workspaceRoot: root,
        board: a.board ?? DEFAULT_BOARD,
        markId: a.mark!,
        ...(a.job ? { jobId: a.job } : {}),
        ...(a.by ? { by: a.by } : {}),
        ...s,
      })
      return afterTurn(job)
    }
    case "revise": {
      const s = parseAssetOptions(a, agent)
      if (typeof s === "string") return usage(s)
      const job = await agent.reviseAssetJob(root, a.job!, {
        ...s,
        ...(a["from-variant"] ? { fromVariant: a["from-variant"].trim().toLowerCase() } : {}),
      })
      return afterTurn(job)
    }
    case "show": {
      const job = await loadJob(root, a.job!)
      if (jobKind(job) !== "asset") {
        err.line(`river asset-job: job ${a.job} is not an asset job; inspect it with \`river job show --job ${a.job}\``)
        return 1
      }
      printJob(root, job, out)
      const firstOk = job.assets?.find((item) => item.render?.ok)
      if (job.status === "answered" && firstOk) {
        out.line(`next: river asset-job accept --root ${root} --job ${job.id} --variants ${firstOk.variant}`)
      }
      return 0
    }
    case "accept": {
      const variants = a.variants?.split(",").map((v) => v.trim()).filter(Boolean)
      const job = await agent.acceptAssetJob(root, a.job!, {
        ...(variants ? { variants } : {}),
        ...(a.out ? { outFile: a.out } : {}),
        ...(a.overwrite ? { overwrite: true } : {}),
      })
      printJob(root, job, out)
      return job.status === "accepted" ? 0 : 1
    }
    case "dismiss": {
      printJob(root, await agent.dismissAssetJob(root, a.job!, a.reason), out)
      return 0
    }
    default:
      return usage("use start, revise, show, accept or dismiss")
  }
}

/** `river asset providers|generate`. */
export async function cmdAsset(sub: string | undefined, a: AssetArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river asset: ${msg}`)
    return 2
  }
  const agent = await import("@river/agent")
  if (sub === "providers") {
    for (const p of agent.listImageProviders()) {
      out.line(`${p.id}  ${p.label}`)
      out.line(`  default model: ${p.defaultModel}`)
      out.line(`  models: ${p.knownModels.join(", ")}`)
      out.line(`  env keys: ${p.envKeys.join(", ")}`)
      out.line(
        `  capabilities: transparent=${p.capabilities.transparentBackground}, svg-layers=${p.capabilities.svgLayers}, color-font=${p.capabilities.colorFontControl}, scene-effects=${p.capabilities.adaptiveSceneEffects}, refs=${p.capabilities.referenceImages} (max ${p.capabilities.maxReferenceImages}), multi-turn=${p.capabilities.multiTurnRevision}`,
      )
      out.line(`  sizes: ${p.capabilities.supportedSizes.join(", ")}  ratios: ${p.capabilities.supportedAspectRatios.join(", ")}`)
    }
    return 0
  }
  if (sub === "generate") {
    if (!a.prompt?.trim()) return usage('generate needs --prompt "..."')
    if (!a.out?.trim()) return usage("generate needs --out <relPath>")
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.generateProjectAsset({
      workspaceRoot: root,
      prompt: a.prompt,
      outFile: a.out,
      ...(a.ref?.length ? { references: a.ref } : {}),
      ...(a["no-brief"] ? { useBrief: false } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
      ...s,
    })
    out.line(`wrote ${res.file} (${res.width}x${res.height}, ${res.mimeType}, ${res.provider}/${res.model})`)
    return 0
  }
  if (sub === "snap") {
    if (!a.source?.trim()) return usage("snap needs --source <relPath>")
    if (!a.out?.trim()) return usage("snap needs --out <relPath>")
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const project = await loadProject(a.root)
    const srcRel = assertAssetTargetPath(project, a.source.trim(), "image/png")
    const outRel = assertAssetTargetPath(project, a.out.trim(), "image/png")
    const outAbs = safePath(project, outRel)
    if (!a.overwrite && existsSync(outAbs)) {
      throw new Error(`river: ${outRel} already exists; pass --overwrite to replace it`)
    }
    const bytes = await readFile(safePath(project, srcRel))
    const snapOpts: PixelSnapOptions = {
      ...(typeof s.pixelSnap === "object" ? s.pixelSnap : {}),
      ...(s.colorFont?.palette ? { palette: s.colorFont.palette } : project.manifest.imageGen?.palette ? { palette: project.manifest.imageGen.palette } : {}),
    }
    const res = pixelSnapPng(bytes, snapOpts)
    await mkdir(path.dirname(outAbs), { recursive: true })
    const tmp = path.join(path.dirname(outAbs), `.${path.basename(outAbs)}.${randomBytes(6).toString("hex")}.tmp`)
    await writeFile(tmp, res.bytes)
    try {
      await rename(tmp, outAbs)
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
    if (a.json) {
      out.line(JSON.stringify({ file: outRel, width: res.width, height: res.height, gridWidth: res.gridWidth, gridHeight: res.gridHeight, paletteUsed: res.paletteUsed }, null, 2))
      return 0
    }
    out.line(`snapped ${outRel} (${res.width}x${res.height}, grid ${res.gridWidth}x${res.gridHeight}, ${res.paletteUsed.length} colors)`)
    return 0
  }
  const parsePosInt = (flag: string, raw: string | undefined): number | string | undefined => {
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) return `${flag} must be a positive integer`
    return n
  }
  const parseNonNegInt = (flag: string, raw: string | undefined): number | string | undefined => {
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 0) return `${flag} must be a non-negative integer`
    return n
  }
  const parsePosNum = (flag: string, raw: string | undefined): number | string | undefined => {
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return `${flag} must be a positive number`
    return n
  }
  if (sub === "normal-map") {
    if (!a.source?.trim() && !a.session?.trim()) return usage("normal-map needs --source <relPath> or --session <id>")
    if (a.source?.trim() && a.session?.trim()) return usage("normal-map takes --source or --session, not both")
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.generateNormalMap({
      workspaceRoot: root,
      ...(a.source?.trim() ? { sourceFile: a.source.trim() } : {}),
      ...(a.session?.trim() ? { sessionId: a.session.trim() } : {}),
      ...(a.turn?.trim() ? { turnId: a.turn.trim() } : {}),
      ...(a.out?.trim() ? { outFile: a.out.trim() } : {}),
      ...(a.hint?.trim() ? { hint: a.hint.trim() } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
      provider: s.provider,
      model: s.model,
      baseUrl: s.baseUrl,
      apiMode: s.apiMode,
      aspectRatio: s.aspectRatio,
      size: s.size,
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.width}x${res.height}, normal map for ${res.sourceFile})`)
    return 0
  }
  if (sub === "animate") {
    if (!a.source?.trim()) return usage("animate needs --source <baseSprite.png>")
    if (!a.out?.trim()) return usage("animate needs --out <sheet.png>")
    let frames: string[] = [...(a.frame ?? [])]
    if (a["frames-file"]) {
      const raw = await readFile(path.resolve(a.cwd ?? process.cwd(), a["frames-file"]), "utf8")
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
        return usage("--frames-file must be a JSON array of frame description strings")
      }
      frames = [...frames, ...parsed]
    }
    if (frames.length === 0) return usage('animate needs --frame "..." (repeatable) or --frames-file <json>')
    const cols = parsePosInt("--cols", a.cols)
    if (typeof cols === "string") return usage(cols)
    const fps = parsePosNum("--fps", a.fps)
    if (typeof fps === "string") return usage(fps)
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.generateCopyDescribeAnimation({
      workspaceRoot: root,
      baseSpriteFile: a.source.trim(),
      frames,
      ...(a.prompt?.trim() ? { description: a.prompt.trim() } : {}),
      outFile: a.out.trim(),
      ...(cols !== undefined ? { cols } : {}),
      ...(fps !== undefined ? { fps } : {}),
      ...(a["godot-tres"]?.trim() ? { godotSpriteFramesOut: a["godot-tres"].trim() } : {}),
      ...(a["with-normal"] ? { withNormalMap: true } : {}),
      ...(a["normal-out"]?.trim() ? { normalMapOut: a["normal-out"].trim() } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
      ...s,
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.width}x${res.height}, ${res.frameCount} frames in ${res.cols}x${res.rows} grid)`)
    return 0
  }
  if (sub === "design-sheet") {
    if (!a.prompt?.trim()) return usage('design-sheet needs --prompt "..."')
    if (!a.out?.trim()) return usage("design-sheet needs --out <sheet.png>")
    const views = a.views !== undefined ? Number(a.views) : 4
    if (views !== 4 && views !== 8) return usage("--views must be 4 or 8")
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.generateDesignSheet({
      workspaceRoot: root,
      characterPrompt: a.prompt.trim(),
      views,
      ...(a.ref?.length ? { references: a.ref } : {}),
      outFile: a.out.trim(),
      ...(a.overwrite ? { overwrite: true } : {}),
      ...s,
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.width}x${res.height}, ${res.views}-view design sheet)`)
    return 0
  }
  if (sub === "pose-animate") {
    if (!a["design-sheet"]?.trim()) return usage("pose-animate needs --design-sheet <sheet.png>")
    if (!a.out?.trim()) return usage("pose-animate needs --out <anim.png>")
    if (a["pose-preset"] && !POSE_PRESETS.includes(a["pose-preset"] as PosePreset)) {
      return usage(`--pose-preset must be one of ${POSE_PRESETS.join(", ")}`)
    }
    if (a.direction && !POSE_DIRECTIONS.includes(a.direction as PoseDirection)) {
      return usage(`--direction must be one of ${POSE_DIRECTIONS.join(", ")}`)
    }
    const frameCount = parsePosInt("--frame-count", a["frame-count"])
    if (typeof frameCount === "string") return usage(frameCount)
    const cols = parsePosInt("--cols", a.cols)
    if (typeof cols === "string") return usage(cols)
    const fps = parsePosNum("--fps", a.fps)
    if (typeof fps === "string") return usage(fps)
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.generatePoseGuidedAnimation({
      workspaceRoot: root,
      designSheetFile: a["design-sheet"].trim(),
      ...(a["pose-guide"]?.trim() ? { poseGuideFile: a["pose-guide"].trim() } : {}),
      ...(a["pose-preset"] ? { posePreset: a["pose-preset"] as PosePreset } : {}),
      ...(a.direction ? { direction: a.direction as PoseDirection } : {}),
      ...(frameCount !== undefined ? { frameCount } : {}),
      ...(cols !== undefined ? { cols } : {}),
      ...(fps !== undefined ? { fps } : {}),
      ...(a.prompt?.trim() ? { prompt: a.prompt.trim() } : {}),
      ...(a["godot-tres"]?.trim() ? { godotSpriteFramesOut: a["godot-tres"].trim() } : {}),
      ...(a["with-normal"] ? { withNormalMap: true } : {}),
      ...(a["normal-out"]?.trim() ? { normalMapOut: a["normal-out"].trim() } : {}),
      outFile: a.out.trim(),
      ...(a.overwrite ? { overwrite: true } : {}),
      ...s,
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.width}x${res.height}, ${res.frameCount} pose-guided frames)`)
    return 0
  }
  if (sub === "paint-map") {
    if (!a.plan?.trim()) return usage("paint-map needs --plan <layout.png>")
    if (!a.out?.trim()) return usage("paint-map needs --out <map.png>")
    const rawLegend = a.legend ?? (a["legend-file"] ? await readFile(path.resolve(a.cwd ?? process.cwd(), a["legend-file"]), "utf8") : undefined)
    if (!rawLegend) return usage("paint-map needs --legend <json> or --legend-file <path>")
    let legend: Record<string, string>
    try {
      const parsed = JSON.parse(rawLegend) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return usage("map legend must be a JSON object mapping HEX colors to surface names")
      }
      legend = parsed as Record<string, string>
    } catch (e) {
      return usage(`invalid legend JSON: ${(e as Error).message}`)
    }
    const tileWidth = parsePosInt("--tile-width", a["tile-width"])
    if (typeof tileWidth === "string") return usage(tileWidth)
    const tileHeight = parsePosInt("--tile-height", a["tile-height"])
    if (typeof tileHeight === "string") return usage(tileHeight)
    const overlapPx = parseNonNegInt("--overlap", a.overlap)
    if (typeof overlapPx === "string") return usage(overlapPx)
    const s = parseAssetOptions(a, agent)
    if (typeof s === "string") return usage(s)
    const root = (await loadProject(a.root)).root
    const res = await agent.paintTiledMap({
      workspaceRoot: root,
      planFile: a.plan.trim(),
      outFile: a.out.trim(),
      legend,
      ...(tileWidth !== undefined ? { tileWidth } : {}),
      ...(tileHeight !== undefined ? { tileHeight } : {}),
      ...(overlapPx !== undefined ? { overlapPx } : {}),
      ...(a["tiles-dir"]?.trim() ? { saveTilesDir: a["tiles-dir"].trim() } : {}),
      ...(a.prompt?.trim() ? { prompt: a.prompt.trim() } : {}),
      ...(a["with-normal"] ? { withNormalMap: true } : {}),
      ...(a["normal-out"]?.trim() ? { normalMapOut: a["normal-out"].trim() } : {}),
      ...(a["godot-tres"]?.trim() ? { godotCanvasTextureOut: a["godot-tres"].trim() } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
      ...s,
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.width}x${res.height}, ${res.cols}x${res.rows} tiles, overlap ${res.overlapPx}px)`)
    return 0
  }
  return usage("use providers, generate, snap, normal-map, animate, design-sheet, pose-animate or paint-map")
}

function printStudioTurn(turn: AssetStudioTurn, sink: Out, prefix = "  "): void {
  const out = { line: (s: string) => sink.line(terminalText(s)) }
  const exported = turn.exportedPaths?.length ? `  saved: ${turn.exportedPaths.join(", ")}` : ""
  const parent = turn.parentTurnId ? `  from ${turn.parentTurnId}` : ""
  out.line(`${prefix}turn #${turn.index} ${turn.id}  ${turn.file}  ${turn.width}x${turn.height} ${turn.mimeType} (${turn.provider}/${turn.model})${parent}${exported}`)
  out.line(`${prefix}  prompt: ${turn.prompt}`)
}

function printStudioSession(session: AssetStudioSession, sink: Out): void {
  const out = { line: (s: string) => sink.line(terminalText(s)) }
  out.line(`session ${session.id}  "${session.title}"  ${plural(session.turns.length, "turn")}  updated ${session.updatedAt}`)
  for (const turn of session.turns) printStudioTurn(turn, sink)
}

/** `river asset-studio list|show|generate|edit-svg|save [--json]`. */
export async function cmdAssetStudio(sub: string | undefined, a: AssetStudioArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river asset-studio: ${msg}`)
    return 2
  }
  if (!sub || !["list", "show", "generate", "edit-svg", "save"].includes(sub)) {
    return usage("use list, show, generate, edit-svg or save")
  }
  const emitJson = (value: unknown) => out.line(JSON.stringify(value, null, 2))
  const agent = await import("@river/agent")

  switch (sub) {
    case "list": {
      const root = (await loadProject(a.root)).root
      const sessions = await agent.listAssetSessions(root)
      if (a.json) {
        emitJson({ sessions })
        return 0
      }
      if (sessions.length === 0) {
        out.line("no asset studio sessions")
        return 0
      }
      for (const session of sessions) printStudioSession(session, out)
      return 0
    }
    case "show": {
      if (!a.session?.trim()) return usage("show needs --session <id>")
      const root = (await loadProject(a.root)).root
      const session = await agent.loadAssetSession(root, a.session.trim())
      if (a.turn?.trim()) {
        const turnId = a.turn.trim()
        const turn = session.turns.find((t) => t.id === turnId)
        if (!turn) throw new Error(`river: turn ${turnId} not found in session ${session.id}`)
        const svgInfo =
          turn.mimeType === "image/svg+xml"
            ? await agent.readStudioTurnSvg(root, session.id, turn.id)
            : undefined
        if (a.json) {
          emitJson({ session, turn, ...(svgInfo ? svgInfo : {}) })
          return 0
        }
        out.line(terminalText(`session ${session.id}  "${session.title}"`))
        printStudioTurn(turn, out, "")
        if (svgInfo) {
          out.line(
            terminalText(
              `svg: ${svgInfo.doc.width}x${svgInfo.doc.height} viewBox="${svgInfo.doc.viewBox}"  ${plural(svgInfo.doc.layers.length, "layer")}, ${plural(svgInfo.doc.texts.length, "text node")}`,
            ),
          )
          for (const layer of svgInfo.doc.layers) {
            out.line(terminalText(`  layer ${layer.id}${layer.label !== layer.id ? ` (${layer.label})` : ""}: ${layer.visible ? "visible" : "hidden"}, ${plural(layer.elementCount, "element")}`))
          }
          for (const node of svgInfo.doc.texts) {
            out.line(terminalText(`  text[${node.index}]: "${node.text}"${node.fontFamily ? ` font=${node.fontFamily}` : ""}${node.fill ? ` fill=${node.fill}` : ""}`))
          }
        }
        return 0
      }
      if (a.json) {
        emitJson({ session })
        return 0
      }
      printStudioSession(session, out)
      return 0
    }
    case "generate": {
      if (!a.prompt?.trim()) return usage('generate needs --prompt "..."')
      const s = parseAssetOptions(a, agent)
      if (typeof s === "string") return usage(s)
      const root = (await loadProject(a.root)).root
      const { session, turn } = await agent.generateStudioTurn({
        workspaceRoot: root,
        prompt: a.prompt,
        ...(a.session?.trim() ? { sessionId: a.session.trim() } : {}),
        ...(a["from-turn"]?.trim() ? { fromTurnId: a["from-turn"].trim() } : {}),
        ...(a.title?.trim() ? { title: a.title.trim() } : {}),
        ...(a.ref?.length ? { references: a.ref } : {}),
        ...(a["no-brief"] ? { useBrief: false } : {}),
        ...s,
      })
      const svgInfo =
        turn.mimeType === "image/svg+xml"
          ? await agent.readStudioTurnSvg(root, session.id, turn.id).catch(() => undefined)
          : undefined
      if (a.json) {
        emitJson({ session, turn, ...(svgInfo ? { doc: svgInfo.doc } : {}) })
        return 0
      }
      out.line(
        terminalText(
          `session ${session.id}  turn ${turn.id} (#${turn.index})  ${turn.file} (${turn.width}x${turn.height}, ${turn.mimeType}, ${turn.provider}/${turn.model})`,
        ),
      )
      out.line(`next: river asset-studio save --root ${root} --session ${session.id} --turn ${turn.id}`)
      return 0
    }
    case "edit-svg": {
      if (!a.session?.trim()) return usage("edit-svg needs --session <id>")
      if (!a.turn?.trim()) return usage("edit-svg needs --turn <id>")
      if (a.edits !== undefined && a["edits-file"] !== undefined) return usage("pass --edits or --edits-file, not both")
      if (a.svg !== undefined && a["svg-file"] !== undefined) return usage("pass --svg or --svg-file, not both")
      if (a.edits === undefined && a["edits-file"] === undefined && a.svg === undefined && a["svg-file"] === undefined) {
        return usage("edit-svg needs one of --edits <json>, --edits-file <path>, --svg <markup>, or --svg-file <path>")
      }
      const root = (await loadProject(a.root)).root
      const sessionId = a.session.trim()
      const turnId = a.turn.trim()
      const baseCwd = a.cwd ?? process.cwd()
      let nextSvg: string
      if (a.svg !== undefined) {
        nextSvg = a.svg
      } else if (a["svg-file"] !== undefined) {
        nextSvg = await readFile(path.resolve(baseCwd, a["svg-file"]), "utf8")
      } else {
        nextSvg = (await agent.readStudioTurnSvg(root, sessionId, turnId)).svg
      }
      if (a.edits !== undefined || a["edits-file"] !== undefined) {
        const rawEdits =
          a.edits !== undefined
            ? a.edits
            : await readFile(path.resolve(baseCwd, a["edits-file"]!), "utf8")
        let parsed: unknown
        try {
          parsed = JSON.parse(rawEdits)
        } catch (e) {
          return usage(`invalid JSON in ${a.edits !== undefined ? "--edits" : "--edits-file"}: ${(e as Error).message}`)
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return usage("SVG edits must be a JSON object")
        }
        nextSvg = applySvgEdits(nextSvg, parsed as SvgLayerEdits)
      }
      const updated = await agent.updateStudioTurnSvg(root, sessionId, turnId, nextSvg)
      if (a.json) {
        emitJson(updated)
        return 0
      }
      out.line(
        terminalText(
          `updated ${updated.session.id}/${updated.turn.id} (${updated.doc.width}x${updated.doc.height}, ${plural(updated.doc.layers.length, "layer")}, ${plural(updated.doc.texts.length, "text node")})`,
        ),
      )
      return 0
    }
    case "save": {
      if (!a.session?.trim()) return usage("save needs --session <id>")
      if (!a.turn?.trim()) return usage("save needs --turn <id>")
      const root = (await loadProject(a.root)).root
      const res = await agent.saveStudioTurnToProject(root, a.session.trim(), a.turn.trim(), {
        ...(a.out?.trim() ? { outFile: a.out.trim() } : {}),
        ...(a["target-dir"]?.trim() ? { targetDir: a["target-dir"].trim() } : {}),
        ...(a.overwrite ? { overwrite: true } : {}),
      })
      if (a.json) {
        emitJson(res)
        return 0
      }
      out.line(terminalText(`saved ${res.file} (${res.width}x${res.height}, ${res.mimeType})`))
      return 0
    }
    default:
      return usage("use list, show, generate, edit-svg or save")
  }
}

/** `river providers [--json]`: list registered LLM, image, and audio providers. */
export async function cmdProviders(a: { json?: boolean | undefined }, out: Out): Promise<number> {
  const agent = await import("@river/agent")
  const llm = agent.listLlmProviders()
  const image = agent.listImageProviders()
  const audio = agent.listAudioProviders()
  if (a.json) {
    out.line(JSON.stringify({ llm, image, audio }, null, 2))
    return 0
  }
  out.line("LLM providers:")
  for (const p of llm) {
    out.line(`  ${p.id}  ${p.label}  (default: ${p.defaultModel}, tools=${p.supportsTools}, stream=${p.supportsStreaming})`)
  }
  out.line("Image providers:")
  for (const p of image) {
    out.line(`  ${p.id}  ${p.label}  (default: ${p.defaultModel})`)
  }
  out.line("Audio providers:")
  for (const p of audio) {
    out.line(`  ${p.id}  ${p.label}  (kinds: ${p.supportedKinds.join(", ")}, offline=${p.offline})`)
  }
  return 0
}

/** `river audio providers|generate`. */
export async function cmdAudio(sub: string | undefined, a: AudioArgs, out: Out, err: Out): Promise<number> {
  const usage = (msg: string) => {
    err.line(`river audio: ${msg}`)
    return 2
  }
  const agent = await import("@river/agent")
  if (sub === "providers") {
    const providers = agent.listAudioProviders()
    if (a.json) {
      out.line(JSON.stringify({ providers }, null, 2))
      return 0
    }
    for (const p of providers) {
      out.line(`${p.id}  ${p.label}`)
      out.line(`  kinds: ${p.supportedKinds.join(", ")}  offline=${p.offline}`)
      if (p.envKeys.length > 0) out.line(`  env keys: ${p.envKeys.join(", ")}`)
      if (p.defaultModel) out.line(`  default model: ${p.defaultModel}`)
    }
    return 0
  }
  if (sub === "generate") {
    const prompt = a.prompt?.trim()
    if (!prompt) return usage('generate needs a prompt (positional "<prompt>" or --prompt "...")')
    if (!a.out?.trim()) return usage("generate needs --out <relPath>")
    const kind = (a.kind?.trim().toLowerCase() || "sfx") as (typeof agent.AUDIO_KINDS)[number]
    if (!agent.AUDIO_KINDS.includes(kind)) {
      return usage(`--kind must be one of ${agent.AUDIO_KINDS.join(", ")}, got ${JSON.stringify(a.kind)}`)
    }
    let durationSec: number | undefined
    if (a.duration !== undefined) {
      const n = Number(a.duration)
      if (!Number.isFinite(n) || n < 0.05 || n > 15) {
        return usage("--duration must be a number between 0.05 and 15 seconds")
      }
      durationSec = n
    }
    let seed: number | undefined
    if (a.seed !== undefined) {
      const n = Number(a.seed)
      if (!/^-?\d+$/.test(a.seed) || !Number.isSafeInteger(n)) {
        return usage("--seed must be an integer")
      }
      seed = n
    }
    if (a.provider !== undefined) {
      try {
        agent.getAudioProvider(a.provider)
      } catch (e) {
        return usage((e as Error).message)
      }
    }
    const root = (await loadProject(a.root)).root
    const res = await agent.generateProjectAudio({
      workspaceRoot: root,
      prompt,
      kind,
      outFile: a.out.trim(),
      ...(a.provider ? { provider: a.provider } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(a.voice?.trim() ? { voice: a.voice.trim() } : {}),
      ...(a.model?.trim() ? { model: a.model.trim() } : {}),
      ...(a["base-url"]?.trim() ? { baseUrl: a["base-url"].trim() } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(
      terminalText(
        `wrote ${res.file} (${res.bytes} bytes, ${res.durationSec.toFixed(2)}s, ${res.mimeType}, ${res.provider}${res.preset ? `/${res.preset}` : ""})`,
      ),
    )
    return 0
  }
  if (sub === "spectrogram") {
    if (!a.source?.trim()) return usage("spectrogram needs --source <spectrogram.png>")
    if (!a.out?.trim()) return usage("spectrogram needs --out <sound.wav>")
    let durationSec: number | undefined
    if (a.duration !== undefined) {
      const n = Number(a.duration)
      if (!Number.isFinite(n) || n < 0.05 || n > 30) return usage("--duration must be a number between 0.05 and 30 seconds")
      durationSec = n
    }
    let minFreqHz: number | undefined
    if (a["min-hz"] !== undefined) {
      const n = Number(a["min-hz"])
      if (!Number.isFinite(n) || n < 20) return usage("--min-hz must be a finite number >= 20")
      minFreqHz = n
    }
    let maxFreqHz: number | undefined
    if (a["max-hz"] !== undefined) {
      const n = Number(a["max-hz"])
      if (!Number.isFinite(n) || n < 20) return usage("--max-hz must be a finite number >= 20")
      maxFreqHz = n
    }
    let seed: number | undefined
    if (a.seed !== undefined) {
      const n = Number(a.seed)
      if (!/^-?\d+$/.test(a.seed) || !Number.isSafeInteger(n)) return usage("--seed must be an integer")
      seed = n
    }
    const root = (await loadProject(a.root)).root
    const res = await agent.convertProjectSpectrogramToWav({
      workspaceRoot: root,
      spectrogramFile: a.source.trim(),
      outFile: a.out.trim(),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(minFreqHz !== undefined ? { minFreqHz } : {}),
      ...(maxFreqHz !== undefined ? { maxFreqHz } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(a["bottom-quarter"] ? { bottomQuarterOnly: true } : {}),
      ...(a.overwrite ? { overwrite: true } : {}),
    })
    if (a.json) {
      out.line(JSON.stringify(res, null, 2))
      return 0
    }
    out.line(`wrote ${res.file} (${res.bytes} bytes, ${res.durationSec.toFixed(2)}s from ${res.sourceFile})`)
    return 0
  }
  return usage("use providers, generate or spectrogram")
}
