import { DEFAULT_IMAGE_PROVIDER } from "@river/core"
import { isValidModel } from "../types"
import { geminiImageProvider } from "./gemini"
import type { ImageGenerateInput, ImageGenerateOptions, ImageGenerateOutput, ImageProvider, ImageProviderAuth, ImageProviderInfo } from "./types"

const providers = new Map<string, ImageProvider>([[geminiImageProvider.id, geminiImageProvider]])

function providerInfo(p: ImageProvider): ImageProviderInfo {
  return {
    id: p.id,
    label: p.label,
    defaultModel: p.defaultModel,
    knownModels: [...p.knownModels],
    envKeys: [...p.envKeys],
    capabilities: { ...p.capabilities },
  }
}

export function registerImageProvider(provider: ImageProvider): void {
  providers.set(provider.id, provider)
}

export function getImageProvider(id = DEFAULT_IMAGE_PROVIDER): ImageProvider {
  const key = id.trim().toLowerCase()
  const found = providers.get(key)
  if (!found) {
    const known = [...providers.keys()].join(", ")
    throw new Error(`Unknown image provider ${JSON.stringify(id)}. Available providers: ${known}.`)
  }
  return found
}

export function listImageProviders(): ImageProviderInfo[] {
  return [...providers.values()].map(providerInfo)
}

export function resolveImageApiKey(
  providerId: string,
  explicitKey?: string,
  env: NodeJS.ProcessEnv = process.env,
): { apiKey?: string; source: "explicit" | "env" | "none"; envKey?: string } {
  const trimmed = explicitKey?.trim()
  if (trimmed) return { apiKey: trimmed, source: "explicit" }
  const provider = getImageProvider(providerId)
  for (const envKey of provider.envKeys) {
    const value = env[envKey]?.trim()
    if (value) return { apiKey: value, source: "env", envKey }
  }
  return { source: "none" }
}

export async function generateImage(
  req: ImageGenerateInput & { provider?: string },
  auth: ImageProviderAuth,
  opts?: ImageGenerateOptions,
): Promise<ImageGenerateOutput> {
  const provider = getImageProvider(req.provider)
  const model = req.model?.trim() || provider.defaultModel
  if (!isValidModel(model)) {
    throw new Error(`Invalid image model id ${JSON.stringify(model)}.`)
  }
  if (!req.prompt.trim()) {
    throw new Error("Image prompt cannot be empty.")
  }
  return provider.generate({ ...req, model }, auth, opts)
}
