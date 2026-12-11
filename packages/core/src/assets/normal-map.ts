/**
 * Tangent-space normal map post-processing for 2D game lighting ("Ask for a normal map").
 * Re-normalizes RGB vectors into valid unit tangent-space normals (neutral flat = #8080FF)
 * and optionally transfers the exact alpha silhouette from the source albedo sprite.
 */
import { createRgba, decodePng, encodePng, scaleNearestRgba, type RgbaImage } from "./png"

export interface NormalMapPostProcessOptions {
  /** Multiplier for XY slope strength before renormalization (default `1.0`). */
  strength?: number
  /** Flip the green (Y) channel between OpenGL (+Y up, Godot default) and DirectX (-Y up) conventions. */
  flipY?: boolean
  /** Alpha threshold when transferring silhouette from albedo (default `0` preserves exact albedo alpha). */
  alphaThreshold?: number
}

/** Re-normalize an RGBA normal map to unit tangent-space normals and optionally lock its alpha to an albedo image. */
export function normalizeNormalMapRgba(
  normalImg: RgbaImage,
  albedoImg?: RgbaImage,
  opts: NormalMapPostProcessOptions = {},
): RgbaImage {
  const strength = opts.strength ?? 1.0
  if (!Number.isFinite(strength) || strength < 0) {
    throw new Error(`river: normal map strength must be >= 0 (got ${String(strength)})`)
  }
  const flipY = opts.flipY === true
  const alphaThreshold = opts.alphaThreshold ?? 0
  if (!Number.isFinite(alphaThreshold) || alphaThreshold < 0 || alphaThreshold > 255) {
    throw new Error(`river: normal map alphaThreshold must be 0..255 (got ${String(alphaThreshold)})`)
  }

  // Match albedo dimensions via nearest-neighbor when an albedo reference is provided.
  const alignedNormal =
    albedoImg && (normalImg.width !== albedoImg.width || normalImg.height !== albedoImg.height)
      ? scaleNearestRgba(normalImg, albedoImg.width, albedoImg.height)
      : normalImg

  const width = alignedNormal.width
  const height = alignedNormal.height
  const out = createRgba(width, height)
  const src = alignedNormal.data
  const alb = albedoImg?.data

  for (let i = 0; i < width * height; i++) {
    const off = i * 4
    let outA = alb ? alb[off + 3]! : src[off + 3]!
    if (alphaThreshold > 0) {
      outA = outA >= alphaThreshold ? 255 : 0
    }

    if (outA === 0) {
      // Flat neutral tangent normal (#8080FF) with zero alpha prevents dark border bleeding under bilinear filters.
      out.data[off] = 128
      out.data[off + 1] = 128
      out.data[off + 2] = 255
      out.data[off + 3] = 0
      continue
    }

    let nx = ((src[off]! / 255) * 2 - 1) * strength
    let ny = ((src[off + 1]! / 255) * 2 - 1) * strength
    if (flipY) ny = -ny
    // Keep Z facing toward the viewer (tangent space nz >= 0.05) even if the generator painted dark shadows.
    const rawNz = (src[off + 2]! / 255) * 2 - 1
    const nz = Math.max(0.05, rawNz)

    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-6) {
      nx /= len
      ny /= len
      const unz = nz / len
      out.data[off] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)))
      out.data[off + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)))
      out.data[off + 2] = Math.max(128, Math.min(255, Math.round((unz * 0.5 + 0.5) * 255)))
    } else {
      out.data[off] = 128
      out.data[off + 1] = 128
      out.data[off + 2] = 255
    }
    out.data[off + 3] = outA
  }

  return out
}

/** Decode normal (and optional albedo) PNGs, re-normalize tangent normals + align alpha, and re-encode PNG. */
export function postProcessNormalMapPng(
  normalPng: Uint8Array,
  albedoPng?: Uint8Array,
  opts: NormalMapPostProcessOptions = {},
): { bytes: Uint8Array; width: number; height: number } {
  const normalImg = decodePng(normalPng)
  const albedoImg = albedoPng ? decodePng(albedoPng) : undefined
  const processed = normalizeNormalMapRgba(normalImg, albedoImg, opts)
  return {
    bytes: encodePng(processed),
    width: processed.width,
    height: processed.height,
  }
}
