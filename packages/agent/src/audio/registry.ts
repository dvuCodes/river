import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { loadProject, normalizeRel, safePath } from "@river/core"
import { elevenLabsAudioProvider } from "./elevenlabs"
import { proceduralWavAudioProvider } from "./procedural"
import { geminiSpectrogramAudioProvider } from "./spectrogram"
import {
  AUDIO_KINDS,
  DEFAULT_AUDIO_PROVIDER,
  type AudioGenerateOptions,
  type AudioGenerateRequest,
  type AudioGenerateResult,
  type AudioProvider,
  type AudioProviderAuth,
  type AudioProviderInfo,
  type ProjectAudioRequest,
  type ProjectAudioResult,
} from "./types"

const providers = new Map<string, AudioProvider>([
  [proceduralWavAudioProvider.id, proceduralWavAudioProvider],
  [elevenLabsAudioProvider.id, elevenLabsAudioProvider],
  [geminiSpectrogramAudioProvider.id, geminiSpectrogramAudioProvider],
])

function providerInfo(p: AudioProvider): AudioProviderInfo {
  return {
    id: p.id,
    label: p.label,
    supportedKinds: [...p.supportedKinds],
    envKeys: [...p.envKeys],
    offline: p.offline,
    ...(p.defaultModel ? { defaultModel: p.defaultModel } : {}),
  }
}

export function registerAudioProvider(provider: AudioProvider): void {
  providers.set(provider.id.trim().toLowerCase(), provider)
}

export function getAudioProvider(id = DEFAULT_AUDIO_PROVIDER): AudioProvider {
  const key = id.trim().toLowerCase()
  const found = providers.get(key)
  if (!found) {
    const known = [...providers.keys()].join(", ")
    throw new Error(`Unknown audio provider ${JSON.stringify(id)}. Available providers: ${known}.`)
  }
  return found
}

export function listAudioProviders(): AudioProviderInfo[] {
  return [...providers.values()].map(providerInfo)
}

export function resolveAudioApiKey(
  providerId: string,
  explicitKey?: string,
  env: NodeJS.ProcessEnv = process.env,
): { apiKey?: string; source: "explicit" | "env" | "none"; envKey?: string } {
  const trimmed = explicitKey?.trim()
  if (trimmed) return { apiKey: trimmed, source: "explicit" }
  const provider = getAudioProvider(providerId)
  for (const envKey of provider.envKeys) {
    const value = env[envKey]?.trim()
    if (value) return { apiKey: value, source: "env", envKey }
  }
  return { source: "none" }
}

export async function generateAudio(
  req: AudioGenerateRequest,
  auth: AudioProviderAuth = {},
  opts?: AudioGenerateOptions,
): Promise<AudioGenerateResult> {
  if (!AUDIO_KINDS.includes(req.kind)) {
    throw new Error(`Invalid audio kind ${JSON.stringify(req.kind)}. Expected one of: ${AUDIO_KINDS.join(", ")}.`)
  }
  if (!req.prompt.trim()) {
    throw new Error("Audio prompt cannot be empty.")
  }
  const provider = getAudioProvider(req.provider ?? DEFAULT_AUDIO_PROVIDER)
  if (!provider.supportedKinds.includes(req.kind)) {
    throw new Error(
      `Audio provider "${provider.id}" does not support kind "${req.kind}" (supported: ${provider.supportedKinds.join(", ")}).`,
    )
  }
  return provider.generate(req, auth, opts)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function writeBytesAtomic(file: string, bytes: Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
  await writeFile(tmp, bytes)
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (attempt < 20 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await sleep(5 + attempt * 5)
        continue
      }
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }
}

export async function generateProjectAudio(
  req: ProjectAudioRequest,
  opts?: AudioGenerateOptions,
): Promise<ProjectAudioResult> {
  const project = await loadProject(req.workspaceRoot)
  const rel = normalizeRel(req.outFile)
  if (!rel) throw new Error(`outFile ${JSON.stringify(req.outFile)} must be relative to the project root, without '..'`)
  const full = safePath(project, rel)
  if (existsSync(full) && !req.overwrite) {
    throw new Error(`audio file "${rel}" already exists (pass overwrite: true or --overwrite to replace it)`)
  }
  const providerId = req.provider ?? DEFAULT_AUDIO_PROVIDER
  const resolved = resolveAudioApiKey(providerId, req.apiKey)
  const result = await generateAudio(
    {
      prompt: req.prompt,
      kind: req.kind,
      provider: providerId,
      ...(req.durationSec !== undefined ? { durationSec: req.durationSec } : {}),
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
      ...(req.sampleRate !== undefined ? { sampleRate: req.sampleRate } : {}),
      ...(req.voice !== undefined ? { voice: req.voice } : {}),
      ...(req.model !== undefined ? { model: req.model } : {}),
    },
    {
      ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
      ...(req.baseUrl ? { baseUrl: req.baseUrl } : {}),
    },
    opts,
  )
  await writeBytesAtomic(full, result.bytes)
  return {
    file: rel,
    absPath: full,
    bytes: result.bytes.byteLength,
    mimeType: result.mimeType,
    ext: result.ext,
    durationSec: result.durationSec,
    sampleRate: result.sampleRate,
    channels: result.channels,
    provider: result.provider,
    ...(result.model ? { model: result.model } : {}),
    ...(result.preset ? { preset: result.preset } : {}),
  }
}
