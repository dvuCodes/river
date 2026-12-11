/**
 * Neighbor-aware tiled map painter ("Paint over a plan" + "Paste the finished neighbors in").
 * Walks a flat color-coded layout plan in scanline order, compositing completed top/left
 * neighbor strips directly onto each tile's plan canvas before editing with Nano Banana 3,
 * so slabs, paths, foliage, and cracks run seamlessly across every tile join.
 */
import { createHash } from "node:crypto"
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { buildGodotCanvasTextureTres } from "@river/adapter-godot"
import {
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SIZES,
  assertAssetTargetPath,
  assertAssetsDir,
  blitRgba,
  createRgba,
  cropRgba,
  decodePng,
  encodePng,
  imageSizeFromBytes,
  loadProject,
  normalizeHexColor,
  normalizeRel,
  parseHexRgb,
  pixelSnapRgba,
  safePath,
  scaleNearestRgba,
  type ImageAspectRatio,
  type ImageSizePreset,
  type PixelSnapOptions,
  type RgbaImage,
} from "@river/core"
import type { AssetJobDeps, AssetJobSettings } from "./asset-jobs"
import { assetSystemInstruction, generateImage, getImageProvider, resolveImageApiKey, type ImageProviderAuth, type ImageReferenceInput } from "./image/index"
import { defaultNormalMapOutPath, generateNormalMap } from "./normal-map"
import { isValidModel } from "./types"

/** Maps flat layout-plan HEX colors (e.g. `"#2d6a4f"`) to natural-language surface descriptions. */
export type MapSurfaceLegend = Record<string, string>

export interface TilePaintProgress {
  index: number
  total: number
  col: number
  row: number
  x: number
  y: number
  width: number
  height: number
}

export interface TileMapPaintRequest
  extends Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "size" | "styleKey" | "pixelSnap" | "colorFont"> {
  workspaceRoot: string
  /** Project-relative path to the flat color-coded layout plan PNG. */
  planFile: string
  /** Project-relative output path for the final stitched map PNG. */
  outFile: string
  /** Maps flat plan HEX colors to surface types (e.g. `{ "#2d6a4f": "mossy jungle floor" }`). */
  legend: MapSurfaceLegend
  /** Width of each painted tile in plan pixels (default `480`). */
  tileWidth?: number
  /** Height of each painted tile in plan pixels (default `270`). */
  tileHeight?: number
  /** Overlap margin in pixels pasted from finished top/left neighbor tiles (default `64`, capped at 1/3 tile dim). */
  overlapPx?: number
  /** Overall environment prompt describing the world setting and mood. */
  prompt?: string
  /** Optional directory to also save each individual painted tile PNG and a `tiles.json` manifest. */
  saveTilesDir?: string
  /** Also generate a companion tangent-space normal map PNG for the stitched map. */
  withNormalMap?: boolean
  /** Optional custom project-relative path for the companion normal map PNG. */
  normalMapOut?: string
  /** Optional project-relative `.tres` path to emit a Godot 4 `CanvasTexture` pairing map + normal map. */
  godotCanvasTextureOut?: string
  overwrite?: boolean
}

export interface PaintedTileInfo {
  col: number
  row: number
  x: number
  y: number
  width: number
  height: number
  leftOverlap: number
  topOverlap: number
  surfaces: string[]
  file?: string
}

export interface TileMapPaintResult {
  file: string
  planFile: string
  width: number
  height: number
  cols: number
  rows: number
  tileWidth: number
  tileHeight: number
  overlapPx: number
  tiles: PaintedTileInfo[]
  provider: string
  model: string
  sha256: string
  tilesDir?: string
  normalMapFile?: string
  godotCanvasTextureFile?: string
}

export interface TileMapPaintDeps extends AssetJobDeps {
  onTileProgress?: (progress: TilePaintProgress) => void
}

const exists = (abs: string) =>
  access(abs).then(
    () => true,
    () => false,
  )

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

async function writeAtomic(file: string, content: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  await writeFile(tmp, content)
  await rename(tmp, file)
}

function inferAspectRatio(width: number, height: number): ImageAspectRatio {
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

interface NormalizedLegendEntry {
  hex: string
  rgb: [number, number, number]
  label: string
}

function normalizeLegend(legend: MapSurfaceLegend): NormalizedLegendEntry[] {
  const entries: NormalizedLegendEntry[] = []
  for (const [rawHex, rawLabel] of Object.entries(legend)) {
    const hex = normalizeHexColor(rawHex)
    const label = rawLabel.trim()
    if (!hex) throw new Error(`river: invalid HEX color ${JSON.stringify(rawHex)} in map legend`)
    if (!label) continue
    entries.push({ hex, rgb: parseHexRgb(hex), label })
  }
  if (entries.length === 0) {
    throw new Error("river: map legend must contain at least one HEX color -> surface description entry")
  }
  return entries
}

/** Detect which legend surface colors appear inside a flat layout plan tile region. */
export function detectSurfacesInTile(
  planRegion: RgbaImage,
  legend: readonly NormalizedLegendEntry[],
  tolerance = 18,
): NormalizedLegendEntry[] {
  const found = new Set<number>()
  const data = planRegion.data
  const step = Math.max(1, Math.floor((planRegion.width * planRegion.height) / 16_384))
  for (let i = 0; i < planRegion.width * planRegion.height; i += step) {
    const off = i * 4
    if (data[off + 3]! < 16) continue
    const r = data[off]!
    const g = data[off + 1]!
    const b = data[off + 2]!
    for (let li = 0; li < legend.length; li++) {
      if (found.has(li)) continue
      const [lr, lg, lb] = legend[li]!.rgb
      if (Math.abs(r - lr) <= tolerance && Math.abs(g - lg) <= tolerance && Math.abs(b - lb) <= tolerance) {
        found.add(li)
      }
    }
    if (found.size === legend.length) break
  }
  if (found.size === 0) return [...legend]
  return [...found].sort((a, b) => a - b).map((idx) => legend[idx]!)
}

/**
 * Build the neighbor-composited tile canvas for `(col, row)`:
 * starts from the flat color plan crop and pastes already-painted top & left neighbor strips on top.
 */
export function buildNeighborTileCanvas(opts: {
  planImg: RgbaImage
  masterImg: RgbaImage
  tx: number
  ty: number
  tw: number
  th: number
  leftOverlap: number
  topOverlap: number
}): RgbaImage {
  const canvasW = opts.tw + opts.leftOverlap
  const canvasH = opts.th + opts.topOverlap
  const canvas = cropRgba(opts.planImg, opts.tx - opts.leftOverlap, opts.ty - opts.topOverlap, canvasW, canvasH)
  if (opts.topOverlap > 0) {
    const topStrip = cropRgba(opts.masterImg, opts.tx - opts.leftOverlap, opts.ty - opts.topOverlap, canvasW, opts.topOverlap)
    blitRgba(canvas, topStrip, 0, 0)
  }
  if (opts.leftOverlap > 0) {
    const leftStrip = cropRgba(opts.masterImg, opts.tx - opts.leftOverlap, opts.ty, opts.leftOverlap, opts.th)
    blitRgba(canvas, leftStrip, 0, opts.topOverlap)
  }
  return canvas
}

/** Paint a large overhead game map piece-by-piece over a flat layout plan with seamless neighbor joins. */
export async function paintTiledMap(req: TileMapPaintRequest, deps: TileMapPaintDeps = {}): Promise<TileMapPaintResult> {
  const project = await loadProject(req.workspaceRoot)
  const cfg = project.manifest.imageGen
  const legendEntries = normalizeLegend(req.legend)

  const planRel = normalizeRel(req.planFile)
  if (!planRel) throw new Error(`river: invalid planFile path ${JSON.stringify(req.planFile)}`)
  const outRel = assertAssetTargetPath(project, req.outFile, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await exists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass overwrite: true to replace it`)
  }

  const planBytes = await readFile(safePath(project, planRel)).catch(() => {
    throw new Error(`river: layout plan PNG ${planRel} could not be read`)
  })
  const planImg = decodePng(planBytes)

  const tileWidth = req.tileWidth ?? Math.min(480, planImg.width)
  const tileHeight = req.tileHeight ?? Math.min(270, planImg.height)
  if (!Number.isInteger(tileWidth) || tileWidth <= 0 || !Number.isInteger(tileHeight) || tileHeight <= 0) {
    throw new Error(`river: tile dimensions must be positive integers (got ${tileWidth}x${tileHeight})`)
  }
  const maxOverlap = Math.floor(Math.min(tileWidth, tileHeight) / 3)
  const overlapPx = Math.max(0, Math.min(maxOverlap, Math.round(req.overlapPx ?? Math.min(64, maxOverlap))))

  const provider = (req.provider ?? cfg?.provider ?? DEFAULT_IMAGE_PROVIDER).trim().toLowerCase()
  const info = getImageProvider(provider)
  const model = (req.model ?? cfg?.model ?? info.defaultModel).trim()
  if (!isValidModel(model)) throw new Error(`river: invalid image model id ${JSON.stringify(model)}`)
  const size: ImageSizePreset = req.size ?? cfg?.size ?? "1K"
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

  let styleKeyRef: { relPath: string; bytes: Uint8Array; mimeType: "image/png" | "image/jpeg" | "image/webp" } | undefined
  const rawStyleKey = req.styleKey === false ? undefined : (req.styleKey ?? cfg?.styleKey)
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

  let tilesDirRel: string | undefined
  if (req.saveTilesDir) {
    tilesDirRel = assertAssetsDir(project, req.saveTilesDir)
  }

  const cols = Math.ceil(planImg.width / tileWidth)
  const rows = Math.ceil(planImg.height / tileHeight)
  const totalTiles = cols * rows
  const master = createRgba(planImg.width, planImg.height)
  const paintedTiles: PaintedTileInfo[] = []
  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))

  let lastProvider = provider
  let lastModel = model
  let tileIdx = 0

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (deps.signal?.aborted) {
        throw new Error("river: tiled map painting was cancelled")
      }
      const tx = col * tileWidth
      const ty = row * tileHeight
      const tw = Math.min(tileWidth, planImg.width - tx)
      const th = Math.min(tileHeight, planImg.height - ty)
      const leftOverlap = col > 0 ? Math.min(overlapPx, tx) : 0
      const topOverlap = row > 0 ? Math.min(overlapPx, ty) : 0
      const canvasW = tw + leftOverlap
      const canvasH = th + topOverlap

      const compositeCanvas = buildNeighborTileCanvas({
        planImg,
        masterImg: master,
        tx,
        ty,
        tw,
        th,
        leftOverlap,
        topOverlap,
      })
      const activeSurfaces = detectSurfacesInTile(cropRgba(planImg, tx, ty, tw, th), legendEntries)
      const canvasBytes = encodePng(compositeCanvas)

      const references: ImageReferenceInput[] = []
      const refLines: string[] = []
      if (styleKeyRef) {
        references.push({ bytes: styleKeyRef.bytes, mimeType: styleKeyRef.mimeType, label: `Style key (${styleKeyRef.relPath})` })
        refLines.push(`- Image ${references.length}: Project style key (${styleKeyRef.relPath}) — match this exact art style, palette mood, and brushwork.`)
      }
      references.push({
        bytes: canvasBytes,
        mimeType: "image/png",
        label: `Map tile (${col + 1}/${cols}, ${row + 1}/${rows}) plan + neighbor strips`,
      })
      const tileRefIdx = references.length
      refLines.push(`- Image ${tileRefIdx}: Flat color-coded layout plan for tile (${col + 1}, ${row + 1}) with finished neighbor borders already pasted in.`)

      const seamInstructions: string[] = []
      if (topOverlap > 0) {
        seamInstructions.push(`The top ${topOverlap}px strip of Image ${tileRefIdx} is ALREADY FINISHED artwork from the tile above—keep it unchanged and seamlessly continue every slab, edge, foliage cluster, and crack straight across the join.`)
      }
      if (leftOverlap > 0) {
        seamInstructions.push(`The left ${leftOverlap}px strip of Image ${tileRefIdx} is ALREADY FINISHED artwork from the tile to the left—keep it unchanged and seamlessly continue every detail across the join.`)
      }

      const promptParts = [
        `Paint over the flat color-coded plan areas of Image ${tileRefIdx} (tile ${col + 1}/${cols}, row ${row + 1}/${rows} of an overhead 2D game map).`,
        "Strictly follow every flat color boundary in the plan—do not shift lanes, walls, or surface borders.",
        `Surface color legend for this tile:\n${activeSurfaces.map((s) => `- ${s.hex}: ${s.label}`).join("\n")}`,
      ]
      if (seamInstructions.length > 0) {
        promptParts.push(`Neighbor continuity:\n${seamInstructions.join("\n")}`)
      }
      if (req.prompt?.trim()) promptParts.push(`Environment setting:\n${req.prompt.trim()}`)
      if (cfg?.stylePrompt?.trim()) promptParts.push(`Art direction:\n${cfg.stylePrompt.trim()}`)
      if (palette?.length) promptParts.push(`Shared HEX palette: ${palette.join(", ")}`)
      promptParts.push(`Attached references:\n${refLines.join("\n")}`)

      const aspectRatio = inferAspectRatio(canvasW, canvasH)
      if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
        throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
      }

      const out = await generateFn(
        {
          provider,
          model,
          prompt: promptParts.join("\n\n"),
          aspectRatio,
          size,
          background: "opaque",
          mimeType: "image/png",
          category: "backdrop",
          references,
          systemInstruction: assetSystemInstruction("opaque", { category: "backdrop" }),
        },
        auth,
        { signal: deps.signal },
      )

      if (out.mimeType !== "image/png") {
        throw new Error(`river: expected PNG tile output from ${provider}, got ${out.mimeType}`)
      }
      lastProvider = out.provider
      lastModel = out.model

      let paintedCanvas = decodePng(out.bytes)
      if (paintedCanvas.width !== canvasW || paintedCanvas.height !== canvasH) {
        paintedCanvas = scaleNearestRgba(paintedCanvas, canvasW, canvasH)
      }
      let tileInterior = cropRgba(paintedCanvas, leftOverlap, topOverlap, tw, th)

      // Apply per-tile palette/grid snap (at full tile resolution) so the next neighbor border is already snapped.
      if (pixelSnap) {
        tileInterior = pixelSnapRgba(tileInterior, {
          ...pixelSnap,
          targetWidth: undefined,
          targetHeight: undefined,
          upscaleToSource: true,
        }).image
      }

      blitRgba(master, tileInterior, tx, ty)

      let savedTileRel: string | undefined
      if (tilesDirRel) {
        const tileFileName = `tile_r${String(row).padStart(2, "0")}_c${String(col).padStart(2, "0")}.png`
        savedTileRel = `${tilesDirRel}/${tileFileName}`
        await writeAtomic(safePath(project, savedTileRel), encodePng(tileInterior))
      }

      paintedTiles.push({
        col,
        row,
        x: tx,
        y: ty,
        width: tw,
        height: th,
        leftOverlap,
        topOverlap,
        surfaces: activeSurfaces.map((s) => `${s.hex}=${s.label}`),
        ...(savedTileRel ? { file: savedTileRel } : {}),
      })

      tileIdx++
      deps.onTileProgress?.({
        index: tileIdx,
        total: totalTiles,
        col,
        row,
        x: tx,
        y: ty,
        width: tw,
        height: th,
      })
    }
  }

  let finalMaster = master
  if (pixelSnap && !pixelSnap.upscaleToSource && (pixelSnap.cellSize || pixelSnap.targetWidth || pixelSnap.targetHeight)) {
    finalMaster = pixelSnapRgba(master, pixelSnap).image
  }
  const masterBytes = encodePng(finalMaster)
  await writeAtomic(outAbs, masterBytes)

  if (tilesDirRel) {
    const manifest = {
      planFile: planRel,
      outFile: outRel,
      width: finalMaster.width,
      height: finalMaster.height,
      cols,
      rows,
      tileWidth,
      tileHeight,
      overlapPx,
      tiles: paintedTiles,
    }
    await writeAtomic(safePath(project, `${tilesDirRel}/tiles.json`), `${JSON.stringify(manifest, null, 2)}\n`)
  }

  let normalMapFile: string | undefined
  if (req.withNormalMap) {
    const normalRes = await generateNormalMap(
      {
        workspaceRoot: project.root,
        sourceFile: outRel,
        outFile: req.normalMapOut ?? defaultNormalMapOutPath(outRel),
        provider,
        model,
        apiKey: req.apiKey,
        baseUrl: req.baseUrl,
        apiMode: req.apiMode,
        size,
        hint: "Top-down 2D pixel-art game arena ground, stone slabs, cracks, walls, and foliage reliefs.",
        overwrite: req.overwrite,
      },
      deps,
    )
    normalMapFile = normalRes.file
  }

  let godotCanvasTextureFile: string | undefined
  if (req.godotCanvasTextureOut) {
    if (!normalMapFile) {
      throw new Error("river: godotCanvasTextureOut requires withNormalMap: true")
    }
    const tresRel = normalizeRel(req.godotCanvasTextureOut)
    if (!tresRel || !tresRel.toLowerCase().endsWith(".tres")) {
      throw new Error(`river: invalid Godot CanvasTexture .tres path ${JSON.stringify(req.godotCanvasTextureOut)}`)
    }
    const tresAbs = safePath(project, tresRel)
    if (!req.overwrite && (await exists(tresAbs))) {
      throw new Error(`river: ${tresRel} already exists; pass overwrite: true to replace it`)
    }
    const tres = buildGodotCanvasTextureTres({
      diffuseResPath: `res://${outRel}`,
      normalResPath: `res://${normalMapFile}`,
      textureFilter: "nearest",
    })
    await writeAtomic(tresAbs, tres)
    godotCanvasTextureFile = tresRel
  }

  return {
    file: outRel,
    planFile: planRel,
    width: finalMaster.width,
    height: finalMaster.height,
    cols,
    rows,
    tileWidth,
    tileHeight,
    overlapPx,
    tiles: paintedTiles,
    provider: lastProvider,
    model: lastModel,
    sha256: sha256Hex(masterBytes),
    ...(tilesDirRel ? { tilesDir: tilesDirRel } : {}),
    ...(normalMapFile ? { normalMapFile } : {}),
    ...(godotCanvasTextureFile ? { godotCanvasTextureFile } : {}),
  }
}
