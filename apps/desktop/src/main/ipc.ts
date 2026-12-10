import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path"
import { type BrowserWindow, dialog, ipcMain, shell } from "electron"
import type {
  AgentEvent,
  AgentTurnRequest,
  AntigravityCliStatus,
  AssetStudioSession,
  AudioProviderInfo,
  ClaudeCodeStatus,
  GeminiCliStatus,
  JobAgentSettings,
  JobDeps,
  PermissionDecision,
  RunTurn,
  ThinkingLevel,
  WritingJobDeps,
  WritingTakeView,
} from "@river/agent"
import { ANTIGRAVITY_MODELS, CLAUDE_MODELS, GEMINI_MODELS, isValidModel } from "@river/agent"
import {
  buildGodotSpriteFramesTres,
  checkGodotProject,
  createGodotAdapter,
  expandEnv,
  inspectGodotProject,
  installGodotRuntime,
  kitFileText,
  linesToRead,
} from "@river/adapter-godot"
import {
  type ApplyWorktreeChangesResult,
  type Capture,
  type ChangePlan,
  type ChatThread,
  type ChatThreadMeta,
  type CheckDataResult,
  type Checkpoint,
  type Diagnostic,
  type EngineAdapter,
  type GameState,
  type Playtest,
  type Project,
  type PromoteThreadResult,
  type ReviewStatus,
  type ReviewThread,
  type StateSchema,
  type Story,
  type StoryWorkspace,
  type WorktreeFileChange,
  DEFAULT_BOARD,
  IMAGE_CARD_W,
  addPassage,
  addThread,
  applyWorktreeChanges,
  boardDir,
  briefPath,
  captureShot,
  captureShots,
  cardHeight,
  choiceTarget,
  contentPassages,
  createPlaytest,
  deleteChat,
  deletePassage,
  diffJobWorktree,
  ensureBoard,
  evalCond,
  exportStory,
  extractStrings,
  formatClosed,
  formatCond,
  formatStringsCsv,
  formatStringsJson,
  formatStringsPo,
  imageSizeFromBytes,
  initProject,
  lint,
  lintNarrative,
  lintStoryInWorkspace,
  listBoards,
  listCaptures,
  listChats,
  listCheckpoints,
  listPlans,
  listStories,
  listThreads,
  loadBoard,
  loadChat,
  loadJob,
  loadMark,
  loadProject,
  loadSchema,
  loadStory,
  loadStoryWorkspace,
  occupiedRects,
  openChoices,
  pacingReport,
  parseSvgDocument,
  parseTwee3,
  parseTwineHtml,
  pathsAnalysis,
  placeRow,
  promoteThreadToBoardMark,
  pruneCheckpoints,
  readBrief,
  readVoice,
  renamePassage,
  reply,
  resolveAdapter,
  restoreCheckpoint,
  runCheckData,
  safePath,
  sampleTranscripts,
  sanitizeSvg,
  saveCard,
  saveChat,
  saveStory,
  setPassagePositions,
  setPlanStatus,
  setStatus,
  simulateStory,
  startPassage,
  updatePassageTags,
  updatePassageText,
  validateDataTables,
  voicePath,
  writeAtomic,
  writeTwee3,
} from "@river/core"
import type {
  AgentPrefsUpdate,
  AgentStartRequest,
  AgentStatus,
  AssetJobOptions,
  AssetStudioSessionDTO,
  AssetStudioTurnDTO,
  AudioGenerateInput,
  AudioGenerateResultDTO,
  CanvasTheme,
  CaptureDTO,
  CardDTO,
  ExportSpriteFramesInput,
  ExportSpriteFramesResultDTO,
  FramesDTO,
  GodotCheckCombinedDTO,
  I18nExportFormat,
  I18nExtractResultDTO,
  ImageGenPrefsInput,
  ImageGenStatus,
  JobDTO,
  NarrativeQaDTO,
  NarrativeQaOptions,
  OpenStateDTO,
  PathsResultDTO,
  PlaySnapshot,
  ProjectAssetFileDTO,
  ProjectAudioFileDTO,
  ProjectDocsDTO,
  ProjectInfo,
  ProjectInitRequest,
  StoryAutoExportResult,
  StoryDTO,
  StudioGenerateInput,
} from "../shared/api"
import { asciiLine } from "../shared/approval"
import { defaultSpriteFramesPath, defaultStoryFileName, projectSlug, validateStateSchema } from "../shared/stateSchema"
import { type AssetApi, type AudioApi, type JobApi, type WritingApi, loadAgent } from "./agent"
import { type Approvals, registerApproval } from "./approval"
import { passageDTO, storyDTO } from "./dto"
import { validateExternalUrl } from "./externalUrl"
import { buildImageGenStatus } from "./imageGenPrefs"
import { defaultModelForBackend } from "./modelPrefs"
import * as settings from "./settings"
import { boardHandlers, cardResolver, closeRowGap, jobLogFile, jobRevisable, lookingJobs, riverFileUrl } from "./board"
import { type ProjectWatch, noteOwnWrite, watchProject } from "./watch"
import { PermissionWaits } from "./permissions"
import { StoryCache, staleStories, storyIdsFor } from "./storyCache"
import { AgentWork } from "./work"

let project: Project | null = null
let projectError: { root: string; message: string } | null = null
let projectWatch: ProjectWatch | null = null
let getWindow: () => BrowserWindow | null = () => null
let approvals: Approvals | null = null

export function currentProject(): Project | null {
  return project
}

const send = (channel: string, payload: unknown) => {
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function need(): Project {
  if (!project) throw new Error("No project is open.")
  return project
}

/** Open a project folder (the one with river.json). Remembers it unless `remember` is false. */
export async function openProject(root: string, remember = true): Promise<void> {
  const abs = resolve(root)
  approvals?.closeAll()
  await projectWatch?.stop()
  projectWatch = null
  storyCache.invalidate()
  try {
    project = await loadProject(abs)
    // Again now the new project is current: a read during loadProject may have cached the old project's story.
    storyCache.invalidate()
    projectError = null
    if (remember) settings.setLastProject(project.root)
    projectWatch = watchProject(project, (changes) => {
      const stale = staleStories(changes)
      if (stale === "all") storyCache.invalidate()
      else for (const rel of stale) storyCache.invalidate(rel)
      approvals?.changed(changes)
      send("fs:change", changes)
    })
    const opened = project.root
    // Fails only jobs whose owning process is gone, so a job this app or the CLI is running survives a re-open.
    void loadAgent()
      .then((a) => a.jobs?.recoverJobs(opened))
      .catch((err: unknown) => console.warn("river: could not recover jobs", err))
  } catch (err) {
    project = null
    storyCache.invalidate()
    projectError = { root: abs, message: err instanceof Error ? err.message : String(err) }
  }
}

async function projectInfo(): Promise<ProjectInfo | null> {
  if (!project) {
    return projectError ? { root: projectError.root, name: "", board: DEFAULT_BOARD, engine: "", stories: [], shots: [], error: projectError.message } : null
  }
  const [boards, stories, hasWebPreview] = await Promise.all([
    listBoards(project.root),
    listStories(project),
    stat(join(project.root, "index.html")).then((s) => s.isFile(), () => false),
  ])
  const last = settings.getLastBoard(project.root)
  return {
    root: project.root,
    name: project.manifest.name,
    board: last && boards.includes(last) ? last : boards.includes(DEFAULT_BOARD) || boards.length === 0 ? DEFAULT_BOARD : boards[0]!,
    engine: project.manifest.engine,
    stories,
    shots: project.manifest.shots,
    ...(project.manifest.checkData ? { hasCheckData: true } : {}),
    ...(hasWebPreview ? { hasWebPreview: true } : {}),
  }
}

interface ParsedStory {
  story: Story
  schema: StateSchema
  /** The StoryDTO with parse, lint and narrative diagnostics, built on first use and kept for the given workspace. */
  dto(ws?: StoryWorkspace, storyId?: string): StoryDTO
}

interface CachedWorkspace {
  ids: Map<string, string>
  workspace: StoryWorkspace | undefined
}

/**
 * Parsed stories by file, for the read-only handlers (load, paths, open state, playtest start). Cleared when a project
 * opens, when River writes a story, and when the watcher reports a story, state or manifest change. Handlers that
 * write read the file fresh, so an outside edit the watcher has not reported yet is never written over.
 */
const storyCache = new StoryCache<ParsedStory, CachedWorkspace>()

async function parseStory(p: Project, rel: string): Promise<ParsedStory> {
  const [{ story, diagnostics }, schema] = await Promise.all([loadStory(p, rel), loadSchema(p)])
  let cached: { ws: StoryWorkspace | undefined; storyId: string | undefined; dto: StoryDTO } | undefined
  return {
    story,
    schema,
    dto: (ws, storyId) => {
      if (!cached || cached.ws !== ws || cached.storyId !== storyId) {
        const core = ws && storyId ? lintStoryInWorkspace(ws, storyId, story, schema) : lint(story, schema)
        const narrative: Diagnostic[] = lintNarrative(story, schema, {
          ...(p.manifest.copyBudgets ? { copyBudgets: p.manifest.copyBudgets } : {}),
          shotIds: p.manifest.shots.map((s) => s.id),
        })
        cached = { ws, storyId, dto: storyDTO(story, [...diagnostics, ...core, ...narrative], schema) }
      }
      return cached.dto
    },
  }
}

/** The story as parsed now, from the cache when it is there. */
function readStory(rel: string): Promise<ParsedStory> {
  const p = need()
  return storyCache.get(rel, () => parseStory(p, rel))
}

/**
 * Multi-story workspace (cached alongside parsed stories and dropped on any story, state or manifest change).
 * Single-story projects skip building a workspace so their performance and behavior stay unchanged.
 */
function readWorkspace(p: Project): Promise<CachedWorkspace> {
  return storyCache.getWorkspace(async () => {
    const files = await listStories(p)
    const ids = storyIdsFor(files, p.manifest.stories)
    if (files.length < 2) return { ids, workspace: undefined }
    const loaded = await Promise.all(
      files.map(async (file) => ({
        file,
        id: ids.get(file) ?? basename(file).replace(/\.(twee|tw)$/i, ""),
        story: (await storyCache.get(file, () => parseStory(p, file))).story,
      })),
    )
    return { ids, workspace: loadStoryWorkspace(loaded) }
  })
}

function storyIdFrom(ws: CachedWorkspace, rel: string): string {
  const norm = rel.replace(/\\/g, "/")
  return ws.ids.get(norm) ?? basename(norm).replace(/\.(twee|tw)$/i, "")
}

async function storyDto(rel: string): Promise<StoryDTO> {
  const p = need()
  const [entry, ws] = await Promise.all([readStory(rel), readWorkspace(p)])
  return ws.workspace ? entry.dto(ws.workspace, storyIdFrom(ws, rel)) : entry.dto()
}

/** The story read from disk now, for a handler that writes it. */
async function freshStory(rel: string): Promise<Story> {
  return (await loadStory(need(), rel)).story
}

const storyWritten = new Set<(rel: string) => void>()

/** Call `cb` after River writes a story file (used by smoke mode). Returns an unsubscribe function. */
export function onStoryWritten(cb: (rel: string) => void): () => void {
  storyWritten.add(cb)
  return () => storyWritten.delete(cb)
}

/** Write a story file, telling the watcher first so it does not report River's own write as an outside change. */
async function writeStory(rel: string, story: Story): Promise<void> {
  const p = need()
  noteOwnWrite(safePath(p, rel), writeTwee3(story))
  storyCache.invalidate(rel)
  try {
    await saveStory(p, rel, story)
  } finally {
    // Again after the write: a read that started during it may have cached the old text.
    storyCache.invalidate(rel)
  }
  for (const cb of storyWritten) cb(rel)
}

async function storyAfterWrite(rel: string, story: Story): Promise<StoryDTO> {
  await writeStory(rel, story)
  return storyDto(rel)
}

// ---- playtest sessions live here; the Playtest object holds closures and cannot cross IPC.
const sessions = new Map<string, { pt: Playtest; story: Story }>()

function snapshot(sessionId: string): PlaySnapshot {
  const s = sessions.get(sessionId)
  if (!s) throw new Error("This playtest has ended. Start it again.")
  const { pt, story } = s
  const byId = new Map(story.passages.map((p) => [p.id, p]))
  const history = pt.history()
  return {
    sessionId,
    passage: passageDTO(story, pt.current()),
    renderedText: pt.renderedText(),
    choices: pt.choices().map(({ choice, open, closed }) => ({
      label: choice.label,
      target: choice.target,
      open,
      // A `@return` choice has no passage target but is not broken.
      broken: choiceTarget(story, choice.target).kind === "missing",
      ...(choice.when ? { when: formatCond(choice.when) } : {}),
      ...(choice.hint ? { hint: choice.hint } : {}),
      ...(closed ? { closedReason: formatClosed(closed) } : {}),
    })),
    interrupts: pt.interrupts().map(({ passage, open }) => ({
      id: passage.id,
      name: passage.name,
      open,
      ...(passage.when ? { when: formatCond(passage.when) } : {}),
    })),
    storylets: pt.storylets().map(({ passage, open, weight, priority, cooldownLeft }) => ({
      id: passage.id,
      name: passage.name,
      open,
      weight,
      priority,
      cooldownLeft,
    })),
    inInterrupt: history.at(-1)?.returnTo !== undefined,
    state: pt.state(),
    history: history.map((h) => byId.get(h.passageId)?.name ?? h.passageId),
    isOver: pt.isOver(),
    canUndo: history.length > 1,
  }
}

// ---- frames
function fileUrl(p: Project, abs: string): string {
  const rel = relative(p.root, abs)
  return "river-file://project/" + rel.split(sep).map(encodeURIComponent).join("/")
}

function captureDTO(p: Project, c: Capture): CaptureDTO {
  return { shotId: c.shotId, rev: c.rev, at: c.at, urls: c.files.map((f) => fileUrl(p, f)) }
}

/** Adapters River ships. A project on another engine captures through river.json's `adapter.<engine>.command`. */
const ADAPTERS: readonly EngineAdapter[] = [createGodotAdapter()]

/** The project's capture adapter. Throws (saying what to set in river.json) when its engine has none. */
const adapterFor = (p: Project): EngineAdapter => resolveAdapter(p, ADAPTERS)

function canCapture(p: Project): boolean {
  try {
    adapterFor(p)
    return true
  } catch {
    return false
  }
}

// ---- agent turns
/** Review threads are committed with the game, so the person at this desk is "you", never their account name. */
const YOU = "you"

const turns = new Map<string, AbortController>()
const permissions = new PermissionWaits()
const work = new AgentWork()

/** On quit: stop every agent turn (chat, concept drawing, look at renders) and wait for them, at most `timeoutMs`. */
export function stopAgentWork(timeoutMs: number): Promise<void> {
  return work.stopAll(timeoutMs)
}

/** A concept job's turns, stopped with the rest of the app's agent work when it quits. */
const tracked =
  (base: RunTurn): RunTurn =>
  (req, h) =>
    work.track(base(req, { ...h, signal: work.signal(h.signal) }))

/** Last `claude auth status` result (allowlisted fields only; never written to disk). */
let claudeCache: ClaudeCodeStatus | null = null
let claudeCheck: Promise<ClaudeCodeStatus | null> | undefined
/** Last `gemini --version` result (never reads or stores OAuth tokens). */
let geminiCache: GeminiCliStatus | null = null
let geminiCheck: Promise<GeminiCliStatus | null> | undefined
/** Last `agy models` result (never reads or stores credentials). */
let antigravityCache: AntigravityCliStatus | null = null
let antigravityCheck: Promise<AntigravityCliStatus | null> | undefined
const CLI_STATUS_TIMEOUT_MS = 20_000

async function claudeStatus(refresh: boolean): Promise<ClaudeCodeStatus | null> {
  if (claudeCache && !refresh) return claudeCache
  claudeCheck ??= (async () => {
    const agent = await loadAgent()
    if (!agent.claudeStatus) return null
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), CLI_STATUS_TIMEOUT_MS))
    const s = await Promise.race([agent.claudeStatus(settings.getAgentPrefs().claudePath).catch(() => null), timeout])
    if (s) claudeCache = s
    return claudeCache
  })().finally(() => {
    claudeCheck = undefined
  })
  return claudeCheck
}

async function geminiStatus(refresh: boolean): Promise<GeminiCliStatus | null> {
  if (geminiCache && !refresh) return geminiCache
  geminiCheck ??= (async () => {
    const agent = await loadAgent()
    if (!agent.geminiStatus) return null
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), CLI_STATUS_TIMEOUT_MS))
    const s = await Promise.race([agent.geminiStatus(settings.getAgentPrefs().geminiPath).catch(() => null), timeout])
    if (s) geminiCache = s
    return geminiCache
  })().finally(() => {
    geminiCheck = undefined
  })
  return geminiCheck
}

async function antigravityStatus(refresh: boolean): Promise<AntigravityCliStatus | null> {
  if (antigravityCache && !refresh) return antigravityCache
  antigravityCheck ??= (async () => {
    const agent = await loadAgent()
    if (!agent.antigravityStatus) return null
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), CLI_STATUS_TIMEOUT_MS))
    const s = await Promise.race([agent.antigravityStatus(settings.getAgentPrefs().agyPath).catch(() => null), timeout])
    if (s) antigravityCache = s
    return antigravityCache
  })().finally(() => {
    antigravityCheck = undefined
  })
  return antigravityCheck
}

async function agentStatus(refreshCli = false): Promise<AgentStatus> {
  const agent = await loadAgent()
  const prefs = settings.getAgentPrefs()
  const [claudeCode, geminiCli, antigravityCli] = await Promise.all([
    claudeStatus(refreshCli),
    geminiStatus(refreshCli),
    antigravityStatus(refreshCli),
  ])
  const hasGeminiKey = settings.hasGeminiApiKey()
  const fallback =
    claudeCode?.installed && claudeCode.loggedIn
      ? "claude-code"
      : antigravityCli?.installed && antigravityCli.loggedIn
        ? "antigravity-cli"
        : geminiCli?.installed && geminiCli.loggedIn
          ? "gemini-cli"
          : hasGeminiKey
            ? "gemini-api"
            : "api-key"
  const backend = prefs.backend ?? fallback
  const claudeModels = [...CLAUDE_MODELS]
  const geminiModels = [...GEMINI_MODELS]
  const antigravityModels =
    antigravityCli?.models && antigravityCli.models.length > 0
      ? antigravityCli.models.map((m) => m.id)
      : [...ANTIGRAVITY_MODELS]
  const knownModels =
    backend === "antigravity-cli"
      ? antigravityModels
      : backend === "gemini-api" || backend === "gemini-cli"
        ? geminiModels
        : claudeModels
  return {
    available: Boolean(agent.start),
    ...(agent.reason ? { reason: agent.reason } : {}),
    hasKey: settings.hasApiKey(),
    hasGeminiKey,
    encryptionAvailable: await settings.encryptionAvailable(),
    backend,
    backendChosen: prefs.backend !== undefined,
    model: prefs.modelChosen ? prefs.model : defaultModelForBackend(backend),
    knownModels,
    claudeModels,
    geminiModels,
    antigravityModels,
    thinkingLevel: prefs.thinkingLevel,
    ...(prefs.selfCheckModel ? { selfCheckModel: prefs.selfCheckModel } : {}),
    ...(prefs.claudePath ? { claudePath: prefs.claudePath } : {}),
    ...(prefs.geminiPath ? { geminiPath: prefs.geminiPath } : {}),
    ...(prefs.agyPath ? { agyPath: prefs.agyPath } : {}),
    ...(prefs.googleCloudProject ? { googleCloudProject: prefs.googleCloudProject } : {}),
    selfCheck: prefs.selfCheck,
    claudeCode,
    geminiCli,
    antigravityCli,
  }
}

type TurnAuth = Pick<
  AgentTurnRequest,
  "backend" | "apiKey" | "claudePath" | "geminiApiKey" | "geminiBaseUrl" | "geminiPath" | "agyPath" | "googleCloudProject" | "thinkingLevel"
>

async function turnAuth(status: AgentStatus): Promise<TurnAuth> {
  if (status.backend === "api-key") {
    const apiKey = await settings.getApiKey()
    if (!apiKey) throw new Error("Add an Anthropic API key in Settings first.")
    return { backend: "api-key", apiKey }
  }
  if (status.backend === "gemini-api") {
    const geminiApiKey = await settings.getGeminiApiKey()
    if (!geminiApiKey) throw new Error("Add a Gemini API key in Settings (or set GEMINI_API_KEY) first.")
    const imgPrefs = settings.getImageGenPrefs()
    const geminiBaseUrl = (!imgPrefs.provider || imgPrefs.provider === "gemini") && imgPrefs.baseUrl ? imgPrefs.baseUrl : undefined
    return {
      backend: "gemini-api",
      geminiApiKey,
      apiKey: geminiApiKey,
      ...(geminiBaseUrl ? { geminiBaseUrl } : {}),
      thinkingLevel: status.thinkingLevel ?? "high",
    }
  }
  if (status.backend === "antigravity-cli") {
    return { backend: "antigravity-cli", ...(status.agyPath ? { agyPath: status.agyPath } : {}) }
  }
  if (status.backend === "gemini-cli") {
    return {
      backend: "gemini-cli",
      ...(status.geminiPath ? { geminiPath: status.geminiPath } : {}),
      ...(status.googleCloudProject ? { googleCloudProject: status.googleCloudProject } : {}),
    }
  }
  return { backend: "claude-code", ...(status.claudePath ? { claudePath: status.claudePath } : {}) }
}

async function jobApi(): Promise<JobApi> {
  const agent = await loadAgent()
  if (!agent.jobs) throw new Error(agent.jobsReason ?? "Concept jobs are unavailable.")
  return agent.jobs
}

async function writingApi(): Promise<WritingApi> {
  const agent = await loadAgent()
  if (!agent.writing) throw new Error(agent.writingReason ?? "Writing jobs are unavailable.")
  return agent.writing
}

async function assetsApi(): Promise<AssetApi> {
  const agent = await loadAgent()
  if (!agent.assets) throw new Error(agent.assetsReason ?? "Asset generation is unavailable.")
  return agent.assets
}

async function audioApi(): Promise<AudioApi> {
  const agent = await loadAgent()
  if (!agent.audio) throw new Error(agent.audioReason ?? "Audio generation is unavailable.")
  return agent.audio
}

async function imageGenStatus(): Promise<ImageGenStatus> {
  const agent = await loadAgent()
  const providers = agent.assets?.listImageProviders() ?? []
  const prefs = settings.getImageGenPrefs()
  const projectImageGen = project?.manifest.imageGen
  const encryptionAvailable = await settings.encryptionAvailable()
  const preliminary = buildImageGenStatus({
    prefs,
    projectImageGen,
    providers,
    hasStoredKey: false,
    encryptionAvailable,
  })
  const hasStoredKey = settings.hasImageApiKey(preliminary.provider)
  const envKeyName = agent.assets ? agent.assets.resolveImageApiKey(preliminary.provider, undefined, process.env).envKey : undefined
  return buildImageGenStatus({
    prefs,
    projectImageGen,
    providers,
    hasStoredKey,
    envKeyName,
    encryptionAvailable,
  })
}

/** A passage named `name` with `rawText` as its body, parsed as the story file parses it (river-mcp's story_add_passage does the same). */
function newPassage(name: string, tags: readonly string[], rawText: string, file: string) {
  const escape = (x: string) => x.replace(/[\\[\]{}]/g, (c) => `\\${c}`)
  const header = `:: ${escape(name)}${tags.length > 0 ? ` [${tags.map(escape).join(" ")}]` : ""}`
  // A body line starting with "::" would start another passage.
  const body = rawText.replace(/\r\n?/g, "\n").split("\n").map((l) => (l.startsWith("::") ? `\\${l}` : l)).join("\n")
  const passage = parseTwee3(`${header}\n${body}\n`, file).story.passages[0]
  if (!passage) throw new Error(`Could not read the new passage ${JSON.stringify(name)}.`)
  return passage
}

/**
 * The look at a job's renders (and a writing job's table read) runs as the job's own turns do: the user's backend, key
 * or claude path, and model — the self-check model from Settings when one is set.
 */
async function lookSettings(): Promise<false | JobAgentSettings> {
  if (!settings.getAgentPrefs().selfCheck) return false
  try {
    const status = await agentStatus()
    return { model: status.selfCheckModel ?? status.model, ...(await turnAuth(status)) }
  } catch (err) {
    // Without a way to run the look, the renders are still worth showing: answer with the note as written.
    console.warn("river: skipping the look at the renders:", err instanceof Error ? err.message : String(err))
    return false
  }
}

/** A short turn, as core's own look at the renders runs it. */
const LOOK_LIMITS = { maxTurns: 6, effort: "low" } as const

/** Approve runs still going (rendering, then the look), settled either way. */
const approving = new Map<string, Promise<void>>()

/** Tell the canvas a job's cards changed although its file did not (the look started or ended). */
const jobTouched = (jobId: string) => send("fs:change", [{ kind: "job", rel: `.river/jobs/${jobId}.json` }])

/** The approval window open now, if any (smoke mode drives it). */
export function approvalWindow(): BrowserWindow | null {
  return approvals?.window() ?? null
}

/**
 * `jobDeps` goes to startConceptJob as its deps (smoke mode passes a fake agent turn); `onApprove` lets a smoke count
 * approve calls; `smoke` gives the approval window smoke mode's window settings.
 */
export function registerIpc(windowGetter: () => BrowserWindow | null, opts: { jobDeps?: JobDeps; onApprove?: () => void; smoke?: boolean } = {}): void {
  getWindow = windowGetter
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R> | R) =>
    ipcMain.handle(channel, (_e, ...args) => fn(...(args as A)))

  handle("project:get", () => projectInfo())
  handle("project:pick", async () => {
    const win = getWindow()
    const opts = { title: "Open a River project (the folder with river.json)", properties: ["openDirectory" as const] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const dir = res.filePaths[0]
    if (res.canceled || !dir) return projectInfo()
    await openProject(dir)
    sessions.clear()
    return projectInfo()
  })
  handle("project:pickDir", async (title?: string): Promise<string | null> => {
    const win = getWindow()
    const dialogOpts = {
      title: title?.trim() || "Choose folder",
      properties: ["openDirectory" as const, "createDirectory" as const],
    }
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0]
  })
  handle("project:init", async (req: ProjectInitRequest): Promise<ProjectInfo | null> => {
    const name = String(req?.name ?? "").trim()
    if (!name) throw new Error("Project name cannot be empty.")
    let targetDir: string | undefined
    if (req.dir?.trim()) {
      targetDir = resolve(req.dir.trim())
    } else if (req.parentDir?.trim()) {
      targetDir = join(resolve(req.parentDir.trim()), projectSlug(name))
    } else {
      const win = getWindow()
      const dialogOpts = {
        title: "Choose parent folder for the new River project",
        properties: ["openDirectory" as const, "createDirectory" as const],
      }
      const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
      const picked = res.filePaths[0]
      if (res.canceled || !picked) return null
      targetDir = join(resolve(picked), projectSlug(name))
    }
    const created = await initProject(targetDir, { name, template: req.template })
    if (req.template === "godot-2d") {
      await installGodotRuntime(created.root)
    }
    await openProject(created.root)
    sessions.clear()
    return projectInfo()
  })

  const readOptionalDoc = async (filePath: string): Promise<{ text: string; exists: boolean }> => {
    try {
      return { text: await readFile(filePath, "utf8"), exists: true }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { text: "", exists: false }
      throw err
    }
  }

  handle("project:readDocs", async (): Promise<ProjectDocsDTO> => {
    const p = need()
    const [brief, voice, schema] = await Promise.all([
      readOptionalDoc(briefPath(p.root)),
      readOptionalDoc(voicePath(p.root)),
      loadSchema(p).catch(() => ({} as StateSchema)),
    ])
    return {
      brief: brief.text,
      voice: voice.text,
      briefExists: brief.exists,
      voiceExists: voice.exists,
      schema,
      stateFile: p.manifest.state,
    }
  })

  handle("project:saveDoc", async (kind: "brief" | "voice", content: string): Promise<void> => {
    const p = need()
    if (kind !== "brief" && kind !== "voice") throw new Error(`Unknown document kind: ${String(kind)}`)
    const target = kind === "brief" ? briefPath(p.root) : voicePath(p.root)
    const text = typeof content === "string" ? content : ""
    noteOwnWrite(target, text)
    await writeAtomic(target, text)
    projectWatch?.add(target)
  })

  handle("project:saveSchema", async (schema: StateSchema): Promise<StateSchema> => {
    const p = need()
    const checked = validateStateSchema(schema)
    if (!checked.ok) throw new Error(checked.errors.join("\n"))
    const target = safePath(p, p.manifest.state)
    const text = JSON.stringify(checked.schema, null, 2) + "\n"
    noteOwnWrite(target, text)
    storyCache.invalidate()
    await writeAtomic(target, text)
    try {
      return await loadSchema(p)
    } finally {
      storyCache.invalidate()
    }
  })

  const resolveGodotProjectDir = (p: Project): string => {
    const rawRel = p.manifest.adapter?.godot?.project
    const expanded = rawRel ? expandEnv(rawRel, process.env, "adapter.godot.project") : "."
    return safePath(p, expanded)
  }

  const resolveGodotBin = (p: Project): { bin?: string; error?: string } => {
    const rawBin = p.manifest.adapter?.godot?.bin
    if (rawBin) {
      try {
        return { bin: expandEnv(rawBin, process.env, "adapter.godot.bin") }
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (process.env.GODOT_BIN) return { bin: process.env.GODOT_BIN }
    return { error: 'Godot binary is not configured. Set "adapter.godot.bin" in river.json or set the GODOT_BIN environment variable.' }
  }

  handle("godot:installRuntime", async (): Promise<{ files: string[] }> => {
    const p = need()
    const godotDir = resolveGodotProjectDir(p)
    const written = await installGodotRuntime(godotDir)
    return { files: written.map((abs) => relative(p.root, abs).split(sep).join("/")) }
  })

  handle("godot:check", async (): Promise<GodotCheckCombinedDTO> => {
    const p = need()
    const tableDiagnostics = await validateDataTables(p)
    const godotDir = resolveGodotProjectDir(p)
    const resolved = resolveGodotBin(p)
    if (!resolved.bin) {
      return {
        ok: false,
        godotAvailable: false,
        ...(resolved.error ? { godotError: resolved.error } : {}),
        checkedScripts: [],
        godotDiagnostics: [],
        tableDiagnostics,
      }
    }
    try {
      const res = await checkGodotProject(godotDir, { bin: resolved.bin })
      const tablesOk = tableDiagnostics.every((d) => d.severity !== "error")
      return {
        ok: res.ok && tablesOk,
        godotAvailable: true,
        checkedScripts: res.checked,
        godotDiagnostics: res.diagnostics,
        tableDiagnostics,
      }
    } catch (err) {
      return {
        ok: false,
        godotAvailable: false,
        godotError: err instanceof Error ? err.message : String(err),
        checkedScripts: [],
        godotDiagnostics: [],
        tableDiagnostics,
      }
    }
  })

  handle("godot:inspect", async () => {
    const p = need()
    return inspectGodotProject(resolveGodotProjectDir(p))
  })

  handle("godot:open", async (mode: "editor" | "play" = "editor"): Promise<{ bin: string; projectDir: string }> => {
    const p = need()
    const godotDir = resolveGodotProjectDir(p)
    const resolved = resolveGodotBin(p)
    if (!resolved.bin) throw new Error(resolved.error ?? "Godot binary is not configured.")
    const args = mode === "play" ? ["--path", godotDir] : ["-e", "--path", godotDir]
    await new Promise<void>((res, rej) => {
      const child = spawn(resolved.bin!, args, { detached: true, stdio: "ignore", windowsHide: false })
      child.once("error", (err) => rej(new Error(`Could not launch Godot (${resolved.bin}): ${err.message}`)))
      child.once("spawn", () => {
        child.unref()
        res()
      })
    })
    return { bin: resolved.bin, projectDir: godotDir }
  })

  handle("checkpoints:list", async (): Promise<Checkpoint[]> => {
    const p = need()
    try {
      return await listCheckpoints(p.root)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/not a git repository/i.test(msg)) {
        throw new Error("This project folder is not a git repository. Initialize git to use checkpoints.")
      }
      throw err
    }
  })

  handle("checkpoints:prune", async (keep: number): Promise<{ pruned: Checkpoint[]; remaining: Checkpoint[] }> => {
    const p = need()
    const count = Number(keep)
    if (!Number.isInteger(count) || count < 0) throw new Error("Keep count must be a whole number (0 or more).")
    const pruned = await pruneCheckpoints(p.root, count)
    const remaining = await listCheckpoints(p.root)
    return { pruned, remaining }
  })

  handle("story:load", async (rel: string) => storyDto(rel))
  handle("story:create", async (fileName: string, title?: string): Promise<{ rel: string; project: ProjectInfo }> => {
    const p = need()
    const cleanName = defaultStoryFileName(fileName)
    const storiesDir = p.manifest.stories.replace(/\\/g, "/").replace(/\/+$/, "")
    const rel = storiesDir && storiesDir !== "." ? `${storiesDir}/${cleanName}` : cleanName
    const target = safePath(p, rel)
    const existsOnDisk = await stat(target).then((s) => s.isFile(), () => false)
    if (existsOnDisk) throw new Error(`Story file already exists: ${rel}`)
    const storyTitle = title?.trim() || cleanName.replace(/\.twee$/i, "")
    const starter = [
      ":: StoryTitle",
      storyTitle,
      "",
      ":: StoryData",
      JSON.stringify({ ifid: randomUUID().toUpperCase(), format: "Harlowe", "format-version": "3.3.9", start: "Start" }, null, 2),
      "",
      ":: Start",
      "@id start",
      "--",
      `The opening scene of ${storyTitle}.`,
      "",
      "[[Continue->Ending]]",
      "",
      ":: Ending",
      "@id ending",
      "@end",
      "--",
      "The end.",
      "",
    ].join("\n")
    noteOwnWrite(target, starter)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, starter, "utf8")
    storyCache.invalidate()
    const info = await projectInfo()
    if (!info) throw new Error("No project is open.")
    return { rel, project: info }
  })

  handle("story:importTwine", async (): Promise<{ imported: string[]; diagnostics: Diagnostic[]; project: ProjectInfo } | null> => {
    const p = need()
    const win = getWindow()
    const dialogOpts = {
      title: "Import Twine 2 HTML story or archive",
      properties: ["openFile" as const],
      filters: [{ name: "Twine HTML", extensions: ["html", "htm"] }],
    }
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    const picked = res.filePaths[0]
    if (res.canceled || !picked) return null
    const html = await readFile(picked, "utf8")
    const parsed = parseTwineHtml(html, basename(picked))
    if (parsed.stories.length === 0) {
      const msg = parsed.diagnostics.map((d) => d.message).join("; ") || "No Twine story found in that HTML file."
      throw new Error(msg)
    }
    const storiesDir = p.manifest.stories.replace(/\\/g, "/").replace(/\/+$/, "")
    const imported: string[] = []
    for (let i = 0; i < parsed.stories.length; i++) {
      const st = parsed.stories[i]!
      const stem = projectSlug(st.title || basename(picked, extname(picked)), `imported-${i + 1}`)
      let candidate = `${stem}.twee`
      let rel = storiesDir && storiesDir !== "." ? `${storiesDir}/${candidate}` : candidate
      let n = 2
      while (await stat(safePath(p, rel)).then((s) => s.isFile(), () => false)) {
        candidate = `${stem}-${n++}.twee`
        rel = storiesDir && storiesDir !== "." ? `${storiesDir}/${candidate}` : candidate
      }
      const target = safePath(p, rel)
      const content = writeTwee3(st)
      noteOwnWrite(target, content)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content, "utf8")
      imported.push(rel)
    }
    storyCache.invalidate()
    const info = await projectInfo()
    if (!info) throw new Error("No project is open.")
    return { imported, diagnostics: parsed.diagnostics, project: info }
  })

  handle("story:qa", async (rel: string, qaOpts?: NarrativeQaOptions): Promise<NarrativeQaDTO> => {
    const { story, schema } = await readStory(rel)
    const runs = Math.max(10, Math.min(5000, Math.floor(qaOpts?.runs ?? 200)))
    const seed = Number.isFinite(qaOpts?.seed) ? Math.floor(qaOpts!.seed!) : 1
    const maxTranscripts = Math.max(1, Math.min(20, Math.floor(qaOpts?.maxTranscripts ?? 5)))
    const pacing = pacingReport(story, schema)
    const simulation = simulateStory(story, schema, { runs, seed })
    const transcripts = sampleTranscripts(story, schema, { maxTranscripts })
    return { pacing, simulation, transcripts }
  })

  handle("story:i18nExtract", async (rel: string, extractOpts: { format: I18nExportFormat; save?: boolean }): Promise<I18nExtractResultDTO> => {
    const p = need()
    const [{ story }, ws] = await Promise.all([readStory(rel), readWorkspace(p)])
    const storyId = storyIdFrom(ws, rel)
    const entries = extractStrings(story, { storyId })
    const format: I18nExportFormat = extractOpts?.format === "po" || extractOpts?.format === "json" ? extractOpts.format : "csv"
    const content =
      format === "csv"
        ? formatStringsCsv(entries)
        : format === "po"
          ? formatStringsPo(entries, { title: story.title })
          : formatStringsJson(entries)
    if (!extractOpts?.save) {
      return { format, count: entries.length, content }
    }
    const win = getWindow()
    const filterName = format === "csv" ? "CSV table" : format === "po" ? "GNU gettext PO" : "JSON string table"
    const dialogOpts = {
      title: `Export i18n strings (${format.toUpperCase()})`,
      defaultPath: join(p.root, `${storyId.replace(/\//g, "-")}.${format}`),
      filters: [{ name: filterName, extensions: [format] }],
    }
    const res = win ? await dialog.showSaveDialog(win, dialogOpts) : await dialog.showSaveDialog(dialogOpts)
    if (res.canceled || !res.filePath) {
      return { format, count: entries.length, content, canceled: true }
    }
    await writeFile(res.filePath, content, "utf8")
    return { format, count: entries.length, content, outFile: res.filePath }
  })
  handle("story:savePassage", async (rel: string, id: string, raw: string) => storyAfterWrite(rel, updatePassageText(await freshStory(rel), id, raw)))
  handle("story:rename", async (rel: string, id: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error("A passage name cannot be empty.")
    return storyAfterWrite(rel, renamePassage(await freshStory(rel), id, trimmed))
  })
  handle("story:addPassage", async (rel: string, name: string, rawText: string, tags?: string[]) => {
    const trimmed = typeof name === "string" ? name.trim() : ""
    if (!trimmed) throw new Error("A passage name cannot be empty.")
    if (/[\r\n]/.test(trimmed)) throw new Error("A passage name is one line.")
    const tagList = Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : []
    const story = await freshStory(rel)
    return storyAfterWrite(rel, addPassage(story, newPassage(trimmed, tagList, typeof rawText === "string" ? rawText : "", story.file)))
  })
  handle("story:setTags", async (rel: string, id: string, tags: string[]) => {
    if (!Array.isArray(tags)) throw new Error("Tags are a list of words.")
    const list = [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
    if (list.some((t) => /[\s\[\]]/.test(t))) throw new Error("A tag is one word, with no spaces or brackets.")
    return storyAfterWrite(rel, updatePassageTags(await freshStory(rel), id, list))
  })
  handle("story:deletePassage", async (rel: string, id: string) => {
    const story = await freshStory(rel)
    const start = startPassage(story)
    if (start && start.id === id) throw new Error(`"${start.name}" is the story's start passage, so it cannot be deleted. Make another passage the start first.`)
    return storyAfterWrite(rel, deletePassage(story, id))
  })
  handle("story:export", async (rel: string): Promise<{ outFile: string; passageCount: number }> => {
    const p = need()
    const [{ story, schema }, ws] = await Promise.all([readStory(rel), readWorkspace(p)])
    const id = storyIdFrom(ws, rel)
    const data = ws.workspace ? exportStory(story, schema, id, { workspace: ws.workspace }) : exportStory(story, schema, id)
    const outFile = `${p.manifest.export}/${id}.json`.replace(/\\/g, "/")
    const target = safePath(p, outFile)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, JSON.stringify(data, null, 2) + "\n", "utf8")
    return { outFile, passageCount: Object.keys(data.passages).length }
  })
  handle("story:autoExport", async (rel: string): Promise<StoryAutoExportResult> => {
    const p = need()
    const dto = await storyDto(rel)
    const errors = dto.diagnostics.filter((d) => d.severity === "error")
    if (errors.length > 0) {
      const preview = errors
        .slice(0, 3)
        .map((e) => e.message)
        .join("; ")
      return { ok: false, errorCount: errors.length, message: preview || `${errors.length} lint error(s)` }
    }
    const [{ story, schema }, ws] = await Promise.all([readStory(rel), readWorkspace(p)])
    const id = storyIdFrom(ws, rel)
    const data = ws.workspace ? exportStory(story, schema, id, { workspace: ws.workspace }) : exportStory(story, schema, id)
    const outFile = `${p.manifest.export}/${id}.json`.replace(/\\/g, "/")
    const target = safePath(p, outFile)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, JSON.stringify(data, null, 2) + "\n", "utf8")
    return { ok: true, outFile, passageCount: Object.keys(data.passages).length }
  })
  handle("project:checkData", async (): Promise<CheckDataResult> => {
    const p = need()
    if (!p.manifest.checkData) throw new Error("river.json has no checkData command.")
    return runCheckData(p, await loadSchema(p))
  })
  handle("story:savePositions", async (rel: string, positions: Record<string, [number, number]>) => {
    const { story } = await loadStory(need(), rel)
    const next = setPassagePositions(story, positions)
    if (next !== story) await writeStory(rel, next)
  })
  handle("story:paths", async (rel: string): Promise<PathsResultDTO> => {
    const { story, schema } = await readStory(rel)
    const a = pathsAnalysis(story, schema)
    const dto = (r: (typeof a.interrupts)[number]) => ({ steps: r.steps, end: r.end, satisfiable: r.satisfiable, conditions: r.conditions.map(formatCond) })
    return { routes: a.routes.map(dto), interrupts: a.interrupts.map(dto), truncated: a.truncated }
  })
  handle("story:openState", async (rel: string, state: GameState): Promise<OpenStateDTO> => {
    const { story, schema } = await readStory(rel)
    const out: OpenStateDTO = { passages: {}, choices: {} }
    for (const p of contentPassages(story)) {
      out.passages[p.id] = p.when ? evalCond(p.when, state) : true
      out.choices[p.id] = openChoices(p, state, { story, schema }).map((c) => c.open)
    }
    return out
  })

  handle("play:start", async (rel: string, from?: string) => {
    const { story, schema } = await readStory(rel)
    const pt = createPlaytest(story, schema, from !== undefined ? { from } : undefined)
    const id = randomUUID()
    sessions.set(id, { pt, story })
    if (sessions.size > 20) sessions.delete(sessions.keys().next().value as string)
    return snapshot(id)
  })
  handle("play:choose", (id: string, index: number) => {
    sessions.get(id)?.pt.choose(index)
    return snapshot(id)
  })
  handle("play:undo", (id: string) => {
    sessions.get(id)?.pt.undo()
    return snapshot(id)
  })
  handle("play:setVar", (id: string, name: string, value: number | string | boolean | string[]) => {
    sessions.get(id)?.pt.setVar(name, value)
    return snapshot(id)
  })
  handle("play:interrupt", (id: string, name: string) => {
    sessions.get(id)?.pt.interrupt(name)
    return snapshot(id)
  })
  handle("play:drawStorylet", (id: string) => {
    sessions.get(id)?.pt.drawStorylet()
    return snapshot(id)
  })

  handle("frames:get", async (): Promise<FramesDTO> => {
    const p = need()
    const shots = await Promise.all(
      p.manifest.shots.map(async (s) => ({ ...s, captures: (await listCaptures(p, s.id)).map((c) => captureDTO(p, c)) })),
    )
    const [threads, plans] = await Promise.all([listThreads(p), listPlans(p)])
    return { engine: p.manifest.engine, canCapture: canCapture(p), shots, threads, plans }
  })
  handle("frames:capture", async (shotId: string) => {
    const p = need()
    const dto = captureDTO(p, await captureShot(p, shotId, adapterFor(p)))
    projectWatch?.add(join(p.root, ".river", "captures"))
    return dto
  })
  // Captures are listed from disk on every frames:get, so there is no capture cache to clear afterwards.
  handle("frames:captureAll", async (): Promise<CaptureDTO[]> => {
    const p = need()
    const adapter = adapterFor(p)
    const ids = p.manifest.shots.map((s) => s.id)
    if (ids.length === 0) throw new Error("river.json has no shots to capture.")
    const dtos = (await captureShots(p, ids, adapter)).map((c) => captureDTO(p, c))
    projectWatch?.add(join(p.root, ".river", "captures"))
    return dtos
  })
  handle("review:add", (target: ReviewThread["target"], text: string) => addThread(need(), target, YOU, text))
  handle("review:reply", (threadId: string, text: string) => reply(need(), threadId, YOU, text))
  handle("review:status", (threadId: string, status: ReviewStatus) => setStatus(need(), threadId, status))
  handle("plan:status", (planId: string, status: ChangePlan["status"]) => setPlanStatus(need(), planId, status))
  handle("review:promoteToBoard", async (boardName: string, shotId: string, threadId: string): Promise<PromoteThreadResult> => {
    const p = need()
    const board = boardName?.trim() || DEFAULT_BOARD
    const result = await promoteThreadToBoardMark(p, board, shotId, threadId)
    projectWatch?.add(boardDir(p.root, board))
    return result
  })

  for (const [channel, fn] of Object.entries(boardHandlers(need, { add: (dir) => projectWatch?.add(dir), remove: (dir) => projectWatch?.remove(dir) }, getWindow))) {
    handle(channel, fn as (...args: unknown[]) => Promise<unknown>)
  }

  handle("agent:status", () => agentStatus())
  handle("agent:refreshStatus", () => agentStatus(true))
  handle("settings:setAgentPrefs", (p: AgentPrefsUpdate) => {
    settings.setAgentPrefs(p)
    // A new CLI path needs a new status check.
    return agentStatus(p.claudePath !== undefined || p.geminiPath !== undefined || p.agyPath !== undefined)
  })
  handle("agent:setThinkingLevel", (level: ThinkingLevel) => {
    settings.setAgentPrefs({ thinkingLevel: level })
    return agentStatus()
  })
  handle("agent:setGeminiPath", (path: string) => {
    settings.setAgentPrefs({ geminiPath: path })
    return agentStatus(true)
  })
  handle("agent:setAgyPath", (path: string) => {
    settings.setAgentPrefs({ agyPath: path })
    return agentStatus(true)
  })
  handle("claude:signIn", async () => {
    const agent = await loadAgent()
    if (!agent.claudeSignIn) throw new Error(agent.reason ?? "The agent is unavailable.")
    await agent.claudeSignIn(settings.getAgentPrefs().claudePath)
  })
  handle("agent:geminiSignIn", async () => {
    const agent = await loadAgent()
    if (!agent.geminiSignIn) throw new Error(agent.reason ?? "Gemini CLI sign-in is unavailable.")
    const prefs = settings.getAgentPrefs()
    await agent.geminiSignIn(prefs.geminiPath, process.env, prefs.googleCloudProject)
  })
  handle("agent:antigravitySignIn", async () => {
    const agent = await loadAgent()
    if (!agent.antigravitySignIn) throw new Error(agent.reason ?? "Antigravity CLI sign-in is unavailable.")
    await agent.antigravitySignIn(settings.getAgentPrefs().agyPath)
  })
  handle("agent:saveGeminiKey", async (key: string) => {
    await settings.setGeminiApiKey(key)
    return agentStatus()
  })
  handle("agent:clearGeminiKey", () => {
    settings.clearGeminiApiKey()
    return agentStatus()
  })
  handle("chats:list", async (): Promise<ChatThreadMeta[]> => listChats(need()))
  handle("chats:load", async (id: string): Promise<ChatThread | null> => (await loadChat(need(), id)) ?? null)
  handle("chats:save", async (thread: ChatThread): Promise<ChatThread> => saveChat(need(), thread))
  handle("chats:delete", async (id: string): Promise<boolean> => deleteChat(need(), id))
  handle("worktree:diff", async (branch: string): Promise<WorktreeFileChange[]> => diffJobWorktree(need().root, branch))
  handle("worktree:apply", async (branch: string, files?: string[]): Promise<ApplyWorktreeChangesResult> => {
    const p = need()
    try {
      return await applyWorktreeChanges(p.root, branch, files ? { files } : undefined)
    } finally {
      storyCache.invalidate()
    }
  })
  handle("audio:providers", async (): Promise<AudioProviderInfo[]> => (await audioApi()).listAudioProviders())
  handle("audio:list", async (): Promise<ProjectAudioFileDTO[]> => {
    const p = need()
    const audioRoot = safePath(p, "audio")
    const out: ProjectAudioFileDTO[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return
        throw err
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue
        const abs = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(abs)
        } else if (entry.isFile()) {
          const ext = extname(entry.name).toLowerCase()
          if (ext !== ".wav" && ext !== ".mp3" && ext !== ".ogg") continue
          const st = await stat(abs).catch(() => undefined)
          if (!st) continue
          const relPath = relative(p.root, abs).split(sep).join("/")
          out.push({
            relPath,
            url: `${riverFileUrl(p, abs)}?v=${Math.round(st.mtimeMs)}`,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            ext: ext.slice(1),
          })
        }
      }
    }
    await walk(audioRoot)
    return out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  })
  handle("audio:generate", async (input: AudioGenerateInput): Promise<AudioGenerateResultDTO> => {
    const p = need()
    const audio = await audioApi()
    const res = await audio.generateProjectAudio(
      {
        workspaceRoot: p.root,
        prompt: input.prompt,
        kind: input.kind,
        outFile: input.outRelPath,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.durationS !== undefined ? { durationSec: input.durationS } : {}),
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
      },
      { signal: work.signal() },
    )
    projectWatch?.add(join(p.root, "audio"))
    return {
      outFile: res.file,
      url: `${riverFileUrl(p, res.absPath)}?v=${Date.now()}`,
      durationS: res.durationSec,
      provider: res.provider,
    }
  })
  handle("shell:openExternal", async (url: string) => {
    await shell.openExternal(validateExternalUrl(url))
  })
  handle("settings:canvasTheme", () => settings.getCanvasTheme())
  handle("settings:setCanvasTheme", (t: CanvasTheme) => settings.setCanvasTheme(t))
  handle("settings:setKey", async (key: string) => {
    await settings.setApiKey(key)
    return agentStatus()
  })
  handle("settings:clearKey", () => {
    settings.clearApiKey()
    return agentStatus()
  })
  handle("imageGen:status", () => imageGenStatus())
  handle("settings:setImageGenPrefs", async (p: ImageGenPrefsInput) => {
    const providers = (await assetsApi()).listImageProviders()
    settings.setImageGenPrefs(p, providers)
    return imageGenStatus()
  })
  handle("settings:setImageApiKey", async (provider: string, key: string) => {
    const valid = (await assetsApi()).getImageProvider(provider).id
    await settings.setImageApiKey(valid, key)
    return imageGenStatus()
  })
  handle("settings:clearImageApiKey", async (provider: string) => {
    const valid = (await assetsApi()).getImageProvider(provider).id
    settings.clearImageApiKey(valid)
    return imageGenStatus()
  })
  handle("agent:start", async (req: AgentStartRequest) => {
    const p = need()
    const agent = await loadAgent()
    if (!agent.start) throw new Error(agent.reason ?? "The agent is unavailable.")
    const status = await agentStatus()
    const { turnId, ...turn } = req
    if (!isValidModel(turn.model)) throw new Error(`Not a model id: ${JSON.stringify(String(turn.model).slice(0, 80))}`)
    const auth = await turnAuth(status)
    const thinkingLevel = turn.thinkingLevel ?? auth.thinkingLevel
    // The project brief and the voice bible go into the system prompt; a file that cannot be read is left out.
    const [brief, voice] = await Promise.all([readBrief(p.root).catch(() => undefined), readVoice(p.root).catch(() => undefined)])
    // The model picker is per turn; remember the last one.
    if (turn.model !== status.model) settings.setAgentPrefs({ model: turn.model })
    const ac = new AbortController()
    turns.set(turnId, ac)
    const signal = work.signal(ac.signal)
    let ended = false
    const emit = (event: AgentEvent) => {
      if (event.type === "done" || event.type === "error") ended = true
      send("agent:event", { turnId, event })
    }
    const run = Promise.resolve()
      .then(() =>
        agent.start!(
          {
            ...turn,
            root: p.root,
            ...auth,
            ...(thinkingLevel ? { thinkingLevel } : {}),
            ...(brief ? { brief } : {}),
            ...(voice ? { voice } : {}),
          },
          {
            onEvent: emit,
            onPermission: (request) => permissions.wait(request.id, signal, () => send("agent:permission", { turnId, request })),
            signal,
          },
        ),
      )
      .catch((err: unknown) => emit({ type: "error", message: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        turns.delete(turnId)
        // The renderer stops "working…" only on done/error; make sure one arrives.
        if (!ended) emit({ type: "done" })
      })
    void work.track(run)
    return turnId
  })
  handle("agent:respond", (requestId: string, decision: PermissionDecision) => {
    permissions.answer(requestId, decision)
  })
  handle("agent:abort", (turnId: string) => {
    turns.get(turnId)?.abort()
  })
  handle("agent:restore", async (ref: string) => {
    try {
      await restoreCheckpoint(need().root, ref)
    } finally {
      storyCache.invalidate()
    }
  })

  /** Watch .river/jobs before a new job file appears in it. */
  const ensureJobsWatched = async () => {
    const p = need()
    const jobsDir = join(p.root, ".river", "jobs")
    await mkdir(jobsDir, { recursive: true })
    projectWatch?.add(jobsDir)
    return p
  }
  /** The settings and agent turn a job runs with, once the jobs folder is watched. */
  const jobSetup = async (): Promise<{ settings: JobAgentSettings; runTurn: RunTurn | undefined }> => {
    await ensureJobsWatched()
    const agent = await loadAgent()
    const base: RunTurn | undefined = opts.jobDeps?.runTurn ?? agent.start
    const status = await agentStatus()
    const auth = await turnAuth(status)
    return { settings: { model: status.model, ...auth }, runTurn: base ? tracked(base) : undefined }
  }
  /** Let a job run on; a failure in its first moments (before its job file exists) is thrown to the caller. */
  const background = async (run: Promise<unknown>, what: string) => {
    run.catch((err: unknown) => console.warn(`river: ${what} failed`, err))
    await Promise.race([run, new Promise((r) => setTimeout(r, 1_500))])
  }
  const runJob = async (start: (jobs: JobApi, settings: JobAgentSettings, deps: JobDeps) => Promise<unknown>) => {
    const jobs = await jobApi()
    const selfCheckModel = settings.getAgentPrefs().selfCheckModel
    const { settings: jobSettings, runTurn } = await jobSetup()
    const deps: JobDeps = { ...opts.jobDeps, ...(selfCheckModel ? { selfCheckModel } : {}), ...(runTurn ? { runTurn } : {}) }
    await background(start(jobs, jobSettings, deps), "concept job")
  }
  /** Writing jobs run their table read inside the job, with the same self-check setting as the look at renders. */
  const runWritingJob = async (start: (writing: WritingApi, settings: JobAgentSettings, deps: WritingJobDeps) => Promise<unknown>) => {
    const writing = await writingApi()
    const selfCheckModel = settings.getAgentPrefs().selfCheckModel
    const { settings: jobSettings, runTurn } = await jobSetup()
    // Quitting the app aborts the table read; the job is still answered, with the note as the writer wrote it.
    const deps: WritingJobDeps = { selfCheck: await lookSettings(), signal: work.signal(), ...(selfCheckModel ? { selfCheckModel } : {}), ...(runTurn ? { runTurn } : {}) }
    await background(start(writing, jobSettings, deps), "writing job")
  }
  handle("job:start", (board: string, markId: string) => runJob((jobs, settings, deps) => jobs.startConceptJob({ workspaceRoot: need().root, board, markId, ...settings }, deps)))
  handle("job:revise", (jobId: string) => runJob((jobs, settings, deps) => jobs.reviseJob(need().root, jobId, settings, deps)))
  handle("writeJob:start", (board: string, markId: string) =>
    runWritingJob((writing, settings, deps) => writing.startWritingJob({ workspaceRoot: need().root, board, markId, ...settings }, deps)),
  )
  handle("writeJob:revise", (jobId: string) => runWritingJob((writing, settings, deps) => writing.reviseWritingJob(need().root, jobId, settings, deps)))
  handle("writeJob:accept", async (jobId: string, variant: string, saveExemplar?: boolean) => {
    const p = need()
    if (typeof variant !== "string" || !/^[a-e]$/i.test(variant.trim())) throw new Error(`Not a take: ${JSON.stringify(variant)} (a to e).`)
    const { board } = await loadJob(p.root, jobId)
    // The take cards as they are before the accept removes the takes not kept.
    const takes = (await loadBoard(p.root, board)).cards.filter((c) => c.pending?.jobId === jobId && c.kind === "note" && c.label)
    try {
      await (await writingApi()).acceptWritingJob(p.root, jobId, { variant: variant.trim().toLowerCase(), ...(saveExemplar === false ? { saveExemplar: false } : {}) })
    } finally {
      // The accept writes the story file itself, not through writeStory.
      storyCache.invalidate()
    }
    if (takes.length > 1) await closeRowGap(p.root, board, takes).catch((err: unknown) => console.warn("river: could not close the row after keeping a take", err))
  })
  handle("writeJob:dismiss", async (jobId: string, reason?: string) => {
    await (await writingApi()).dismissWritingJob(need().root, jobId, typeof reason === "string" && reason ? reason : undefined)
  })
  handle("writeJob:takes", async (jobId: string): Promise<WritingTakeView[]> => {
    return (await writingApi()).readWritingTakes(need().root, jobId)
  })
  const runAssetJob = async (
    optsArg: AssetJobOptions | undefined,
    start: (assets: AssetApi, root: string, settings: AssetJobOptions & { apiKey?: string; baseUrl?: string; apiMode?: "interactions" | "generateContent" }) => Promise<unknown>,
  ) => {
    const p = await ensureJobsWatched()
    const assets = await assetsApi()
    const status = await imageGenStatus()
    const provider = optsArg?.provider ?? status.provider
    const storedKey = await settings.getImageApiKey(provider)
    const model = optsArg?.model ?? (optsArg?.provider && optsArg.provider !== status.provider ? undefined : status.model)
    const resolvedOpts = {
      provider,
      ...(model ? { model } : {}),
      ...(storedKey ? { apiKey: storedKey } : {}),
      ...(status.baseUrl ? { baseUrl: status.baseUrl } : {}),
      ...(status.apiMode ? { apiMode: status.apiMode } : {}),
      count: optsArg?.count ?? status.defaults.count,
      aspectRatio: optsArg?.aspectRatio ?? status.defaults.aspectRatio,
      size: optsArg?.size ?? status.defaults.size,
      background: optsArg?.background ?? status.defaults.background,
      ...(optsArg?.format ? { format: optsArg.format } : {}),
      ...(optsArg?.category ? { category: optsArg.category } : {}),
      ...(optsArg?.svgLayers !== undefined ? { svgLayers: optsArg.svgLayers } : {}),
      ...(optsArg?.colorFont ? { colorFont: optsArg.colorFont } : {}),
      ...(optsArg?.sceneEffects ? { sceneEffects: optsArg.sceneEffects } : {}),
      targetDir: optsArg?.targetDir ?? status.defaults.targetDir,
      ...(optsArg?.fromVariant ? { fromVariant: optsArg.fromVariant } : {}),
    }
    await background(start(assets, p.root, resolvedOpts), "asset job")
  }
  handle("assetJob:start", (board: string, markId: string, assetOpts?: AssetJobOptions) =>
    runAssetJob(assetOpts, (assets, root, resolved) => assets.startAssetJob({ workspaceRoot: root, board, markId, ...resolved }, { signal: work.signal() })),
  )
  handle("assetJob:revise", (jobId: string, assetOpts?: AssetJobOptions) =>
    runAssetJob(assetOpts, (assets, root, resolved) => assets.reviseAssetJob(root, jobId, resolved, { signal: work.signal() })),
  )
  handle("assetJob:accept", async (jobId: string, acceptOpts?: { variants?: string[]; outFile?: string; overwrite?: boolean }) => {
    const p = need()
    const { board } = await loadJob(p.root, jobId)
    const options = acceptOpts?.variants ? (await loadBoard(p.root, board)).cards.filter((c) => c.pending?.jobId === jobId && c.kind === "asset") : []
    await (await assetsApi()).acceptAssetJob(p.root, jobId, acceptOpts ?? {})
    if (options.length > 1) await closeRowGap(p.root, board, options).catch((err: unknown) => console.warn("river: could not close the row after keeping an asset", err))
  })
  handle("assetJob:dismiss", async (jobId: string, reason?: string) => {
    await (await assetsApi()).dismissAssetJob(need().root, jobId, typeof reason === "string" && reason ? reason : undefined)
  })

  // Dedicated Asset Studio (multi-turn consistent sprites, sprite sheets, tilesets, props, FX, and editable SVG layers)
  const hydrateStudioSession = async (p: Project, assets: AssetApi, session: AssetStudioSession): Promise<AssetStudioSessionDTO> => {
    const turns: AssetStudioTurnDTO[] = await Promise.all(
      session.turns.map(async (t) => {
        const abs = assets.studioTurnFilePath(p.root, session.id, t.file)
        const st = await stat(abs).catch(() => undefined)
        const ver = st ? Math.round(st.mtimeMs) : Date.now()
        const url = `${riverFileUrl(p, abs)}?v=${ver}`
        if (t.mimeType === "image/svg+xml") {
          const rawSvg = await readFile(abs, "utf8").catch(() => "")
          const svg = rawSvg ? sanitizeSvg(rawSvg) : undefined
          return { ...t, url, ...(svg ? { svg, svgDoc: parseSvgDocument(svg) } : {}) }
        }
        return { ...t, url }
      }),
    )
    return { ...session, turns }
  }

  handle("assetStudio:list", async (): Promise<AssetStudioSessionDTO[]> => {
    const p = need()
    const assets = await assetsApi()
    const sessions = await assets.listAssetSessions(p.root)
    return Promise.all(sessions.map((s) => hydrateStudioSession(p, assets, s)))
  })

  handle("assetStudio:get", async (sessionId: string): Promise<AssetStudioSessionDTO> => {
    const p = need()
    const assets = await assetsApi()
    const session = await assets.loadAssetSession(p.root, sessionId)
    return hydrateStudioSession(p, assets, session)
  })

  handle("assetStudio:generate", async (input: StudioGenerateInput): Promise<AssetStudioSessionDTO> => {
    const p = need()
    const assets = await assetsApi()
    const status = await imageGenStatus()
    const provider = input.provider ?? status.provider
    const storedKey = await settings.getImageApiKey(provider)
    const model = input.model ?? (input.provider && input.provider !== status.provider ? undefined : status.model)
    const res = await assets.generateStudioTurn(
      {
        workspaceRoot: p.root,
        prompt: input.prompt,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.fromTurnId ? { fromTurnId: input.fromTurnId } : {}),
        ...(input.title ? { title: input.title } : {}),
        provider,
        ...(model ? { model } : {}),
        ...(storedKey ? { apiKey: storedKey } : {}),
        ...(status.baseUrl ? { baseUrl: status.baseUrl } : {}),
        ...(status.apiMode ? { apiMode: status.apiMode } : {}),
        ...(input.category ? { category: input.category } : {}),
        ...(input.format ? { format: input.format } : {}),
        ...(input.svgLayers !== undefined ? { svgLayers: input.svgLayers } : {}),
        aspectRatio: input.aspectRatio ?? status.defaults.aspectRatio,
        size: input.size ?? status.defaults.size,
        background: input.background ?? status.defaults.background,
        ...(input.colorFont ? { colorFont: input.colorFont } : {}),
        ...(input.sceneEffects ? { sceneEffects: input.sceneEffects } : {}),
        ...(input.references?.length ? { references: input.references } : {}),
        ...(input.useBrief !== undefined ? { useBrief: input.useBrief } : {}),
      },
      { signal: work.signal() },
    )
    projectWatch?.add(join(p.root, ".river", "assets"))
    return hydrateStudioSession(p, assets, res.session)
  })

  handle("assetStudio:saveSvg", async (sessionId: string, turnId: string, svg: string): Promise<{ session: AssetStudioSessionDTO; turn: AssetStudioTurnDTO }> => {
    const p = need()
    const assets = await assetsApi()
    const updated = await assets.updateStudioTurnSvg(p.root, sessionId, turnId, svg)
    const hydrated = await hydrateStudioSession(p, assets, updated.session)
    const turn = hydrated.turns.find((t) => t.id === turnId) ?? hydrated.turns[hydrated.turns.length - 1]!
    return { session: hydrated, turn }
  })

  handle("assetStudio:export", async (sessionId: string, turnId: string, exportOpts?: { outFile?: string; overwrite?: boolean }): Promise<{ file: string; url: string; session: AssetStudioSessionDTO }> => {
    const p = need()
    const assets = await assetsApi()
    const res = await assets.saveStudioTurnToProject(p.root, sessionId, turnId, exportOpts ?? {})
    projectWatch?.add(join(p.root, "assets"))
    const session = await hydrateStudioSession(p, assets, await assets.loadAssetSession(p.root, sessionId))
    return { file: res.file, url: `${riverFileUrl(p, res.absPath)}?v=${Date.now()}`, session }
  })

  handle("assetStudio:pinToBoard", async (boardName: string, sessionId: string, turnId: string): Promise<CardDTO> => {
    const p = need()
    const assets = await assetsApi()
    const session = await assets.loadAssetSession(p.root, sessionId)
    const turn = session.turns.find((t) => t.id === turnId)
    if (!turn) throw new Error(`Turn ${turnId} not found in session ${sessionId}.`)
    let relPath = turn.exportedPaths?.at(-1)
    if (relPath) {
      const existsOnDisk = await stat(safePath(p, relPath)).then((s) => s.isFile(), () => false)
      if (!existsOnDisk) relPath = undefined
    }
    if (!relPath) {
      const exported = await assets.saveStudioTurnToProject(p.root, sessionId, turnId, { overwrite: true })
      relPath = exported.file
    }
    const board = boardName || DEFAULT_BOARD
    await ensureBoard(p.root, board)
    const loadedBoard = await loadBoard(p.root, board)
    const occupied = occupiedRects(loadedBoard)
    const start = occupied.length ? { x: Math.min(...occupied.map((r) => r.x)), y: Math.max(...occupied.map((r) => r.y + r.h)) + 28 } : { x: 0, y: 0 }
    const w = IMAGE_CARD_W
    const [spot] = placeRow(start, [{ w, h: cardHeight({ kind: "asset", w }) }], occupied)
    const saved = await saveCard(p.root, board, {
      kind: "asset",
      ref: relPath,
      caption: turn.prompt.slice(0, 96),
      x: spot!.x,
      y: spot!.y,
      w,
      madeBy: "you",
    })
    return cardResolver(p)(saved)
  })
  handle("assets:exportSpriteFrames", async (input: ExportSpriteFramesInput): Promise<ExportSpriteFramesResultDTO> => {
    const p = need()
    if (!input || typeof input.textureRelPath !== "string" || !input.textureRelPath.trim()) {
      throw new Error("A spritesheet texture path is required.")
    }
    if (!Array.isArray(input.sprites) || input.sprites.length === 0) {
      throw new Error("Select at least one sprite frame to export.")
    }
    const cleanTexture = input.textureRelPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim()
    const texAbs = safePath(p, cleanTexture)
    const texExists = await stat(texAbs).then((s) => s.isFile(), () => false)
    if (!texExists) throw new Error(`Spritesheet texture not found in project: ${cleanTexture}`)
    const godotProjectRel = p.manifest.adapter?.godot?.project
      ? expandEnv(p.manifest.adapter.godot.project, process.env, "adapter.godot.project")
      : "."
    const defaults = defaultSpriteFramesPath(cleanTexture, godotProjectRel)
    const rawOut = input.outRelPath?.trim() ? input.outRelPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "") : defaults.outRelPath
    const outRelPath = rawOut.toLowerCase().endsWith(".tres") ? rawOut : `${rawOut}.tres`
    const outAbs = safePath(p, outRelPath)
    if (!input.overwrite) {
      const existsOnDisk = await stat(outAbs).then((s) => s.isFile(), () => false)
      if (existsOnDisk) throw new Error(`File already exists: ${outRelPath} (enable Overwrite to replace it)`)
    }
    const fps = typeof input.fps === "number" && Number.isFinite(input.fps) && input.fps > 0 ? input.fps : 8
    const animName = input.animationName?.trim() || "default"
    const tres = buildGodotSpriteFramesTres({
      textureResPath: defaults.textureResPath,
      sprites: input.sprites,
      animations: [{ name: animName, spriteIds: input.sprites.map((s) => s.id), fps, loop: input.loop !== false }],
      defaultFps: fps,
    })
    await mkdir(dirname(outAbs), { recursive: true })
    await writeAtomic(outAbs, tres)
    projectWatch?.add(join(p.root, "assets"))
    return { outFile: outRelPath, frameCount: input.sprites.length, textureResPath: defaults.textureResPath }
  })

  handle("assetStudio:delete", async (sessionId: string): Promise<void> => {
    await (await assetsApi()).deleteAssetSession(need().root, sessionId)
  })

  handle("assetStudio:pickReference", async (): Promise<string | null> => {
    const p = need()
    const win = getWindow()
    const dialogOpts = {
      title: "Attach reference image for style & consistency",
      properties: ["openFile" as const],
      filters: [{ name: "Images (PNG, JPEG, WebP)", extensions: ["png", "jpg", "jpeg", "webp"] }],
    }
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    const picked = res.filePaths[0]
    if (res.canceled || !picked) return null
    const ext = extname(picked).toLowerCase()
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) throw new Error("Reference images must be PNG, JPEG, or WebP.")
    const bytes = await readFile(picked)
    if (bytes.length === 0) throw new Error("Reference image is empty.")
    if (bytes.length > 4 * 1024 * 1024) throw new Error("Reference image exceeds 4 MB.")
    const rel = relative(p.root, picked)
    if (rel && !rel.startsWith("..") && !resolve(picked).startsWith("\\\\") && !rel.includes(":")) {
      const posixRel = rel.split(sep).join("/")
      if (!posixRel.startsWith(".git/")) {
        safePath(p, posixRel)
        return posixRel
      }
    }
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16)
    const refsDir = join(p.root, ".river", "refs")
    await mkdir(refsDir, { recursive: true })
    const destName = `${hash}${ext}`
    await writeFile(join(refsDir, destName), bytes)
    return `.river/refs/${destName}`
  })

  handle("assetStudio:projectFiles", async (): Promise<ProjectAssetFileDTO[]> => {
    const p = need()
    const assets = await assetsApi()
    const files = await assets.listProjectAssetFiles(p.root)
    return files.map((f) => ({
      ...f,
      url: `${riverFileUrl(p, safePath(p, f.relPath))}?v=${Math.round(f.mtimeMs)}`,
    }))
  })

  handle(
    "assetStudio:saveFiles",
    async (
      files: { relPath: string; bytes: Uint8Array }[],
      saveOpts?: { overwrite?: boolean },
    ): Promise<{ files: string[] }> => {
      const p = need()
      if (!Array.isArray(files) || files.length === 0) throw new Error("No files to save.")
      if (files.length > 256) throw new Error("Too many files in a single export (max 256).")
      const overwrite = Boolean(saveOpts?.overwrite)
      const planned: { relPath: string; absPath: string; data: Buffer }[] = []
      const seenAbs = new Set<string>()
      for (const item of files) {
        const cleanRel = String(item?.relPath ?? "")
          .replace(/\\/g, "/")
          .replace(/^\/+/, "")
          .trim()
        if (!cleanRel || /(?:^|\/)\.git(?:\/|$)/i.test(cleanRel)) {
          throw new Error(`Invalid export path: ${JSON.stringify(cleanRel)}`)
        }
        const ext = extname(cleanRel).toLowerCase()
        if (ext !== ".png" && ext !== ".json") throw new Error(`Unsupported sprite export file type: ${ext || "(none)"}`)
        const absPath = safePath(p, cleanRel)
        const absKey = absPath.toLowerCase()
        if (seenAbs.has(absKey)) throw new Error(`Duplicate export path in batch: ${cleanRel}`)
        seenAbs.add(absKey)
        if (!(item?.bytes instanceof Uint8Array) && !ArrayBuffer.isView(item?.bytes)) {
          throw new Error(`Invalid binary payload for ${cleanRel}`)
        }
        const data = Buffer.from(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength)
        if (data.length === 0) throw new Error(`Empty file payload for ${cleanRel}`)
        if (data.length > 16 * 1024 * 1024) throw new Error(`Exported file exceeds 16 MB: ${cleanRel}`)
        if (ext === ".png") {
          const parsed = imageSizeFromBytes(data)
          if (!parsed || parsed.mimeType !== "image/png") throw new Error(`Invalid PNG bytes for ${cleanRel}`)
        } else if (ext === ".json") {
          try {
            JSON.parse(data.toString("utf8"))
          } catch {
            throw new Error(`Invalid JSON payload for ${cleanRel}`)
          }
        }
        if (!overwrite) {
          const exists = await stat(absPath).then((s) => s.isFile(), () => false)
          if (exists) throw new Error(`File already exists: ${cleanRel} (enable Overwrite to replace it)`)
        }
        planned.push({ relPath: cleanRel, absPath, data })
      }
      for (const item of planned) {
        await mkdir(dirname(item.absPath), { recursive: true })
        await writeFile(item.absPath, item.data)
      }
      projectWatch?.add(join(p.root, "assets"))
      return { files: planned.map((x) => x.relPath) }
    },
  )

  handle("assetStudio:stageReference", async (bytes: Uint8Array): Promise<string> => {
    const p = need()
    if (!(bytes instanceof Uint8Array) && !ArrayBuffer.isView(bytes)) {
      throw new Error("Invalid reference image payload.")
    }
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (buf.length === 0) throw new Error("Reference image is empty.")
    if (buf.length > 4 * 1024 * 1024) throw new Error("Reference image exceeds 4 MB.")
    const parsed = imageSizeFromBytes(buf)
    if (!parsed || (parsed.mimeType !== "image/png" && parsed.mimeType !== "image/jpeg" && parsed.mimeType !== "image/webp")) {
      throw new Error("Reference images must be valid PNG, JPEG, or WebP.")
    }
    const ext = parsed.mimeType === "image/jpeg" ? ".jpg" : parsed.mimeType === "image/webp" ? ".webp" : ".png"
    const hash = createHash("sha256").update(buf).digest("hex").slice(0, 16)
    const refsDir = join(p.root, ".river", "refs")
    await mkdir(refsDir, { recursive: true })
    const destName = `${hash}${ext}`
    await writeFile(join(refsDir, destName), buf)
    return `.river/refs/${destName}`
  })

  handle("assetStudio:pinFile", async (boardName: string, relPath: string, caption?: string): Promise<CardDTO> => {
    const p = need()
    const cleanRel = String(relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "").trim()
    const ext = extname(cleanRel).toLowerCase()
    if (![".png", ".jpg", ".jpeg", ".webp", ".svg"].includes(ext)) {
      throw new Error(`Only image assets can be pinned to the canvas: ${cleanRel}`)
    }
    const absPath = safePath(p, cleanRel)
    const exists = await stat(absPath).then((s) => s.isFile(), () => false)
    if (!exists) throw new Error(`Asset file not found: ${cleanRel}`)
    const board = boardName || DEFAULT_BOARD
    await ensureBoard(p.root, board)
    const loadedBoard = await loadBoard(p.root, board)
    const occupied = occupiedRects(loadedBoard)
    const start = occupied.length
      ? { x: Math.min(...occupied.map((r) => r.x)), y: Math.max(...occupied.map((r) => r.y + r.h)) + 28 }
      : { x: 0, y: 0 }
    const w = IMAGE_CARD_W
    const [spot] = placeRow(start, [{ w, h: cardHeight({ kind: "asset", w }) }], occupied)
    const saved = await saveCard(p.root, board, {
      kind: "asset",
      ref: cleanRel,
      caption: (caption?.trim() || basename(cleanRel)).slice(0, 96),
      x: spot!.x,
      y: spot!.y,
      w,
      madeBy: "you",
    })
    return cardResolver(p)(saved)
  })
  handle("job:get", async (jobId: string): Promise<JobDTO> => {
    const p = need()
    const job = await loadJob(p.root, jobId)
    return { job, revisable: await jobRevisable(p.root, job) }
  })
  /**
   * Approving renders the scripts and then lets the agent look at the renders. During approve only that look runs an
   * agent turn, so the turn is wrapped here: the canvas shows it, and jobStopLook aborts it. Returns once the job has
   * started rendering; a refusal (changed bytes) comes before that and is thrown here.
   */
  const approve = async (root: string, jobId: string, shas: Record<string, string>) => {
    const jobs = await jobApi()
    const agent = await loadAgent()
    const selfCheck = await lookSettings()
    const base: RunTurn | undefined = opts.jobDeps?.runTurn ?? (agent.start ? (req, h) => agent.start!(req, h, LOOK_LIMITS) : undefined)
    const stop = new AbortController()
    const runTurn: RunTurn | undefined =
      base &&
      (async (req, h) => {
        lookingJobs.set(jobId, stop)
        jobTouched(jobId)
        try {
          await work.track(base(req, { ...h, signal: work.signal(stop.signal) }))
        } finally {
          lookingJobs.delete(jobId)
          jobTouched(jobId)
        }
      })
    const selfCheckModel = settings.getAgentPrefs().selfCheckModel
    const run = jobs.approveJobScripts(root, jobId, shas, { ...opts.jobDeps, selfCheck, ...(selfCheckModel ? { selfCheckModel } : {}), ...(runTurn ? { runTurn } : {}) })
    const settled = run.then(
      () => undefined,
      (err: unknown) => console.warn("river: approving the scripts failed", err),
    )
    approving.set(jobId, settled)
    void settled.finally(() => approving.delete(jobId))
    await Promise.race([run, new Promise((r) => setTimeout(r, 1_500))])
  }
  approvals = registerApproval({
    parent: getWindow,
    root: () => project?.root ?? null,
    async read(root, jobId) {
      const job = await loadJob(root, jobId)
      if (job.status !== "approval") throw new Error(`This job is ${job.status} now; there is nothing to run.`)
      const [scripts, mark] = await Promise.all([(await jobApi()).readJobScripts(root, jobId), loadMark(root, job.board, job.markId).catch(() => undefined)])
      return {
        jobId,
        board: asciiLine(job.board),
        // Only your own words: a mark can carry an agent's messages too.
        request: asciiLine(mark?.thread.find((t) => t.by === YOU)?.text ?? "").slice(0, 300),
        scripts: scripts.map((s) => ({
          file: s.file,
          text: s.text,
          sha256: s.sha256,
          ...(s.variant ? { variant: s.variant } : {}),
          ...(s.caption ? { caption: asciiLine(s.caption) } : {}),
          toRead: linesToRead(s.text),
        })),
      }
    },
    run: approve,
    kit: kitFileText,
    ...(opts.onApprove ? { onApprove: opts.onApprove } : {}),
    smoke: opts.smoke ?? false,
  })
  handle("job:stopLook", (jobId: string) => {
    lookingJobs.get(jobId)?.abort()
  })
  handle("job:log", async (jobId: string): Promise<string | null> => {
    try {
      return await readFile(jobLogFile(need().root, jobId), "utf8")
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
      throw err
    }
  })
  handle("job:accept", async (jobId: string, variants?: string[]) => {
    const p = need()
    const { board } = await loadJob(p.root, jobId)
    const options = variants ? (await loadBoard(p.root, board)).cards.filter((c) => c.pending?.jobId === jobId && c.kind === "concept") : []
    await (await jobApi()).acceptJob(p.root, jobId, variants ? { variants } : {})
    if (options.length > 1) await closeRowGap(p.root, board, options).catch((err: unknown) => console.warn("river: could not close the row after accepting", err))
  })
  handle("job:dismiss", async (jobId: string, reason?: string) => {
    // Core's dismissJob does not wait for an approve run, whose last write ("answered") could land after "dismissed".
    lookingJobs.get(jobId)?.abort()
    await approving.get(jobId)
    await (await jobApi()).dismissJob(need().root, jobId, typeof reason === "string" ? reason : undefined)
  })
}
