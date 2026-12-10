/**
 * ElevenLabs Audio provider adapter (Sound Generation for SFX and Text-to-Speech for VO).
 */
import type { AudioGenerateOptions, AudioGenerateRequest, AudioGenerateResult, AudioProvider, AudioProviderAuth } from "./types"

export const ELEVENLABS_PROVIDER_ID = "elevenlabs"
export const DEFAULT_ELEVENLABS_BASE_URL = "https://api.elevenlabs.io/v1"
export const DEFAULT_ELEVENLABS_VOICE = "21m00Tcm4TlvDq8ikWAM"
export const DEFAULT_ELEVENLABS_TTS_MODEL = "eleven_multilingual_v2"

function mimeToExt(mimeType: string): "wav" | "mp3" | "ogg" {
  const lower = mimeType.toLowerCase()
  if (lower.includes("wav")) return "wav"
  if (lower.includes("ogg")) return "ogg"
  return "mp3"
}

export const elevenLabsAudioProvider: AudioProvider = {
  id: ELEVENLABS_PROVIDER_ID,
  label: "ElevenLabs (Sound Generation & TTS)",
  supportedKinds: ["sfx", "vo"],
  envKeys: ["ELEVENLABS_API_KEY"],
  offline: false,
  defaultModel: DEFAULT_ELEVENLABS_TTS_MODEL,
  async generate(
    req: AudioGenerateRequest,
    auth: AudioProviderAuth = {},
    opts: AudioGenerateOptions = {},
  ): Promise<AudioGenerateResult> {
    if (!req.prompt.trim()) {
      throw new Error("Audio prompt cannot be empty.")
    }
    if (req.kind === "music") {
      throw new Error('Provider "elevenlabs" supports "sfx" and "vo", not "music".')
    }
    const apiKey = auth.apiKey?.trim() || process.env.ELEVENLABS_API_KEY?.trim()
    if (!apiKey) {
      throw new Error("ElevenLabs audio requires ELEVENLABS_API_KEY (or an explicit apiKey).")
    }
    const fetchFn = opts.fetch ?? globalThis.fetch
    if (!fetchFn) {
      throw new Error("No fetch implementation available for ElevenLabs audio.")
    }
    const baseUrl = (auth.baseUrl?.trim() || DEFAULT_ELEVENLABS_BASE_URL).replace(/\/+$/, "")

    let url: string
    let body: Record<string, unknown>
    let model: string | undefined

    if (req.kind === "sfx") {
      url = `${baseUrl}/sound-generation`
      body = {
        text: req.prompt.trim(),
        ...(req.durationSec !== undefined ? { duration_seconds: req.durationSec } : {}),
      }
    } else {
      const voiceId = req.voice?.trim() || DEFAULT_ELEVENLABS_VOICE
      model = req.model?.trim() || DEFAULT_ELEVENLABS_TTS_MODEL
      url = `${baseUrl}/text-to-speech/${encodeURIComponent(voiceId)}`
      body = {
        text: req.prompt.trim(),
        model_id: model,
      }
    }

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort()
      else opts.signal.addEventListener("abort", onAbort, { once: true })
    }
    const timeoutMs = opts.timeoutMs ?? 60_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    try {
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!res.ok) {
        const detail = await res.text().catch(() => "")
        throw new Error(`ElevenLabs HTTP ${res.status}${detail.trim() ? `: ${detail.trim().slice(0, 300)}` : ""}`)
      }
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength === 0) {
        throw new Error("ElevenLabs returned an empty audio payload.")
      }
      const rawMime = res.headers.get("content-type")?.split(";")[0]?.trim() || "audio/mpeg"
      return {
        bytes,
        mimeType: rawMime,
        ext: mimeToExt(rawMime),
        durationSec: req.durationSec ?? 0,
        sampleRate: req.sampleRate ?? 44_100,
        channels: 1,
        provider: ELEVENLABS_PROVIDER_ID,
        ...(model ? { model } : {}),
      }
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener("abort", onAbort)
    }
  },
}
