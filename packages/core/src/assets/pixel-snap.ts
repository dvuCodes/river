/**
 * Pixel-art grid snapper and perceptual OKLab palette quantizer ("Paint large, then snap").
 * Snaps high-resolution generated paintings onto an exact pixel grid with one color per cell
 * from a shared palette, preserving crisp silhouettes.
 */
import { normalizeHexColor } from "./assets"
import { createRgba, decodePng, encodePng, scaleNearestRgba, type RgbaImage } from "./png"

export const PIXEL_SNAP_SAMPLE_MODES = ["mode", "center", "average"] as const
export type PixelSnapSampleMode = (typeof PIXEL_SNAP_SAMPLE_MODES)[number]

export interface PixelSnapOptions {
  /** Pixel-grid cell size in source pixels (e.g. `4` snaps a 1024×1024 render to 256×256). */
  cellSize?: number
  /** Explicit target pixel-art grid width (overrides `cellSize`). */
  targetWidth?: number
  /** Explicit target pixel-art grid height (overrides `cellSize`). */
  targetHeight?: number
  /** How each grid cell picks its representative color: dominant mode (default), center pixel, or average. */
  sampleMode?: PixelSnapSampleMode
  /** Shared HEX palette to snap every opaque pixel to using perceptual OKLab distance. */
  palette?: readonly string[]
  /** Alpha threshold for crisp binary pixel-art transparency (default `128`; set `0` to preserve soft alpha). */
  alphaThreshold?: number
  /** Nearest-neighbor upscale the snapped grid back to the source dimensions (default `false`). */
  upscaleToSource?: boolean
}

export interface PixelSnapResult {
  image: RgbaImage
  gridWidth: number
  gridHeight: number
  paletteUsed: string[]
}

export interface PixelSnapPngResult {
  bytes: Uint8Array
  width: number
  height: number
  gridWidth: number
  gridHeight: number
  paletteUsed: string[]
}

export function parseHexRgb(hex: string): [number, number, number] {
  const norm = normalizeHexColor(hex)
  if (!norm) throw new Error(`river: invalid HEX color ${JSON.stringify(hex)}`)
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ]
}

export function formatHexRgb(r: number, g: number, b: number): string {
  const to2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
  return `#${to2(r)}${to2(g)}${to2(b)}`
}

function srgbToLinear(c: number): number {
  const x = c / 255
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
}

/** Convert 8-bit sRGB `[0..255]` into perceptual OKLab `[L, a, b]`. */
export function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)

  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

interface PaletteEntry {
  hex: string
  r: number
  g: number
  b: number
  L: number
  a: number
  okB: number
}

function buildPaletteTable(palette?: readonly string[]): PaletteEntry[] {
  if (!palette || palette.length === 0) return []
  const seen = new Set<string>()
  const entries: PaletteEntry[] = []
  for (const raw of palette) {
    const hex = normalizeHexColor(raw)
    if (!hex || seen.has(hex)) continue
    seen.add(hex)
    const [r, g, b] = parseHexRgb(hex)
    const [L, a, okB] = rgbToOklab(r, g, b)
    entries.push({ hex, r, g, b, L, a, okB })
  }
  return entries
}

function nearestPaletteIdx(r: number, g: number, b: number, table: readonly PaletteEntry[]): number {
  const [L, a, okB] = rgbToOklab(r, g, b)
  let bestIdx = 0
  let bestDist = Number.POSITIVE_INFINITY
  for (let i = 0; i < table.length; i++) {
    const entry = table[i]!
    const dL = L - entry.L
    const da = a - entry.a
    const db = okB - entry.okB
    const dist = dL * dL + da * da + db * db
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

function resolveGridDimensions(width: number, height: number, opts: PixelSnapOptions): { gridW: number; gridH: number } {
  if (opts.targetWidth !== undefined || opts.targetHeight !== undefined) {
    const tw = opts.targetWidth
    const th = opts.targetHeight
    if (tw !== undefined && (!Number.isInteger(tw) || tw <= 0)) {
      throw new Error(`river: pixelSnap targetWidth must be a positive integer (got ${String(tw)})`)
    }
    if (th !== undefined && (!Number.isInteger(th) || th <= 0)) {
      throw new Error(`river: pixelSnap targetHeight must be a positive integer (got ${String(th)})`)
    }
    const gridW = tw ?? Math.max(1, Math.round((width * th!) / height))
    const gridH = th ?? Math.max(1, Math.round((height * tw!) / width))
    return { gridW, gridH }
  }
  if (opts.cellSize !== undefined) {
    if (!Number.isFinite(opts.cellSize) || opts.cellSize <= 0) {
      throw new Error(`river: pixelSnap cellSize must be > 0 (got ${String(opts.cellSize)})`)
    }
    return {
      gridW: Math.max(1, Math.round(width / opts.cellSize)),
      gridH: Math.max(1, Math.round(height / opts.cellSize)),
    }
  }
  return { gridW: width, gridH: height }
}

/** Snap an RGBA image to a crisp pixel-art grid and optional shared HEX palette. */
export function pixelSnapRgba(img: RgbaImage, opts: PixelSnapOptions = {}): PixelSnapResult {
  const sampleMode: PixelSnapSampleMode = opts.sampleMode ?? "mode"
  const alphaThreshold = opts.alphaThreshold ?? 128
  if (!Number.isFinite(alphaThreshold) || alphaThreshold < 0 || alphaThreshold > 255) {
    throw new Error(`river: pixelSnap alphaThreshold must be 0..255 (got ${String(alphaThreshold)})`)
  }
  const { gridW, gridH } = resolveGridDimensions(img.width, img.height, opts)
  const paletteTable = buildPaletteTable(opts.palette)
  const snapped = createRgba(gridW, gridH)
  const usedHex = new Set<string>()

  const src = img.data
  const w = img.width
  const h = img.height
  const votes = paletteTable.length > 0 ? new Uint32Array(paletteTable.length) : undefined

  for (let gy = 0; gy < gridH; gy++) {
    const y0 = Math.floor((gy * h) / gridH)
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * h) / gridH))
    const cy = Math.min(h - 1, Math.floor((y0 + y1) / 2))

    for (let gx = 0; gx < gridW; gx++) {
      const x0 = Math.floor((gx * w) / gridW)
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * w) / gridW))
      const cx = Math.min(w - 1, Math.floor((x0 + x1) / 2))
      const dOff = (gy * gridW + gx) * 4

      if (sampleMode === "center") {
        const cOff = (cy * w + cx) * 4
        const ca = src[cOff + 3]!
        if (alphaThreshold > 0 && ca < alphaThreshold) continue
        let r = src[cOff]!
        let g = src[cOff + 1]!
        let b = src[cOff + 2]!
        const a = alphaThreshold > 0 ? 255 : ca
        if (paletteTable.length > 0) {
          const entry = paletteTable[nearestPaletteIdx(r, g, b, paletteTable)]!
          r = entry.r
          g = entry.g
          b = entry.b
        }
        snapped.data[dOff] = r
        snapped.data[dOff + 1] = g
        snapped.data[dOff + 2] = b
        snapped.data[dOff + 3] = a
        if (a > 0) usedHex.add(formatHexRgb(r, g, b))
        continue
      }

      const cellCount = (y1 - y0) * (x1 - x0)
      let opaqueCount = 0
      let sumR = 0
      let sumG = 0
      let sumB = 0
      let sumA = 0

      if (sampleMode === "mode" && votes) {
        votes.fill(0)
      }
      // 5-bit RGB bucket map used when sampleMode === "mode" without an explicit palette.
      let buckets: Map<number, { count: number; r: number; g: number; b: number }> | undefined
      if (sampleMode === "mode" && !votes) {
        buckets = new Map()
      }

      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const off = (sy * w + sx) * 4
          const a = src[off + 3]!
          sumA += a
          if (alphaThreshold > 0 ? a < alphaThreshold : a === 0) continue
          opaqueCount++
          const r = src[off]!
          const g = src[off + 1]!
          const b = src[off + 2]!
          if (sampleMode === "average") {
            sumR += r
            sumG += g
            sumB += b
          } else if (votes) {
            const pIdx = nearestPaletteIdx(r, g, b, paletteTable)
            votes[pIdx] = votes[pIdx]! + 1
          } else if (buckets) {
            const key = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3)
            const prev = buckets.get(key)
            if (prev) {
              prev.count++
              prev.r += r
              prev.g += g
              prev.b += b
            } else {
              buckets.set(key, { count: 1, r, g, b })
            }
          }
        }
      }

      if (opaqueCount === 0 || (alphaThreshold > 0 && opaqueCount * 2 < cellCount)) {
        continue
      }

      const outA = alphaThreshold > 0 ? 255 : Math.round(sumA / cellCount)
      let outR = 0
      let outG = 0
      let outB = 0

      if (sampleMode === "average") {
        outR = Math.round(sumR / opaqueCount)
        outG = Math.round(sumG / opaqueCount)
        outB = Math.round(sumB / opaqueCount)
        if (paletteTable.length > 0) {
          const entry = paletteTable[nearestPaletteIdx(outR, outG, outB, paletteTable)]!
          outR = entry.r
          outG = entry.g
          outB = entry.b
        }
      } else if (votes) {
        let bestIdx = 0
        let bestCount = -1
        for (let i = 0; i < votes.length; i++) {
          if (votes[i]! > bestCount) {
            bestCount = votes[i]!
            bestIdx = i
          }
        }
        const entry = paletteTable[bestIdx]!
        outR = entry.r
        outG = entry.g
        outB = entry.b
      } else if (buckets) {
        let best = { count: -1, r: 0, g: 0, b: 0 }
        for (const bucket of buckets.values()) {
          if (bucket.count > best.count) best = bucket
        }
        outR = Math.round(best.r / best.count)
        outG = Math.round(best.g / best.count)
        outB = Math.round(best.b / best.count)
      }

      snapped.data[dOff] = outR
      snapped.data[dOff + 1] = outG
      snapped.data[dOff + 2] = outB
      snapped.data[dOff + 3] = outA
      if (outA > 0) usedHex.add(formatHexRgb(outR, outG, outB))
    }
  }

  const finalImage = opts.upscaleToSource ? scaleNearestRgba(snapped, w, h) : snapped
  return {
    image: finalImage,
    gridWidth: gridW,
    gridHeight: gridH,
    paletteUsed: [...usedHex].sort(),
  }
}

/** Decode a PNG, snap it to a pixel grid + optional palette, and re-encode as RGBA PNG. */
export function pixelSnapPng(bytes: Uint8Array, opts: PixelSnapOptions = {}): PixelSnapPngResult {
  const decoded = decodePng(bytes)
  const snapped = pixelSnapRgba(decoded, opts)
  const outBytes = encodePng(snapped.image)
  return {
    bytes: outBytes,
    width: snapped.image.width,
    height: snapped.image.height,
    gridWidth: snapped.gridWidth,
    gridHeight: snapped.gridHeight,
    paletteUsed: snapped.paletteUsed,
  }
}
