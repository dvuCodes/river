/**
 * Spectrogram-to-audio SFX generator ("Paint the sound").
 * Prompts Nano Banana 3 to paint a magnitude spectrogram on pure black (80 Hz–14 kHz),
 * then reconstructs 16-bit PCM WAV audio in pure TypeScript using radix-2 FFT/IFFT
 * and Griffin-Lim phase reconstruction with zero external audio dependencies.
 */
import { readFile } from "node:fs/promises"
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_PROVIDER,
  assertAssetTargetPath,
  cropRgba,
  decodePng,
  loadProject,
  mulberry32,
  safePath,
  type RgbaImage,
} from "@river/core"
import { generateImage, resolveImageApiKey, type ImageGenerateInput, type ImageGenerateOutput, type ImageProviderAuth } from "../image/index"
import { assertSafeProjectFile, fileExists, writeFileAtomic } from "../pipeline-utils"
import { encodeWavPcm16, PROCEDURAL_SAMPLE_RATE } from "./procedural"
import type { AudioGenerateOptions, AudioGenerateRequest, AudioGenerateResult, AudioProvider, AudioProviderAuth } from "./types"

export const SPECTROGRAM_PROVIDER_ID = "gemini-spectrogram"
export const DEFAULT_SPECTROGRAM_MIN_HZ = 80
export const DEFAULT_SPECTROGRAM_MAX_HZ = 14_000
export const DEFAULT_SPECTROGRAM_FFT_SIZE = 1024

export interface SpectrogramDecodeOptions {
  /** Target output duration in seconds (default `0.6`). */
  durationSec?: number
  /** Output PCM sample rate in Hz (default `44100`). */
  sampleRate?: number
  /** Lowest frequency at the bottom row of the spectrogram (default `80` Hz). */
  minFreqHz?: number
  /** Highest frequency at the top row of the spectrogram (default `14000` Hz). */
  maxFreqHz?: number
  /** Vertical frequency mapping: logarithmic octaves (default `"log"`) or `"linear"`. */
  scale?: "log" | "linear"
  /** STFT FFT size (power of 2, default `1024`). */
  fftSize?: number
  /** Griffin-Lim phase reconstruction iterations (default `20`). */
  griffinLimIters?: number
  /** Brightness floor [0..1] below which pixels map to silence (default `0.04`). */
  noiseFloor?: number
  /** Gamma curve mapping pixel brightness to linear spectral amplitude (default `2.0`). */
  gamma?: number
  /** Deterministic seed for initial phase estimation (default `1337`). */
  seed?: number
  /**
   * Optional normalized vertical crop `[yStartFrac, yEndFrac]` in `[0..1]`,
   * e.g. `{ yStartFrac: 0.75, yEndFrac: 1.0 }` to extract the bottom-quarter spectrogram from a combined FX+sound painting.
   */
  cropRegion?: { yStartFrac: number; yEndFrac: number }
}

export interface SpectrogramWavResult {
  wavBytes: Uint8Array
  samples: Float32Array
  durationSec: number
  sampleRate: number
  channels: 1
}

/** In-place iterative Cooley-Tukey radix-2 FFT / IFFT. `re` and `im` lengths must be an identical power of 2. */
export function fftRadix2(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length
  if (n === 0 || (n & (n - 1)) !== 0 || im.length !== n) {
    throw new Error(`river: fftRadix2 requires equal power-of-2 buffers (got ${re.length}/${im.length})`)
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >>> 1
    while ((j & bit) !== 0) {
      j ^= bit
      bit >>>= 1
    }
    j ^= bit
    if (i < j) {
      const tr = re[i]!
      re[i] = re[j]!
      re[j] = tr
      const ti = im[i]!
      im[i] = im[j]!
      im[j] = ti
    }
  }

  const sign = inverse ? 1 : -1
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >>> 1
    const ang = (sign * 2 * Math.PI) / len
    const wLenR = Math.cos(ang)
    const wLenI = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wr = 1
      let wi = 0
      for (let j = 0; j < half; j++) {
        const uR = re[i + j]!
        const uI = im[i + j]!
        const vR = re[i + j + half]! * wr - im[i + j + half]! * wi
        const vI = re[i + j + half]! * wi + im[i + j + half]! * wr
        re[i + j] = uR + vR
        im[i + j] = uI + vI
        re[i + j + half] = uR - vR
        im[i + j + half] = uI - vI
        const nextWr = wr * wLenR - wi * wLenI
        wi = wr * wLenI + wi * wLenR
        wr = nextWr
      }
    }
  }

  if (inverse) {
    const invN = 1 / n
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! * invN
      im[i] = im[i]! * invN
    }
  }
}

function sampleSpectrogramIntensity(img: RgbaImage, fx: number, fy: number): number {
  const x = Math.max(0, Math.min(img.width - 1, fx))
  const y = Math.max(0, Math.min(img.height - 1, fy))
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(img.width - 1, x0 + 1)
  const y1 = Math.min(img.height - 1, y0 + 1)
  const tx = x - x0
  const ty = y - y0

  const energyAt = (px: number, py: number): number => {
    const off = (py * img.width + px) * 4
    const r = img.data[off]! / 255
    const g = img.data[off + 1]! / 255
    const b = img.data[off + 2]! / 255
    const a = img.data[off + 3]! / 255
    // Blend perceptual luminance and max channel so saturated magenta/cyan ribbons carry full amplitude.
    const luma = 0.299 * r + 0.587 * g + 0.114 * b
    const peak = Math.max(r, g, b)
    return (0.45 * luma + 0.55 * peak) * a
  }

  const v00 = energyAt(x0, y0)
  const v10 = energyAt(x1, y0)
  const v01 = energyAt(x0, y1)
  const v11 = energyAt(x1, y1)
  const top = v00 + (v10 - v00) * tx
  const bot = v01 + (v11 - v01) * tx
  return top + (bot - top) * ty
}

function requireFiniteInRange(value: number, min: number, max: number, name: string): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`river: spectrogram ${name} must be a finite number in [${min}, ${max}] (got ${String(value)})`)
  }
  return value
}

/** Reconstruct mono PCM float samples in `[-1, 1]` from a painted spectrogram RGBA image via Griffin-Lim. */
export function spectrogramRgbaToSamples(rawImg: RgbaImage, opts: SpectrogramDecodeOptions = {}): Float32Array {
  const durationSec = requireFiniteInRange(opts.durationSec ?? 0.6, 0.05, 30, "durationSec")
  const sampleRate = Math.round(requireFiniteInRange(opts.sampleRate ?? PROCEDURAL_SAMPLE_RATE, 8_000, 96_000, "sampleRate"))
  const minFreqHz = requireFiniteInRange(opts.minFreqHz ?? DEFAULT_SPECTROGRAM_MIN_HZ, 20, sampleRate * 0.48, "minFreqHz")
  const nyquistCap = sampleRate * 0.49
  const rawMaxFreq = opts.maxFreqHz !== undefined
    ? requireFiniteInRange(opts.maxFreqHz, 20, 48_000, "maxFreqHz")
    : Math.min(DEFAULT_SPECTROGRAM_MAX_HZ, nyquistCap)
  const maxFreqHz = Math.min(rawMaxFreq, nyquistCap)
  if (maxFreqHz <= minFreqHz) {
    throw new Error(`river: spectrogram maxFreqHz (${rawMaxFreq}) must exceed minFreqHz (${minFreqHz})`)
  }
  const scale = opts.scale ?? "log"
  const fftSize = opts.fftSize ?? DEFAULT_SPECTROGRAM_FFT_SIZE
  if (!Number.isInteger(fftSize) || fftSize < 128 || (fftSize & (fftSize - 1)) !== 0) {
    throw new Error(`river: spectrogram fftSize must be a power of 2 >= 128 (got ${String(fftSize)})`)
  }
  const hopSize = fftSize >>> 2
  const iters = Math.round(requireFiniteInRange(opts.griffinLimIters ?? 20, 1, 80, "griffinLimIters"))
  const noiseFloor = requireFiniteInRange(opts.noiseFloor ?? 0.04, 0, 0.9, "noiseFloor")
  const gamma = requireFiniteInRange(opts.gamma ?? 2.0, 0.5, 4, "gamma")
  if (opts.seed !== undefined && !Number.isFinite(opts.seed)) {
    throw new Error(`river: spectrogram seed must be a finite number (got ${String(opts.seed)})`)
  }

  let img = rawImg
  if (opts.cropRegion) {
    const y0 = Math.max(0, Math.min(rawImg.height - 1, Math.floor(rawImg.height * opts.cropRegion.yStartFrac)))
    const y1 = Math.max(y0 + 1, Math.min(rawImg.height, Math.ceil(rawImg.height * opts.cropRegion.yEndFrac)))
    img = cropRgba(rawImg, 0, y0, rawImg.width, y1 - y0)
  }

  const totalSamples = Math.max(fftSize, Math.round(durationSec * sampleRate))
  const numFrames = Math.max(1, Math.floor((totalSamples - fftSize) / hopSize) + 1)
  const halfBins = (fftSize >>> 1) + 1

  // Precompute Hann window
  const win = new Float64Array(fftSize)
  for (let n = 0; n < fftSize; n++) {
    win[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / fftSize))
  }

  // Build target magnitude matrix [numFrames x halfBins]
  const mags = new Float64Array(numFrames * halfBins)
  const logMin = Math.log(minFreqHz)
  const logSpan = Math.log(maxFreqHz) - logMin
  const linSpan = maxFreqHz - minFreqHz

  for (let k = 1; k < halfBins; k++) {
    const freq = (k * sampleRate) / fftSize
    if (freq < minFreqHz || freq > maxFreqHz) continue
    const u = scale === "log" ? (Math.log(freq) - logMin) / logSpan : (freq - minFreqHz) / linSpan
    const fy = (1 - Math.max(0, Math.min(1, u))) * (img.height - 1)
    for (let f = 0; f < numFrames; f++) {
      const fx = numFrames > 1 ? (f / (numFrames - 1)) * (img.width - 1) : (img.width - 1) * 0.5
      const raw = sampleSpectrogramIntensity(img, fx, fy)
      const norm = raw > noiseFloor ? (raw - noiseFloor) / (1 - noiseFloor) : 0
      mags[f * halfBins + k] = norm > 0 ? Math.pow(norm, gamma) : 0
    }
  }

  // Seed deterministic initial phases
  const rand = mulberry32((opts.seed ?? 1337) >>> 0)
  const phases = new Float64Array(numFrames * halfBins)
  for (let i = 0; i < phases.length; i++) {
    phases[i] = rand() * Math.PI * 2
  }

  const re = new Float64Array(fftSize)
  const im = new Float64Array(fftSize)
  const signal = new Float64Array(totalSamples)
  const winSum = new Float64Array(totalSamples)

  for (let iter = 0; iter < iters; iter++) {
    signal.fill(0)
    winSum.fill(0)

    // Inverse STFT with overlap-add
    for (let f = 0; f < numFrames; f++) {
      const base = f * halfBins
      re[0] = 0
      im[0] = 0
      for (let k = 1; k < halfBins - 1; k++) {
        const mag = mags[base + k]!
        const ph = phases[base + k]!
        const cr = mag * Math.cos(ph)
        const ci = mag * Math.sin(ph)
        re[k] = cr
        im[k] = ci
        // Hermitian symmetry for real-valued time-domain signal
        re[fftSize - k] = cr
        im[fftSize - k] = -ci
      }
      const nyqMag = mags[base + halfBins - 1]!
      re[halfBins - 1] = nyqMag
      im[halfBins - 1] = 0

      fftRadix2(re, im, true)

      const start = f * hopSize
      for (let n = 0; n < fftSize && start + n < totalSamples; n++) {
        const w = win[n]!
        signal[start + n] = signal[start + n]! + re[n]! * w
        winSum[start + n] = winSum[start + n]! + w * w
      }
    }

    for (let n = 0; n < totalSamples; n++) {
      if (winSum[n]! > 1e-8) {
        signal[n] = signal[n]! / winSum[n]!
      }
    }

    // Forward STFT to refine phases (skip on final iteration)
    if (iter < iters - 1) {
      for (let f = 0; f < numFrames; f++) {
        const start = f * hopSize
        for (let n = 0; n < fftSize; n++) {
          re[n] = start + n < totalSamples ? signal[start + n]! * win[n]! : 0
          im[n] = 0
        }
        fftRadix2(re, im, false)
        const base = f * halfBins
        for (let k = 1; k < halfBins; k++) {
          phases[base + k] = Math.atan2(im[k]!, re[k]!)
        }
      }
    }
  }

  // Peak normalize + short edge fade to avoid clicks
  let peak = 0
  for (let n = 0; n < totalSamples; n++) {
    const a = Math.abs(signal[n]!)
    if (a > peak) peak = a
  }
  const gain = peak > 1e-9 ? 0.92 / peak : 0
  const fadeInSamples = Math.min(totalSamples >>> 2, Math.round(sampleRate * 0.004))
  const fadeOutSamples = Math.min(totalSamples >>> 2, Math.round(sampleRate * 0.008))

  const out = new Float32Array(totalSamples)
  for (let n = 0; n < totalSamples; n++) {
    let env = 1
    if (n < fadeInSamples) env *= n / Math.max(1, fadeInSamples)
    if (n > totalSamples - fadeOutSamples) env *= (totalSamples - n) / Math.max(1, fadeOutSamples)
    out[n] = signal[n]! * gain * env
  }
  return out
}

/** Decode a painted spectrogram PNG directly into a 16-bit mono PCM WAV buffer. */
export function spectrogramPngToWav(pngBytes: Uint8Array, opts: SpectrogramDecodeOptions = {}): SpectrogramWavResult {
  const sampleRate = Math.round(requireFiniteInRange(opts.sampleRate ?? PROCEDURAL_SAMPLE_RATE, 8_000, 96_000, "sampleRate"))
  const durationSec = requireFiniteInRange(opts.durationSec ?? 0.6, 0.05, 30, "durationSec")
  const img = decodePng(pngBytes)
  const samples = spectrogramRgbaToSamples(img, { ...opts, sampleRate, durationSec })
  const wavBytes = encodeWavPcm16(samples, sampleRate)
  return {
    wavBytes,
    samples,
    durationSec: samples.length / sampleRate,
    sampleRate,
    channels: 1,
  }
}

export function buildSpectrogramPrompt(opts: {
  description: string
  durationSec: number
  minFreqHz?: number
  maxFreqHz?: number
}): string {
  const minHz = opts.minFreqHz ?? DEFAULT_SPECTROGRAM_MIN_HZ
  const maxHz = opts.maxFreqHz ?? DEFAULT_SPECTROGRAM_MAX_HZ
  return [
    "Render a crisp magnitude spectrogram on a pure solid black (#000000) background with NO axes, NO text labels, NO grid lines, NO borders, and NO numbers.",
    `Time runs left to right across the full image width (${opts.durationSec.toFixed(2)} seconds).`,
    `Frequency runs logarithmically bottom to top from ${minHz} Hz at the bottom edge to ${(maxHz / 1000).toFixed(1)} kHz at the top edge.`,
    "Brightness represents acoustic loudness: pure black = silence, bright white/magenta/cyan strokes = loud energy, thin horizontal ribbons = sustained tones, vertical streaks = sharp transient cracks/impacts, scattered dots = high-frequency sparkles.",
    `Sound design:\n${opts.description.trim()}`,
  ].join("\n")
}

export interface SpectrogramProviderDeps {
  generate?: (
    req: ImageGenerateInput & { provider?: string },
    auth: ImageProviderAuth,
    opts?: { signal?: AbortSignal },
  ) => Promise<ImageGenerateOutput>
}

export function createGeminiSpectrogramAudioProvider(deps: SpectrogramProviderDeps = {}): AudioProvider {
  return {
    id: SPECTROGRAM_PROVIDER_ID,
    label: "Nano Banana 3 Spectrogram SFX (painted audio)",
    supportedKinds: ["sfx", "music"],
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    offline: false,
    defaultModel: DEFAULT_IMAGE_MODEL,

    async generate(
      req: AudioGenerateRequest,
      auth: AudioProviderAuth = {},
      opts?: AudioGenerateOptions,
    ): Promise<AudioGenerateResult> {
      const durationSec = Math.max(0.1, Math.min(12, req.durationSec ?? (req.kind === "music" ? 2.4 : 0.6)))
      const sampleRate = Math.max(8_000, Math.min(96_000, Math.round(req.sampleRate ?? PROCEDURAL_SAMPLE_RATE)))
      const resolved = resolveImageApiKey(DEFAULT_IMAGE_PROVIDER, auth.apiKey)
      if (!deps.generate && !resolved.apiKey) {
        throw new Error(
          `river: no API key configured for ${SPECTROGRAM_PROVIDER_ID}. Set GEMINI_API_KEY or GOOGLE_API_KEY.`,
        )
      }

      const model = req.model?.trim() || DEFAULT_IMAGE_MODEL
      const prompt = buildSpectrogramPrompt({
        description: req.prompt,
        durationSec,
      })

      const genFn = deps.generate ?? ((r, a, o) => generateImage(r, a, o))
      const imgOut = await genFn(
        {
          provider: DEFAULT_IMAGE_PROVIDER,
          model,
          prompt,
          aspectRatio: "16:9",
          size: "1K",
          background: "opaque",
          mimeType: "image/png",
          systemInstruction:
            "You are an audio DSP specialist rendering exact acoustic magnitude spectrograms on pure black (#000000). Never draw text, ticks, or borders.",
        },
        {
          ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
          ...(auth.baseUrl ? { baseUrl: auth.baseUrl } : {}),
        },
        { signal: opts?.signal },
      )

      if (imgOut.mimeType !== "image/png") {
        throw new Error(`river: spectrogram generator expected PNG output, got ${imgOut.mimeType}`)
      }

      const decoded = spectrogramPngToWav(imgOut.bytes, {
        durationSec,
        sampleRate,
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
      })

      return {
        bytes: decoded.wavBytes,
        mimeType: "audio/wav",
        ext: "wav",
        durationSec: decoded.durationSec,
        sampleRate: decoded.sampleRate,
        channels: 1,
        provider: SPECTROGRAM_PROVIDER_ID,
        model: imgOut.model,
        preset: "spectrogram",
      }
    },
  }
}

export const geminiSpectrogramAudioProvider: AudioProvider = createGeminiSpectrogramAudioProvider()

export interface ConvertSpectrogramFileRequest extends SpectrogramDecodeOptions {
  workspaceRoot: string
  /** Project-relative path to the painted spectrogram PNG (or combined FX+spectrogram PNG). */
  spectrogramFile: string
  /** Project-relative output `.wav` path. */
  outFile: string
  /** Set true to crop just the bottom quarter (`75%..100%`) as in combined FX+sound sheets. */
  bottomQuarterOnly?: boolean
  overwrite?: boolean
}

export interface ConvertSpectrogramFileResult {
  file: string
  sourceFile: string
  bytes: number
  durationSec: number
  sampleRate: number
  channels: 1
}

/** Convert an existing painted spectrogram PNG in a River project into a playable 16-bit PCM WAV file. */
export async function convertProjectSpectrogramToWav(
  req: ConvertSpectrogramFileRequest,
): Promise<ConvertSpectrogramFileResult> {
  const project = await loadProject(req.workspaceRoot)
  const srcRel = assertAssetTargetPath(project, req.spectrogramFile, "image/png")
  const outRel = assertSafeProjectFile(project, req.outFile, [".wav"], "WAV output path")
  const srcAbs = safePath(project, srcRel)
  const outAbs = safePath(project, outRel)
  if (!req.overwrite && (await fileExists(outAbs))) {
    throw new Error(`river: ${outRel} already exists; pass --overwrite or overwrite: true to replace it`)
  }
  const pngBytes = await readFile(srcAbs).catch(() => {
    throw new Error(`river: spectrogram PNG ${srcRel} could not be read`)
  })

  const cropRegion = req.cropRegion ?? (req.bottomQuarterOnly ? { yStartFrac: 0.75, yEndFrac: 1 } : undefined)
  const res = spectrogramPngToWav(pngBytes, {
    ...req,
    ...(cropRegion ? { cropRegion } : {}),
  })

  await writeFileAtomic(outAbs, res.wavBytes)

  return {
    file: outRel,
    sourceFile: srcRel,
    bytes: res.wavBytes.byteLength,
    durationSec: res.durationSec,
    sampleRate: res.sampleRate,
    channels: 1,
  }
}
