import { createHash, randomBytes } from "node:crypto"
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  ASSET_CATEGORIES,
  ASSET_OUTPUT_FORMATS,
  DEFAULT_ASSETS_DIR,
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_SIZES,
  assertAssetTargetPath,
  assertAssetsDir,
  extForMime,
  formatToMime,
  imageSizeFromBytes,
  isPngWithAlpha,
  isSvgMarkup,
  loadProject,
  mimeForExt,
  mimeToFormat,
  newBoardId,
  normalizeHexColor,
  normalizeRel,
  parseSvgDocument,
  pixelSnapPng,
  readBrief,
  safePath,
  sanitizeSvg,
  type AssetCategory,
  type AssetColorFontControl,
  type AssetOutputFormat,
  type AssetSceneEffects,
  type ImageAspectRatio,
  type ImageBackground,
  type ImageMimeType,
  type ImageSizePreset,
  type PixelSnapOptions,
  type Project,
  type SvgDocumentInfo,
} from "@river/core"
import type { AssetJobDeps, AssetJobSettings } from "./asset-jobs"
import {
  assetSystemInstruction,
  buildAssetPrompt,
  captionFromPrompt,
  generateImage,
  getImageProvider,
  resolveImageApiKey,
  type AssetPromptReference,
  type ImageProviderAuth,
  type ImageReferenceInput,
} from "./image/index"
import { isValidModel } from "./types"

const SESSION_ID = /^s_[a-z0-9_-]{1,40}$/i
const TURN_ID = /^t_[a-z0-9_-]{1,32}$/i
const MAX_REF_BYTES = 4 * 1024 * 1024
const ASSET_SCAN_EXT = new Set([".png", ".svg", ".jpg", ".jpeg", ".webp"])
const SKIP_SCAN_DIRS = new Set([".git", ".river", "node_modules", ".godot"])

export interface AssetStudioTurn {
  id: string
  index: number
  parentTurnId?: string
  prompt: string
  /** Filename inside .river/assets/sessions/<sessionId>/ (e.g. turn_1.png or turn_2.svg). */
  file: string
  mimeType: ImageMimeType
  format: AssetOutputFormat
  width: number
  height: number
  hasAlpha: boolean
  sha256: string
  provider: string
  model: string
  interactionId?: string
  category?: AssetCategory
  aspectRatio: ImageAspectRatio
  size: ImageSizePreset
  background: ImageBackground
  svgLayers?: boolean
  colorFont?: AssetColorFontControl
  sceneEffects?: AssetSceneEffects
  references?: string[]
  text?: string
  exportedPaths?: string[]
  createdAt: string
  updatedAt?: string
}

export interface AssetStudioSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turns: AssetStudioTurn[]
}

export interface StudioGenerateRequest extends AssetJobSettings {
  workspaceRoot: string
  prompt: string
  /** Continue an existing multi-turn studio session for consistent iterative edits. */
  sessionId?: string
  /** Optional parent turn inside `sessionId` to branch or refine from (defaults to the latest turn). */
  fromTurnId?: string
  title?: string
  references?: string[]
  useBrief?: boolean
}

export interface StudioTurnExportResult {
  file: string
  absPath: string
  mimeType: ImageMimeType
  width: number
  height: number
}

export interface ProjectAssetFile {
  relPath: string
  mimeType: ImageMimeType
  sizeBytes: number
  mtimeMs: number
}

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const exists = (abs: string) =>
  access(abs).then(
    () => true,
    () => false,
  )

function sessionsRoot(root: string): string {
  return path.join(root, ".river", "assets", "sessions")
}

function assertSessionId(id: string): string {
  if (!SESSION_ID.test(id)) throw new Error(`river: invalid studio session id ${JSON.stringify(id)}`)
  return id
}

function assertTurnId(id: string): string {
  if (!TURN_ID.test(id)) throw new Error(`river: invalid studio turn id ${JSON.stringify(id)}`)
  return id
}

export function studioSessionJsonPath(root: string, sessionId: string): string {
  return path.join(sessionsRoot(root), `${assertSessionId(sessionId)}.json`)
}

export function studioSessionDir(root: string, sessionId: string): string {
  return path.join(sessionsRoot(root), assertSessionId(sessionId))
}

export function studioTurnFilePath(root: string, sessionId: string, fileName: string): string {
  if (!/^[a-z0-9._-]+$/i.test(fileName) || fileName.includes("..")) {
    throw new Error(`river: invalid studio turn file ${JSON.stringify(fileName)}`)
  }
  return path.join(studioSessionDir(root, sessionId), fileName)
}

async function writeAtomic(file: string, content: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  await writeFile(tmp, content)
  await rename(tmp, file)
}

async function saveSession(root: string, session: AssetStudioSession): Promise<void> {
  await writeAtomic(studioSessionJsonPath(root, session.id), JSON.stringify(session, null, 2) + "\n")
}

export async function loadAssetSession(workspaceRoot: string, sessionId: string): Promise<AssetStudioSession> {
  const project = await loadProject(workspaceRoot)
  const raw = await readFile(studioSessionJsonPath(project.root, sessionId), "utf8").catch(() => {
    throw new Error(`river: studio session ${sessionId} not found`)
  })
  return JSON.parse(raw) as AssetStudioSession
}

export async function listAssetSessions(workspaceRoot: string): Promise<AssetStudioSession[]> {
  const project = await loadProject(workspaceRoot)
  const dir = sessionsRoot(project.root)
  const entries = await readdir(dir).catch(() => [] as string[])
  const out: AssetStudioSession[] = []
  for (const name of entries) {
    if (!name.endsWith(".json")) continue
    const id = name.slice(0, -5)
    if (!SESSION_ID.test(id)) continue
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, name), "utf8")) as AssetStudioSession
      if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.turns)) out.push(parsed)
    } catch {
      // Skip malformed session files.
    }
  }
  out.sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : 0))
  return out
}

export async function deleteAssetSession(workspaceRoot: string, sessionId: string): Promise<void> {
  const project = await loadProject(workspaceRoot)
  const id = assertSessionId(sessionId)
  await rm(studioSessionJsonPath(project.root, id), { force: true })
  await rm(studioSessionDir(project.root, id), { recursive: true, force: true })
}

function cleanColorFont(raw?: AssetColorFontControl, cfg?: Project["manifest"]["imageGen"]): AssetColorFontControl | undefined {
  const palette = (raw?.palette ?? cfg?.palette)
    ?.map((c) => normalizeHexColor(c))
    .filter((c): c is string => Boolean(c))
    .slice(0, 64)
  const outline = raw?.outlineColor ?? cfg?.outlineColor
  const outlineColor = outline ? normalizeHexColor(outline) : undefined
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

async function readRasterRef(abs: string): Promise<{ bytes: Uint8Array; mimeType: ImageMimeType } | undefined> {
  const info = await stat(abs).catch(() => undefined)
  if (!info?.isFile() || info.size === 0 || info.size > MAX_REF_BYTES) return undefined
  const bytes = await readFile(abs)
  const parsed = imageSizeFromBytes(bytes)
  if (!parsed || parsed.mimeType === "image/gif" || parsed.mimeType === "image/svg+xml") return undefined
  return { bytes, mimeType: parsed.mimeType }
}

/**
 * Generate a new Asset Studio turn. When `sessionId` is supplied, chains `previousInteractionId`
 * and attaches the parent turn's image (when raster) for durable multi-turn edit consistency.
 */
export async function generateStudioTurn(
  req: StudioGenerateRequest,
  deps: AssetJobDeps = {},
): Promise<{ session: AssetStudioSession; turn: AssetStudioTurn }> {
  const promptText = req.prompt.trim()
  if (!promptText) throw new Error("river: prompt cannot be empty")
  const project = await loadProject(req.workspaceRoot)
  const root = project.root
  const cfg = project.manifest.imageGen

  let session: AssetStudioSession | undefined
  let parentTurn: AssetStudioTurn | undefined
  if (req.sessionId) {
    session = await loadAssetSession(root, req.sessionId)
    if (req.fromTurnId) {
      const wantedId = assertTurnId(req.fromTurnId)
      parentTurn = session.turns.find((t) => t.id === wantedId)
      if (!parentTurn) throw new Error(`river: turn ${req.fromTurnId} not found in session ${session.id}`)
    } else {
      parentTurn = session.turns[session.turns.length - 1]
    }
  }

  const provider = (req.provider ?? parentTurn?.provider ?? cfg?.provider ?? DEFAULT_IMAGE_PROVIDER).trim().toLowerCase()
  const info = getImageProvider(provider)
  const sameParentProvider = Boolean(parentTurn && parentTurn.provider === provider)
  const model = (req.model ?? (sameParentProvider && parentTurn ? parentTurn.model : undefined) ?? cfg?.model ?? info.defaultModel).trim()
  if (!isValidModel(model)) throw new Error(`river: invalid image model id ${JSON.stringify(model)}`)

  const aspectRatio = req.aspectRatio ?? parentTurn?.aspectRatio ?? cfg?.aspectRatio ?? "1:1"
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) throw new Error(`river: unsupported aspect ratio ${JSON.stringify(aspectRatio)}`)
  const size = req.size ?? parentTurn?.size ?? cfg?.size ?? "1K"
  if (!IMAGE_SIZES.includes(size)) throw new Error(`river: unsupported image size ${JSON.stringify(size)}`)
  const background = req.background ?? parentTurn?.background ?? cfg?.background ?? "transparent"
  if (!IMAGE_BACKGROUNDS.includes(background)) throw new Error(`river: unsupported background ${JSON.stringify(background)}`)
  const format = req.format ?? (req.svgLayers ? "svg" : undefined) ?? parentTurn?.format ?? cfg?.format ?? "png"
  if (!ASSET_OUTPUT_FORMATS.includes(format)) throw new Error(`river: unsupported output format ${JSON.stringify(format)}`)
  const svgLayers = req.svgLayers ?? (format === "svg")
  const category = req.category ?? parentTurn?.category ?? cfg?.category
  if (category !== undefined && !ASSET_CATEGORIES.includes(category)) {
    throw new Error(`river: unsupported asset category ${JSON.stringify(category)}`)
  }
  const colorFont = cleanColorFont(req.colorFont ?? parentTurn?.colorFont, cfg)
  const sceneEffects = cleanSceneEffects(req.sceneEffects ?? parentTurn?.sceneEffects, cfg)
  const maxRefs = Math.min(info.capabilities.maxReferenceImages, 4)

  const resolvedKey = resolveImageApiKey(provider, req.apiKey, deps.env)
  if (!deps.generate && !resolvedKey.apiKey) {
    throw new Error(`river: no API key configured for ${provider}. Set ${info.envKeys.join(" or ")} or configure it in Settings.`)
  }
  const auth: ImageProviderAuth = {
    ...(resolvedKey.apiKey ? { apiKey: resolvedKey.apiKey } : {}),
    ...(req.baseUrl ? { baseUrl: req.baseUrl } : {}),
    ...(req.apiMode ? { apiMode: req.apiMode } : {}),
  }

  const references: ImageReferenceInput[] = []
  const refDescriptions: AssetPromptReference[] = []
  const recordedRefPaths: string[] = []
  let styleKeyRefIndex: number | undefined

  // Auto-prepend the canonical project style key (from request or river.json imageGen.styleKey) as Image 1.
  const styleKeyRaw = req.styleKey === false ? undefined : (req.styleKey ?? cfg?.styleKey)
  if (styleKeyRaw && references.length < maxRefs) {
    const skRel = normalizeRel(styleKeyRaw)
    if (!skRel) throw new Error(`river: invalid styleKey path ${JSON.stringify(styleKeyRaw)}`)
    const loadedKey = await readRasterRef(safePath(project, skRel))
    if (!loadedKey) throw new Error(`river: styleKey image ${skRel} could not be read as PNG/JPEG/WebP (max 4 MB)`)
    references.push({ bytes: loadedKey.bytes, mimeType: loadedKey.mimeType, label: `Style key (${skRel})` })
    styleKeyRefIndex = references.length
    refDescriptions.push({
      index: styleKeyRefIndex,
      description: `Project style key (${skRel}) — match this exact art style, palette mood, and rendering texture`,
    })
    recordedRefPaths.push(skRel)
  }

  // Attach parent turn's raster image automatically for visual consistency on multi-turn edits.
  if (session && parentTurn && references.length < maxRefs) {
    const parentAbs = studioTurnFilePath(root, session.id, parentTurn.file)
    const loadedParent = await readRasterRef(parentAbs)
    if (loadedParent) {
      references.push({ bytes: loadedParent.bytes, mimeType: loadedParent.mimeType, label: `Turn ${parentTurn.index}` })
      refDescriptions.push({
        index: references.length,
        description: `Previous Turn ${parentTurn.index} ("${captionFromPrompt(parentTurn.prompt, 72)}")`,
      })
    }
  }

  for (const rawRef of req.references ?? []) {
    if (references.length >= maxRefs) break
    const rel = normalizeRel(rawRef)
    if (!rel) throw new Error(`river: invalid reference path ${JSON.stringify(rawRef)}`)
    if (recordedRefPaths.includes(rel)) continue
    const loaded = await readRasterRef(safePath(project, rel))
    if (!loaded) throw new Error(`river: reference image ${rel} could not be read as PNG/JPEG/WebP (max 4 MB)`)
    references.push({ bytes: loaded.bytes, mimeType: loaded.mimeType, label: rel })
    refDescriptions.push({ index: references.length, description: rel })
    recordedRefPaths.push(rel)
  }

  const brief = req.useBrief === false ? undefined : await readBrief(root)
  const threadMessages = parentTurn
    ? [
        { by: "previous-turn", text: parentTurn.prompt },
        { by: "you", text: promptText },
      ]
    : [{ by: "you", text: promptText }]

  // Include current SVG markup context when performing a multi-turn edit on an SVG turn.
  const anchoredContext: string[] = []
  if (session && parentTurn && parentTurn.mimeType === "image/svg+xml") {
    const parentSvg = await readFile(studioTurnFilePath(root, session.id, parentTurn.file), "utf8").catch(() => "")
    if (parentSvg) {
      const clippedSvg = parentSvg.length > 12_000 ? `${parentSvg.slice(0, 12_000)}\n<!-- truncated -->` : parentSvg
      anchoredContext.push(`Current layered SVG from Turn ${parentTurn.index}:\n${clippedSvg}`)
    }
  }

  const prompt = buildAssetPrompt({
    projectName: project.manifest.name,
    stylePrompt: cfg?.stylePrompt,
    brief,
    threadMessages,
    anchoredContext,
    references: refDescriptions,
    ...(styleKeyRefIndex !== undefined ? { styleKeyRefIndex } : {}),
    background,
    category,
    format,
    svgLayers,
    colorFont,
    sceneEffects,
    isFollowUpTurn: Boolean(parentTurn),
  })

  const generateFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
  const out = await generateFn(
    {
      provider,
      model,
      prompt,
      aspectRatio,
      size,
      background,
      mimeType: formatToMime(format),
      ...(svgLayers ? { svgLayers: true } : {}),
      ...(category ? { category } : {}),
      ...(colorFont ? { colorFont } : {}),
      ...(sceneEffects ? { sceneEffects } : {}),
      references,
      systemInstruction: assetSystemInstruction(background, { svgLayers, category }),
      ...(parentTurn?.interactionId && sameParentProvider ? { previousInteractionId: parentTurn.interactionId } : {}),
    },
    auth,
    { signal: deps.signal },
  )

  const stamp = new Date().toISOString()
  if (!session) {
    session = {
      id: `s_${randomBytes(5).toString("hex")}`,
      title: req.title?.trim() || captionFromPrompt(promptText, 48),
      createdAt: stamp,
      updatedAt: stamp,
      turns: [],
    }
  }

  let finalBytes = out.bytes
  let finalWidth = out.width
  let finalHeight = out.height
  const rawSnap: PixelSnapOptions | undefined = req.pixelSnap === false ? undefined : (req.pixelSnap ?? cfg?.pixelSnap)
  if (rawSnap && out.mimeType === "image/png") {
    const snapped = pixelSnapPng(finalBytes, {
      ...rawSnap,
      ...(rawSnap.palette ? {} : colorFont?.palette ? { palette: colorFont.palette } : {}),
    })
    finalBytes = snapped.bytes
    finalWidth = snapped.width
    finalHeight = snapped.height
  }

  const nextIndex = session.turns.length + 1
  const turnId = `t_${nextIndex}_${Date.now().toString(36)}`
  const file = `turn_${nextIndex}${extForMime(out.mimeType)}`
  await writeAtomic(studioTurnFilePath(root, session.id, file), finalBytes)

  const hasAlpha =
    out.mimeType === "image/svg+xml"
      ? true
      : out.mimeType === "image/png"
        ? isPngWithAlpha(finalBytes)
        : out.mimeType === "image/webp" && background === "transparent"

  const turn: AssetStudioTurn = {
    id: turnId,
    index: nextIndex,
    ...(parentTurn ? { parentTurnId: parentTurn.id } : {}),
    prompt: promptText,
    file,
    mimeType: out.mimeType,
    format: mimeToFormat(out.mimeType),
    width: finalWidth,
    height: finalHeight,
    hasAlpha,
    sha256: sha256Hex(finalBytes),
    provider: out.provider,
    model: out.model,
    ...(out.interactionId ? { interactionId: out.interactionId } : {}),
    ...(category ? { category } : {}),
    aspectRatio,
    size,
    background,
    ...(svgLayers ? { svgLayers: true } : {}),
    ...(colorFont ? { colorFont } : {}),
    ...(sceneEffects ? { sceneEffects } : {}),
    ...(recordedRefPaths.length > 0 ? { references: recordedRefPaths } : {}),
    ...(out.text ? { text: out.text } : {}),
    createdAt: stamp,
  }

  session.turns.push(turn)
  session.updatedAt = stamp
  await saveSession(root, session)
  return { session, turn }
}

/** Read the sanitized SVG source and parsed layer/text metadata for an SVG studio turn. */
export async function readStudioTurnSvg(
  workspaceRoot: string,
  sessionId: string,
  turnId: string,
): Promise<{ svg: string; doc: SvgDocumentInfo }> {
  const project = await loadProject(workspaceRoot)
  const session = await loadAssetSession(project.root, sessionId)
  const turn = session.turns.find((t) => t.id === assertTurnId(turnId))
  if (!turn) throw new Error(`river: turn ${turnId} not found in session ${sessionId}`)
  if (turn.mimeType !== "image/svg+xml") throw new Error(`river: turn ${turnId} is ${turn.mimeType}, not an SVG`)
  const raw = await readFile(studioTurnFilePath(project.root, session.id, turn.file), "utf8")
  const svg = sanitizeSvg(raw)
  return { svg, doc: parseSvgDocument(svg) }
}

/** Persist live SVG layer, color, and typography edits back to the studio turn without an API call. */
export async function updateStudioTurnSvg(
  workspaceRoot: string,
  sessionId: string,
  turnId: string,
  svgText: string,
): Promise<{ session: AssetStudioSession; turn: AssetStudioTurn; svg: string; doc: SvgDocumentInfo }> {
  const project = await loadProject(workspaceRoot)
  const session = await loadAssetSession(project.root, sessionId)
  const idx = session.turns.findIndex((t) => t.id === assertTurnId(turnId))
  if (idx < 0) throw new Error(`river: turn ${turnId} not found in session ${sessionId}`)
  const turn = session.turns[idx]!
  if (turn.mimeType !== "image/svg+xml") throw new Error(`river: turn ${turnId} is ${turn.mimeType}, not an SVG`)

  const clean = sanitizeSvg(svgText)
  if (!isSvgMarkup(clean)) throw new Error("river: edited content is not valid SVG markup")
  const bytes = Uint8Array.from(Buffer.from(clean, "utf8"))
  const doc = parseSvgDocument(clean)
  await writeAtomic(studioTurnFilePath(project.root, session.id, turn.file), bytes)

  const stamp = new Date().toISOString()
  const updated: AssetStudioTurn = {
    ...turn,
    width: doc.width,
    height: doc.height,
    sha256: sha256Hex(bytes),
    updatedAt: stamp,
  }
  session.turns[idx] = updated
  session.updatedAt = stamp
  await saveSession(project.root, session)
  return { session, turn: updated, svg: clean, doc }
}

function slugifyName(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "asset"
  )
}

/** Save a studio turn (PNG, edited SVG, WebP, or JPEG) into the game project's assets folder. */
export async function saveStudioTurnToProject(
  workspaceRoot: string,
  sessionId: string,
  turnId: string,
  opts: { outFile?: string; targetDir?: string; overwrite?: boolean } = {},
): Promise<StudioTurnExportResult> {
  const project = await loadProject(workspaceRoot)
  const root = project.root
  const session = await loadAssetSession(root, sessionId)
  const idx = session.turns.findIndex((t) => t.id === assertTurnId(turnId))
  if (idx < 0) throw new Error(`river: turn ${turnId} not found in session ${sessionId}`)
  const turn = session.turns[idx]!

  const bytes = await readFile(studioTurnFilePath(root, session.id, turn.file))
  const parsed = imageSizeFromBytes(bytes)
  if (!parsed || parsed.mimeType === "image/gif") {
    throw new Error(`river: studio turn file ${turn.file} is not a valid image`)
  }
  const targetDir = assertAssetsDir(project, opts.targetDir ?? project.manifest.imageGen?.assetsDir ?? DEFAULT_ASSETS_DIR)
  const defaultRel = `${targetDir}/${slugifyName(session.title)}_t${turn.index}${extForMime(turn.mimeType)}`
  const relPath = assertAssetTargetPath(project, opts.outFile?.trim() || defaultRel, turn.mimeType)
  const absPath = safePath(project, relPath)

  if (!opts.overwrite && (await exists(absPath))) {
    throw new Error(`river: ${relPath} already exists; enable overwrite or choose another filename`)
  }
  await writeAtomic(absPath, bytes)

  const exported = new Set(turn.exportedPaths ?? [])
  exported.add(relPath)
  session.turns[idx] = { ...turn, exportedPaths: [...exported] }
  session.updatedAt = new Date().toISOString()
  await saveSession(root, session)

  return {
    file: relPath,
    absPath,
    mimeType: turn.mimeType,
    width: parsed.w,
    height: parsed.h,
  }
}

/** List image assets inside the project's assets folders for quick browsing and reference attachment. */
export async function listProjectAssetFiles(workspaceRoot: string, maxFiles = 200): Promise<ProjectAssetFile[]> {
  const project = await loadProject(workspaceRoot)
  const root = project.root
  const configuredDir = project.manifest.imageGen?.assetsDir ?? DEFAULT_ASSETS_DIR
  const roots = [...new Set(["assets", configuredDir.split("/")[0] || "assets"])]
  const found: ProjectAssetFile[] = []
  const seen = new Set<string>()

  async function walk(relDir: string, depth: number): Promise<void> {
    if (depth > 4 || found.length >= maxFiles) return
    let absDir: string
    try {
      absDir = safePath(project, relDir)
    } catch {
      return
    }
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (found.length >= maxFiles) break
      if (entry.name.startsWith(".") || SKIP_SCAN_DIRS.has(entry.name)) continue
      const childRel = `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(childRel, depth + 1)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (!ASSET_SCAN_EXT.has(ext)) continue
        const mime = mimeForExt(entry.name)
        if (!mime || seen.has(childRel)) continue
        const st = await stat(path.join(absDir, entry.name)).catch(() => undefined)
        if (!st?.isFile()) continue
        seen.add(childRel)
        found.push({ relPath: childRel, mimeType: mime, sizeBytes: st.size, mtimeMs: st.mtimeMs })
      }
    }
  }

  for (const r of roots) {
    await walk(r, 0)
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found
}
