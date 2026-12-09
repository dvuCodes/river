import type {
  AssetCategory,
  AssetColorFontControl,
  AssetSceneEffects,
  ImageAspectRatio,
  ImageBackground,
  ImageMimeType,
  ImageSizePreset,
} from "@river/core"

export interface ImageReferenceInput {
  bytes: Uint8Array
  mimeType: ImageMimeType
  label?: string
}

export interface ImageGenerateInput {
  prompt: string
  model?: string
  aspectRatio?: ImageAspectRatio
  size?: ImageSizePreset
  background?: ImageBackground
  mimeType?: ImageMimeType
  /** Request structured editable SVG output with grouped <g> layers and live <text> nodes. */
  svgLayers?: boolean
  category?: AssetCategory
  colorFont?: AssetColorFontControl
  sceneEffects?: AssetSceneEffects
  references?: ImageReferenceInput[]
  /** Previous interaction id for native multi-turn refinement (e.g. Gemini Interactions API). */
  previousInteractionId?: string
  systemInstruction?: string
}

export interface ImageGenerateOutput {
  bytes: Uint8Array
  mimeType: ImageMimeType
  width: number
  height: number
  provider: string
  model: string
  interactionId?: string
  text?: string
}

export type GeminiApiMode = "interactions" | "generateContent"

export interface ImageProviderAuth {
  apiKey?: string
  baseUrl?: string
  apiRevision?: string
  apiMode?: GeminiApiMode
}

export interface ImageProviderCapabilities {
  transparentBackground: boolean
  svgLayers: boolean
  colorFontControl: boolean
  adaptiveSceneEffects: boolean
  referenceImages: boolean
  maxReferenceImages: number
  multiTurnRevision: boolean
  supportedSizes: readonly ImageSizePreset[]
  supportedAspectRatios: readonly ImageAspectRatio[]
  supportedMimeTypes: readonly ImageMimeType[]
}

export interface ImageProviderInfo {
  id: string
  label: string
  defaultModel: string
  knownModels: readonly string[]
  envKeys: readonly string[]
  capabilities: ImageProviderCapabilities
}

export interface ImageGenerateOptions {
  signal?: AbortSignal
  fetch?: typeof fetch
  timeoutMs?: number
}

export interface ImageProvider extends ImageProviderInfo {
  generate(req: ImageGenerateInput, auth: ImageProviderAuth, opts?: ImageGenerateOptions): Promise<ImageGenerateOutput>
}
