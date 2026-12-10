import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_ASPECT_RATIOS,
  IMAGE_MIME_TYPES,
  IMAGE_SIZES,
  imageSizeFromBytes,
  isSvgMarkup,
  sanitizeSvg,
  type ImageMimeType,
} from "@river/core"
import type {
  GeminiApiMode,
  ImageGenerateInput,
  ImageGenerateOptions,
  ImageGenerateOutput,
  ImageProvider,
  ImageProviderAuth,
  ImageProviderInfo,
} from "./types"

export const GEMINI_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"
export const GEMINI_DEFAULT_API_REVISION = "2026-05-20"
const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_SVG_TIMEOUT_MS = 300_000

export const GEMINI_PROVIDER_INFO: ImageProviderInfo = {
  id: "gemini",
  label: "Google Gemini (Nano Banana 3)",
  defaultModel: DEFAULT_IMAGE_MODEL,
  knownModels: [DEFAULT_IMAGE_MODEL, "gemini-3-pro-image-preview", "gemini-2.5-flash-image"],
  envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  capabilities: {
    transparentBackground: true,
    svgLayers: true,
    colorFontControl: true,
    adaptiveSceneEffects: true,
    referenceImages: true,
    maxReferenceImages: 4,
    multiTurnRevision: true,
    supportedSizes: IMAGE_SIZES,
    supportedAspectRatios: IMAGE_ASPECT_RATIOS,
    supportedMimeTypes: IMAGE_MIME_TYPES,
  },
}

type JsonRecord = Record<string, unknown>

const isRecord = (v: unknown): v is JsonRecord => typeof v === "object" && v !== null && !Array.isArray(v)

export function resolveGeminiApiMode(model: string, explicit?: GeminiApiMode): GeminiApiMode {
  if (explicit) return explicit
  return model === DEFAULT_IMAGE_MODEL || /nano-banana/i.test(model) ? "interactions" : "generateContent"
}

function sanitizeMessage(text: string, apiKey?: string): string {
  const redacted = apiKey ? text.split(apiKey).join("[redacted]") : text
  return redacted.replace(/\s+/g, " ").trim().slice(0, 400)
}

function normalizeBaseUrl(raw?: string): string {
  const value = raw?.trim() || GEMINI_DEFAULT_BASE_URL
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`Invalid Gemini base URL: ${JSON.stringify(value)}`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Gemini base URL must use http or https: ${JSON.stringify(value)}`)
  }
  return url.toString().replace(/\/+$/, "")
}

function extractRawSvg(text: string): string | undefined {
  const fenced = /```(?:svg|xml)?\s*([\s\S]*?<svg\b[\s\S]*?<\/svg>)\s*```/i.exec(text)
  if (fenced?.[1] && isSvgMarkup(fenced[1])) return fenced[1].trim()
  const start = text.search(/<(?:svg|\?xml)\b/i)
  const end = text.toLowerCase().lastIndexOf("</svg>")
  if (start >= 0 && end > start) {
    const candidate = text.slice(start, end + 6).trim()
    if (isSvgMarkup(candidate)) return candidate
  }
  return undefined
}

function decodeImageData(rawData: string, hintMime?: string): { bytes: Uint8Array; mimeType: ImageMimeType; w: number; h: number } {
  const trimmed = rawData.trim()
  if (!trimmed) throw new Error("Google Gemini returned an empty image payload.")

  // Raw UTF-8 SVG markup (Interactions API output_media or SVG text output)
  if (isSvgMarkup(trimmed) || (hintMime?.toLowerCase().includes("svg") && extractRawSvg(trimmed))) {
    const rawSvg = isSvgMarkup(trimmed) ? trimmed : extractRawSvg(trimmed)!
    const clean = sanitizeSvg(rawSvg)
    const bytes = Uint8Array.from(Buffer.from(clean, "utf8"))
    const parsed = imageSizeFromBytes(bytes)
    if (!parsed || parsed.mimeType !== "image/svg+xml") {
      throw new Error("Google Gemini returned invalid SVG markup.")
    }
    return { bytes, mimeType: "image/svg+xml", w: parsed.w, h: parsed.h }
  }

  const isSvgDataUri = /^data:image\/svg\+xml/i.test(trimmed)
  const stripped = trimmed.replace(/^data:image\/[a-z0-9+.-]+(?:;charset=[^;,]+)?(?:;base64)?,/i, "").trim()
  if (!stripped) throw new Error("Google Gemini returned an empty image payload.")

  const rawBytes = isSvgDataUri && !/;base64,/i.test(trimmed)
    ? Uint8Array.from(Buffer.from(decodeURIComponent(stripped), "utf8"))
    : Uint8Array.from(Buffer.from(stripped, "base64"))

  const asUtf8 = Buffer.from(rawBytes).toString("utf8")
  if (isSvgMarkup(asUtf8)) {
    const clean = sanitizeSvg(asUtf8)
    const cleanBytes = Uint8Array.from(Buffer.from(clean, "utf8"))
    const parsed = imageSizeFromBytes(cleanBytes)
    if (!parsed || parsed.mimeType !== "image/svg+xml") {
      throw new Error("Google Gemini returned invalid SVG markup.")
    }
    return { bytes: cleanBytes, mimeType: "image/svg+xml", w: parsed.w, h: parsed.h }
  }

  const parsed = imageSizeFromBytes(rawBytes)
  if (!parsed || parsed.mimeType === "image/gif") {
    throw new Error("Google Gemini returned invalid or unsupported image bytes.")
  }
  return { bytes: rawBytes, mimeType: parsed.mimeType, w: parsed.w, h: parsed.h }
}

function isSvgCandidate(data: string, mime?: string): boolean {
  if (mime?.toLowerCase().includes("svg")) return true
  const trimmed = data.trim()
  if (/^data:image\/svg\+xml/i.test(trimmed) || isSvgMarkup(trimmed)) return true
  // Sniff base64-encoded SVG when the API omits mime_type.
  if (!mime && /^[A-Za-z0-9+/=\r\n]{16,}$/.test(trimmed.slice(0, 64))) {
    const head = Buffer.from(trimmed.slice(0, 64), "base64").toString("utf8").trimStart()
    if (/^<(?:svg|\?xml)\b/i.test(head)) return true
  }
  return false
}

function extractInteractionsBlocks(
  root: JsonRecord,
  preferSvg = false,
): { imageData?: string; imageMime?: string; texts: string[] } {
  const candidates: { data: string; mime?: string }[] = []
  const texts: string[] = []
  const takeMedia = (media: unknown) => {
    if (!isRecord(media)) return
    if (typeof media.data === "string" && media.data.trim()) {
      const mime =
        typeof media.mime_type === "string"
          ? media.mime_type
          : typeof media.mimeType === "string"
            ? media.mimeType
            : undefined
      candidates.push({ data: media.data, mime })
    }
  }
  const takeBlock = (block: unknown) => {
    if (!isRecord(block)) return
    const type = typeof block.type === "string" ? block.type.toLowerCase() : ""
    const mime = typeof block.mime_type === "string" ? block.mime_type : typeof block.mimeType === "string" ? block.mimeType : undefined
    if ((type === "image" || type === "svg" || mime?.toLowerCase() === "image/svg+xml") && typeof block.data === "string" && block.data.trim()) {
      candidates.push({ data: block.data, mime })
    }
    if (type === "text" && typeof block.text === "string" && block.text.trim()) texts.push(block.text.trim())
  }
  takeMedia(root.output_image)
  takeMedia(root.output_media)
  if (Array.isArray(root.outputs)) {
    for (const item of root.outputs) takeBlock(item)
  }
  if (Array.isArray(root.steps)) {
    for (const step of root.steps) {
      if (!isRecord(step)) continue
      takeMedia(step.output_image)
      takeMedia(step.output_media)
      if (Array.isArray(step.content)) {
        for (const item of step.content) takeBlock(item)
      }
    }
  }

  let chosen: { data: string; mime?: string } | undefined
  if (preferSvg) {
    chosen = candidates.find((c) => isSvgCandidate(c.data, c.mime))
    if (!chosen) {
      for (const t of texts) {
        const svg = extractRawSvg(t)
        if (svg) {
          chosen = { data: svg, mime: "image/svg+xml" }
          break
        }
      }
    }
  }
  if (!chosen) {
    chosen = candidates[0]
  }
  if (!chosen) {
    for (const t of texts) {
      const svg = extractRawSvg(t)
      if (svg) {
        chosen = { data: svg, mime: "image/svg+xml" }
        break
      }
    }
  }
  return { imageData: chosen?.data, imageMime: chosen?.mime, texts }
}

/** Parse a Gemini v1beta/interactions JSON payload into verified image bytes and dimensions. */
export function parseGeminiInteractionsResponse(
  raw: unknown,
  model: string,
  preferSvg = false,
): Omit<ImageGenerateOutput, "provider"> {
  if (!isRecord(raw)) throw new Error("Google Gemini returned an unexpected non-object response.")
  if (isRecord(raw.error)) {
    const msg = typeof raw.error.message === "string" ? raw.error.message : JSON.stringify(raw.error)
    throw new Error(`Google Gemini error: ${sanitizeMessage(msg)}`)
  }
  const root = isRecord(raw.interaction) ? raw.interaction : raw
  const status = typeof root.status === "string" ? root.status : undefined
  if (status === "failed" || status === "cancelled") {
    const errText = isRecord(root.error) && typeof root.error.message === "string" ? root.error.message : typeof root.error === "string" ? root.error : status
    throw new Error(`Google Gemini interaction ${status}: ${sanitizeMessage(errText)}`)
  }
  const interactionId = typeof root.id === "string" && root.id ? root.id : undefined
  const { imageData, imageMime, texts } = extractInteractionsBlocks(root, preferSvg)
  if (!imageData) {
    throw new Error("Google Gemini interaction completed without returning an image output.")
  }
  const decoded = decodeImageData(imageData, imageMime)
  const text = texts.join("\n").trim()
  return {
    bytes: decoded.bytes,
    mimeType: decoded.mimeType,
    width: decoded.w,
    height: decoded.h,
    model,
    ...(interactionId ? { interactionId } : {}),
    ...(text ? { text } : {}),
  }
}

/** Parse a Gemini v1beta/models/<model>:generateContent JSON payload into verified image bytes and dimensions. */
export function parseGeminiGenerateContentResponse(
  raw: unknown,
  model: string,
  preferSvg = false,
): Omit<ImageGenerateOutput, "provider"> {
  if (!isRecord(raw)) throw new Error("Google Gemini returned an unexpected non-object response.")
  if (isRecord(raw.error)) {
    const msg = typeof raw.error.message === "string" ? raw.error.message : JSON.stringify(raw.error)
    throw new Error(`Google Gemini error: ${sanitizeMessage(msg)}`)
  }
  const candidates = Array.isArray(raw.candidates) ? raw.candidates : []
  const first = isRecord(candidates[0]) ? candidates[0] : undefined
  if (!first) throw new Error("Google Gemini returned no candidates.")
  const finish = typeof first.finishReason === "string" ? first.finishReason : undefined
  const content = isRecord(first.content) ? first.content : undefined
  const parts = content && Array.isArray(content.parts) ? content.parts : []
  const mediaCandidates: { data: string; mime?: string }[] = []
  const texts: string[] = []
  for (const part of parts) {
    if (!isRecord(part)) continue
    const inline = isRecord(part.inlineData) ? part.inlineData : isRecord(part.inline_data) ? part.inline_data : undefined
    if (inline && typeof inline.data === "string" && inline.data.trim()) {
      const mime = typeof inline.mimeType === "string" ? inline.mimeType : typeof inline.mime_type === "string" ? inline.mime_type : undefined
      mediaCandidates.push({ data: inline.data, mime })
    }
    if (typeof part.text === "string" && part.text.trim()) texts.push(part.text.trim())
  }
  let chosen: { data: string; mime?: string } | undefined
  if (preferSvg) {
    chosen = mediaCandidates.find((c) => isSvgCandidate(c.data, c.mime))
    if (!chosen) {
      for (const t of texts) {
        const svg = extractRawSvg(t)
        if (svg) {
          chosen = { data: svg, mime: "image/svg+xml" }
          break
        }
      }
    }
  }
  if (!chosen) chosen = mediaCandidates[0]
  if (!chosen) {
    for (const t of texts) {
      const svg = extractRawSvg(t)
      if (svg) {
        chosen = { data: svg, mime: "image/svg+xml" }
        break
      }
    }
  }
  if (!chosen) {
    const why = finish && finish !== "STOP" ? ` (finishReason: ${finish})` : ""
    throw new Error(`Google Gemini did not return an image${why}.`)
  }
  const decoded = decodeImageData(chosen.data, chosen.mime)
  const text = texts.join("\n").trim()
  return {
    bytes: decoded.bytes,
    mimeType: decoded.mimeType,
    width: decoded.w,
    height: decoded.h,
    model,
    ...(text ? { text } : {}),
  }
}

function buildInteractionsRequest(req: ImageGenerateInput, model: string, apiKey: string, baseUrl: string, apiRevision?: string) {
  const textPrompt = req.systemInstruction ? `${req.systemInstruction.trim()}\n\n${req.prompt}` : req.prompt
  const mimeType = req.mimeType ?? (req.svgLayers ? "image/svg+xml" : "image/png")
  if (req.background === "transparent" && mimeType === "image/jpeg") {
    throw new Error("Transparent background requires image/png, image/webp, or image/svg+xml (JPEG does not support alpha transparency).")
  }
  const isSvg = mimeType === "image/svg+xml" || Boolean(req.svgLayers)
  const input: JsonRecord[] = [
    ...(req.references ?? []).map((ref) => ({
      type: "image",
      mime_type: ref.mimeType,
      data: Buffer.from(ref.bytes).toString("base64"),
    })),
    { type: "text", text: textPrompt },
  ]
  // Gemini Interactions API only accepts "image/png" or "image/jpeg" for response_format.mime_type.
  // Layered SVG output is requested via generation_config.image_config.task = "svg_layering"
  // with response_modalities = ["text", "image"].
  const rasterMime = !isSvg && (mimeType === "image/png" || mimeType === "image/jpeg") ? mimeType : undefined
  const responseFormat: JsonRecord = {
    type: "image",
    ...(rasterMime ? { mime_type: rasterMime } : {}),
    aspect_ratio: req.aspectRatio ?? "1:1",
    image_size: req.size ?? "1K",
    ...(req.background && (!isSvg || req.background !== "auto") ? { background: req.background } : {}),
  }
  const body: JsonRecord = {
    model,
    input,
    response_modalities: isSvg ? ["text", "image"] : ["image"],
    ...(isSvg ? { generation_config: { image_config: { task: "svg_layering" } } } : {}),
    response_format: responseFormat,
    ...(req.previousInteractionId ? { previous_interaction_id: req.previousInteractionId } : {}),
  }
  return {
    url: `${baseUrl}/v1beta/interactions`,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      "Api-Revision": apiRevision?.trim() || GEMINI_DEFAULT_API_REVISION,
    },
    body,
  }
}

function buildGenerateContentRequest(req: ImageGenerateInput, model: string, apiKey: string, baseUrl: string) {
  const isSvg = req.mimeType === "image/svg+xml" || Boolean(req.svgLayers)
  const parts: JsonRecord[] = [
    ...(req.references ?? []).map((ref) => ({
      inlineData: { mimeType: ref.mimeType, data: Buffer.from(ref.bytes).toString("base64") },
    })),
    { text: req.prompt },
  ]
  const body: JsonRecord = {
    ...(req.systemInstruction ? { systemInstruction: { parts: [{ text: req.systemInstruction }] } } : {}),
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["IMAGE", "TEXT"],
      imageConfig: {
        aspectRatio: req.aspectRatio ?? "1:1",
        imageSize: req.size ?? "1K",
        ...(isSvg ? { task: "svg_layering" } : {}),
      },
    },
  }
  return {
    url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body,
  }
}

function parseApiErrorPayload(bodyText: string, apiKey: string): { detail: string; reasons: string[] } {
  try {
    const parsed = JSON.parse(bodyText) as unknown
    const entries = Array.isArray(parsed) ? parsed : [parsed]
    const reasons: string[] = []
    let detail: string | undefined
    for (const envelope of entries) {
      if (!isRecord(envelope) || !isRecord(envelope.error)) continue
      const errObj = envelope.error
      if (Array.isArray(errObj.details)) {
        for (const item of errObj.details) {
          if (isRecord(item) && typeof item.reason === "string" && item.reason.trim()) {
            reasons.push(item.reason.trim())
          }
        }
      }
      if (detail === undefined && typeof errObj.message === "string") {
        detail = sanitizeMessage(errObj.message, apiKey)
      }
    }
    if (detail !== undefined || reasons.length > 0) {
      return { detail: detail ?? sanitizeMessage(bodyText, apiKey), reasons }
    }
  } catch {
    // Fall through to raw clipped body text.
  }
  return { detail: sanitizeMessage(bodyText, apiKey), reasons: [] }
}

function mapHttpError(status: number, bodyText: string, apiKey: string): Error {
  const { detail, reasons } = parseApiErrorPayload(bodyText, apiKey)
  const isInvalidKey =
    status === 401 ||
    status === 403 ||
    (status === 400 && (reasons.includes("API_KEY_INVALID") || /api key not valid/i.test(detail)))
  if (isInvalidKey) {
    return new Error(
      `Google Gemini rejected the API key (HTTP ${status}). Check your key in Settings or GEMINI_API_KEY.${detail ? ` (${detail})` : ""}`,
    )
  }
  if (status === 429) {
    return new Error(
      `Google Gemini rate limit exceeded (HTTP 429). Wait a moment and try again.${detail ? ` (${detail})` : ""}`,
    )
  }
  return new Error(`Google Gemini request failed (HTTP ${status})${detail ? `: ${detail}` : ""}`)
}

export const geminiImageProvider: ImageProvider = {
  ...GEMINI_PROVIDER_INFO,
  async generate(req: ImageGenerateInput, auth: ImageProviderAuth, opts?: ImageGenerateOptions): Promise<ImageGenerateOutput> {
    const apiKey = auth.apiKey?.trim()
    if (!apiKey) {
      throw new Error("No Google Gemini API key configured. Add one in Settings or set GEMINI_API_KEY.")
    }
    const model = req.model?.trim() || GEMINI_PROVIDER_INFO.defaultModel
    const baseUrl = normalizeBaseUrl(auth.baseUrl)
    const mode = resolveGeminiApiMode(model, auth.apiMode)
    const isSvg = req.mimeType === "image/svg+xml" || Boolean(req.svgLayers)
    const built =
      mode === "interactions"
        ? buildInteractionsRequest(req, model, apiKey, baseUrl, auth.apiRevision)
        : buildGenerateContentRequest(req, model, apiKey, baseUrl)

    const timeoutMs = opts?.timeoutMs ?? (isSvg ? DEFAULT_SVG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS)
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal
    const fetchFn = opts?.fetch ?? globalThis.fetch

    let res: Response
    try {
      res = await fetchFn(built.url, {
        method: "POST",
        headers: built.headers,
        body: JSON.stringify(built.body),
        signal,
      })
    } catch (err) {
      if (opts?.signal?.aborted) throw new Error("Image generation was cancelled.")
      if (timeoutSignal.aborted) throw new Error(`Google Gemini request timed out after ${Math.round(timeoutMs / 1000)}s.`)
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`Could not reach Google Gemini: ${sanitizeMessage(msg, apiKey)}`)
    }

    const rawText = await res.text()
    if (!res.ok) throw mapHttpError(res.status, rawText, apiKey)

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch {
      throw new Error("Google Gemini returned invalid JSON.")
    }
    const result =
      mode === "interactions"
        ? parseGeminiInteractionsResponse(parsedJson, model, isSvg)
        : parseGeminiGenerateContentResponse(parsedJson, model, isSvg)
    return { ...result, provider: GEMINI_PROVIDER_INFO.id }
  },
}
