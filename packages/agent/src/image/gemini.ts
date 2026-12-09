import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SIZES,
  imageSizeFromBytes,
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

export const GEMINI_PROVIDER_INFO: ImageProviderInfo = {
  id: "gemini",
  label: "Google Gemini (Nano Banana 3)",
  defaultModel: DEFAULT_IMAGE_MODEL,
  knownModels: [DEFAULT_IMAGE_MODEL, "gemini-3-pro-image-preview", "gemini-2.5-flash-image"],
  envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  capabilities: {
    transparentBackground: true,
    referenceImages: true,
    maxReferenceImages: 4,
    multiTurnRevision: true,
    supportedSizes: IMAGE_SIZES,
    supportedAspectRatios: IMAGE_ASPECT_RATIOS,
  },
}

type JsonRecord = Record<string, unknown>

const isRecord = (v: unknown): v is JsonRecord => typeof v === "object" && v !== null && !Array.isArray(v)

export function resolveGeminiApiMode(model: string, explicit?: GeminiApiMode): GeminiApiMode {
  if (explicit) return explicit
  return model === DEFAULT_IMAGE_MODEL || /nano-banana/i.test(model) ? "interactions" : "generateContent"
}

function sanitizeMessage(text: string, apiKey?: string): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 400)
  return apiKey ? clean.split(apiKey).join("[redacted]") : clean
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

function decodeImageData(rawData: string): { bytes: Uint8Array; mimeType: ImageMimeType; w: number; h: number } {
  const stripped = rawData.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "").trim()
  if (!stripped) throw new Error("Google Gemini returned an empty image payload.")
  const bytes = Uint8Array.from(Buffer.from(stripped, "base64"))
  const parsed = imageSizeFromBytes(bytes)
  if (!parsed || parsed.mimeType === "image/gif") {
    throw new Error("Google Gemini returned invalid or unsupported image bytes.")
  }
  return { bytes, mimeType: parsed.mimeType, w: parsed.w, h: parsed.h }
}

function extractInteractionsBlocks(root: JsonRecord): { imageData?: string; texts: string[] } {
  let imageData: string | undefined
  const texts: string[] = []
  const takeBlock = (block: unknown) => {
    if (!isRecord(block)) return
    if (block.type === "image" && typeof block.data === "string" && !imageData) imageData = block.data
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) texts.push(block.text.trim())
  }
  if (isRecord(root.output_image) && typeof root.output_image.data === "string") {
    imageData = root.output_image.data
  }
  if (Array.isArray(root.outputs)) {
    for (const item of root.outputs) takeBlock(item)
  }
  if (Array.isArray(root.steps)) {
    for (const step of root.steps) {
      if (!isRecord(step)) continue
      if (isRecord(step.output_image) && typeof step.output_image.data === "string" && !imageData) {
        imageData = step.output_image.data
      }
      if (Array.isArray(step.content)) {
        for (const item of step.content) takeBlock(item)
      }
    }
  }
  return { imageData, texts }
}

/** Parse a Gemini v1beta/interactions JSON payload into verified image bytes and dimensions. */
export function parseGeminiInteractionsResponse(raw: unknown, model: string): Omit<ImageGenerateOutput, "provider"> {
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
  const { imageData, texts } = extractInteractionsBlocks(root)
  if (!imageData) {
    throw new Error("Google Gemini interaction completed without returning an image output.")
  }
  const decoded = decodeImageData(imageData)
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
export function parseGeminiGenerateContentResponse(raw: unknown, model: string): Omit<ImageGenerateOutput, "provider"> {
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
  let imageData: string | undefined
  const texts: string[] = []
  for (const part of parts) {
    if (!isRecord(part)) continue
    const inline = isRecord(part.inlineData) ? part.inlineData : isRecord(part.inline_data) ? part.inline_data : undefined
    if (inline && typeof inline.data === "string" && !imageData) imageData = inline.data
    if (typeof part.text === "string" && part.text.trim()) texts.push(part.text.trim())
  }
  if (!imageData) {
    const why = finish && finish !== "STOP" ? ` (finishReason: ${finish})` : ""
    throw new Error(`Google Gemini did not return an image${why}.`)
  }
  const decoded = decodeImageData(imageData)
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
  const mimeType = req.mimeType ?? "image/png"
  if (req.background === "transparent" && mimeType === "image/jpeg") {
    throw new Error("Transparent background requires image/png (JPEG does not support alpha transparency).")
  }
  const input: JsonRecord[] = [
    ...(req.references ?? []).map((ref) => ({
      type: "image",
      mime_type: ref.mimeType,
      data: Buffer.from(ref.bytes).toString("base64"),
    })),
    { type: "text", text: textPrompt },
  ]
  const body: JsonRecord = {
    model,
    input,
    response_modalities: ["image"],
    response_format: {
      type: "image",
      mime_type: mimeType,
      aspect_ratio: req.aspectRatio ?? "1:1",
      image_size: req.size ?? "1K",
      ...(req.background ? { background: req.background } : {}),
    },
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

function extractApiError(bodyText: string, apiKey: string): string {
  try {
    const parsed = JSON.parse(bodyText) as unknown
    if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
      return sanitizeMessage(parsed.error.message, apiKey)
    }
  } catch {
    // Fall through to raw clipped body text.
  }
  return sanitizeMessage(bodyText, apiKey)
}

function mapHttpError(status: number, bodyText: string, apiKey: string): Error {
  if (status === 401 || status === 403) {
    return new Error(`Google Gemini rejected the API key (HTTP ${status}). Check your key in Settings or GEMINI_API_KEY.`)
  }
  if (status === 429) {
    return new Error("Google Gemini rate limit exceeded (HTTP 429). Wait a moment and try again.")
  }
  const detail = extractApiError(bodyText, apiKey)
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
    const built =
      mode === "interactions"
        ? buildInteractionsRequest(req, model, apiKey, baseUrl, auth.apiRevision)
        : buildGenerateContentRequest(req, model, apiKey, baseUrl)

    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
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
    const result = mode === "interactions" ? parseGeminiInteractionsResponse(parsedJson, model) : parseGeminiGenerateContentResponse(parsedJson, model)
    return { ...result, provider: GEMINI_PROVIDER_INFO.id }
  },
}
