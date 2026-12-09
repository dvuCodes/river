import path from "node:path"
import { safePath } from "../project/safe-path"
import type { Project } from "../project/types"
import { normalizeRel } from "../review/review"

export const IMAGE_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] as const
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number]

export const IMAGE_SIZES = ["1K", "2K", "4K"] as const
export type ImageSizePreset = (typeof IMAGE_SIZES)[number]

export const IMAGE_BACKGROUNDS = ["transparent", "opaque", "auto"] as const
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number]

export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number]

export const DEFAULT_ASSETS_DIR = "assets/generated"
export const DEFAULT_IMAGE_PROVIDER = "gemini"
export const DEFAULT_IMAGE_MODEL = "gemini-nano-banana-3"

export const ASSET_VARIANTS = ["a", "b", "c", "d", "e"] as const
export type AssetVariant = (typeof ASSET_VARIANTS)[number]

const EXT_FOR_MIME: Record<ImageMimeType, ".png" | ".jpg" | ".webp"> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
}

const MIME_FOR_EXT: Record<string, ImageMimeType> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function extForMime(mime: ImageMimeType): ".png" | ".jpg" | ".webp" {
  return EXT_FOR_MIME[mime]
}

export function mimeForExt(file: string): ImageMimeType | undefined {
  return MIME_FOR_EXT[path.posix.extname(file).toLowerCase()]
}

/** Pending asset file inside .river/jobs/<jobId>/: asset.png or asset_<v>.png (or .jpg / .webp). */
export function jobAssetName(variant?: string, mime: ImageMimeType = "image/png"): string {
  const suffix = variant ? `_${variant}` : ""
  return `asset${suffix}${extForMime(mime)}`
}

/** Default project-relative path for an accepted asset: <assetsDir>/<jobId>/asset_<v>.png. */
export function defaultAssetPath(assetsDir: string, jobId: string, variant?: string, mime: ImageMimeType = "image/png"): string {
  const cleanDir = normalizeRel(assetsDir) ?? DEFAULT_ASSETS_DIR
  return `${cleanDir}/${jobId}/${jobAssetName(variant, mime)}`
}

function assertSafeSegments(relPath: string, what: string): string {
  const rel = normalizeRel(relPath)
  const deny = (why: string): never => {
    throw new Error(`river: invalid ${what} ${JSON.stringify(relPath)}: ${why}`)
  }
  if (!rel) return deny("use a path relative to the project root, without '..'")
  const parts = rel.split("/")
  if (!parts.every((seg) => SAFE_SEGMENT.test(seg))) return deny("use only letters, digits, '.', '_' and '-' in path names")
  if (parts.some((seg) => seg.startsWith(".") || seg.endsWith("."))) return deny("path segments may not start or end with '.'")
  if (parts.some((seg) => WINDOWS_RESERVED.test(seg))) return deny("CON, PRN, AUX, NUL, COM1-9 and LPT1-9 are reserved names on Windows, with any extension")
  return rel
}

/**
 * Validate a project-relative target directory for generated assets (rejects .git, .river, traversal,
 * Windows reserved device names, and symlinks resolving outside project.root).
 */
export function assertAssetsDir(project: Pick<Project, "root">, dir: string): string {
  const rel = assertSafeSegments(dir, "assets directory")
  safePath(project, rel)
  return rel
}

/**
 * Validate a project-relative asset output file path (image extension, safe path segments, optional MIME match,
 * and containment inside project.root after resolving symlinks).
 */
export function assertAssetTargetPath(project: Pick<Project, "root">, relPath: string, expectedMime?: ImageMimeType): string {
  const rel = assertSafeSegments(relPath, "asset path")
  const mime = mimeForExt(rel)
  if (!mime) throw new Error(`river: invalid asset path ${JSON.stringify(relPath)}: use a .png, .jpg, .jpeg, or .webp extension`)
  if (expectedMime && mime !== expectedMime) {
    throw new Error(`river: asset path ${JSON.stringify(relPath)} does not match image type ${expectedMime} (expected ${extForMime(expectedMime)})`)
  }
  safePath(project, rel)
  return rel
}
