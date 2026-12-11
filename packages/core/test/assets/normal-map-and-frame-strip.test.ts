import { describe, expect, it } from "vitest"
import {
  buildPoseGuideSheet,
  buildPresetPoseFrames,
  buildRepeatedFrameSheet,
  createRgba,
  decodePng,
  encodePng,
  normalizeNormalMapRgba,
  postProcessNormalMapPng,
} from "../../src/index"

describe("normalizeNormalMapRgba & postProcessNormalMapPng", () => {
  it("re-normalizes tangent-space vectors and locks alpha silhouette to the albedo image", () => {
    // 4x4 albedo where only the inner 2x2 is opaque
    const albedo = createRgba(4, 4, [0, 0, 0, 0])
    for (let y = 1; y <= 2; y++) {
      for (let x = 1; x <= 2; x++) {
        albedo.data.set([200, 100, 50, 255], (y * 4 + x) * 4)
      }
    }

    // 2x2 un-normalized normal map (different size -> auto-aligned to albedo 4x4)
    const rawNormal = createRgba(2, 2, [255, 128, 128, 255]) // steep +X tilt with low Z
    const processed = postProcessNormalMapPng(encodePng(rawNormal), encodePng(albedo), { strength: 1.0 })
    const decoded = decodePng(processed.bytes)

    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(4)

    // Corner pixel (0, 0) was transparent in albedo -> neutral flat normal #8080FF with alpha 0
    expect(Array.from(decoded.data.slice(0, 4))).toEqual([128, 128, 255, 0])

    // Inner pixel (1, 1) -> opaque with unit-length normal (nx^2 + ny^2 + nz^2 ≈ 1) and nz > 0
    const off = (1 * 4 + 1) * 4
    const nx = (decoded.data[off]! / 255) * 2 - 1
    const ny = (decoded.data[off + 1]! / 255) * 2 - 1
    const nz = (decoded.data[off + 2]! / 255) * 2 - 1
    expect(decoded.data[off + 3]).toBe(255)
    expect(nx).toBeGreaterThan(0.8)
    expect(nz).toBeGreaterThan(0)
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 1)
  })

  it("supports flipY for DirectX/OpenGL normal conversion", () => {
    const upNormal = createRgba(2, 2, [128, 220, 220, 255])
    const flipped = normalizeNormalMapRgba(upNormal, undefined, { flipY: true })
    // Green channel flipped across 128
    expect(flipped.data[1]!).toBeLessThan(128)
  })
})

describe("frame-strip and procedural pose-guide builder", () => {
  it("tiles an approved base sprite 10 times into a 5x2 grid with exact cell rects", () => {
    const crystal = createRgba(16, 20, [80, 220, 255, 255])
    const sheet = buildRepeatedFrameSheet(crystal, 10, { padding: 2, namePrefix: "crystal" })

    expect(sheet.cols).toBe(5)
    expect(sheet.rows).toBe(2)
    expect(sheet.cellWidth).toBe(20)
    expect(sheet.cellHeight).toBe(24)
    expect(sheet.image.width).toBe(100)
    expect(sheet.image.height).toBe(48)
    expect(sheet.rects).toHaveLength(10)
    expect(sheet.rects[0]).toEqual({ id: "crystal_01", name: "crystal_01", x: 0, y: 0, w: 20, h: 24 })
    expect(sheet.rects[9]).toEqual({ id: "crystal_10", name: "crystal_10", x: 80, y: 24, w: 20, h: 24 })

    // Verify crystal pixel exists inside frame 10 with padding offset
    const pxOff = ((24 + 2) * 100 + (80 + 2)) * 4
    expect(Array.from(sheet.image.data.slice(pxOff, pxOff + 4))).toEqual([80, 220, 255, 255])
  })

  it("generates distinct procedural mannequin pose frames across presets and directions", () => {
    const runFrames = buildPresetPoseFrames("run", { frameCount: 8, direction: "se", cellWidth: 64, cellHeight: 64 })
    expect(runFrames).toHaveLength(8)

    // Ensure frames actually animate (frame 0 differs from frame 2)
    let diffCount = 0
    for (let i = 0; i < runFrames[0]!.data.length; i++) {
      if (runFrames[0]!.data[i] !== runFrames[2]!.data[i]) diffCount++
    }
    expect(diffCount).toBeGreaterThan(100)

    const poseSheet = buildPoseGuideSheet(runFrames, { namePrefix: "run_se" })
    expect(poseSheet.cols).toBe(4)
    expect(poseSheet.rows).toBe(2)
    expect(poseSheet.image.width).toBe(256)
    expect(poseSheet.image.height).toBe(128)
    expect(poseSheet.rects).toHaveLength(8)
  })
})
