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

export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number]

export const ASSET_OUTPUT_FORMATS = ["png", "svg", "webp", "jpeg"] as const
export type AssetOutputFormat = (typeof ASSET_OUTPUT_FORMATS)[number]

export const ASSET_CATEGORIES = ["sprite", "sprite-sheet", "tileset", "prop", "backdrop", "fx", "ui"] as const
export type AssetCategory = (typeof ASSET_CATEGORIES)[number]

export const SCENE_LIGHTING_MODES = ["neutral", "top-down-2d", "rim-lit", "neon-cyber", "warm-sunset", "dramatic"] as const
export type SceneLightingMode = (typeof SCENE_LIGHTING_MODES)[number]

export const SCENE_SHADOW_MODES = ["none", "soft", "crisp", "dramatic"] as const
export type SceneShadowMode = (typeof SCENE_SHADOW_MODES)[number]

export const SCENE_REFLECTION_MODES = ["none", "subtle", "metallic", "glass", "water"] as const
export type SceneReflectionMode = (typeof SCENE_REFLECTION_MODES)[number]

/** Exact HEX color palette and typography directives for Nano Banana 3 and live SVG editing. */
export interface AssetColorFontControl {
  palette?: string[]
  outlineColor?: string
  fontFamily?: string
  typographyStyle?: string
}

/** Adaptive scene effects (dynamic lighting, shadows, reflections, and surface conformance). */
export interface AssetSceneEffects {
  lighting?: SceneLightingMode
  shadows?: SceneShadowMode
  reflections?: SceneReflectionMode
  surfaceConformance?: boolean
  atmosphere?: string
}

export const DEFAULT_ASSETS_DIR = "assets/generated"
export const DEFAULT_IMAGE_PROVIDER = "gemini"
export const DEFAULT_IMAGE_MODEL = "gemini-nano-banana-3"

export const ASSET_VARIANTS = ["a", "b", "c", "d", "e"] as const
export type AssetVariant = (typeof ASSET_VARIANTS)[number]

const EXT_FOR_MIME: Record<ImageMimeType, ".png" | ".jpg" | ".webp" | ".svg"> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
}

const MIME_FOR_EXT: Record<string, ImageMimeType> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
}

const MIME_FOR_FORMAT: Record<AssetOutputFormat, ImageMimeType> = {
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
  jpeg: "image/jpeg",
}

const FORMAT_FOR_MIME: Record<ImageMimeType, AssetOutputFormat> = {
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "image/jpeg": "jpeg",
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

export function normalizeHexColor(raw: string): string | undefined {
  const t = raw.trim()
  if (!HEX_COLOR.test(t)) return undefined
  if (t.length === 4) {
    const r = t[1]!
    const g = t[2]!
    const b = t[3]!
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return t.toLowerCase()
}

export function isHexColor(raw: string): boolean {
  return normalizeHexColor(raw) !== undefined
}

export function formatToMime(format: AssetOutputFormat): ImageMimeType {
  return MIME_FOR_FORMAT[format]
}

export function mimeToFormat(mime: ImageMimeType): AssetOutputFormat {
  return FORMAT_FOR_MIME[mime]
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function extForMime(mime: ImageMimeType): ".png" | ".jpg" | ".webp" | ".svg" {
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
  if (!mime) throw new Error(`river: invalid asset path ${JSON.stringify(relPath)}: use a .png, .svg, .jpg, .jpeg, or .webp extension`)
  if (expectedMime && mime !== expectedMime) {
    throw new Error(`river: asset path ${JSON.stringify(relPath)} does not match image type ${expectedMime} (expected ${extForMime(expectedMime)})`)
  }
  safePath(project, rel)
  return rel
}
