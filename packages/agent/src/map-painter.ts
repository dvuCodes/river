/**
 * Neighbor-aware tiled map painter ("Paint over a plan" + "Paste the finished neighbors in").
 * Walks a flat color-coded layout plan in scanline order, compositing completed top/left
 * neighbor strips directly onto each tile's plan canvas before editing with Nano Banana 3,
 * so slabs, paths, foliage, and cracks run seamlessly across every tile join.
 */
import { readFile } from "node:fs/promises"
import { buildGodotCanvasTextureTres } from "@river/adapter-godot"
import {
  IMAGE_ASPECT_RATIOS,
  assertAssetTargetPath,
  assertAssetsDir,
  blitRgba,
  createRgba,
  cropRgba,
  decodePng,
  encodePng,
  normalizeHexColor,
  normalizeRel,
  parseHexRgb,
  pixelSnapRgba,
  safePath,
  scaleNearestRgba,
  type RgbaImage,
} from "@river/core"
import type { AssetJobDeps } from "./asset-jobs"
import { assetSystemInstruction, generateImage, type ImageReferenceInput } from "./image/index"
import { defaultNormalMapOutPath, generateNormalMap } from "./normal-map"
import {
  assertSafeProjectFile,
  fileExists,
  inferAspectRatio,
  resolveImagePipelineSetup,
  sha256Hex,
  writeFileAtomic,
  type PipelineImageBaseSettings,
} from "./pipeline-utils"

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

export interface TileMapPaintRequest extends PipelineImageBaseSettings {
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

interface NormalizedLegendEntry {
  hex: string
  rgb: [number, number, number]
  label: string
}

function normalizeLegend(legend: MapSurfaceLegend): NormalizedLegendEntry[] {
  const entries: NormalizedLegendEntry[] = []
  for (const [rawHex, rawLabel] of Object.entries(legend)) {
    const hex = normalizeHexColor(rawHex)
    if (!hex) throw new Error(`river: invalid HEX color ${JSON.stringify(rawHex)} in map legend`)
    if (typeof rawLabel !== "string") {
      throw new Error(`river: map legend description for ${hex} must be a string`)
    }
    const label = rawLabel.trim()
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
  const legendEntries = normalizeLegend(req.legend)
  const setup = await resolveImagePipelineSetup({ ...req, defaultSize: "1K" }, deps)
  const { project, cfg } = setup

  const planRel = normalizeRel(req.planFile)
  if (!planRel) throw new Error(`river: invalid planFile path ${JSON.stringify(req.planFile)}`)

  // Pre-flight validate every output target BEFORE making any API calls.
  const outRel = assertAssetTargetPath(project, req.outFile, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await fileExists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass overwrite: true to replace it`)
  }
  if (req.godotCanvasTextureOut && !req.withNormalMap) {
    throw new Error("river: godotCanvasTextureOut requires withNormalMap: true")
  }
  let normalOutRel: string | undefined
  if (req.withNormalMap) {
    normalOutRel = assertAssetTargetPath(project, req.normalMapOut ?? defaultNormalMapOutPath(outRel), "image/png")
    if (!req.overwrite && (await fileExists(safePath(project, normalOutRel)))) {
      throw new Error(`river: ${normalOutRel} already exists; pass overwrite: true to replace it`)
    }
  }
  let tresRel: string | undefined
  let tresAbs: string | undefined
  if (req.godotCanvasTextureOut) {
    tresRel = assertSafeProjectFile(project, req.godotCanvasTextureOut, [".tres"], "Godot CanvasTexture .tres path")
    tresAbs = safePath(project, tresRel)
    if (!req.overwrite && (await fileExists(tresAbs))) {
      throw new Error(`river: ${tresRel} already exists; pass overwrite: true to replace it`)
    }
  }
  let tilesDirRel: string | undefined
  if (req.saveTilesDir) {
    tilesDirRel = assertAssetsDir(project, req.saveTilesDir)
    if (!req.overwrite && (await fileExists(safePath(project, `${tilesDirRel}/tiles.json`)))) {
      throw new Error(`river: ${tilesDirRel}/tiles.json already exists; pass overwrite: true to replace it`)
    }
  }

  const planBytes = await readFile(safePath(project, planRel)).catch(() => {
    throw new Error(`river: layout plan PNG ${planRel} could not be read`)
  })
  const planImg = decodePng(planBytes)

  const tileWidth = req.tileWidth ?? Math.min(480, planImg.width)
  const tileHeight = req.tileHeight ?? Math.min(270, planImg.height)
  if (!Number.isInteger(tileWidth) || tileWidth <= 0 || !Number.isInteger(tileHeight) || tileHeight <= 0) {
    throw new Error(`river: tile dimensions must be positive integers (got ${String(tileWidth)}x${String(tileHeight)})`)
  }
  const maxOverlap = Math.floor(Math.min(tileWidth, tileHeight) / 3)
  const rawOverlap = req.overlapPx ?? Math.min(64, maxOverlap)
  if (!Number.isFinite(rawOverlap) || rawOverlap < 0) {
    throw new Error(`river: overlapPx must be a non-negative finite number (got ${String(req.overlapPx)})`)
  }
  const overlapPx = Math.min(maxOverlap, Math.round(rawOverlap))

  const cols = Math.ceil(planImg.width / tileWidth)
  const rows = Math.ceil(planImg.height / tileHeight)
  const totalTiles = cols * rows
  const master = createRgba(planImg.width, planImg.height)
  const paintedTiles: PaintedTileInfo[] = []
  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))

  let lastProvider = setup.provider
  let lastModel = setup.model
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
      if (setup.styleKeyRef) {
        references.push({ bytes: setup.styleKeyRef.bytes, mimeType: setup.styleKeyRef.mimeType, label: `Style key (${setup.styleKeyRef.relPath})` })
        refLines.push(`- Image ${references.length}: Project style key (${setup.styleKeyRef.relPath}) — match this exact art style, palette mood, and brushwork.`)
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
      if (setup.palette?.length) promptParts.push(`Shared HEX palette: ${setup.palette.join(", ")}`)
      promptParts.push(`Attached references:\n${refLines.join("\n")}`)

      const aspectRatio = inferAspectRatio(canvasW, canvasH)
      if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
        throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
      }

      const out = await generateFn(
        {
          provider: setup.provider,
          model: setup.model,
          prompt: promptParts.join("\n\n"),
          aspectRatio,
          size: setup.size,
          background: "opaque",
          mimeType: "image/png",
          category: "backdrop",
          references,
          systemInstruction: assetSystemInstruction("opaque", { category: "backdrop" }),
        },
        setup.auth,
        { signal: deps.signal },
      )

      if (out.mimeType !== "image/png") {
        throw new Error(`river: expected PNG tile output from ${setup.provider}, got ${out.mimeType}`)
      }
      lastProvider = out.provider
      lastModel = out.model

      let paintedCanvas = decodePng(out.bytes)
      if (paintedCanvas.width !== canvasW || paintedCanvas.height !== canvasH) {
        paintedCanvas = scaleNearestRgba(paintedCanvas, canvasW, canvasH)
      }
      let tileInterior = cropRgba(paintedCanvas, leftOverlap, topOverlap, tw, th)

      // Apply per-tile palette/grid snap (at full tile resolution) so the next neighbor border is already snapped.
      if (setup.pixelSnap) {
        tileInterior = pixelSnapRgba(tileInterior, {
          ...setup.pixelSnap,
          targetWidth: undefined,
          targetHeight: undefined,
          upscaleToSource: true,
        }).image
      }

      blitRgba(master, tileInterior, tx, ty)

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
  const downscalesMaster = Boolean(
    setup.pixelSnap && !setup.pixelSnap.upscaleToSource && (setup.pixelSnap.cellSize || setup.pixelSnap.targetWidth || setup.pixelSnap.targetHeight),
  )
  if (downscalesMaster && setup.pixelSnap) {
    finalMaster = pixelSnapRgba(master, setup.pixelSnap).image
  }
  const masterBytes = encodePng(finalMaster)
  await writeFileAtomic(outAbs, masterBytes)

  // Scale tile coordinates consistently with finalMaster when pixelSnap downscaled the master map.
  const scaleX = finalMaster.width / master.width
  const scaleY = finalMaster.height / master.height
  const finalTileW = Math.max(1, Math.round(tileWidth * scaleX))
  const finalTileH = Math.max(1, Math.round(tileHeight * scaleY))

  const finalTiles: PaintedTileInfo[] = []
  for (const t of paintedTiles) {
    const fx = Math.floor(t.x * scaleX)
    const fy = Math.floor(t.y * scaleY)
    const fx1 = Math.min(finalMaster.width, Math.max(fx + 1, Math.round((t.x + t.width) * scaleX)))
    const fy1 = Math.min(finalMaster.height, Math.max(fy + 1, Math.round((t.y + t.height) * scaleY)))
    const fw = fx1 - fx
    const fh = fy1 - fy

    let savedTileRel: string | undefined
    if (tilesDirRel) {
      const tileFileName = `tile_r${String(t.row).padStart(2, "0")}_c${String(t.col).padStart(2, "0")}.png`
      savedTileRel = `${tilesDirRel}/${tileFileName}`
      const tileImg = cropRgba(finalMaster, fx, fy, fw, fh)
      await writeFileAtomic(safePath(project, savedTileRel), encodePng(tileImg))
    }

    finalTiles.push({
      ...t,
      x: fx,
      y: fy,
      width: fw,
      height: fh,
      ...(savedTileRel ? { file: savedTileRel } : {}),
    })
  }

  if (tilesDirRel) {
    const manifest = {
      planFile: planRel,
      outFile: outRel,
      width: finalMaster.width,
      height: finalMaster.height,
      cols,
      rows,
      tileWidth: finalTileW,
      tileHeight: finalTileH,
      overlapPx,
      tiles: finalTiles,
    }
    await writeFileAtomic(safePath(project, `${tilesDirRel}/tiles.json`), `${JSON.stringify(manifest, null, 2)}\n`)
  }

  let normalMapFile: string | undefined
  if (normalOutRel) {
    const normalRes = await generateNormalMap(
      {
        workspaceRoot: project.root,
        sourceFile: outRel,
        outFile: normalOutRel,
        provider: setup.provider,
        model: setup.model,
        apiKey: req.apiKey,
        baseUrl: req.baseUrl,
        apiMode: req.apiMode,
        size: setup.size,
        hint: "Top-down 2D pixel-art game arena ground, stone slabs, cracks, walls, and foliage reliefs.",
        overwrite: req.overwrite,
      },
      deps,
    )
    normalMapFile = normalRes.file
  }

  let godotCanvasTextureFile: string | undefined
  if (tresRel && tresAbs && normalMapFile) {
    const tres = buildGodotCanvasTextureTres({
      diffuseResPath: `res://${outRel}`,
      normalResPath: `res://${normalMapFile}`,
      textureFilter: "nearest",
    })
    await writeFileAtomic(tresAbs, tres)
    godotCanvasTextureFile = tresRel
  }

  return {
    file: outRel,
    planFile: planRel,
    width: finalMaster.width,
    height: finalMaster.height,
    cols,
    rows,
    tileWidth: finalTileW,
    tileHeight: finalTileH,
    overlapPx,
    tiles: finalTiles,
    provider: lastProvider,
    model: lastModel,
    sha256: sha256Hex(masterBytes),
    ...(tilesDirRel ? { tilesDir: tilesDirRel } : {}),
    ...(normalMapFile ? { normalMapFile } : {}),
    ...(godotCanvasTextureFile ? { godotCanvasTextureFile } : {}),
  }
}
