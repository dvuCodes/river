import { describe, expect, it } from "vitest"
import {
  blitRgba,
  createRgba,
  cropRgba,
  decodePng,
  encodePng,
  imageSizeFromBytes,
  isPngWithAlpha,
  pixelSnapPng,
  pixelSnapRgba,
  scaleNearestRgba,
} from "../../src/index"

describe("PNG codec and RGBA canvas helpers", () => {
  it("round-trips RGBA PNG pixels losslessly and reports valid header metadata", () => {
    const img = createRgba(8, 6, [12, 34, 56, 255])
    // Set distinct corner & transparent pixels
    img.data.set([255, 0, 128, 255], 0)
    img.data.set([0, 255, 64, 128], (2 * 8 + 3) * 4)
    img.data.set([0, 0, 0, 0], (5 * 8 + 7) * 4)

    const bytes = encodePng(img)
    const size = imageSizeFromBytes(bytes)
    expect(size).toEqual({ w: 8, h: 6, mimeType: "image/png" })
    expect(isPngWithAlpha(bytes)).toBe(true)

    const decoded = decodePng(bytes)
    expect(decoded.width).toBe(8)
    expect(decoded.height).toBe(6)
    expect(Array.from(decoded.data)).toEqual(Array.from(img.data))
  })

  it("supports crop, blit (overwrite and alpha-over), and nearest-neighbor scaling", () => {
    const canvas = createRgba(8, 8, [10, 20, 30, 255])
    const patch = createRgba(2, 2, [200, 100, 50, 255])
    blitRgba(canvas, patch, 3, 4)

    const cropped = cropRgba(canvas, 3, 4, 2, 2)
    expect(Array.from(cropped.data.slice(0, 4))).toEqual([200, 100, 50, 255])

    const halfAlpha = createRgba(2, 2, [0, 0, 0, 128])
    blitRgba(cropped, halfAlpha, 0, 0, { blend: true })
    // ~50% blend of (200, 100, 50) over black
    expect(cropped.data[0]).toBeGreaterThan(95)
    expect(cropped.data[0]).toBeLessThan(105)
    expect(cropped.data[3]).toBe(255)

    const scaled = scaleNearestRgba(patch, 4, 4)
    expect(scaled.width).toBe(4)
    expect(scaled.height).toBe(4)
    expect(Array.from(scaled.data.slice(0, 4))).toEqual([200, 100, 50, 255])
  })
})

describe("pixelSnapRgba & pixelSnapPng", () => {
  it("downsamples large paintings to an exact pixel grid and snaps to a shared HEX palette", () => {
    // 16x8 image split into two 8x8 blocks with noisy anti-aliased pixels
    const img = createRgba(16, 8)
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 16; x++) {
        const off = (y * 16 + x) * 4
        if (x < 8) {
          // Warm crimson block with slight noise
          img.data[off] = 215 + (x % 3)
          img.data[off + 1] = 35
          img.data[off + 2] = 45
          img.data[off + 3] = 255
        } else if (x < 12) {
          // Glowing teal block
          img.data[off] = 18
          img.data[off + 1] = 210
          img.data[off + 2] = 195
          img.data[off + 3] = 255
        } else {
          // Transparent region with faint alpha fringe below threshold
          img.data[off] = 255
          img.data[off + 1] = 255
          img.data[off + 2] = 255
          img.data[off + 3] = 40
        }
      }
    }

    const palette = ["#10141f", "#d62828", "#00ccb8", "#f7f7ff"]
    const res = pixelSnapPng(encodePng(img), {
      cellSize: 4,
      palette,
      sampleMode: "mode",
      alphaThreshold: 128,
    })

    expect(res.width).toBe(4)
    expect(res.height).toBe(2)
    expect(res.gridWidth).toBe(4)
    expect(res.gridHeight).toBe(2)
    expect(res.paletteUsed).toEqual(["#00ccb8", "#d62828"])

    const decoded = decodePng(res.bytes)
    // Col 0 & 1 -> #d62828 (214, 40, 40, 255)
    expect(Array.from(decoded.data.slice(0, 4))).toEqual([214, 40, 40, 255])
    // Col 2 -> #00ccb8 (0, 204, 184, 255)
    expect(Array.from(decoded.data.slice(2 * 4, 3 * 4))).toEqual([0, 204, 184, 255])
    // Col 3 -> snapped transparent (0, 0, 0, 0)
    expect(Array.from(decoded.data.slice(3 * 4, 4 * 4))).toEqual([0, 0, 0, 0])
  })

  it("supports upscaleToSource and center/average sampling modes", () => {
    const img = createRgba(8, 8, [30, 140, 220, 255])
    const snapped = pixelSnapRgba(img, {
      targetWidth: 2,
      targetHeight: 2,
      sampleMode: "center",
      upscaleToSource: true,
    })
    expect(snapped.gridWidth).toBe(2)
    expect(snapped.gridHeight).toBe(2)
    expect(snapped.image.width).toBe(8)
    expect(snapped.image.height).toBe(8)
  })
})
