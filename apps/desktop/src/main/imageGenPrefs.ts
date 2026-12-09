import type { GeminiApiMode, ImageProviderInfo } from "@river/agent"
import { isValidModel } from "@river/agent"
import {
  DEFAULT_ASSETS_DIR,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_SIZES,
  normalizeRel,
  type ImageAspectRatio,
  type ImageBackground,
  type ImageGenConfig,
  type ImageSizePreset,
} from "@river/core"
import type { ImageGenDefaults, ImageGenPrefsInput, ImageGenStatus } from "../shared/api"
import { parseModel } from "./modelPrefs"

export interface StoredImageGenPrefs {
  provider?: string
  model?: string
  baseUrl?: string
  apiMode?: GeminiApiMode
  defaults?: Partial<ImageGenDefaults>
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

export function parseImageBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") throw new Error("Image base URL must be a string.")
  const t = raw.trim()
  if (!t) return undefined
  let parsed: URL
  try {
    parsed = new URL(t)
  } catch {
    throw new Error(`Invalid image base URL: ${JSON.stringify(t)}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Image base URL must start with http:// or https://.")
  }
  return parsed.toString().replace(/\/+$/, "")
}

export function parseTargetDir(raw: unknown): string | undefined {
  if (typeof raw !== "string") throw new Error("Assets folder must be a string.")
  const t = raw.trim()
  if (!t) return undefined
  const rel = normalizeRel(t)
  if (!rel) throw new Error("Assets folder must be a relative path inside the project without '..'.")
  const segs = rel.split("/")
  if (!segs.every((s) => SAFE_SEGMENT.test(s)) || segs.some((s) => s.startsWith(".") || s.endsWith("."))) {
    throw new Error("Assets folder may only contain plain folder names.")
  }
  return rel
}

export function applyImageGenPrefsPatch(
  current: StoredImageGenPrefs,
  patch: ImageGenPrefsInput,
  providers: readonly ImageProviderInfo[],
): StoredImageGenPrefs {
  const next: StoredImageGenPrefs = { ...current, defaults: { ...current.defaults } }
  if (patch.provider !== undefined) {
    const id = patch.provider.trim().toLowerCase()
    const match = providers.find((p) => p.id === id)
    if (!match) throw new Error(`Unknown image provider ${JSON.stringify(patch.provider)}.`)
    if (next.provider !== id) {
      next.provider = id
      if (patch.model === undefined) next.model = match.defaultModel
    }
  }
  if (patch.model !== undefined) {
    next.model = parseModel(patch.model)
  }
  if (patch.baseUrl !== undefined) {
    const url = parseImageBaseUrl(patch.baseUrl)
    if (url) next.baseUrl = url
    else delete next.baseUrl
  }
  if (patch.apiMode !== undefined) {
    if (patch.apiMode === "") delete next.apiMode
    else if (patch.apiMode === "interactions" || patch.apiMode === "generateContent") next.apiMode = patch.apiMode
    else throw new Error(`Unknown API mode ${JSON.stringify(patch.apiMode)}.`)
  }
  const defs = next.defaults!
  if (patch.aspectRatio !== undefined) {
    if (!IMAGE_ASPECT_RATIOS.includes(patch.aspectRatio as ImageAspectRatio)) throw new Error(`Invalid aspect ratio ${JSON.stringify(patch.aspectRatio)}.`)
    defs.aspectRatio = patch.aspectRatio
  }
  if (patch.size !== undefined) {
    if (!IMAGE_SIZES.includes(patch.size as ImageSizePreset)) throw new Error(`Invalid image size ${JSON.stringify(patch.size)}.`)
    defs.size = patch.size
  }
  if (patch.background !== undefined) {
    if (!IMAGE_BACKGROUNDS.includes(patch.background as ImageBackground)) throw new Error(`Invalid background ${JSON.stringify(patch.background)}.`)
    defs.background = patch.background
  }
  if (patch.count !== undefined) {
    if (!Number.isInteger(patch.count) || patch.count < 1 || patch.count > 5) throw new Error("Option count must be between 1 and 5.")
    defs.count = patch.count
  }
  if (patch.targetDir !== undefined) {
    const dir = parseTargetDir(patch.targetDir)
    if (dir) defs.targetDir = dir
    else delete defs.targetDir
  }
  return next
}

export function buildImageGenStatus(input: {
  prefs: StoredImageGenPrefs
  projectImageGen?: ImageGenConfig
  providers: readonly ImageProviderInfo[]
  hasStoredKey: boolean
  envKeyName?: string
  encryptionAvailable: boolean
}): ImageGenStatus {
  const { prefs, projectImageGen, providers, hasStoredKey, envKeyName, encryptionAvailable } = input
  const providerId =
    providers.find((p) => p.id === prefs.provider)?.id ??
    providers.find((p) => p.id === projectImageGen?.provider)?.id ??
    providers[0]?.id ??
    DEFAULT_IMAGE_PROVIDER
  const active = providers.find((p) => p.id === providerId)
  const rawModel = prefs.model ?? (prefs.provider && prefs.provider !== projectImageGen?.provider ? undefined : projectImageGen?.model)
  const model = isValidModel(rawModel) ? rawModel : active?.defaultModel ?? DEFAULT_IMAGE_MODEL
  const keySource: ImageGenStatus["keySource"] = hasStoredKey ? "stored" : envKeyName ? "env" : "none"
  const rawCount = prefs.defaults?.count ?? projectImageGen?.count
  const count = typeof rawCount === "number" && Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 5 ? rawCount : 3

  return {
    provider: providerId,
    model,
    ...(prefs.baseUrl ? { baseUrl: prefs.baseUrl } : {}),
    ...(prefs.apiMode ? { apiMode: prefs.apiMode } : {}),
    hasKey: keySource !== "none",
    keySource,
    ...(envKeyName ? { envKey: envKeyName } : {}),
    encryptionAvailable,
    providers: providers.map((p) => ({ ...p, knownModels: [...p.knownModels], envKeys: [...p.envKeys], capabilities: { ...p.capabilities } })),
    defaults: {
      aspectRatio: prefs.defaults?.aspectRatio ?? projectImageGen?.aspectRatio ?? "1:1",
      size: prefs.defaults?.size ?? projectImageGen?.size ?? "1K",
      background: prefs.defaults?.background ?? projectImageGen?.background ?? "transparent",
      count,
      targetDir: prefs.defaults?.targetDir ?? projectImageGen?.assetsDir ?? DEFAULT_ASSETS_DIR,
    },
  }
}
