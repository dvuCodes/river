/**
 * Zero-dependency deterministic 16-bit 44.1 kHz PCM WAV synthesizer for offline game SFX and ambient loops.
 */
import { mulberry32 } from "@river/core"
import type { AudioGenerateRequest, AudioGenerateResult, AudioKind, AudioProvider } from "./types"

export const PROCEDURAL_SAMPLE_RATE = 44_100
export const PROCEDURAL_PROVIDER_ID = "procedural-wav"

export type ProceduralPreset =
  | "coin"
  | "jump"
  | "hit"
  | "laser"
  | "ui-click"
  | "footstep"
  | "ambient"
  | "tone"

function fnv1a(text: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

export function detectProceduralPreset(prompt: string, kind: AudioKind): ProceduralPreset {
  const lower = prompt.toLowerCase()
  if (kind === "music" || /\b(ambient|drone|pad|hum|music|chord|loop|atmosphere|windscape)\b/.test(lower)) return "ambient"
  if (/\b(coin|chime|pickup|bell|ring|bling|sparkle|collect|ding|reward|powerup)\b/.test(lower)) return "coin"
  if (/\b(jump|whoosh|swoosh|dash|leap|hop|wind|swipe|swing)\b/.test(lower)) return "jump"
  if (/\b(hit|thud|impact|punch|slam|boom|explosion|crash|damage|hurt|knock)\b/.test(lower)) return "hit"
  if (/\b(laser|zap|pew|beam|plasma|shoot|blaster|phaser|spark)\b/.test(lower)) return "laser"
  if (/\b(click|ui|button|tick|select|menu|confirm|toggle|hover|pip|blip)\b/.test(lower)) return "ui-click"
  if (/\b(footstep|step|walk|gravel|boot|tap|run|pat|paws)\b/.test(lower)) return "footstep"
  return "tone"
}

function defaultDurationFor(preset: ProceduralPreset, kind: AudioKind): number {
  if (kind === "music" || preset === "ambient") return 1.8
  switch (preset) {
    case "ui-click":
      return 0.12
    case "footstep":
      return 0.18
    case "hit":
      return 0.3
    case "laser":
      return 0.35
    case "jump":
      return 0.38
    case "coin":
      return 0.45
    default:
      return 0.4
  }
}

/** Encode mono float samples in [-1, 1] into a standard 44-byte RIFF/WAVE 16-bit PCM buffer. */
export function encodeWavPcm16(samples: Float32Array, sampleRate = PROCEDURAL_SAMPLE_RATE): Uint8Array {
  const channels = 1
  const bitsPerSample = 16
  const bytesPerSample = bitsPerSample / 8
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeAscii(0, "RIFF")
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true) // PCM fmt chunk length
  view.setUint16(20, 1, true) // audio format = 1 (PCM)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * bytesPerSample, true)
  view.setUint16(32, channels * bytesPerSample, true)
  view.setUint16(34, bitsPerSample, true)
  writeAscii(36, "data")
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!))
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    view.setInt16(offset, Math.max(-32768, Math.min(32767, int16)), true)
    offset += 2
  }
  return new Uint8Array(buffer)
}

function synthesizeSamples(
  preset: ProceduralPreset,
  durationSec: number,
  sampleRate: number,
  seed: number,
): Float32Array {
  const total = Math.max(1, Math.round(durationSec * sampleRate))
  const out = new Float32Array(total)
  const rand = mulberry32(seed >>> 0)
  const noise = () => rand() * 2 - 1
  const twoPi = Math.PI * 2
  // Slight deterministic pitch detune per seed so different seeds produce distinct variations.
  const pitchFactor = 0.92 + rand() * 0.16

  let phase = 0
  let phase2 = 0
  let lp = 0
  let lp2 = 0

  for (let i = 0; i < total; i++) {
    const t = i / sampleRate
    const u = i / total
    // Short 4ms fade-in/out edge guard to eliminate DC clicks.
    const fadeIn = Math.min(1, t / 0.004)
    const fadeOut = Math.min(1, (durationSec - t) / 0.008)
    const edge = fadeIn * fadeOut

    let sample = 0

    switch (preset) {
      case "coin": {
        const split = Math.min(0.085, durationSec * 0.24)
        const baseFreq = (t < split ? 987.77 : 1318.51) * pitchFactor // B5 -> E6
        phase += (twoPi * baseFreq) / sampleRate
        phase2 += (twoPi * baseFreq * 2.0) / sampleRate
        const env = Math.exp(-t * (4.8 / Math.max(0.2, durationSec)))
        sample = (Math.sin(phase) * 0.72 + Math.sin(phase2) * 0.22 + Math.sin(phase * 3) * 0.06) * env * 0.78
        break
      }
      case "jump": {
        const f = (210 + 540 * Math.pow(u, 0.75)) * pitchFactor
        phase += (twoPi * f) / sampleRate
        const n = noise()
        lp = lp + 0.18 * (n - lp)
        const env = Math.sin(Math.min(1, u * 1.15) * Math.PI) * Math.exp(-u * 1.2)
        sample = (Math.sin(phase) * 0.6 + lp * 0.35) * env * 0.78
        break
      }
      case "hit": {
        const f = (145 * Math.exp(-u * 4.5) + 38) * pitchFactor
        phase += (twoPi * f) / sampleRate
        const n = noise()
        lp = lp + 0.28 * (n - lp)
        const bodyEnv = Math.exp(-u * 6.5)
        const crackEnv = Math.exp(-u * 18)
        sample = (Math.sin(phase) * bodyEnv * 0.78 + lp * crackEnv * 0.45) * 0.9
        break
      }
      case "laser": {
        const f = (1450 * Math.exp(-u * 3.8) + 150) * pitchFactor
        const fm = Math.sin(t * twoPi * 42) * 45
        phase += (twoPi * (f + fm)) / sampleRate
        // Soft-clipped saw + sine blend
        const saw = 2 * ((phase / twoPi) % 1) - 1
        const env = Math.exp(-u * 3.2)
        sample = (Math.sin(phase) * 0.55 + saw * 0.35) * env * 0.72
        break
      }
      case "ui-click": {
        const f1 = 1850 * pitchFactor
        const f2 = 620 * pitchFactor
        phase += (twoPi * f1) / sampleRate
        phase2 += (twoPi * f2) / sampleRate
        const envFast = Math.exp(-t * 95)
        const envBody = Math.exp(-t * 36)
        sample = (Math.sin(phase) * envFast * 0.6 + Math.sin(phase2) * envBody * 0.45 + noise() * envFast * 0.18) * 0.75
        break
      }
      case "footstep": {
        const f = (95 * Math.exp(-u * 6) + 45) * pitchFactor
        phase += (twoPi * f) / sampleRate
        const n = noise()
        lp = lp + 0.22 * (n - lp)
        lp2 = lp2 + 0.06 * (lp - lp2)
        const band = lp - lp2
        const env = Math.exp(-u * 9.5)
        sample = (band * 0.85 + Math.sin(phase) * 0.45) * env * 0.85
        break
      }
      case "ambient": {
        const root = 220 * pitchFactor // A3 triad
        const lfo = 0.75 + 0.25 * Math.sin(twoPi * 0.45 * t)
        const f1 = root
        const f2 = root * 1.25 // major third
        const f3 = root * 1.5 // fifth
        phase += (twoPi * f1) / sampleRate
        phase2 += (twoPi * f2) / sampleRate
        const fade = Math.min(1, u / 0.18) * Math.min(1, (1 - u) / 0.22)
        const n = noise()
        lp = lp + 0.02 * (n - lp)
        sample =
          (Math.sin(phase) * 0.42 +
            Math.sin(phase2) * 0.28 +
            Math.sin(twoPi * f3 * t) * 0.22 +
            lp * 0.12) *
          lfo *
          fade *
          0.68
        break
      }
      case "tone": {
        const base = (330 + (seed % 5) * 55) * pitchFactor
        phase += (twoPi * base) / sampleRate
        phase2 += (twoPi * base * 1.5) / sampleRate
        const env = Math.exp(-u * 4.2)
        sample = (Math.sin(phase) * 0.65 + Math.sin(phase2) * 0.25) * env * 0.72
        break
      }
    }

    out[i] = Math.max(-1, Math.min(1, sample * edge))
  }

  return out
}

export const proceduralWavAudioProvider: AudioProvider = {
  id: PROCEDURAL_PROVIDER_ID,
  label: "Procedural WAV Synthesizer (Offline)",
  supportedKinds: ["sfx", "music"],
  envKeys: [],
  offline: true,
  async generate(req: AudioGenerateRequest): Promise<AudioGenerateResult> {
    if (!req.prompt.trim()) {
      throw new Error("Audio prompt cannot be empty.")
    }
    if (req.kind === "vo") {
      throw new Error('Provider "procedural-wav" supports "sfx" and "music", not "vo". Use a TTS provider such as "elevenlabs".')
    }
    const preset = detectProceduralPreset(req.prompt, req.kind)
    const rawDuration = req.durationSec ?? defaultDurationFor(preset, req.kind)
    if (!Number.isFinite(rawDuration) || rawDuration < 0.05 || rawDuration > 15) {
      throw new Error(`durationSec must be between 0.05 and 15 seconds (got ${String(rawDuration)}).`)
    }
    const sampleRate = req.sampleRate ?? PROCEDURAL_SAMPLE_RATE
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
      throw new Error(`sampleRate must be an integer between 8000 and 96000 (got ${String(sampleRate)}).`)
    }
    const seed = ((req.seed ?? 1) ^ fnv1a(`${req.kind}:${req.prompt.trim().toLowerCase()}`)) >>> 0
    const samples = synthesizeSamples(preset, rawDuration, sampleRate, seed)
    const bytes = encodeWavPcm16(samples, sampleRate)
    return {
      bytes,
      mimeType: "audio/wav",
      ext: "wav",
      durationSec: samples.length / sampleRate,
      sampleRate,
      channels: 1,
      provider: PROCEDURAL_PROVIDER_ID,
      preset,
    }
  },
}
