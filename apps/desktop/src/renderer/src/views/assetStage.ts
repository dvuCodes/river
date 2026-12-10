import type { AssetCategory, AssetOutputFormat, ImageMimeType } from "@river/core"
import type { AssetStudioSessionDTO, AssetStudioTurnDTO, ProjectAssetFileDTO } from "../../../shared/api"

export type AssetStageSelection =
  | { kind: "empty" }
  | { kind: "session"; sessionId: string; turnId: string | null }
  | { kind: "project"; relPath: string; bundleId?: string }

export interface ProjectAssetVariant {
  file: ProjectAssetFileDTO
  label: string
  sortKey: string
}

export interface ProjectAssetBundle {
  id: string
  name: string
  slug: string
  categoryKey: string
  categoryLabel: string
  dir: string
  usesEntitySubdir: boolean
  cover: ProjectAssetVariant
  items: ProjectAssetVariant[]
  latestMtimeMs: number
}

export interface ProjectAssetCategoryGroup {
  key: string
  label: string
  bundles: ProjectAssetBundle[]
}

interface BucketMeta {
  order: number
  category?: AssetCategory
  allowSingletonPrefixMerge?: boolean
}

const BUCKET_META: Record<string, BucketMeta> = {
  sprites: { order: 0, category: "sprite", allowSingletonPrefixMerge: true },
  sprite: { order: 0, category: "sprite", allowSingletonPrefixMerge: true },
  characters: { order: 0, category: "sprite", allowSingletonPrefixMerge: true },
  enemies: { order: 0, category: "sprite", allowSingletonPrefixMerge: true },
  portraits: { order: 0, category: "sprite", allowSingletonPrefixMerge: true },
  tilesets: { order: 1, category: "tileset", allowSingletonPrefixMerge: false },
  tileset: { order: 1, category: "tileset", allowSingletonPrefixMerge: false },
  tiles: { order: 1, category: "tileset", allowSingletonPrefixMerge: false },
  props: { order: 2, category: "prop", allowSingletonPrefixMerge: true },
  prop: { order: 2, category: "prop", allowSingletonPrefixMerge: true },
  items: { order: 2, category: "prop", allowSingletonPrefixMerge: true },
  fx: { order: 3, category: "fx", allowSingletonPrefixMerge: true },
  vfx: { order: 3, category: "fx", allowSingletonPrefixMerge: true },
  ui: { order: 4, category: "ui", allowSingletonPrefixMerge: true },
  hud: { order: 4, category: "ui", allowSingletonPrefixMerge: true },
  icons: { order: 4, category: "ui", allowSingletonPrefixMerge: true },
  backdrops: { order: 5, category: "backdrop", allowSingletonPrefixMerge: false },
  backdrop: { order: 5, category: "backdrop", allowSingletonPrefixMerge: false },
  backgrounds: { order: 5, category: "backdrop", allowSingletonPrefixMerge: false },
  background: { order: 5, category: "backdrop", allowSingletonPrefixMerge: false },
  generated: { order: 6, allowSingletonPrefixMerge: true },
  assets: { order: 7, allowSingletonPrefixMerge: true },
  images: { order: 8, allowSingletonPrefixMerge: false },
  art: { order: 8, allowSingletonPrefixMerge: false },
  textures: { order: 8, allowSingletonPrefixMerge: false },
}

function getBucketMeta(key: string): BucketMeta | undefined {
  const lower = key.toLowerCase()
  return Object.prototype.hasOwnProperty.call(BUCKET_META, lower) ? BUCKET_META[lower] : undefined
}

const VARIANT_SUFFIX_TOKENS = new Set([
  "idle",
  "walk",
  "run",
  "sprint",
  "jump",
  "fall",
  "land",
  "crouch",
  "climb",
  "dash",
  "dodge",
  "roll",
  "slide",
  "swim",
  "fly",
  "hover",
  "float",
  "attack",
  "slash",
  "strike",
  "shoot",
  "cast",
  "charge",
  "block",
  "parry",
  "guard",
  "hurt",
  "hit",
  "damage",
  "stagger",
  "death",
  "die",
  "dead",
  "spawn",
  "respawn",
  "interact",
  "open",
  "closed",
  "close",
  "sealed",
  "unsealed",
  "lit",
  "unlit",
  "active",
  "inactive",
  "on",
  "off",
  "broken",
  "damaged",
  "full",
  "empty",
  "sheet",
  "strip",
  "spritesheet",
  "atlas",
  "frame",
  "pose",
  "anim",
  "front",
  "back",
  "left",
  "right",
  "up",
  "down",
  "side",
  "north",
  "south",
  "east",
  "west",
  "ne",
  "nw",
  "se",
  "sw",
  "turn",
  "base",
  "default",
])

const MODIFIER_ADJECTIVES = new Set([
  "dark",
  "light",
  "red",
  "blue",
  "green",
  "gold",
  "silver",
  "iron",
  "wood",
  "stone",
  "old",
  "new",
  "big",
  "small",
  "mini",
  "mega",
  "ancient",
  "corrupted",
  "glowing",
])

const UPPERCASE_TOKENS: Record<string, string> = {
  fx: "FX",
  vfx: "VFX",
  ui: "UI",
  hud: "HUD",
  npc: "NPC",
  ne: "NE",
  nw: "NW",
  se: "SE",
  sw: "SW",
  "2d": "2D",
  "3d": "3D",
}

function tokenizeName(raw: string): string[] {
  const tokens = raw
    .toLowerCase()
    .split(/[_\-\s]+/)
    .filter(Boolean)
  return tokens.length > 0 ? tokens : [raw.toLowerCase() || "asset"]
}

function titleCaseTokens(tokens: readonly string[]): string {
  return tokens
    .map((t) => UPPERCASE_TOKENS[t] ?? (t.charAt(0).toUpperCase() + t.slice(1)))
    .join(" ")
}

function isVariantSuffixToken(token: string): boolean {
  return (
    VARIANT_SUFFIX_TOKENS.has(token) ||
    /^\d+$/.test(token) ||
    /^(?:f|frame|t|v|pose|anim)\d+$/i.test(token) ||
    /^\d+f$/i.test(token)
  )
}

function variantSortRank(sortKey: string): number {
  if (sortKey === "default") return 0
  if (sortKey === "base") return 1
  if (sortKey === "idle") return 2
  if (sortKey.startsWith("idle_")) return 3
  return 4
}

function compareVariants(a: ProjectAssetVariant, b: ProjectAssetVariant): number {
  const rankDiff = variantSortRank(a.sortKey) - variantSortRank(b.sortKey)
  if (rankDiff !== 0) return rankDiff
  const keyDiff = a.sortKey.localeCompare(b.sortKey, undefined, { numeric: true })
  if (keyDiff !== 0) return keyDiff
  return a.file.relPath.localeCompare(b.file.relPath, undefined, { numeric: true })
}

function formatCategoryLabel(categoryKey: string): string {
  return titleCaseTokens(tokenizeName(categoryKey))
}

interface ClassifiedFile {
  file: ProjectAssetFileDTO
  categoryKey: string
  dir: string
  usesEntitySubdir: boolean
  baseTokens: string[]
  variantTokens: string[]
}

interface FlatEntry {
  file: ProjectAssetFileDTO
  categoryKey: string
  dir: string
  baseTokens: string[]
  variantTokens: string[]
  hadSuffix: boolean
  absorbed: boolean
}

export function groupProjectAssets(files: readonly ProjectAssetFileDTO[]): ProjectAssetCategoryGroup[] {
  const classified: ClassifiedFile[] = []
  const flatByDir = new Map<string, FlatEntry[]>()
  const subdirBasesByCategory = new Map<string, Set<string>>()

  for (const file of files) {
    const normalized = file.relPath.replace(/\\/g, "/").replace(/^\/+/, "")
    const parts = normalized.split("/").filter(Boolean)
    const dirParts = parts.slice(0, -1)
    const stem = projectAssetStem(normalized)

    let lastBucketIdx = -1
    for (let i = dirParts.length - 1; i >= 0; i--) {
      if (getBucketMeta(dirParts[i]!) !== undefined) {
        lastBucketIdx = i
        break
      }
    }

    if (lastBucketIdx >= 0 && lastBucketIdx < dirParts.length - 1) {
      const categoryKey = dirParts[lastBucketIdx]!.toLowerCase()
      const entityFolder = dirParts[lastBucketIdx + 1]!
      const entityTokens = tokenizeName(entityFolder)
      const entityDir = dirParts.slice(0, lastBucketIdx + 2).join("/")
      const extraSubdirs = dirParts.slice(lastBucketIdx + 2)
      const stemTokens = tokenizeName(stem)
      let variantTokens: string[]
      if (
        extraSubdirs.length === 0 &&
        stemTokens.length >= entityTokens.length &&
        entityTokens.every((t, idx) => stemTokens[idx] === t)
      ) {
        variantTokens = stemTokens.slice(entityTokens.length)
      } else {
        variantTokens = [...extraSubdirs.flatMap(tokenizeName), ...stemTokens]
      }
      const subdirBases = subdirBasesByCategory.get(categoryKey) ?? new Set<string>()
      subdirBases.add(entityTokens.join("_"))
      subdirBasesByCategory.set(categoryKey, subdirBases)
      classified.push({
        file,
        categoryKey,
        dir: entityDir,
        usesEntitySubdir: true,
        baseTokens: entityTokens,
        variantTokens,
      })
      continue
    }

    const dir = dirParts.join("/")
    const categoryKey = dirParts.length > 0 ? dirParts[dirParts.length - 1]!.toLowerCase() : "assets"
    const baseTokens = tokenizeName(stem)
    const variantTokens: string[] = []
    while (baseTokens.length > 1 && isVariantSuffixToken(baseTokens[baseTokens.length - 1]!)) {
      variantTokens.unshift(baseTokens.pop()!)
    }
    const list = flatByDir.get(dir) ?? []
    list.push({
      file,
      categoryKey,
      dir,
      baseTokens,
      variantTokens,
      hadSuffix: variantTokens.length > 0,
      absorbed: false,
    })
    flatByDir.set(dir, list)
  }

  for (const entries of flatByDir.values()) {
    const categoryKey = entries[0]?.categoryKey ?? "assets"
    const existingBases = new Set(entries.map((e) => e.baseTokens.join("_")))
    for (const subdirBase of subdirBasesByCategory.get(categoryKey) ?? []) {
      existingBases.add(subdirBase)
    }
    for (const entry of entries) {
      if (entry.baseTokens.length < 2) continue
      for (let len = entry.baseTokens.length - 1; len >= 1; len--) {
        const candidate = entry.baseTokens.slice(0, len).join("_")
        if (existingBases.has(candidate)) {
          entry.variantTokens = [...entry.baseTokens.slice(len), ...entry.variantTokens]
          entry.baseTokens = entry.baseTokens.slice(0, len)
          entry.absorbed = true
          break
        }
      }
    }

    const allowSingletonMerge = getBucketMeta(categoryKey)?.allowSingletonPrefixMerge ?? true
    if (allowSingletonMerge) {
      const baseCounts = new Map<string, number>()
      for (const entry of entries) {
        const key = entry.baseTokens.join("_")
        baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1)
      }

      const singletonsByFirst = new Map<string, FlatEntry[]>()
      for (const entry of entries) {
        if (entry.hadSuffix || entry.absorbed || entry.baseTokens.length < 2) continue
        if (baseCounts.get(entry.baseTokens.join("_")) !== 1) continue
        const first = entry.baseTokens[0]!
        if (MODIFIER_ADJECTIVES.has(first)) continue
        const group = singletonsByFirst.get(first) ?? []
        group.push(entry)
        singletonsByFirst.set(first, group)
      }

      for (const group of singletonsByFirst.values()) {
        if (group.length < 2) continue
        let prefixLen = group[0]!.baseTokens.length
        for (let i = 1; i < group.length; i++) {
          const cur = group[i]!.baseTokens
          let j = 0
          while (j < prefixLen && j < cur.length && cur[j] === group[0]!.baseTokens[j]) j++
          prefixLen = j
        }
        if (prefixLen === 0) continue
        const lcp = group[0]!.baseTokens.slice(0, prefixLen)
        for (const entry of group) {
          entry.variantTokens = [...entry.baseTokens.slice(prefixLen), ...entry.variantTokens]
          entry.baseTokens = [...lcp]
        }
      }
    }

    for (const entry of entries) {
      classified.push({
        file: entry.file,
        categoryKey: entry.categoryKey,
        dir: entry.dir,
        usesEntitySubdir: false,
        baseTokens: entry.baseTokens,
        variantTokens: entry.variantTokens,
      })
    }
  }

  const bundleMap = new Map<
    string,
    {
      id: string
      name: string
      slug: string
      categoryKey: string
      categoryLabel: string
      dir: string
      usesEntitySubdir: boolean
      items: ProjectAssetVariant[]
      latestMtimeMs: number
    }
  >()

  for (const item of classified) {
    const slug = item.baseTokens.join("_")
    const id = `${item.categoryKey}/${slug}`
    const variant: ProjectAssetVariant = {
      file: item.file,
      label: item.variantTokens.length > 0 ? titleCaseTokens(item.variantTokens) : "Base",
      sortKey: item.variantTokens.length > 0 ? item.variantTokens.join("_") : "base",
    }
    const existing = bundleMap.get(id)
    if (existing) {
      existing.items.push(variant)
      if (!existing.usesEntitySubdir && item.usesEntitySubdir) {
        existing.usesEntitySubdir = true
        existing.dir = item.dir
      }
      if (item.file.mtimeMs > existing.latestMtimeMs) {
        existing.latestMtimeMs = item.file.mtimeMs
      }
    } else {
      bundleMap.set(id, {
        id,
        name: titleCaseTokens(item.baseTokens),
        slug,
        categoryKey: item.categoryKey,
        categoryLabel: formatCategoryLabel(item.categoryKey),
        dir: item.dir,
        usesEntitySubdir: item.usesEntitySubdir,
        items: [variant],
        latestMtimeMs: item.file.mtimeMs,
      })
    }
  }

  const categoryMap = new Map<string, ProjectAssetCategoryGroup>()
  for (const raw of bundleMap.values()) {
    raw.items.sort(compareVariants)
    const bundle: ProjectAssetBundle = {
      ...raw,
      cover: raw.items[0]!,
    }
    const group = categoryMap.get(bundle.categoryKey)
    if (group) {
      group.bundles.push(bundle)
    } else {
      categoryMap.set(bundle.categoryKey, {
        key: bundle.categoryKey,
        label: bundle.categoryLabel,
        bundles: [bundle],
      })
    }
  }

  const groups = Array.from(categoryMap.values())
  for (const group of groups) {
    group.bundles.sort((a, b) => {
      const timeDiff = b.latestMtimeMs - a.latestMtimeMs
      if (timeDiff !== 0) return timeDiff
      return a.name.localeCompare(b.name, undefined, { numeric: true })
    })
  }

  groups.sort((a, b) => {
    const orderA = getBucketMeta(a.key)?.order
    const orderB = getBucketMeta(b.key)?.order
    if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
      return orderA - orderB
    }
    if (orderA !== undefined && orderB === undefined) return -1
    if (orderA === undefined && orderB !== undefined) return 1
    return a.key.localeCompare(b.key)
  })

  return groups
}

export function findBundleForFile(
  groups: readonly ProjectAssetCategoryGroup[],
  relPath: string,
): { bundle: ProjectAssetBundle; variant: ProjectAssetVariant } | null {
  for (const group of groups) {
    for (const bundle of group.bundles) {
      const variant = bundle.items.find((item) => item.file.relPath === relPath)
      if (variant) return { bundle, variant }
    }
  }
  return null
}

export function inferCategoryFromBucket(categoryKey: string): AssetCategory | undefined {
  return getBucketMeta(categoryKey)?.category
}

export function formatBundleCountLabel(bundle: ProjectAssetBundle): string {
  const count = bundle.items.length
  const isSpriteBucket = inferCategoryFromBucket(bundle.categoryKey) === "sprite"
  if (count === 1) return isSpriteBucket ? "1 sprite" : "1 asset"
  return `${count} ${isSpriteBucket ? "animations" : "variants"}`
}

export function suggestBundleExportPath(bundle: ProjectAssetBundle, promptText: string, ext: string): string {
  const cleanExt = ext.trim() ? (ext.trim().startsWith(".") ? ext.trim().toLowerCase() : `.${ext.trim().toLowerCase()}`) : ".png"
  const rawSlug = promptText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32)
    .replace(/_+$/g, "")
  let slug = rawSlug || "variant"
  if (!bundle.usesEntitySubdir && slug.startsWith(`${bundle.slug}_`) && slug.length > bundle.slug.length + 1) {
    slug = slug.slice(bundle.slug.length + 1)
  }
  const fileName = bundle.usesEntitySubdir ? `${slug}${cleanExt}` : `${bundle.slug}_${slug}${cleanExt}`
  const dir = bundle.dir.replace(/\\/g, "/").replace(/\/+$/, "")
  return dir ? `${dir}/${fileName}` : fileName
}

export type ResolvedStageAsset =
  | {
      kind: "turn"
      session: AssetStudioSessionDTO
      turn: AssetStudioTurnDTO
      key: string
      url: string
      mimeType: ImageMimeType
      formatLabel: string
      isSvg: boolean
      label: string
      stem: string
    }
  | {
      kind: "project"
      file: ProjectAssetFileDTO
      key: string
      url: string
      mimeType: ImageMimeType
      formatLabel: string
      isSvg: boolean
      label: string
      stem: string
    }

export function extFromMime(mimeType: ImageMimeType): string {
  switch (mimeType) {
    case "image/svg+xml":
      return ".svg"
    case "image/webp":
      return ".webp"
    case "image/jpeg":
      return ".jpg"
    case "image/png":
    default:
      return ".png"
  }
}

export function formatFromMime(mimeType: ImageMimeType): AssetOutputFormat {
  switch (mimeType) {
    case "image/svg+xml":
      return "svg"
    case "image/webp":
      return "webp"
    case "image/jpeg":
      return "jpeg"
    case "image/png":
    default:
      return "png"
  }
}

export function formatLabelFromMime(mimeType: ImageMimeType): string {
  return formatFromMime(mimeType).toUpperCase()
}

export function projectAssetFileName(relPath: string): string {
  return relPath.replace(/\\/g, "/").split("/").pop() ?? relPath
}

export function projectAssetStem(relPath: string): string {
  const base = projectAssetFileName(relPath)
  const dot = base.lastIndexOf(".")
  return (dot > 0 ? base.slice(0, dot) : base) || "asset"
}

export function formatAssetBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function reconcileAssetStageSelection(
  current: AssetStageSelection,
  sessions: readonly AssetStudioSessionDTO[],
  projectFiles: readonly ProjectAssetFileDTO[],
  isInitial: boolean,
): AssetStageSelection {
  if (current.kind === "project") {
    if (projectFiles.some((f) => f.relPath === current.relPath)) return current
    if (current.bundleId) {
      const groups = groupProjectAssets(projectFiles)
      for (const group of groups) {
        const match = group.bundles.find((b) => b.id === current.bundleId)
        if (match) {
          return { kind: "project", relPath: match.cover.file.relPath, bundleId: match.id }
        }
      }
    }
    return { kind: "empty" }
  }
  if (current.kind === "session") {
    const match = sessions.find((s) => s.id === current.sessionId)
    if (match) {
      const turnValid = current.turnId !== null && match.turns.some((t) => t.id === current.turnId)
      return turnValid ? current : { kind: "session", sessionId: match.id, turnId: match.turns.at(-1)?.id ?? null }
    }
    const first = sessions[0]
    return first ? { kind: "session", sessionId: first.id, turnId: first.turns.at(-1)?.id ?? null } : { kind: "empty" }
  }
  if (isInitial && sessions[0]) {
    const first = sessions[0]
    return { kind: "session", sessionId: first.id, turnId: first.turns.at(-1)?.id ?? null }
  }
  return current
}

export function resolveStageAsset(
  selection: AssetStageSelection,
  sessions: readonly AssetStudioSessionDTO[],
  projectFiles: readonly ProjectAssetFileDTO[],
): ResolvedStageAsset | null {
  if (selection.kind === "project") {
    const file = projectFiles.find((f) => f.relPath === selection.relPath)
    if (!file) return null
    return {
      kind: "project",
      file,
      key: `project:${file.relPath}`,
      url: file.url,
      mimeType: file.mimeType,
      formatLabel: formatLabelFromMime(file.mimeType),
      isSvg: file.mimeType === "image/svg+xml",
      label: file.relPath,
      stem: projectAssetStem(file.relPath),
    }
  }
  if (selection.kind === "session") {
    const session = sessions.find((s) => s.id === selection.sessionId)
    if (!session || session.turns.length === 0) return null
    const turn =
      (selection.turnId ? session.turns.find((t) => t.id === selection.turnId) : null) ??
      session.turns[session.turns.length - 1] ??
      null
    if (!turn) return null
    return {
      kind: "turn",
      session,
      turn,
      key: `turn:${turn.id}`,
      url: turn.url,
      mimeType: turn.mimeType,
      formatLabel: turn.format.toUpperCase(),
      isSvg: turn.mimeType === "image/svg+xml",
      label: turn.prompt,
      stem: session.title || "sprites",
    }
  }
  return null
}
