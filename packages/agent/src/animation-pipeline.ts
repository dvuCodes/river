/**
 * Multi-frame sprite animation pipelines using Nano Banana 3:
 * 1. Copy-and-describe ("Copy a finished crystal ten times, describe each frame in a sentence")
 * 2. Character turnaround design sheet ("One sheet, every frame")
 * 3. Pose-guided motion ("Every frame of a run starts as a rough pose")
 */
import { createHash } from "node:crypto"
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { buildGodotSpriteFramesTres } from "@river/adapter-godot"
import {
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SIZES,
  assertAssetTargetPath,
  buildPoseGuideSheet,
  buildPresetPoseFrames,
  buildRepeatedFrameSheet,
  decodePng,
  encodePng,
  imageSizeFromBytes,
  loadProject,
  normalizeHexColor,
  normalizeRel,
  pixelSnapPng,
  safePath,
  sliceGridSprites,
  type ImageAspectRatio,
  type ImageSizePreset,
  type PixelSnapOptions,
  type PoseDirection,
  type PosePreset,
  type SpriteRect,
} from "@river/core"
import type { AssetJobDeps, AssetJobSettings } from "./asset-jobs"
import { assetSystemInstruction, generateImage, getImageProvider, resolveImageApiKey, type ImageProviderAuth, type ImageReferenceInput } from "./image/index"
import { defaultNormalMapOutPath, generateNormalMap } from "./normal-map"
import { isValidModel } from "./types"

export interface AnimationExportOptions {
  /** Animation name inside the generated Godot SpriteFrames `.tres` (default `"default"`). */
  animationName?: string
  /** Playback speed in frames per second (default `10`). */
  fps?: number
  /** Whether the Godot animation loops (default `true`). */
  loop?: boolean
  /** Optional project-relative `.tres` output path to export a ready-to-use Godot 4 `SpriteFrames` resource. */
  godotSpriteFramesOut?: string
  /** Also generate a paired tangent-space normal map (`<stem>_n.png`) and wire it into `CanvasTexture` in the `.tres`. */
  withNormalMap?: boolean
  /** Optional custom path for the paired normal map PNG. */
  normalMapOut?: string
}

export interface CopyDescribeAnimRequest
  extends Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "aspectRatio" | "size" | "styleKey" | "pixelSnap" | "colorFont">,
    AnimationExportOptions {
  workspaceRoot: string
  /** Project-relative path to the approved base sprite PNG to duplicate N times. */
  baseSpriteFile: string
  /** Ordered one-sentence description for each frame (determines frame count N). */
  frames: readonly string[]
  /** Optional overall animation direction/context (e.g. "crystal shatter effect"). */
  description?: string
  /** Project-relative output PNG path for the generated sprite sheet. */
  outFile: string
  /** Optional path to save the intermediate N-copy tiled reference PNG for inspection. */
  saveReferenceSheet?: string
  /** Explicit grid columns (defaults to balanced grid, e.g. 5×2 for 10 frames). */
  cols?: number
  /** Transparent pixel padding around each tiled cell (default `0`). */
  padding?: number
  overwrite?: boolean
}

export interface DesignSheetRequest
  extends Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "aspectRatio" | "size" | "styleKey" | "pixelSnap" | "colorFont"> {
  workspaceRoot: string
  /** Character name and visual description. */
  characterPrompt: string
  /** 4-view turnaround (front/right/back/left) or 8-direction sheet. Defaults to `4`. */
  views?: 4 | 8
  /** Optional extra visual references (concept art, weapon props, etc.). */
  references?: string[]
  /** Project-relative output PNG path. */
  outFile: string
  overwrite?: boolean
}

export interface PoseGuidedAnimRequest
  extends Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "aspectRatio" | "size" | "styleKey" | "pixelSnap" | "colorFont">,
    AnimationExportOptions {
  workspaceRoot: string
  /** Project-relative path to the approved character design sheet PNG. */
  designSheetFile: string
  /** Optional existing pose-guide sprite sheet PNG; if omitted, generates one from `posePreset`. */
  poseGuideFile?: string
  /** Procedural pose preset when `poseGuideFile` is not supplied (default `"run"`). */
  posePreset?: PosePreset
  /** Facing direction for procedural pose generation (default `"se"`). */
  direction?: PoseDirection
  /** Number of animation frames (required when slicing `poseGuideFile` or overriding preset default). */
  frameCount?: number
  /** Grid columns for the pose guide and output sprite sheet. */
  cols?: number
  /** Cell size when generating a procedural pose guide (default `128`). */
  cellSize?: number
  /** Optional path to save the generated pose-guide PNG for inspection or reuse. */
  savePoseGuide?: string
  /** Extra animation notes (e.g. "energetic sprint with glowing cape trailing behind"). */
  prompt?: string
  /** Project-relative output PNG path for the painted sprite sheet. */
  outFile: string
  overwrite?: boolean
}

export interface AnimationSheetResult {
  file: string
  width: number
  height: number
  cols: number
  rows: number
  frameCount: number
  sprites: SpriteRect[]
  provider: string
  model: string
  interactionId?: string
  sha256: string
  referenceSheetFile?: string
  normalMapFile?: string
  godotSpriteFramesFile?: string
}

export interface DesignSheetResult {
  file: string
  views: 4 | 8
  width: number
  height: number
  provider: string
  model: string
  interactionId?: string
  sha256: string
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

async function resolveCommonSetup(
  req: Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "size" | "styleKey" | "pixelSnap" | "colorFont"> & {
    workspaceRoot: string
  },
  deps: AssetJobDeps,
) {
  const project = await loadProject(req.workspaceRoot)
  const cfg = project.manifest.imageGen
  const provider = (req.provider ?? cfg?.provider ?? DEFAULT_IMAGE_PROVIDER).trim().toLowerCase()
  const info = getImageProvider(provider)
  const model = (req.model ?? cfg?.model ?? info.defaultModel).trim()
  if (!isValidModel(model)) throw new Error(`river: invalid image model id ${JSON.stringify(model)}`)
  const size: ImageSizePreset = req.size ?? cfg?.size ?? "2K"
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

  return { project, cfg, provider, model, size, auth, pixelSnap, palette, styleKeyRef }
}

function assertSafeTresPath(project: { root: string }, relPath: string): string {
  const rel = normalizeRel(relPath)
  if (!rel || !rel.toLowerCase().endsWith(".tres")) {
    throw new Error(`river: invalid Godot .tres path ${JSON.stringify(relPath)}`)
  }
  safePath(project, rel)
  return rel
}

async function finalizeAnimationOutputs(opts: {
  project: { root: string }
  sheetRel: string
  sheetBytes: Uint8Array
  cols: number
  rows: number
  frameCount: number
  exportOpts: AnimationExportOptions
  normalReqBase: Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "size">
  overwrite?: boolean
  deps: AssetJobDeps
}): Promise<{ sprites: SpriteRect[]; normalMapFile?: string; godotSpriteFramesFile?: string }> {
  const decoded = decodePng(opts.sheetBytes)
  const allSprites = sliceGridSprites(decoded.width, decoded.height, opts.cols, opts.rows, {
    rgba: decoded.data,
    skipEmpty: false,
  })
  const sprites = allSprites.slice(0, opts.frameCount)

  let normalMapFile: string | undefined
  if (opts.exportOpts.withNormalMap) {
    const normalRes = await generateNormalMap(
      {
        workspaceRoot: opts.project.root,
        sourceFile: opts.sheetRel,
        outFile: opts.exportOpts.normalMapOut ?? defaultNormalMapOutPath(opts.sheetRel),
        ...opts.normalReqBase,
        overwrite: opts.overwrite,
      },
      opts.deps,
    )
    normalMapFile = normalRes.file
  }

  let godotSpriteFramesFile: string | undefined
  if (opts.exportOpts.godotSpriteFramesOut) {
    const tresRel = assertSafeTresPath(opts.project, opts.exportOpts.godotSpriteFramesOut)
    const tresAbs = safePath(opts.project, tresRel)
    if (!opts.overwrite && (await exists(tresAbs))) {
      throw new Error(`river: ${tresRel} already exists; pass overwrite: true to replace it`)
    }
    const tres = buildGodotSpriteFramesTres({
      textureResPath: `res://${opts.sheetRel}`,
      ...(normalMapFile ? { normalTextureResPath: `res://${normalMapFile}` } : {}),
      sprites,
      animations: [
        {
          name: opts.exportOpts.animationName?.trim() || "default",
          spriteIds: sprites.map((s) => s.id),
          fps: opts.exportOpts.fps ?? 10,
          loop: opts.exportOpts.loop ?? true,
        },
      ],
    })
    await writeAtomic(tresAbs, tres)
    godotSpriteFramesFile = tresRel
  }

  return {
    sprites,
    ...(normalMapFile ? { normalMapFile } : {}),
    ...(godotSpriteFramesFile ? { godotSpriteFramesFile } : {}),
  }
}

/**
 * Copy-and-describe animation pipeline ("Copy a finished crystal ten times, describe each frame in a sentence").
 * Tiles an approved base sprite N times into a grid reference image and edits every cell in a single request.
 */
export async function generateCopyDescribeAnimation(
  req: CopyDescribeAnimRequest,
  deps: AssetJobDeps = {},
): Promise<AnimationSheetResult> {
  const frames = req.frames.map((f) => f.trim()).filter(Boolean)
  if (frames.length === 0) throw new Error("river: generateCopyDescribeAnimation requires at least one frame description")

  const setup = await resolveCommonSetup(req, deps)
  const { project } = setup
  const baseRel = normalizeRel(req.baseSpriteFile)
  if (!baseRel) throw new Error(`river: invalid baseSpriteFile path ${JSON.stringify(req.baseSpriteFile)}`)
  const outRel = assertAssetTargetPath(project, req.outFile, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await exists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass overwrite: true to replace it`)
  }

  const baseBytes = await readFile(safePath(project, baseRel)).catch(() => {
    throw new Error(`river: base sprite ${baseRel} could not be read`)
  })
  const baseImg = decodePng(baseBytes)
  const layout = buildRepeatedFrameSheet(baseImg, frames.length, {
    ...(req.cols !== undefined ? { cols: req.cols } : {}),
    ...(req.padding !== undefined ? { padding: req.padding } : {}),
  })
  const refSheetBytes = encodePng(layout.image)

  let referenceSheetFile: string | undefined
  if (req.saveReferenceSheet) {
    const refRel = assertAssetTargetPath(project, req.saveReferenceSheet, "image/png")
    await writeAtomic(safePath(project, refRel), refSheetBytes)
    referenceSheetFile = refRel
  }

  const references: ImageReferenceInput[] = []
  const refLines: string[] = []
  if (setup.styleKeyRef) {
    references.push({ bytes: setup.styleKeyRef.bytes, mimeType: setup.styleKeyRef.mimeType, label: `Style key (${setup.styleKeyRef.relPath})` })
    refLines.push(`- Image ${references.length}: Project style key (${setup.styleKeyRef.relPath}) — match this exact art style and palette mood.`)
  }
  references.push({ bytes: refSheetBytes, mimeType: "image/png", label: `Tiled base sprite (${frames.length} copies in ${layout.cols}x${layout.rows} grid)` })
  const sheetRefIdx = references.length
  refLines.push(`- Image ${sheetRefIdx}: The approved base sprite copied ${frames.length} times into an exact ${layout.cols}×${layout.rows} sprite sheet grid (reading left-to-right, top-to-bottom).`)

  const promptLines = [
    `Edit Image ${sheetRefIdx} into a cohesive ${frames.length}-frame game animation sprite sheet arranged in the EXACT same ${layout.cols} columns × ${layout.rows} rows grid (left-to-right, top-to-bottom).`,
    "Keep every cell strictly aligned to its grid slot with consistent sprite scale, ground baseline, outline weight, and transparent background (no grid lines, numbers, or labels).",
  ]
  if (req.description?.trim()) {
    promptLines.push(`Animation overview: ${req.description.trim()}`)
  }
  if (setup.cfg?.stylePrompt?.trim()) {
    promptLines.push(`Art direction: ${setup.cfg.stylePrompt.trim()}`)
  }
  if (setup.palette?.length) {
    promptLines.push(`Shared HEX palette: ${setup.palette.join(", ")}`)
  }
  promptLines.push(`Attached references:\n${refLines.join("\n")}`)
  promptLines.push(
    "Frame-by-frame sequence:",
    ...frames.map((desc, idx) => `${idx + 1}. ${desc}`),
  )

  const aspectRatio: ImageAspectRatio = req.aspectRatio ?? inferAspectRatio(layout.image.width, layout.image.height)
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
  }

  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
  const out = await generateFn(
    {
      provider: setup.provider,
      model: setup.model,
      prompt: promptLines.join("\n\n"),
      aspectRatio,
      size: setup.size,
      background: "transparent",
      mimeType: "image/png",
      category: "sprite-sheet",
      references,
      systemInstruction: assetSystemInstruction("transparent", { category: "sprite-sheet" }),
    },
    setup.auth,
    { signal: deps.signal },
  )

  let finalBytes = out.bytes
  let finalW = out.width
  let finalH = out.height
  if (setup.pixelSnap && out.mimeType === "image/png") {
    const snapped = pixelSnapPng(finalBytes, setup.pixelSnap)
    finalBytes = snapped.bytes
    finalW = snapped.width
    finalH = snapped.height
  }

  await writeAtomic(outAbs, finalBytes)
  const finalized = await finalizeAnimationOutputs({
    project,
    sheetRel: outRel,
    sheetBytes: finalBytes,
    cols: layout.cols,
    rows: layout.rows,
    frameCount: frames.length,
    exportOpts: req,
    normalReqBase: {
      provider: setup.provider,
      model: setup.model,
      apiKey: req.apiKey,
      baseUrl: req.baseUrl,
      apiMode: req.apiMode,
      size: setup.size,
    },
    overwrite: req.overwrite,
    deps,
  })

  return {
    file: outRel,
    width: finalW,
    height: finalH,
    cols: layout.cols,
    rows: layout.rows,
    frameCount: frames.length,
    sprites: finalized.sprites,
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    sha256: sha256Hex(finalBytes),
    ...(referenceSheetFile ? { referenceSheetFile } : {}),
    ...(finalized.normalMapFile ? { normalMapFile: finalized.normalMapFile } : {}),
    ...(finalized.godotSpriteFramesFile ? { godotSpriteFramesFile: finalized.godotSpriteFramesFile } : {}),
  }
}

/** Generate a canonical 4-view or 8-direction character turnaround design sheet anchored to the project style key. */
export async function generateDesignSheet(req: DesignSheetRequest, deps: AssetJobDeps = {}): Promise<DesignSheetResult> {
  const charPrompt = req.characterPrompt.trim()
  if (!charPrompt) throw new Error("river: characterPrompt cannot be empty")
  const views: 4 | 8 = req.views ?? 4
  if (views !== 4 && views !== 8) throw new Error(`river: views must be 4 or 8 (got ${String(views)})`)

  const setup = await resolveCommonSetup(req, deps)
  const { project } = setup
  const outRel = assertAssetTargetPath(project, req.outFile, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await exists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass overwrite: true to replace it`)
  }

  const references: ImageReferenceInput[] = []
  const refLines: string[] = []
  if (setup.styleKeyRef) {
    references.push({ bytes: setup.styleKeyRef.bytes, mimeType: setup.styleKeyRef.mimeType, label: `Style key (${setup.styleKeyRef.relPath})` })
    refLines.push(`- Image ${references.length}: Project style key (${setup.styleKeyRef.relPath}) — match this exact art style, line weight, and palette mood.`)
  }
  for (const rawRef of req.references ?? []) {
    if (references.length >= 4) break
    const rel = normalizeRel(rawRef)
    if (!rel) throw new Error(`river: invalid reference path ${JSON.stringify(rawRef)}`)
    const bytes = await readFile(safePath(project, rel)).catch(() => {
      throw new Error(`river: reference image ${rel} could not be read`)
    })
    const parsed = imageSizeFromBytes(bytes)
    if (!parsed || parsed.mimeType === "image/gif" || parsed.mimeType === "image/svg+xml") {
      throw new Error(`river: reference image ${rel} must be PNG/JPEG/WebP`)
    }
    references.push({ bytes, mimeType: parsed.mimeType, label: rel })
    refLines.push(`- Image ${references.length}: ${rel}`)
  }

  const viewList =
    views === 4
      ? "4 orthographic turnaround views arranged in a single clean horizontal row: Front (South), Right Profile (East), Back (North), Left Profile (West)."
      : "8 directional turnaround views arranged in a 4×2 grid (left-to-right, top-to-bottom): South, South-East, East, North-East, North, North-West, West, South-West."

  const promptLines = [
    `Create an approved game character design turnaround sheet with ${viewList}`,
    "Keep identical proportions, silhouette, costume details, colors, height baseline, and neutral idle posture across every view. Transparent background, no labels, text, or grid lines.",
    `Character design:\n${charPrompt}`,
  ]
  if (setup.cfg?.stylePrompt?.trim()) promptLines.push(`Art direction: ${setup.cfg.stylePrompt.trim()}`)
  if (setup.palette?.length) promptLines.push(`Shared HEX palette: ${setup.palette.join(", ")}`)
  if (refLines.length > 0) promptLines.push(`Attached references:\n${refLines.join("\n")}`)

  const aspectRatio: ImageAspectRatio = req.aspectRatio ?? (views === 4 ? "16:9" : "16:9")
  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
  const out = await generateFn(
    {
      provider: setup.provider,
      model: setup.model,
      prompt: promptLines.join("\n\n"),
      aspectRatio,
      size: setup.size,
      background: "transparent",
      mimeType: "image/png",
      category: "sprite-sheet",
      references,
      systemInstruction: assetSystemInstruction("transparent", { category: "sprite-sheet" }),
    },
    setup.auth,
    { signal: deps.signal },
  )

  let finalBytes = out.bytes
  let finalW = out.width
  let finalH = out.height
  if (setup.pixelSnap && out.mimeType === "image/png") {
    const snapped = pixelSnapPng(finalBytes, setup.pixelSnap)
    finalBytes = snapped.bytes
    finalW = snapped.width
    finalH = snapped.height
  }

  await writeAtomic(outAbs, finalBytes)
  return {
    file: outRel,
    views,
    width: finalW,
    height: finalH,
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    sha256: sha256Hex(finalBytes),
  }
}

/**
 * Pose-guided animation pipeline ("Every frame of a run starts as a rough pose, and Nano Banana 3 paints the character over it").
 */
export async function generatePoseGuidedAnimation(
  req: PoseGuidedAnimRequest,
  deps: AssetJobDeps = {},
): Promise<AnimationSheetResult> {
  const setup = await resolveCommonSetup(req, deps)
  const { project } = setup
  const designRel = normalizeRel(req.designSheetFile)
  if (!designRel) throw new Error(`river: invalid designSheetFile path ${JSON.stringify(req.designSheetFile)}`)
  const outRel = assertAssetTargetPath(project, req.outFile, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await exists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass overwrite: true to replace it`)
  }

  const designBytes = await readFile(safePath(project, designRel)).catch(() => {
    throw new Error(`river: design sheet ${designRel} could not be read`)
  })
  const parsedDesign = imageSizeFromBytes(designBytes)
  if (!parsedDesign || parsedDesign.mimeType === "image/gif" || parsedDesign.mimeType === "image/svg+xml") {
    throw new Error(`river: design sheet ${designRel} must be PNG/JPEG/WebP`)
  }

  let poseGuideBytes: Uint8Array
  let poseW: number
  let poseH: number
  let cols: number
  let rows: number
  let frameCount: number
  let referenceSheetFile: string | undefined

  if (req.poseGuideFile) {
    const poseRel = normalizeRel(req.poseGuideFile)
    if (!poseRel) throw new Error(`river: invalid poseGuideFile path ${JSON.stringify(req.poseGuideFile)}`)
    poseGuideBytes = await readFile(safePath(project, poseRel)).catch(() => {
      throw new Error(`river: pose guide ${poseRel} could not be read`)
    })
    const parsedPose = imageSizeFromBytes(poseGuideBytes)
    if (!parsedPose || parsedPose.mimeType !== "image/png") {
      throw new Error(`river: pose guide ${poseRel} must be a PNG image`)
    }
    poseW = parsedPose.w
    poseH = parsedPose.h
    frameCount = req.frameCount ?? 8
    cols = req.cols ?? Math.min(frameCount, frameCount <= 6 ? frameCount : Math.ceil(Math.sqrt(frameCount)))
    rows = Math.ceil(frameCount / cols)
    referenceSheetFile = poseRel
  } else {
    const preset: PosePreset = req.posePreset ?? "run"
    const direction: PoseDirection = req.direction ?? "se"
    const cellSize = req.cellSize ?? 128
    const poseFrames = buildPresetPoseFrames(preset, {
      ...(req.frameCount !== undefined ? { frameCount: req.frameCount } : {}),
      direction,
      cellWidth: cellSize,
      cellHeight: cellSize,
    })
    const layout = buildPoseGuideSheet(poseFrames, {
      ...(req.cols !== undefined ? { cols: req.cols } : {}),
      namePrefix: `${preset}_${direction}`,
    })
    poseGuideBytes = encodePng(layout.image)
    poseW = layout.image.width
    poseH = layout.image.height
    cols = layout.cols
    rows = layout.rows
    frameCount = poseFrames.length

    if (req.savePoseGuide) {
      const saveRel = assertAssetTargetPath(project, req.savePoseGuide, "image/png")
      await writeAtomic(safePath(project, saveRel), poseGuideBytes)
      referenceSheetFile = saveRel
    }
  }

  const references: ImageReferenceInput[] = []
  const refLines: string[] = []
  if (setup.styleKeyRef) {
    references.push({ bytes: setup.styleKeyRef.bytes, mimeType: setup.styleKeyRef.mimeType, label: `Style key (${setup.styleKeyRef.relPath})` })
    refLines.push(`- Image ${references.length}: Project style key (${setup.styleKeyRef.relPath}) — match this exact art style and palette mood.`)
  }
  references.push({ bytes: designBytes, mimeType: parsedDesign.mimeType, label: `Approved design sheet (${designRel})` })
  const designIdx = references.length
  refLines.push(`- Image ${designIdx}: Approved character design sheet (${designRel}) — preserve this exact character identity, outfit, proportions, and colors.`)
  references.push({ bytes: poseGuideBytes, mimeType: "image/png", label: `Pose guide (${cols}x${rows} grid, ${frameCount} frames)` })
  const poseIdx = references.length
  refLines.push(`- Image ${poseIdx}: Rough pose guide sheet (${cols} columns × ${rows} rows, ${frameCount} frames) — follow every limb position, silhouette, and cell placement strictly.`)

  const presetDesc = req.poseGuideFile
    ? (req.animationName ?? "custom motion")
    : `${req.posePreset ?? "run"} animation facing ${(req.direction ?? "se").toUpperCase()}`

  const promptLines = [
    `Paint the character from Image ${designIdx} directly over every pose in Image ${poseIdx} to create a ${frameCount}-frame ${presetDesc} sprite sheet in the exact same ${cols}×${rows} grid.`,
    "Requirements:",
    "- Replace each color-coded mannequin/pose guide completely with the finished character (do not leave any stick-figure/mannequin colors visible).",
    "- Match the exact limb angles, stride, center of mass, and cell alignment of Image " + poseIdx + ".",
    "- Preserve consistent character proportions, outfit details, outline weight, and transparent background across all frames. No grid lines or text.",
  ]
  if (req.prompt?.trim()) promptLines.push(`Animation direction:\n${req.prompt.trim()}`)
  if (setup.cfg?.stylePrompt?.trim()) promptLines.push(`Art direction: ${setup.cfg.stylePrompt.trim()}`)
  if (setup.palette?.length) promptLines.push(`Shared HEX palette: ${setup.palette.join(", ")}`)
  promptLines.push(`Attached references:\n${refLines.join("\n")}`)

  const aspectRatio: ImageAspectRatio = req.aspectRatio ?? inferAspectRatio(poseW, poseH)
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
  }

  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
  const out = await generateFn(
    {
      provider: setup.provider,
      model: setup.model,
      prompt: promptLines.join("\n\n"),
      aspectRatio,
      size: setup.size,
      background: "transparent",
      mimeType: "image/png",
      category: "sprite-sheet",
      references,
      systemInstruction: assetSystemInstruction("transparent", { category: "sprite-sheet" }),
    },
    setup.auth,
    { signal: deps.signal },
  )

  let finalBytes = out.bytes
  let finalW = out.width
  let finalH = out.height
  if (setup.pixelSnap && out.mimeType === "image/png") {
    const snapped = pixelSnapPng(finalBytes, setup.pixelSnap)
    finalBytes = snapped.bytes
    finalW = snapped.width
    finalH = snapped.height
  }

  await writeAtomic(outAbs, finalBytes)
  const finalized = await finalizeAnimationOutputs({
    project,
    sheetRel: outRel,
    sheetBytes: finalBytes,
    cols,
    rows,
    frameCount,
    exportOpts: {
      ...req,
      animationName: req.animationName ?? (req.poseGuideFile ? "default" : `${req.posePreset ?? "run"}_${req.direction ?? "se"}`),
    },
    normalReqBase: {
      provider: setup.provider,
      model: setup.model,
      apiKey: req.apiKey,
      baseUrl: req.baseUrl,
      apiMode: req.apiMode,
      size: setup.size,
    },
    overwrite: req.overwrite,
    deps,
  })

  return {
    file: outRel,
    width: finalW,
    height: finalH,
    cols,
    rows,
    frameCount,
    sprites: finalized.sprites,
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    sha256: sha256Hex(finalBytes),
    ...(referenceSheetFile ? { referenceSheetFile } : {}),
    ...(finalized.normalMapFile ? { normalMapFile: finalized.normalMapFile } : {}),
    ...(finalized.godotSpriteFramesFile ? { godotSpriteFramesFile: finalized.godotSpriteFramesFile } : {}),
  }
}
