import { createHash } from "node:crypto"
import { access, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  ASSET_CATEGORIES,
  ASSET_OUTPUT_FORMATS,
  ASSET_ROLE,
  ASSET_VARIANTS,
  DEFAULT_ASSETS_DIR,
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_CARD_W,
  IMAGE_SIZES,
  JOB_NEXT,
  NOTE_CARD_W,
  answerStart,
  assertAssetTargetPath,
  assertAssetsDir,
  cardHeight,
  cardImageFile,
  checkpoint,
  defaultAssetPath,
  formatToMime,
  frameCardFiles,
  gitTop,
  imageSizeFromBytes,
  jobAssetName,
  jobKind,
  loadBoard,
  loadJob,
  loadMark,
  loadProject,
  mapLimit,
  mimeForExt,
  mimeToFormat,
  newBoardId,
  normalizeHexColor,
  normalizeRel,
  occupiedRects,
  pixelSnapPng,
  placeRow,
  readBrief,
  safePath,
  saveCard,
  saveEdge,
  type AssetCategory,
  type AssetColorFontControl,
  type AssetGenSpec,
  type AssetOutputFormat,
  type AssetSceneEffects,
  type Board,
  type Card,
  type ImageAspectRatio,
  type ImageBackground,
  type ImageMimeType,
  type ImageSizePreset,
  type Job,
  type JobAssetRecord,
  type Mark,
  type PixelSnapOptions,
  type Project,
} from "@river/core"
import {
  assetSystemInstruction,
  buildAssetPrompt,
  captionFromPrompt,
  generateImage,
  getImageProvider,
  resolveImageApiKey,
  type AssetPromptReference,
  type GeminiApiMode,
  type ImageGenerateInput,
  type ImageGenerateOutput,
  type ImageProviderAuth,
  type ImageReferenceInput,
} from "./image/index"
import {
  SUMMARY_MAX,
  answerIds,
  captionText,
  claimJob,
  clip,
  describeCard,
  dismiss,
  dismissJob,
  errMsg,
  fail,
  finishAccept,
  liveRun,
  now,
  ownCards,
  removeCards,
  repliesAfter,
  reserveJob,
  syncMark,
  transition,
} from "./jobs"
import { isValidModel } from "./types"

export { ASSET_ROLE }

const MAX_REF_BYTES = 4 * 1024 * 1024
const DEFAULT_OPTION_COUNT = 3
const GENERATION_CONCURRENCY = 2

export interface AssetJobSettings {
  provider?: string
  model?: string
  apiKey?: string
  baseUrl?: string
  apiMode?: GeminiApiMode
  count?: number
  aspectRatio?: ImageAspectRatio
  size?: ImageSizePreset
  background?: ImageBackground
  format?: AssetOutputFormat
  category?: AssetCategory
  svgLayers?: boolean
  colorFont?: AssetColorFontControl
  sceneEffects?: AssetSceneEffects
  /** Override project-level imageGen.styleKey, or pass `false` to omit the style key on this request. */
  styleKey?: string | false
  /** Apply pixel-art grid snapping / palette quantization to generated PNGs (`false` disables project default). */
  pixelSnap?: PixelSnapOptions | false
  targetDir?: string
}

export interface AssetJobRequest extends AssetJobSettings {
  workspaceRoot: string
  board: string
  markId: string
  jobId?: string
  by?: string
}

export interface AssetJobDeps {
  generate?: (
    req: ImageGenerateInput & { provider?: string },
    auth: ImageProviderAuth,
    opts?: { signal?: AbortSignal },
  ) => Promise<ImageGenerateOutput>
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  onProgress?: (info: { completed: number; total: number; variant: string; ok: boolean }) => void
}

export interface DirectAssetRequest extends AssetJobSettings {
  workspaceRoot: string
  prompt: string
  outFile: string
  references?: string[]
  useBrief?: boolean
  overwrite?: boolean
}

export interface DirectAssetResult {
  file: string
  width: number
  height: number
  mimeType: ImageMimeType
  provider: string
  model: string
  interactionId?: string
  sha256: string
}

interface ResolvedAssetConfig {
  provider: string
  model: string
  count: number
  aspectRatio: ImageAspectRatio
  size: ImageSizePreset
  background: ImageBackground
  format: AssetOutputFormat
  svgLayers: boolean
  category?: AssetCategory
  colorFont?: AssetColorFontControl
  sceneEffects?: AssetSceneEffects
  styleKey?: string
  pixelSnap?: PixelSnapOptions
  targetDir: string
  maxReferences: number
}

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const exists = (abs: string) =>
  access(abs).then(
    () => true,
    () => false,
  )

async function writeBytesAtomic(file: string, bytes: Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  await writeFile(tmp, bytes)
  await rename(tmp, file)
}

function cleanColorFont(raw?: AssetColorFontControl, cfg?: Project["manifest"]["imageGen"]): AssetColorFontControl | undefined {
  const rawPalette = raw?.palette ?? cfg?.palette
  const palette = rawPalette
    ?.map((c) => normalizeHexColor(c))
    .filter((c): c is string => Boolean(c))
    .slice(0, 64)
  const rawOutline = raw?.outlineColor ?? cfg?.outlineColor
  const outlineColor = rawOutline ? normalizeHexColor(rawOutline) : undefined
  const fontFamily = (raw?.fontFamily ?? cfg?.fontFamily)?.trim() || undefined
  const typographyStyle = (raw?.typographyStyle ?? cfg?.typographyStyle)?.trim() || undefined
  if (!palette?.length && !outlineColor && !fontFamily && !typographyStyle) return undefined
  return {
    ...(palette?.length ? { palette } : {}),
    ...(outlineColor ? { outlineColor } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(typographyStyle ? { typographyStyle } : {}),
  }
}

function cleanSceneEffects(raw?: AssetSceneEffects, cfg?: Project["manifest"]["imageGen"]): AssetSceneEffects | undefined {
  const base = cfg?.sceneEffects
  const lighting = raw?.lighting ?? base?.lighting
  const shadows = raw?.shadows ?? base?.shadows
  const reflections = raw?.reflections ?? base?.reflections
  const surfaceConformance = raw?.surfaceConformance ?? base?.surfaceConformance
  const atmosphere = (raw?.atmosphere ?? base?.atmosphere)?.trim() || undefined
  if (!lighting && !shadows && !reflections && !surfaceConformance && !atmosphere) return undefined
  return {
    ...(lighting ? { lighting } : {}),
    ...(shadows ? { shadows } : {}),
    ...(reflections ? { reflections } : {}),
    ...(surfaceConformance !== undefined ? { surfaceConformance } : {}),
    ...(atmosphere ? { atmosphere } : {}),
  }
}

function resolveAssetConfig(project: Project, req: AssetJobSettings, parentSpec?: AssetGenSpec): ResolvedAssetConfig {
  const cfg = project.manifest.imageGen
  const provider = (req.provider ?? parentSpec?.provider ?? cfg?.provider ?? DEFAULT_IMAGE_PROVIDER).trim().toLowerCase()
  const info = getImageProvider(provider)
  const sameParentProvider = parentSpec && parentSpec.provider === provider
  const model = (req.model ?? (sameParentProvider ? parentSpec.model : undefined) ?? cfg?.model ?? info.defaultModel).trim()
  if (!isValidModel(model)) {
    throw new Error(`river: invalid image model id ${JSON.stringify(model)}`)
  }
  const count = req.count ?? parentSpec?.count ?? cfg?.count ?? DEFAULT_OPTION_COUNT
  if (!Number.isInteger(count) || count < 1 || count > ASSET_VARIANTS.length) {
    throw new Error(`river: count must be an integer from 1 to ${ASSET_VARIANTS.length} (got ${String(count)})`)
  }
  const aspectRatio = req.aspectRatio ?? parentSpec?.aspectRatio ?? cfg?.aspectRatio ?? "1:1"
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
  }
  const size = req.size ?? parentSpec?.size ?? cfg?.size ?? "1K"
  if (!IMAGE_SIZES.includes(size)) {
    throw new Error(`river: unsupported image size ${JSON.stringify(size)}`)
  }
  const background = req.background ?? parentSpec?.background ?? cfg?.background ?? "transparent"
  if (!IMAGE_BACKGROUNDS.includes(background)) {
    throw new Error(`river: unsupported background ${JSON.stringify(background)}`)
  }
  const format = req.format ?? (req.svgLayers ? "svg" : undefined) ?? parentSpec?.format ?? cfg?.format ?? "png"
  if (!ASSET_OUTPUT_FORMATS.includes(format)) {
    throw new Error(`river: unsupported output format ${JSON.stringify(format)}`)
  }
  const svgLayers = req.svgLayers ?? (format === "svg")
  const category = req.category ?? parentSpec?.category ?? cfg?.category
  if (category !== undefined && !ASSET_CATEGORIES.includes(category)) {
    throw new Error(`river: unsupported asset category ${JSON.stringify(category)}`)
  }
  const colorFont = cleanColorFont(req.colorFont ?? parentSpec?.colorFont, cfg)
  const sceneEffects = cleanSceneEffects(req.sceneEffects ?? parentSpec?.sceneEffects, cfg)
  const rawStyleKey = req.styleKey === false ? undefined : (req.styleKey ?? cfg?.styleKey)
  const styleKey = rawStyleKey ? (normalizeRel(rawStyleKey) ?? (() => { throw new Error(`river: invalid styleKey path ${JSON.stringify(rawStyleKey)}`) })()) : undefined
  const rawPixelSnap = req.pixelSnap === false ? undefined : (req.pixelSnap ?? cfg?.pixelSnap)
  const pixelSnap = rawPixelSnap
    ? {
        ...rawPixelSnap,
        ...(rawPixelSnap.palette ? {} : colorFont?.palette ? { palette: colorFont.palette } : {}),
      }
    : undefined
  const targetDir = assertAssetsDir(project, req.targetDir ?? parentSpec?.targetDir ?? cfg?.assetsDir ?? DEFAULT_ASSETS_DIR)
  return {
    provider,
    model,
    count,
    aspectRatio,
    size,
    background,
    format,
    svgLayers,
    ...(category ? { category } : {}),
    ...(colorFont ? { colorFont } : {}),
    ...(sceneEffects ? { sceneEffects } : {}),
    ...(styleKey ? { styleKey } : {}),
    ...(pixelSnap ? { pixelSnap } : {}),
    targetDir,
    maxReferences: Math.min(info.capabilities.maxReferenceImages, 4),
  }
}

function resolveAuth(provider: string, settings: AssetJobSettings, deps: AssetJobDeps): ImageProviderAuth {
  const resolved = resolveImageApiKey(provider, settings.apiKey, deps.env)
  if (!deps.generate && !resolved.apiKey) {
    const envHint = getImageProvider(provider).envKeys.join(" or ")
    throw new Error(`river: no API key configured for ${provider}. Set ${envHint} or configure it in Settings.`)
  }
  return {
    ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
    ...(settings.baseUrl ? { baseUrl: settings.baseUrl } : {}),
    ...(settings.apiMode ? { apiMode: settings.apiMode } : {}),
  }
}

async function readReferenceBytes(project: Project, relPath: string): Promise<{ bytes: Uint8Array; mimeType: ImageMimeType } | undefined> {
  const abs = safePath(project, relPath)
  const info = await stat(abs).catch(() => undefined)
  if (!info?.isFile() || info.size === 0 || info.size > MAX_REF_BYTES) return undefined
  const bytes = await readFile(abs)
  const parsed = imageSizeFromBytes(bytes)
  if (!parsed || parsed.mimeType === "image/gif") return undefined
  return { bytes, mimeType: parsed.mimeType }
}

async function cardAssetFile(root: string, card: Card): Promise<string | undefined> {
  if (card.kind === "asset" && card.pending) {
    const job = await loadJob(root, card.pending.jobId).catch(() => undefined)
    const match = job?.assets?.find((a) => a.variant === card.variant)
    if (match?.render?.ok) return `.river/jobs/${job!.id}/${match.file}`
  }
  return cardImageFile(card)
}

async function collectMarkContext(
  project: Project,
  board: Board,
  mark: Mark,
  maxRefs: number,
  initialRefs: { relPath: string; description: string }[] = [],
): Promise<{
  anchoredContext: string[]
  references: ImageReferenceInput[]
  referenceDescriptions: AssetPromptReference[]
  referencePaths: string[]
}> {
  const anchored = mark.anchors.map((id) => board.cards.find((c) => c.id === id)).filter((c): c is Card => c !== undefined)
  const frameFiles = anchored.some((c) => c.kind === "frame") ? await frameCardFiles(project.root, board) : {}
  const anchoredContext: string[] = []
  const references: ImageReferenceInput[] = []
  const referenceDescriptions: AssetPromptReference[] = []
  const referencePaths: string[] = []

  const tryAttach = async (relPath: string | undefined, description: string) => {
    if (!relPath || references.length >= maxRefs || referencePaths.includes(relPath)) return
    const loaded = await readReferenceBytes(project, relPath).catch(() => undefined)
    if (!loaded) return
    references.push({ bytes: loaded.bytes, mimeType: loaded.mimeType, label: description })
    referenceDescriptions.push({ index: references.length, description })
    referencePaths.push(relPath)
  }

  for (const init of initialRefs) {
    await tryAttach(init.relPath, init.description)
  }

  for (const card of anchored) {
    const summary = await describeCard(project, card)
    anchoredContext.push(summary)
    let relPath: string | undefined
    if (card.kind === "frame") relPath = frameFiles[card.id]
    else if (card.kind === "ref" || card.kind === "concept" || card.kind === "asset") relPath = await cardAssetFile(project.root, card)
    await tryAttach(relPath, summary)
  }

  return { anchoredContext, references, referenceDescriptions, referencePaths }
}

function queuedAssetJob(
  mark: Mark,
  board: string,
  config: ResolvedAssetConfig,
  spec: AssetGenSpec,
  parentJobId?: string,
  jobId?: string,
): Job {
  const id = jobId ?? newBoardId("j_")
  const timestamp = now()
  return {
    id,
    kind: "asset",
    markId: mark.id,
    board,
    role: ASSET_ROLE,
    model: config.model,
    backend: "image-gen",
    status: "queued",
    conceptId: id,
    baseSha: "",
    branch: "",
    worktree: "",
    projectSub: "",
    assetSpec: spec,
    ...(parentJobId ? { parentJobId } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

async function placeAssetPlaceholder(root: string, job: Job): Promise<void> {
  const board = await loadBoard(root, job.board)
  const size = { w: IMAGE_CARD_W, h: IMAGE_CARD_W }
  const [spot] = placeRow(answerStart(board, job.markId), [size], occupiedRects(board))
  await saveCard(root, job.board, {
    id: answerIds(job).option(0),
    kind: "asset",
    ...spot!,
    w: IMAGE_CARD_W,
    ref: job.id,
    madeBy: job.role,
    pending: { markId: job.markId, jobId: job.id },
  })
}

async function layoutAssetAnswer(root: string, job: Job, assets: JobAssetRecord[], summary: string): Promise<void> {
  const board = await loadBoard(root, job.board)
  const ids = answerIds(job)
  const own = ownCards(board, job)
  const placeholder = own.find((c) => c.id === ids.option(0))
  const pending = { markId: job.markId, jobId: job.id }
  const base = { madeBy: job.role, pending, createdAt: now() }
  const note: Card = { ...base, id: ids.note, kind: "note", x: 0, y: 0, w: NOTE_CARD_W, ref: "", text: summary }
  const options: Card[] = assets.map((a, i) => ({
    ...base,
    id: ids.option(i),
    kind: "asset",
    x: 0,
    y: 0,
    w: IMAGE_CARD_W,
    ref: job.id,
    variant: a.variant,
    label: a.variant.toUpperCase(),
    ...(a.caption ? { caption: a.caption } : {}),
  }))
  const cards = [note, ...options]
  const start = placeholder ? { x: placeholder.x, y: placeholder.y } : answerStart(board, job.markId)
  const spots = placeRow(
    start,
    cards.map((c) => ({ w: c.w, h: cardHeight(c) })),
    occupiedRects(board, new Set(own.map((c) => c.id))),
  )
  const keep = new Set(cards.map((c) => c.id))
  await removeCards(
    root,
    board,
    own.filter((c) => !keep.has(c.id)),
  )
  for (const [i, card] of cards.entries()) {
    await saveCard(root, job.board, {
      ...card,
      ...spots[i]!,
      createdAt: own.find((c) => c.id === card.id)?.createdAt ?? card.createdAt,
    })
  }
  if (board.marks.some((m) => m.id === job.markId)) {
    await saveEdge(root, job.board, { id: ids.toNote, from: job.markId, to: note.id, madeBy: job.role })
  }
  for (const [i, card] of options.entries()) {
    await saveEdge(root, job.board, { id: ids.toOption(i), from: note.id, to: card.id, madeBy: job.role })
  }
}

interface RunPlan {
  config: ResolvedAssetConfig
  auth: ImageProviderAuth
  mark: Mark
  revisionReplies?: string[]
  initialRefs?: { relPath: string; description: string }[]
  previousInteractionId?: string
}

async function runAssetGeneration(
  project: Project,
  job: Job,
  plan: RunPlan,
  dismissSignal: AbortSignal,
  deps: AssetJobDeps,
): Promise<Job> {
  const root = project.root
  const { config, auth } = plan
  const combinedSignal = deps.signal ? AbortSignal.any([dismissSignal, deps.signal]) : dismissSignal
  try {
    await syncMark(root, job)
    await placeAssetPlaceholder(root, job)
    job = await transition(root, job, "running")

    const board = await loadBoard(root, job.board)
    const brief = await readBrief(root)
    if (config.styleKey) {
      const loadedKey = await readReferenceBytes(project, config.styleKey)
      if (!loadedKey || loadedKey.mimeType === "image/svg+xml") {
        throw new Error(`river: styleKey image ${config.styleKey} could not be read as PNG/JPEG/WebP (max 4 MB)`)
      }
    }
    const styleKeyInit = config.styleKey
      ? [{ relPath: config.styleKey, description: `Project style key (${config.styleKey}) — match this exact art style, palette mood, and rendering texture` }]
      : []
    const combinedInitialRefs = [...styleKeyInit, ...(plan.initialRefs ?? [])]
    const context = await collectMarkContext(project, board, plan.mark, config.maxReferences, combinedInitialRefs)
    const styleKeyRefIndex = config.styleKey && context.referencePaths[0] === config.styleKey ? 1 : undefined
    const variants = ASSET_VARIANTS.slice(0, config.count)
    const generateFn = deps.generate ?? ((req, a, opts) => generateImage(req, a, opts))
    const systemInstruction = assetSystemInstruction(config.background, { svgLayers: config.svgLayers, category: config.category })
    const basePrompt = buildAssetPrompt({
      projectName: project.manifest.name,
      stylePrompt: project.manifest.imageGen?.stylePrompt,
      brief,
      threadMessages: plan.mark.thread,
      anchoredContext: context.anchoredContext,
      references: context.referenceDescriptions,
      ...(styleKeyRefIndex !== undefined ? { styleKeyRefIndex } : {}),
      background: config.background,
      category: config.category,
      format: config.format,
      svgLayers: config.svgLayers,
      colorFont: config.colorFont,
      sceneEffects: config.sceneEffects,
      isFollowUpTurn: Boolean(plan.previousInteractionId || plan.revisionReplies?.length),
      revisionReplies: plan.revisionReplies,
    })
    const assetSpec: AssetGenSpec = {
      ...(job.assetSpec ?? {
        provider: config.provider,
        model: config.model,
        prompt: basePrompt,
        count: config.count,
        aspectRatio: config.aspectRatio,
        size: config.size,
        background: config.background,
        format: config.format,
        ...(config.category ? { category: config.category } : {}),
        ...(config.svgLayers ? { svgLayers: true } : {}),
        ...(config.colorFont ? { colorFont: config.colorFont } : {}),
        ...(config.sceneEffects ? { sceneEffects: config.sceneEffects } : {}),
        targetDir: config.targetDir,
      }),
      prompt: basePrompt,
      ...(context.referencePaths.length > 0 ? { references: context.referencePaths } : {}),
    }

    let completed = 0
    const results = await mapLimit(variants, GENERATION_CONCURRENCY, async (variant): Promise<JobAssetRecord> => {
      if (combinedSignal.aborted) {
        return { variant, file: jobAssetName(variant, formatToMime(config.format)), mimeType: formatToMime(config.format), render: { ok: false, error: "Cancelled." } }
      }
      const prompt = buildAssetPrompt({
        projectName: project.manifest.name,
        stylePrompt: project.manifest.imageGen?.stylePrompt,
        brief,
        threadMessages: plan.mark.thread,
        anchoredContext: context.anchoredContext,
        references: context.referenceDescriptions,
        ...(styleKeyRefIndex !== undefined ? { styleKeyRefIndex } : {}),
        background: config.background,
        category: config.category,
        format: config.format,
        svgLayers: config.svgLayers,
        colorFont: config.colorFont,
        sceneEffects: config.sceneEffects,
        isFollowUpTurn: Boolean(plan.previousInteractionId || plan.revisionReplies?.length),
        revisionReplies: plan.revisionReplies,
        variant,
        totalVariants: variants.length,
      })
      try {
        const out = await generateFn(
          {
            provider: config.provider,
            model: config.model,
            prompt,
            aspectRatio: config.aspectRatio,
            size: config.size,
            background: config.background,
            mimeType: formatToMime(config.format),
            ...(config.svgLayers ? { svgLayers: true } : {}),
            ...(config.category ? { category: config.category } : {}),
            ...(config.colorFont ? { colorFont: config.colorFont } : {}),
            ...(config.sceneEffects ? { sceneEffects: config.sceneEffects } : {}),
            references: context.references,
            systemInstruction,
            ...(plan.previousInteractionId ? { previousInteractionId: plan.previousInteractionId } : {}),
          },
          auth,
          { signal: combinedSignal },
        )
        let outBytes = out.bytes
        let outW = out.width
        let outH = out.height
        if (config.pixelSnap && out.mimeType === "image/png") {
          const snapped = pixelSnapPng(outBytes, config.pixelSnap)
          outBytes = snapped.bytes
          outW = snapped.width
          outH = snapped.height
        }
        const file = jobAssetName(variant, out.mimeType)
        await writeBytesAtomic(path.join(root, ".river", "jobs", job.id, file), outBytes)
        const caption = captionText(out.text ? captionFromPrompt(out.text, 120) : `${outW}x${outH} · ${out.model}`)
        completed++
        deps.onProgress?.({ completed, total: variants.length, variant, ok: true })
        return {
          variant,
          file,
          mimeType: out.mimeType,
          width: outW,
          height: outH,
          sha256: sha256Hex(outBytes),
          ...(out.interactionId ? { interactionId: out.interactionId } : {}),
          caption,
          render: { ok: true },
        }
      } catch (err) {
        completed++
        const message = errMsg(err)
        deps.onProgress?.({ completed, total: variants.length, variant, ok: false })
        return { variant, file: jobAssetName(variant), mimeType: "image/png", render: { ok: false, error: message } }
      }
    })

    if (dismissSignal.aborted) {
      return await loadJob(root, job.id)
    }
    if (deps.signal?.aborted) {
      return await fail(root, job, "Image generation was cancelled.", { assets: results, assetSpec })
    }

    const okCount = results.filter((r) => r.render?.ok).length
    if (okCount === 0) {
      const errors = results
        .map((r) => (r.render?.ok === false ? (results.length > 1 ? `Option ${r.variant.toUpperCase()}: ${r.render.error}` : r.render.error) : ""))
        .filter(Boolean)
        .join("\n")
      return await fail(root, job, errors || "All image generation options failed.", { assets: results, assetSpec })
    }

    const failedNotes = results
      .filter((r) => r.render?.ok === false)
      .map((r) => `Option ${r.variant.toUpperCase()} failed: ${(r.render as { ok: false; error: string }).error}`)
    const summary = clip(
      [
        `Generated ${okCount} of ${results.length} option${results.length === 1 ? "" : "s"} with ${config.model} (${config.aspectRatio}, ${config.size}, ${config.background}).`,
        ...failedNotes,
      ].join(" "),
      SUMMARY_MAX,
    )
    await layoutAssetAnswer(root, job, results, summary)
    return await transition(root, job, "answered", { summary, assets: results, assetSpec }, summary)
  } catch (err) {
    if (dismissSignal.aborted) return await loadJob(root, job.id)
    const ended = await fail(root, job, errMsg(err))
    return ended.status === "dismissed" ? await dismiss(root, ended) : ended
  }
}

/**
 * Start an AI asset generation job for a board mark. Resolves once all variants finish and the job
 * moves to "answered" (or "failed"/"dismissed").
 */
export async function startAssetJob(req: AssetJobRequest, deps: AssetJobDeps = {}): Promise<Job> {
  const project = await loadProject(req.workspaceRoot)
  const root = project.root
  const mark = await loadMark(root, req.board, req.markId)
  if (!mark) throw new Error(`river: no mark ${req.markId} on board ${req.board}`)

  const config = resolveAssetConfig(project, req)
  const auth = resolveAuth(config.provider, req, deps)

  const leadOf = async (m: Mark | undefined) => (m?.jobId ? await loadJob(root, m.jobId).catch(() => undefined) : undefined)
  let previous = await leadOf(mark)
  while (previous?.status === "failed") {
    await dismissJob(root, previous.id)
    previous = await leadOf(await loadMark(root, req.board, req.markId))
  }

  const promptSeed = mark.thread.map((m) => m.text.trim()).filter(Boolean).join("\n") || "Generate asset"
  const spec: AssetGenSpec = {
    provider: config.provider,
    model: config.model,
    prompt: promptSeed,
    count: config.count,
    aspectRatio: config.aspectRatio,
    size: config.size,
    background: config.background,
    targetDir: config.targetDir,
  }
  const queued = queuedAssetJob(mark, req.board, config, spec, undefined, req.jobId)
  const check = async (m: Mark) => {
    const lead = await leadOf(m)
    if (lead && JOB_NEXT[lead.status].length > 0) {
      throw new Error(
        `river: mark ${m.id} already has job ${lead.id} (${lead.status})${lead.status === "answered" ? "; reply on the mark and revise it, or dismiss it" : ""}`,
      )
    }
  }

  return liveRun(queued.id, async (signal) => {
    const stop = await reserveJob(root, queued, req.by ?? "you", check)
    try {
      return await runAssetGeneration(project, queued, { config, auth, mark }, signal, deps)
    } finally {
      stop()
    }
  })
}

async function resolveParentAssetRefs(
  project: Project,
  parent: Job,
  fromVariant?: string,
): Promise<{ refs: { relPath: string; description: string }[]; previousInteractionId?: string }> {
  const assets = (parent.assets ?? []).filter((a) => a.render?.ok)
  let selected = assets
  let previousInteractionId: string | undefined
  if (fromVariant !== undefined) {
    const v = fromVariant.trim().toLowerCase()
    const match = assets.find((a) => a.variant === v)
    if (!match) {
      const available = assets.map((a) => a.variant.toUpperCase()).join(", ") || "none"
      throw new Error(`river: job ${parent.id} has no rendered option ${fromVariant.toUpperCase()} (available: ${available})`)
    }
    selected = [match]
    previousInteractionId = match.interactionId
  } else if (parent.status === "accepted") {
    const kept = assets.filter((a) => a.accepted)
    if (kept.length > 0) selected = kept
  }
  if (previousInteractionId === undefined && selected.length === 1) {
    previousInteractionId = selected[0]?.interactionId
  }

  const refs: { relPath: string; description: string }[] = []
  for (const a of selected) {
    const rel =
      parent.status === "accepted" && a.accepted && a.acceptedPath
        ? a.acceptedPath
        : `.river/jobs/${parent.id}/${a.file}`
    if (await exists(safePath(project, rel))) {
      refs.push({
        relPath: rel,
        description: `Previous option ${a.variant.toUpperCase()}${a.caption ? ` (${a.caption})` : ""}`,
      })
    }
  }
  return { refs, previousInteractionId }
}

/**
 * Revise an answered, accepted, or failed asset job using the mark's follow-up replies and prior renders.
 */
export async function reviseAssetJob(
  workspaceRoot: string,
  jobId: string,
  settings: AssetJobSettings & { fromVariant?: string } = {},
  deps: AssetJobDeps = {},
): Promise<Job> {
  const project = await loadProject(workspaceRoot)
  const root = project.root
  const parent = await loadJob(root, jobId)
  if (jobKind(parent) !== "asset") throw new Error(`river: job ${jobId} is not an asset job`)
  if (!(["answered", "accepted", "failed"] as const).includes(parent.status as "answered" | "accepted" | "failed")) {
    throw new Error(`river: job ${jobId} is ${parent.status}; only an answered, accepted or failed job can be revised`)
  }
  const mark = await loadMark(root, parent.board, parent.markId)
  if (!mark) throw new Error(`river: no mark ${parent.markId} on board ${parent.board}`)

  const check = async (m: Mark) => {
    if (m.jobId !== parent.id) {
      throw new Error(`river: job ${jobId} is not the latest answer on mark ${m.id} (that is ${m.jobId ?? "none"}); revise that one`)
    }
    if (parent.status !== "failed" && repliesAfter(m, parent).length === 0) {
      throw new Error(`river: reply on mark ${m.id} first: say what to change`)
    }
  }
  await check(mark)

  const config = resolveAssetConfig(project, settings, parent.assetSpec)
  const auth = resolveAuth(config.provider, settings, deps)
  const replies = repliesAfter(mark, parent)
  const { refs, previousInteractionId } = await resolveParentAssetRefs(project, parent, settings.fromVariant)
  const spec: AssetGenSpec = {
    provider: config.provider,
    model: config.model,
    prompt: replies.join("\n") || parent.assetSpec?.prompt || "Revise asset",
    count: config.count,
    aspectRatio: config.aspectRatio,
    size: config.size,
    background: config.background,
    targetDir: config.targetDir,
  }
  const queued = queuedAssetJob(mark, parent.board, config, spec, parent.id)

  const sameProvider = !parent.assetSpec?.provider || parent.assetSpec.provider === config.provider

  return liveRun(queued.id, async (signal) => {
    const stop = await reserveJob(root, queued, "you", check)
    try {
      return await runAssetGeneration(
        project,
        queued,
        {
          config,
          auth,
          mark,
          revisionReplies: replies,
          initialRefs: refs,
          ...(previousInteractionId && sameProvider ? { previousInteractionId } : {}),
        },
        signal,
        deps,
      )
    } finally {
      stop()
    }
  })
}

async function writeProjectAssetsWithUndo(
  project: Project,
  items: { relPath: string; bytes: Uint8Array }[],
  overwrite: boolean,
): Promise<() => Promise<void>> {
  const resolved = items.map((item) => ({ ...item, abs: safePath(project, item.relPath) }))
  const pendingWrites: { abs: string; relPath: string; bytes: Uint8Array; prev?: Buffer }[] = []

  for (const item of resolved) {
    const prev = await readFile(item.abs).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw err
    })
    if (prev !== undefined) {
      if (prev.equals(item.bytes)) continue
      if (!overwrite) {
        throw new Error(`river: ${item.relPath} is already in your project with other content; move it away or pass overwrite`)
      }
      pendingWrites.push({ ...item, prev })
    } else {
      pendingWrites.push(item)
    }
  }

  if (pendingWrites.length === 0) return async () => {}

  if (await gitTop(project.root).then(() => true, () => false)) {
    await checkpoint(project.root, "before accept asset").catch(() => undefined)
  }

  const createdFiles: string[] = []
  const createdDirs: string[] = []
  const overwritten: { abs: string; prev: Buffer }[] = []

  const undo = async () => {
    for (const entry of overwritten) await writeFile(entry.abs, entry.prev).catch(() => undefined)
    for (const abs of createdFiles) await rm(abs, { force: true }).catch(() => undefined)
    for (const dir of createdDirs.sort((a, b) => b.length - a.length)) await rmdir(dir).catch(() => undefined)
  }

  try {
    for (const item of pendingWrites) {
      for (let dir = path.dirname(item.abs); dir !== path.dirname(dir) && !(await exists(dir)); dir = path.dirname(dir)) {
        if (!createdDirs.includes(dir)) createdDirs.push(dir)
      }
      await mkdir(path.dirname(item.abs), { recursive: true })
      if (item.prev !== undefined) {
        await writeFile(item.abs, item.bytes)
        overwritten.push({ abs: item.abs, prev: item.prev })
      } else {
        await writeFile(item.abs, item.bytes, { flag: "wx" })
        createdFiles.push(item.abs)
      }
    }
  } catch (err) {
    await undo()
    throw err
  }

  return undo
}

/**
 * Copy the chosen generated option(s) out of .river/jobs/<id>/ into the project folder and mark the job accepted.
 */
export async function acceptAssetJob(
  workspaceRoot: string,
  jobId: string,
  opts: { variants?: readonly string[]; outFile?: string; overwrite?: boolean } = {},
): Promise<Job> {
  const project = await loadProject(workspaceRoot)
  const root = project.root
  const job = await loadJob(root, jobId)
  if (jobKind(job) !== "asset") throw new Error(`river: job ${jobId} is not an asset job`)
  if (job.status !== "answered") throw new Error(`river: job ${jobId} is ${job.status}; only an answered job can be accepted`)

  const rendered = (job.assets ?? []).filter((a) => a.render?.ok)
  if (rendered.length === 0) throw new Error(`river: job ${jobId} has no rendered assets to accept`)

  let chosen = rendered
  if (opts.variants) {
    const wanted = [...new Set(opts.variants.map((v) => v.trim().toLowerCase()).filter(Boolean))]
    if (wanted.length === 0) throw new Error(`river: choose at least one option of job ${jobId}, or dismiss it`)
    const offered = rendered.map((a) => a.variant)
    const missing = wanted.filter((v) => !offered.includes(v))
    if (missing.length > 0) {
      throw new Error(`river: job ${jobId} has no rendered option ${missing.join(", ")}; it offers ${offered.join(", ")}`)
    }
    chosen = rendered.filter((a) => wanted.includes(a.variant))
  }

  if (opts.outFile && chosen.length !== 1) {
    throw new Error(`river: a custom output path requires choosing exactly one option (got ${chosen.length})`)
  }

  const targetDir = job.assetSpec?.targetDir ?? project.manifest.imageGen?.assetsDir ?? DEFAULT_ASSETS_DIR
  const filesToWrite: { variant: string; relPath: string; bytes: Uint8Array }[] = []

  for (const record of chosen) {
    const srcAbs = path.join(root, ".river", "jobs", job.id, record.file)
    const bytes = await readFile(srcAbs).catch(() => {
      throw new Error(`river: pending asset ${record.file} for job ${jobId} is missing on disk`)
    })
    if (record.sha256 && sha256Hex(bytes) !== record.sha256) {
      throw new Error(`river: refused: ${record.file} on disk does not match job ${jobId}'s recorded sha256`)
    }
    const parsed = imageSizeFromBytes(bytes)
    if (!parsed) throw new Error(`river: refused: ${record.file} is not a valid image`)
    const relPath = opts.outFile
      ? assertAssetTargetPath(project, opts.outFile, record.mimeType)
      : assertAssetTargetPath(project, defaultAssetPath(targetDir, job.id, record.variant, record.mimeType), record.mimeType)
    filesToWrite.push({ variant: record.variant, relPath, bytes })
  }

  const undo = await writeProjectAssetsWithUndo(
    project,
    filesToWrite.map((f) => ({ relPath: f.relPath, bytes: f.bytes })),
    opts.overwrite === true,
  )

  const pathByVariant = new Map(filesToWrite.map((f) => [f.variant, f.relPath]))
  let accepted: Job
  try {
    accepted = await transition(root, job, "accepted", {
      assets: (job.assets ?? []).map((a) => {
        const acceptedPath = pathByVariant.get(a.variant)
        return acceptedPath ? { ...a, accepted: true, acceptedPath } : a
      }),
    })
  } catch (err) {
    if ((await loadJob(root, jobId)).status !== "accepted") await undo()
    throw err
  }

  await finishAccept(root, accepted).catch((err: unknown) =>
    console.warn(`river: job ${jobId} is accepted, but tidying up failed (retried when the project next opens): ${errMsg(err)}`),
  )
  return accepted
}

/** Dismiss an asset job from any non-terminal state, aborting any live generation turn. */
export async function dismissAssetJob(workspaceRoot: string, jobId: string, reason?: string): Promise<Job> {
  const project = await loadProject(workspaceRoot)
  const job = await loadJob(project.root, jobId)
  if (jobKind(job) !== "asset") throw new Error(`river: job ${jobId} is not an asset job; dismiss it with the matching dismiss command`)
  return dismissJob(project.root, job.id, reason)
}

/** Generate a single image asset directly into the project (e.g. from `river asset generate`). */
export async function generateProjectAsset(req: DirectAssetRequest, deps: AssetJobDeps = {}): Promise<DirectAssetResult> {
  const project = await loadProject(req.workspaceRoot)
  const relOut = assertAssetTargetPath(project, req.outFile)
  const wantedMime = mimeForExt(relOut)!
  const absOut = safePath(project, relOut)
  if (!req.overwrite && (await exists(absOut))) {
    throw new Error(`river: ${relOut} already exists; pass --overwrite or pick another --out path`)
  }

  const config = resolveAssetConfig(project, { ...req, format: req.format ?? mimeToFormat(wantedMime), count: 1 })
  const auth = resolveAuth(config.provider, req, deps)

  const references: ImageReferenceInput[] = []
  const referenceDescriptions: AssetPromptReference[] = []
  const attachedPaths: string[] = []
  let styleKeyRefIndex: number | undefined

  if (config.styleKey && references.length < config.maxReferences) {
    const loadedKey = await readReferenceBytes(project, config.styleKey)
    if (!loadedKey || loadedKey.mimeType === "image/svg+xml") {
      throw new Error(`river: styleKey image ${config.styleKey} could not be read as PNG/JPEG/WebP (max 4 MB)`)
    }
    references.push({ bytes: loadedKey.bytes, mimeType: loadedKey.mimeType, label: `Style key (${config.styleKey})` })
    styleKeyRefIndex = references.length
    referenceDescriptions.push({
      index: styleKeyRefIndex,
      description: `Project style key (${config.styleKey}) — match this exact art style, palette mood, and rendering texture`,
    })
    attachedPaths.push(config.styleKey)
  }

  for (const rawRef of req.references ?? []) {
    if (references.length >= config.maxReferences) break
    const refRel = normalizeRel(rawRef)
    if (!refRel) throw new Error(`river: invalid reference path ${JSON.stringify(rawRef)}: use a path relative to the project root`)
    if (attachedPaths.includes(refRel)) continue
    const loaded = await readReferenceBytes(project, refRel)
    if (!loaded || loaded.mimeType === "image/svg+xml") {
      throw new Error(`river: reference image ${refRel} could not be read as PNG/JPEG/WebP (max 4 MB)`)
    }
    references.push({ bytes: loaded.bytes, mimeType: loaded.mimeType, label: refRel })
    referenceDescriptions.push({ index: references.length, description: refRel })
    attachedPaths.push(refRel)
  }

  const brief = req.useBrief === false ? undefined : await readBrief(project.root)
  const svgLayers = config.svgLayers || wantedMime === "image/svg+xml"
  const prompt = buildAssetPrompt({
    projectName: project.manifest.name,
    stylePrompt: project.manifest.imageGen?.stylePrompt,
    brief,
    threadMessages: [{ by: "you", text: req.prompt }],
    anchoredContext: [],
    references: referenceDescriptions,
    ...(styleKeyRefIndex !== undefined ? { styleKeyRefIndex } : {}),
    background: config.background,
    category: config.category,
    format: mimeToFormat(wantedMime),
    svgLayers,
    colorFont: config.colorFont,
    sceneEffects: config.sceneEffects,
  })
  const generateFn = deps.generate ?? ((r, a, opts) => generateImage(r, a, opts))
  const out = await generateFn(
    {
      provider: config.provider,
      model: config.model,
      prompt,
      aspectRatio: config.aspectRatio,
      size: config.size,
      background: config.background,
      mimeType: wantedMime,
      ...(svgLayers ? { svgLayers: true } : {}),
      ...(config.category ? { category: config.category } : {}),
      ...(config.colorFont ? { colorFont: config.colorFont } : {}),
      ...(config.sceneEffects ? { sceneEffects: config.sceneEffects } : {}),
      references,
      systemInstruction: assetSystemInstruction(config.background, { svgLayers, category: config.category }),
    },
    auth,
    { signal: deps.signal },
  )

  let finalBytes = out.bytes
  let finalWidth = out.width
  let finalHeight = out.height
  if (config.pixelSnap && out.mimeType === "image/png") {
    const snapped = pixelSnapPng(finalBytes, config.pixelSnap)
    finalBytes = snapped.bytes
    finalWidth = snapped.width
    finalHeight = snapped.height
  }

  const verifiedRel = assertAssetTargetPath(project, relOut, out.mimeType)
  await writeProjectAssetsWithUndo(project, [{ relPath: verifiedRel, bytes: finalBytes }], req.overwrite === true)
  return {
    file: verifiedRel,
    width: finalWidth,
    height: finalHeight,
    mimeType: out.mimeType,
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    sha256: sha256Hex(finalBytes),
  }
}
