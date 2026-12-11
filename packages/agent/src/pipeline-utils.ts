/**
 * Shared internal helpers for Nano Banana 3 asset pipelines (normal maps, animation sheets, tiled maps, spectrogram WAVs):
 * - Windows-safe atomic file writes with EPERM/EBUSY retry & cleanup
 * - Safe project-relative output path validation (matching assertAssetTargetPath segment/reserved-name rules)
 * - Aspect-ratio inference and shared provider/auth/styleKey/pixelSnap resolution
 */
import { createHash, randomBytes } from "node:crypto"
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_SIZES,
  imageSizeFromBytes,
  loadProject,
  normalizeHexColor,
  normalizeRel,
  safePath,
  type ImageAspectRatio,
  type ImageSizePreset,
  type PixelSnapOptions,
  type Project,
} from "@river/core"
import type { AssetJobDeps, AssetJobSettings } from "./asset-jobs"
import { getImageProvider, resolveImageApiKey, type ImageProviderAuth } from "./image/index"
import { isValidModel } from "./types"

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export type PipelineImageBaseSettings = Pick<
  AssetJobSettings,
  "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "size" | "styleKey" | "pixelSnap" | "colorFont"
>

export interface ResolvedPipelineSetup {
  project: Project
  cfg: Project["manifest"]["imageGen"]
  provider: string
  model: string
  size: ImageSizePreset
  auth: ImageProviderAuth
  pixelSnap?: PixelSnapOptions
  palette?: string[]
  styleKeyRef?: { relPath: string; bytes: Uint8Array; mimeType: "image/png" | "image/jpeg" | "image/webp" }
}

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

export const fileExists = (abs: string): Promise<boolean> =>
  access(abs).then(
    () => true,
    () => false,
  )

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Atomic write with random temp filename, Windows EPERM/EBUSY rename retries, and cleanup on failure. */
export async function writeFileAtomic(file: string, content: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
  await writeFile(tmp, content)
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
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }
}

/**
 * Validate a project-relative output file path with safe path segments, no dot-prefixed segments
 * (blocking `.git`/`.river`), no Windows reserved device names, expected extension, and `safePath` containment.
 */
export function assertSafeProjectFile(
  project: Pick<Project, "root">,
  relPath: string,
  allowedExts: readonly string[],
  what: string,
): string {
  const rel = normalizeRel(relPath)
  const deny = (why: string): never => {
    throw new Error(`river: invalid ${what} ${JSON.stringify(relPath)}: ${why}`)
  }
  if (!rel) return deny("use a path relative to the project root, without '..'")
  const parts = rel.split("/")
  if (!parts.every((seg) => SAFE_SEGMENT.test(seg))) {
    return deny("use only letters, digits, '.', '_' and '-' in path names")
  }
  if (parts.some((seg) => seg.startsWith(".") || seg.endsWith("."))) {
    return deny("path segments may not start or end with '.'")
  }
  if (parts.some((seg) => WINDOWS_RESERVED.test(seg))) {
    return deny("CON, PRN, AUX, NUL, COM1-9 and LPT1-9 are reserved names on Windows, with any extension")
  }
  const ext = path.posix.extname(rel).toLowerCase()
  if (!allowedExts.includes(ext)) {
    return deny(`expected extension ${allowedExts.join(" or ")}`)
  }
  safePath(project, rel)
  return rel
}

/** Pick the closest supported Nano Banana 3 aspect ratio for a target width/height. */
export function inferAspectRatio(width: number, height: number): ImageAspectRatio {
  const ratio = width / Math.max(1, height)
  const candidates: { ar: ImageAspectRatio; val: number }[] = [
    { ar: "1:1", val: 1 },
    { ar: "16:9", val: 16 / 9 },
    { ar: "9:16", val: 9 / 16 },
    { ar: "4:3", val: 4 / 3 },
    { ar: "3:4", val: 3 / 4 },
    { ar: "3:2", val: 3 / 2 },
    { ar: "2:3", val: 2 / 3 },
  ]
  let best = candidates[0]!
  let bestDiff = Number.POSITIVE_INFINITY
  for (const c of candidates) {
    const diff = Math.abs(Math.log(ratio / c.val))
    if (diff < bestDiff) {
      bestDiff = diff
      best = c
    }
  }
  return best.ar
}

/** Resolve project manifest, provider/model/auth, optional styleKey bytes, and pixelSnap settings. */
export async function resolveImagePipelineSetup(
  req: PipelineImageBaseSettings & { workspaceRoot: string; defaultSize?: ImageSizePreset; includeStyleKey?: boolean },
  deps: AssetJobDeps,
): Promise<ResolvedPipelineSetup> {
  const project = await loadProject(req.workspaceRoot)
  const cfg = project.manifest.imageGen
  const provider = (req.provider ?? cfg?.provider ?? DEFAULT_IMAGE_PROVIDER).trim().toLowerCase()
  const info = getImageProvider(provider)
  const model = (req.model ?? cfg?.model ?? info.defaultModel).trim()
  if (!isValidModel(model)) throw new Error(`river: invalid image model id ${JSON.stringify(model)}`)
  const size: ImageSizePreset = req.size ?? cfg?.size ?? req.defaultSize ?? "1K"
  if (!IMAGE_SIZES.includes(size)) throw new Error(`river: unsupported image size ${JSON.stringify(size)}`)

  const resolvedKey = resolveImageApiKey(provider, req.apiKey, deps.env)
  if (!deps.generate && !resolvedKey.apiKey) {
    throw new Error(`river: no API key configured for ${provider}. Set ${info.envKeys.join(" or ")} or configure it in Settings.`)
  }
  const auth: ImageProviderAuth = {
    ...(resolvedKey.apiKey ? { apiKey: resolvedKey.apiKey } : {}),
    ...(req.baseUrl ? { baseUrl: req.baseUrl } : {}),
    ...(req.apiMode ? { apiMode: req.apiMode } : {}),
  }

  const palette = (req.colorFont?.palette ?? cfg?.palette)
    ?.map((c) => normalizeHexColor(c))
    .filter((c): c is string => Boolean(c))
    .slice(0, 64)
  const rawSnap = req.pixelSnap === false ? undefined : (req.pixelSnap ?? cfg?.pixelSnap)
  const pixelSnap: PixelSnapOptions | undefined = rawSnap
    ? { ...rawSnap, ...(rawSnap.palette ? {} : palette?.length ? { palette } : {}) }
    : undefined

  let styleKeyRef: ResolvedPipelineSetup["styleKeyRef"]
  const rawStyleKey = req.includeStyleKey === false || req.styleKey === false ? undefined : (req.styleKey ?? cfg?.styleKey)
  if (rawStyleKey) {
    const skRel = normalizeRel(rawStyleKey)
    if (!skRel) throw new Error(`river: invalid styleKey path ${JSON.stringify(rawStyleKey)}`)
    const bytes = await readFile(safePath(project, skRel)).catch(() => {
      throw new Error(`river: styleKey image ${skRel} could not be read`)
    })
    const parsed = imageSizeFromBytes(bytes)
    if (!parsed || parsed.mimeType === "image/gif" || parsed.mimeType === "image/svg+xml") {
      throw new Error(`river: styleKey image ${skRel} must be PNG/JPEG/WebP`)
    }
    styleKeyRef = { relPath: skRel, bytes, mimeType: parsed.mimeType }
  }

  return {
    project,
    cfg,
    provider,
    model,
    size,
    auth,
    ...(pixelSnap ? { pixelSnap } : {}),
    ...(palette?.length ? { palette } : {}),
    ...(styleKeyRef ? { styleKeyRef } : {}),
  }
}
