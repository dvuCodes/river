import { describe, expect, it } from "vitest"
import {
  buildSpriteAtlasJson,
  computeUniformCellSize,
  detectSpritesFromRgba,
  mergeSpriteRects,
  sanitizeSpriteName,
  sliceGridSprites,
} from "../../src/assets/sprite-slicer"

function makeCanvas(w: number, h: number, bg?: [number, number, number, number]): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4)
  if (bg) {
    for (let i = 0; i < w * h; i++) {
      buf[i * 4] = bg[0]
      buf[i * 4 + 1] = bg[1]
      buf[i * 4 + 2] = bg[2]
      buf[i * 4 + 3] = bg[3]
    }
  }
  return buf
}

function paintRect(
  buf: Uint8ClampedArray,
  canvasW: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: [number, number, number, number] = [0, 245, 212, 255],
) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const off = (py * canvasW + px) * 4
      buf[off] = color[0]
      buf[off + 1] = color[1]
      buf[off + 2] = color[2]
      buf[off + 3] = color[3]
    }
  }
}

describe("sprite-slicer", () => {
  it("detects three separate poses and merges detached nearby FX sparks into their parent pose", () => {
    const w = 300
    const h = 100
    const rgba = makeCanvas(w, h)
    // Pose 1 (idle)
    paintRect(rgba, w, 15, 20, 40, 60)
    // Pose 2 (sprint) + detached speed trail 5px to the left
    paintRect(rgba, w, 120, 22, 42, 58)
    paintRect(rgba, w, 108, 50, 7, 10)
    // Pose 3 (slash) + detached plasma spark 6px to the right
    paintRect(rgba, w, 220, 18, 45, 62)
    paintRect(rgba, w, 271, 26, 8, 8)
    // Tiny 2x1 dust speck far away -> filtered out
    paintRect(rgba, w, 2, 2, 2, 1)

    const sprites = detectSpritesFromRgba(rgba, w, h, { mergeGap: 10, minSize: 12 })
    expect(sprites).toHaveLength(3)
    expect(sprites[0]).toMatchObject({ x: 15, y: 20, w: 40, h: 60 })
    // Pose 2 includes its detached trail at x=108..161
    expect(sprites[1]).toMatchObject({ x: 108, y: 22, w: 54, h: 58 })
    // Pose 3 includes its detached spark at x=220..278
    expect(sprites[2]).toMatchObject({ x: 220, y: 18, w: 59, h: 62 })
  })

  it("sorts multi-row sprites in natural top-to-bottom, left-to-right reading order", () => {
    const w = 200
    const h = 160
    const rgba = makeCanvas(w, h)
    paintRect(rgba, w, 120, 15, 30, 30) // row 1 right
    paintRect(rgba, w, 20, 20, 30, 30) // row 1 left
    paintRect(rgba, w, 115, 95, 30, 30) // row 2 right
    paintRect(rgba, w, 25, 100, 30, 30) // row 2 left

    const sprites = detectSpritesFromRgba(rgba, w, h, { mergeGap: 4, minSize: 10 })
    expect(sprites.map((s) => [s.x, s.y])).toEqual([
      [20, 20],
      [120, 15],
      [25, 100],
      [115, 95],
    ])
  })

  it("supports keying solid opaque corner backgrounds when keyCornerBg is true", () => {
    const w = 120
    const h = 60
    const rgba = makeCanvas(w, h, [245, 245, 245, 255])
    paintRect(rgba, w, 10, 10, 24, 36, [20, 40, 80, 255])
    paintRect(rgba, w, 72, 12, 26, 34, [200, 40, 60, 255])

    const sprites = detectSpritesFromRgba(rgba, w, h, { keyCornerBg: true, mergeGap: 4, minSize: 10 })
    expect(sprites).toHaveLength(2)
    expect(sprites[0]).toMatchObject({ x: 10, y: 10, w: 24, h: 36 })
    expect(sprites[1]).toMatchObject({ x: 72, y: 12, w: 26, h: 34 })
  })

  it("slices uniform grids, skips empty cells, and optionally trims cells", () => {
    const w = 96
    const h = 64
    const rgba = makeCanvas(w, h)
    // Cell (0,0): partial sprite inside 32x32 cell
    paintRect(rgba, w, 4, 6, 20, 18)
    // Cell (1,0): empty
    // Cell (2,1): full tile
    paintRect(rgba, w, 64, 32, 32, 32)

    const untrimmed = sliceGridSprites(w, h, 3, 2, { rgba, skipEmpty: true })
    expect(untrimmed).toHaveLength(2)
    expect(untrimmed[0]).toMatchObject({ x: 0, y: 0, w: 32, h: 32 })
    expect(untrimmed[1]).toMatchObject({ x: 64, y: 32, w: 32, h: 32 })

    const trimmed = sliceGridSprites(w, h, 3, 2, { rgba, skipEmpty: true, trimCells: true })
    expect(trimmed[0]).toMatchObject({ x: 4, y: 6, w: 20, h: 18 })
  })

  it("merges user-selected sprite boxes, computes uniform cell size, and builds JSON atlas", () => {
    const boxes = [
      { id: "sprite_1", name: "idle", x: 10, y: 10, w: 20, h: 30 },
      { id: "sprite_2", name: "sword_fx", x: 34, y: 15, w: 12, h: 20 },
      { id: "sprite_3", name: "run", x: 80, y: 8, w: 28, h: 36 },
    ]
    const merged = mergeSpriteRects(boxes, new Set(["sprite_1", "sprite_2"]))
    expect(merged.mergedId).toBe("sprite_1")
    expect(merged.rects).toHaveLength(2)
    expect(merged.rects[0]).toEqual({ id: "sprite_1", name: "idle", x: 10, y: 10, w: 36, h: 30 })

    expect(computeUniformCellSize(merged.rects, 2)).toEqual({ cellW: 40, cellH: 40 })
    expect(sanitizeSpriteName("Hero Idle!! (v2)", "fallback")).toBe("hero_idle_v2")

    const atlas = JSON.parse(buildSpriteAtlasJson("hero.png", 256, 64, merged.rects))
    expect(atlas.count).toBe(2)
    expect(atlas.frames.idle).toEqual({ x: 10, y: 10, w: 36, h: 30 })
    expect(atlas.frames.run).toEqual({ x: 80, y: 8, w: 28, h: 36 })
  })
})
