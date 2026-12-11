/**
 * Paired tangent-space normal map generation pass ("Ask for a normal map").
 * Sends an existing albedo sprite, sheet, or map tile to Nano Banana 3 to generate an aligned
 * tangent-space normal map, then re-normalizes vectors and locks alpha to the source silhouette.
 */
import { readFile } from "node:fs/promises"
import path from "node:path"
import {
  IMAGE_ASPECT_RATIOS,
  assertAssetTargetPath,
  imageSizeFromBytes,
  normalizeRel,
  postProcessNormalMapPng,
  safePath,
  type ImageAspectRatio,
  type NormalMapPostProcessOptions,
} from "@river/core"
import type { AssetJobDeps, AssetJobSettings } from "./asset-jobs"
import { loadAssetSession, studioTurnFilePath } from "./asset-studio"
import { generateImage } from "./image/index"
import {
  fileExists,
  inferAspectRatio,
  resolveImagePipelineSetup,
  sha256Hex,
  writeFileAtomic,
} from "./pipeline-utils"

export interface NormalMapRequest extends Pick<AssetJobSettings, "provider" | "model" | "apiKey" | "baseUrl" | "apiMode" | "aspectRatio" | "size"> {
  workspaceRoot: string
  /** Project-relative path to the source albedo PNG (mutually exclusive with sessionId + turnId). */
  sourceFile?: string
  /** Asset Studio session ID to read the source albedo turn from. */
  sessionId?: string
  /** Turn ID inside `sessionId` (defaults to the latest turn). */
  turnId?: string
  /** Project-relative output PNG path (defaults to `<sourceStem>_n.png` when using `sourceFile`). */
  outFile?: string
  /** Extra material/surface hints (e.g. "beveled stone floor tiles with recessed mortar cracks"). */
  hint?: string
  /** Post-processing options (normal strength, OpenGL/DirectX Y flip, alpha threshold). */
  postProcess?: NormalMapPostProcessOptions
  overwrite?: boolean
}

export interface NormalMapResult {
  file: string
  sourceFile: string
  width: number
  height: number
  provider: string
  model: string
  interactionId?: string
  sha256: string
}

const NORMAL_MAP_SYSTEM_INSTRUCTION =
  "You are a technical game artist generating exact tangent-space normal maps for 2D pixel art and sprites. " +
  "Encode surface orientation strictly in RGB: X in Red (left=0, flat=128, right=255), Y in Green (down=0, flat=128, up=255), Z in Blue (facing camera=255). " +
  "Neutral flat surfaces MUST be RGB(128, 128, 255) (#8080FF). " +
  "Preserve the exact pixel silhouette, framing, position, and proportions of Image 1 with zero drift, zero color shading, zero drop shadows, and zero added objects."

export function defaultNormalMapOutPath(sourceRel: string): string {
  const ext = path.posix.extname(sourceRel)
  const stem = ext ? sourceRel.slice(0, -ext.length) : sourceRel
  return `${stem}_n.png`
}

export function buildNormalMapPrompt(opts: { hint?: string; hasAlpha?: boolean }): string {
  const lines = [
    "Generate the pixel-aligned tangent-space normal map corresponding to Image 1 (the color albedo image).",
    "Requirements:",
    "- Match Image 1's silhouette, sprite grid, object positions, and scale identically—do not shift, crop, or re-pose anything.",
    "- Encode 3D surface orientation per pixel in standard OpenGL tangent space: flat surfaces = #8080FF, right-facing bevels = pink/red, left-facing bevels = cyan/teal, top-facing bevels = light green, bottom-facing bevels = violet/blue.",
    "- Do NOT paint diffuse color, lighting, shadows, or ambient occlusion; output only surface normals.",
  ]
  if (opts.hasAlpha) {
    lines.push("- Keep the background outside the subject cleanly transparent (or solid neutral #8080FF with no halo).")
  }
  if (opts.hint?.trim()) {
    lines.push(`Surface geometry hints:\n${opts.hint.trim()}`)
  }
  return lines.join("\n")
}

/** Generate a paired tangent-space normal map PNG aligned to an existing project sprite or studio turn. */
export async function generateNormalMap(req: NormalMapRequest, deps: AssetJobDeps = {}): Promise<NormalMapResult> {
  const setup = await resolveImagePipelineSetup({ ...req, includeStyleKey: false, pixelSnap: false }, deps)
  const { project, cfg } = setup

  let sourceLabel: string
  let sourceBytes: Uint8Array
  let defaultOutRel: string

  if (req.sourceFile) {
    const rel = normalizeRel(req.sourceFile)
    if (!rel) throw new Error(`river: invalid sourceFile path ${JSON.stringify(req.sourceFile)}`)
    const abs = safePath(project, rel)
    sourceBytes = await readFile(abs).catch(() => {
      throw new Error(`river: source albedo image ${rel} could not be read`)
    })
    sourceLabel = rel
    defaultOutRel = defaultNormalMapOutPath(rel)
  } else if (req.sessionId) {
    const session = await loadAssetSession(project.root, req.sessionId)
    const turn = req.turnId
      ? session.turns.find((t) => t.id === req.turnId)
      : session.turns[session.turns.length - 1]
    if (!turn) throw new Error(`river: studio turn ${req.turnId ?? "(latest)"} not found in session ${session.id}`)
    const abs = studioTurnFilePath(project.root, session.id, turn.file)
    sourceBytes = await readFile(abs)
    sourceLabel = `${session.id}/${turn.file}`
    defaultOutRel = `${cfg?.assetsDir ?? "assets/generated"}/${session.id}_${turn.id}_n.png`
  } else {
    throw new Error("river: generateNormalMap requires either sourceFile or sessionId")
  }

  const parsedSource = imageSizeFromBytes(sourceBytes)
  if (!parsedSource || parsedSource.mimeType !== "image/png") {
    throw new Error(`river: normal map source ${sourceLabel} must be a PNG image`)
  }

  const outRel = assertAssetTargetPath(project, req.outFile ?? defaultOutRel, "image/png")
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await fileExists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass --overwrite or choose another --out path`)
  }

  const aspectRatio: ImageAspectRatio = req.aspectRatio ?? inferAspectRatio(parsedSource.w, parsedSource.h)
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
  }

  const prompt = buildNormalMapPrompt({ hint: req.hint, hasAlpha: true })
  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
  const out = await generateFn(
    {
      provider: setup.provider,
      model: setup.model,
      prompt,
      aspectRatio,
      size: setup.size,
      background: "transparent",
      mimeType: "image/png",
      references: [{ bytes: sourceBytes, mimeType: "image/png", label: `Source albedo (${sourceLabel})` }],
      systemInstruction: NORMAL_MAP_SYSTEM_INSTRUCTION,
    },
    setup.auth,
    { signal: deps.signal },
  )

  if (out.mimeType !== "image/png") {
    throw new Error(`river: expected PNG normal map from ${setup.provider}, got ${out.mimeType}`)
  }

  const processed = postProcessNormalMapPng(out.bytes, sourceBytes, req.postProcess)
  await writeFileAtomic(outAbs, processed.bytes)

  return {
    file: outRel,
    sourceFile: sourceLabel,
    width: processed.width,
    height: processed.height,
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    sha256: sha256Hex(processed.bytes),
  }
}
