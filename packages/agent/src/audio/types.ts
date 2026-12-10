export const AUDIO_KINDS = ["sfx", "vo", "music"] as const
export type AudioKind = (typeof AUDIO_KINDS)[number]

export const DEFAULT_AUDIO_PROVIDER = "procedural-wav"

export interface AudioGenerateRequest {
  prompt: string
  kind: AudioKind
  /** Target duration in seconds. */
  durationSec?: number
  /** Deterministic seed for procedural generators. */
  seed?: number
  /** Sample rate in Hz (default 44100). */
  sampleRate?: number
  /** Optional voice id for VO providers (e.g. ElevenLabs). */
  voice?: string
  /** Optional model id for remote providers. */
  model?: string
  /** Provider id override. */
  provider?: string
}

export interface AudioGenerateResult {
  bytes: Uint8Array
  mimeType: string
  ext: "wav" | "mp3" | "ogg"
  durationSec: number
  sampleRate: number
  channels: number
  provider: string
  model?: string
  preset?: string
}

export interface AudioProviderAuth {
  apiKey?: string
  baseUrl?: string
}

export interface AudioGenerateOptions {
  signal?: AbortSignal
  fetch?: typeof fetch
  timeoutMs?: number
}

export interface AudioProviderInfo {
  id: string
  label: string
  supportedKinds: readonly AudioKind[]
  envKeys: readonly string[]
  offline: boolean
  defaultModel?: string
}

export interface AudioProvider extends AudioProviderInfo {
  generate(req: AudioGenerateRequest, auth?: AudioProviderAuth, opts?: AudioGenerateOptions): Promise<AudioGenerateResult>
}

export interface ProjectAudioRequest extends AudioGenerateRequest {
  workspaceRoot: string
  /** Output path relative to project root (e.g. audio/sfx/coin.wav). */
  outFile: string
  apiKey?: string
  baseUrl?: string
  overwrite?: boolean
}

export interface ProjectAudioResult {
  file: string
  absPath: string
  bytes: number
  mimeType: string
  ext: "wav" | "mp3" | "ogg"
  durationSec: number
  sampleRate: number
  channels: number
  provider: string
  model?: string
  preset?: string
}
