import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { app, safeStorage } from "electron"
import type { AgentBackend, AgentModel, GeminiApiMode, ImageProviderInfo, ThinkingLevel } from "@river/agent"
import { applyImageGenPrefsPatch, type StoredImageGenPrefs } from "./imageGenPrefs"
import { parseModel, parseSelfCheckModel, parseThinkingLevel, storedModel, storedSelfCheckModel, storedThinkingLevel } from "./modelPrefs"
import { CANVAS_THEMES, type CanvasTheme, type ImageGenDefaults, type ImageGenPrefsInput } from "../shared/api"

/**
 * Stored in app userData. The API key is kept only as safeStorage ciphertext (base64).
 * Nothing about the Claude Code sign-in is ever stored here: Claude Code keeps its own.
 */
interface Settings {
  lastProject?: string
  apiKeyEnc?: string
  backend?: AgentBackend
  model?: AgentModel
  /** A faster model for the short self-check turns (the look at renders, the table read). Unset: the job's own model. */
  selfCheckModel?: AgentModel
  /** The `claude` executable, when it is not on PATH. */
  claudePath?: string
  /** The `gemini` executable, when it is not on PATH. */
  geminiPath?: string
  /** The `agy` (Antigravity CLI) executable, when it is not on PATH. */
  agyPath?: string
  /** Optional Google Cloud Project ID for Gemini CLI (required for Google Workspace / Gemini Code Assist accounts). */
  googleCloudProject?: string
  /** Thinking depth for reasoning-capable backends (e.g. "gemini-api"). Default: "high". */
  thinkingLevel?: ThinkingLevel
  canvasTheme?: CanvasTheme
  /** False turns off the look at a job's renders after they are drawn. On unless set to false. */
  selfCheck?: boolean
  /** Project root -> the board last open in it. */
  lastBoards?: Record<string, string>
  /** Encrypted image-provider API keys keyed by provider id (safeStorage ciphertext, base64). */
  imageApiKeysEnc?: Record<string, string>
  imageProvider?: string
  imageModel?: string
  imageBaseUrl?: string
  imageApiMode?: GeminiApiMode
  imageDefaults?: Partial<ImageGenDefaults>
}

const file = () => join(app.getPath("userData"), "river-settings.json")

const BACKENDS: readonly AgentBackend[] = ["api-key", "claude-code", "gemini-api", "gemini-cli", "antigravity-cli"]

export interface AgentPrefs {
  /** Undefined until the user picks one; main then picks a default from what is available. */
  backend?: AgentBackend
  model: AgentModel
  /** True when the user explicitly saved a model in settings. */
  modelChosen: boolean
  /** Undefined: self-check turns use the job's own model. */
  selfCheckModel?: AgentModel
  claudePath?: string
  geminiPath?: string
  agyPath?: string
  googleCloudProject?: string
  thinkingLevel: ThinkingLevel
  selfCheck: boolean
}

export function getAgentPrefs(): AgentPrefs {
  const s = read()
  const backend = s.backend && BACKENDS.includes(s.backend) ? s.backend : undefined
  const selfCheckModel = storedSelfCheckModel(s.selfCheckModel)
  return {
    ...(backend ? { backend } : {}),
    model: storedModel(s.model, backend),
    modelChosen: Boolean(s.model),
    ...(selfCheckModel ? { selfCheckModel } : {}),
    ...(s.claudePath ? { claudePath: s.claudePath } : {}),
    ...(s.geminiPath ? { geminiPath: s.geminiPath } : {}),
    ...(s.agyPath ? { agyPath: s.agyPath } : {}),
    ...(s.googleCloudProject ? { googleCloudProject: s.googleCloudProject } : {}),
    thinkingLevel: storedThinkingLevel(s.thinkingLevel),
    selfCheck: s.selfCheck !== false,
  }
}

/** `selfCheckModel: ""` clears it back to the job's own model. */
export function setAgentPrefs(p: {
  backend?: AgentBackend
  model?: AgentModel
  selfCheckModel?: AgentModel
  claudePath?: string
  geminiPath?: string
  agyPath?: string
  googleCloudProject?: string
  thinkingLevel?: ThinkingLevel
  selfCheck?: boolean
}): void {
  const s = read()
  if (p.backend !== undefined) {
    if (!BACKENDS.includes(p.backend)) throw new Error(`Unknown backend ${String(p.backend)}`)
    s.backend = p.backend
  }
  if (p.model !== undefined) s.model = parseModel(p.model)
  if (p.selfCheckModel !== undefined) {
    const m = parseSelfCheckModel(p.selfCheckModel)
    if (m) s.selfCheckModel = m
    else delete s.selfCheckModel
  }
  if (p.claudePath !== undefined) {
    const t = p.claudePath.trim()
    if (t) s.claudePath = t
    else delete s.claudePath
  }
  if (p.geminiPath !== undefined) {
    const t = p.geminiPath.trim()
    if (t) s.geminiPath = t
    else delete s.geminiPath
  }
  if (p.agyPath !== undefined) {
    const t = p.agyPath.trim()
    if (t) s.agyPath = t
    else delete s.agyPath
  }
  if (p.googleCloudProject !== undefined) {
    const t = p.googleCloudProject.trim()
    if (t) s.googleCloudProject = t
    else delete s.googleCloudProject
  }
  if (p.thinkingLevel !== undefined) {
    s.thinkingLevel = parseThinkingLevel(p.thinkingLevel)
  }
  if (p.selfCheck !== undefined) {
    if (typeof p.selfCheck !== "boolean") throw new Error("selfCheck is true or false")
    s.selfCheck = p.selfCheck
  }
  write(s)
}

function read(): Settings {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as Settings
  } catch {
    return {}
  }
}

function write(s: Settings): void {
  mkdirSync(dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(s, null, 2), "utf8")
}

export function getLastProject(): string | undefined {
  return read().lastProject
}

export function setLastProject(root: string): void {
  write({ ...read(), lastProject: root })
}

/** A smoke run on the user's own app data leaves their canvas look and last boards alone, as it leaves their last project. */
const keepUserSettings = Boolean(process.env["RIVER_SMOKE_DIR"]) && !process.env["RIVER_SMOKE_USERDATA"]

/** Paper unless the user picked another; the canvas does not follow the OS unless asked to. */
export function getCanvasTheme(): CanvasTheme {
  const t = read().canvasTheme
  return t && CANVAS_THEMES.includes(t) ? t : "paper"
}

export function setCanvasTheme(t: CanvasTheme): void {
  if (!CANVAS_THEMES.includes(t)) throw new Error(`Unknown canvas theme ${String(t)}`)
  if (keepUserSettings) return
  write({ ...read(), canvasTheme: t })
}

export function getLastBoard(root: string): string | undefined {
  return read().lastBoards?.[root]
}

export function setLastBoard(root: string, board: string): void {
  const s = read()
  if (keepUserSettings || s.lastBoards?.[root] === board) return
  write({ ...s, lastBoards: { ...s.lastBoards, [root]: board } })
}

export function encryptionAvailable(): Promise<boolean> {
  return safeStorage.isAsyncEncryptionAvailable()
}

export function hasApiKey(): boolean {
  return Boolean(read().apiKeyEnc)
}

/** The decrypted key. Only main ever sees it; it goes straight into startAgentTurn. */
export async function getApiKey(): Promise<string | undefined> {
  const enc = read().apiKeyEnc
  if (!enc || !(await safeStorage.isAsyncEncryptionAvailable())) return undefined
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(enc, "base64"))
    if (shouldReEncrypt) await setApiKey(result)
    return result
  } catch {
    return undefined
  }
}

export async function setApiKey(key: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("Secure storage is not available on this system, so the key was not saved.")
  const trimmed = key.trim()
  if (!trimmed) throw new Error("The key is empty.")
  const enc = await safeStorage.encryptStringAsync(trimmed)
  write({ ...read(), apiKeyEnc: enc.toString("base64") })
}

export function clearApiKey(): void {
  const s = read()
  delete s.apiKeyEnc
  write(s)
}

const PROVIDER_KEY_ID = /^[a-z0-9_-]{1,40}$/

function checkProviderId(provider: string): string {
  const id = provider.trim().toLowerCase()
  if (!PROVIDER_KEY_ID.test(id)) throw new Error(`Unknown provider ${JSON.stringify(provider)}`)
  return id
}

export function getImageGenPrefs(): StoredImageGenPrefs {
  const s = read()
  return {
    ...(s.imageProvider ? { provider: s.imageProvider } : {}),
    ...(s.imageModel ? { model: s.imageModel } : {}),
    ...(s.imageBaseUrl ? { baseUrl: s.imageBaseUrl } : {}),
    ...(s.imageApiMode ? { apiMode: s.imageApiMode } : {}),
    ...(s.imageDefaults ? { defaults: s.imageDefaults } : {}),
  }
}

export function setImageGenPrefs(patch: ImageGenPrefsInput, providers: readonly ImageProviderInfo[]): void {
  const s = read()
  const next = applyImageGenPrefsPatch(getImageGenPrefs(), patch, providers)
  if (next.provider) s.imageProvider = next.provider
  else delete s.imageProvider
  if (next.model) s.imageModel = next.model
  else delete s.imageModel
  if (next.baseUrl) s.imageBaseUrl = next.baseUrl
  else delete s.imageBaseUrl
  if (next.apiMode) s.imageApiMode = next.apiMode
  else delete s.imageApiMode
  if (next.defaults && Object.keys(next.defaults).length > 0) s.imageDefaults = next.defaults
  else delete s.imageDefaults
  write(s)
}

export function hasImageApiKey(provider: string): boolean {
  const id = checkProviderId(provider)
  return Boolean(read().imageApiKeysEnc?.[id])
}

export async function getImageApiKey(provider: string): Promise<string | undefined> {
  const id = checkProviderId(provider)
  const enc = read().imageApiKeysEnc?.[id]
  if (!enc || !(await safeStorage.isAsyncEncryptionAvailable())) return undefined
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(enc, "base64"))
    if (shouldReEncrypt) await setImageApiKey(id, result)
    return result
  } catch {
    return undefined
  }
}

export async function setImageApiKey(provider: string, key: string): Promise<void> {
  const id = checkProviderId(provider)
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error("Secure storage is not available on this system, so the key was not saved.")
  }
  const trimmed = key.trim()
  if (!trimmed) throw new Error("The key is empty.")
  const enc = await safeStorage.encryptStringAsync(trimmed)
  const s = read()
  write({ ...s, imageApiKeysEnc: { ...s.imageApiKeysEnc, [id]: enc.toString("base64") } })
}

export function clearImageApiKey(provider: string): void {
  const id = checkProviderId(provider)
  const s = read()
  if (!s.imageApiKeysEnc?.[id]) return
  const rest = { ...s.imageApiKeysEnc }
  delete rest[id]
  if (Object.keys(rest).length > 0) s.imageApiKeysEnc = rest
  else delete s.imageApiKeysEnc
  write(s)
}

/** Shared encrypted Gemini API key (same store as Asset Studio's "gemini" image provider, plus env fallback). */
export function hasGeminiApiKey(): boolean {
  return hasImageApiKey("gemini") || Boolean(process.env["GEMINI_API_KEY"]?.trim() || process.env["GOOGLE_API_KEY"]?.trim())
}

/** Decrypted Gemini API key for the "gemini-api" backend, falling back to GEMINI_API_KEY / GOOGLE_API_KEY env vars. */
export async function getGeminiApiKey(): Promise<string | undefined> {
  const stored = await getImageApiKey("gemini")
  if (stored) return stored
  const envKey = process.env["GEMINI_API_KEY"]?.trim() || process.env["GOOGLE_API_KEY"]?.trim()
  return envKey || undefined
}

export function setGeminiApiKey(key: string): Promise<void> {
  return setImageApiKey("gemini", key)
}

export function clearGeminiApiKey(): void {
  clearImageApiKey("gemini")
}
