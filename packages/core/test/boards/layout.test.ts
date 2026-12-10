import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { assertConceptFile, parseConceptScriptName } from "../../src/concepts/concepts"
import {
  answerRects,
  besideRect,
  cardHeight,
  cardRect,
  elementRect,
  freeSpot,
  markRect,
  measureBoardImageSizes,
  measureCardHeight,
  measureCardRect,
  occupiedRects,
  optionLabels,
  overlaps,
  placeRow,
  type Rect,
} from "../../src/boards/layout"
import type { Board, Card, Mark } from "../../src/boards/types"

/** Minimal valid PNG header bytes carrying the given pixel width and height. */
function pngHeader(w: number, h: number): Buffer {
  const buf = Buffer.alloc(24)
  buf.writeUInt32BE(0x89504e47, 0)
  buf.writeUInt32BE(0x0d0a1a0a, 4)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(w, 16)
  buf.writeUInt32BE(h, 20)
  return buf
}

const card = (id: string, x: number, y: number, over: Partial<Card> = {}): Card => ({ id, kind: "concept", x, y, w: 260, ref: "k", madeBy: "you", createdAt: "2026-01-01T00:00:00.000Z", ...over })
const mark = (id: string, path: number[]): Mark => ({ id, shape: "circle", path, anchors: [], thread: [], status: "open", madeBy: "you", createdAt: "2026-01-01T00:00:00.000Z" })
const board = (cards: Card[], marks: Mark[] = []): Board => ({ name: "main", cards, marks, edges: [] })

describe("board layout", () => {
  it("places a row beside a target, level with its top, when nothing is in the way", () => {
    const target = markRect(mark("m_1", [0, 0, 200, 0, 200, 100, 0, 100]))
    const spots = placeRow(besideRect(target), [{ w: 320, h: 120 }, { w: 260, h: 260 }, { w: 260, h: 260 }], [target])
    expect(spots).toEqual([{ x: 240, y: 0 }, { x: 600, y: 0 }, { x: 900, y: 0 }])
  })

  it("moves the whole row down past anything it would cover, and the result overlaps nothing", () => {
    const b = board([card("c_a", 500, -50), card("c_b", 1200, 400, { kind: "note", text: "x".repeat(900), w: 300 })], [mark("m_1", [0, 0, 200, 0, 200, 100, 0, 100])])
    const occupied = occupiedRects(b)
    const sizes = [{ w: 320, h: 200 }, { w: 260, h: 260 }, { w: 260, h: 260 }, { w: 260, h: 260 }]
    const spots = placeRow(besideRect(markRect(b.marks[0]!)), sizes, occupied)
    const placed: Rect[] = spots.map((s, i) => ({ ...s, ...sizes[i]! }))
    expect(new Set(spots.map((s) => s.y)).size).toBe(1)
    expect(spots[0]!.x).toBe(240)
    for (const p of placed) for (const o of occupied) expect(overlaps(p, o)).toBe(false)
    for (const [i, p] of placed.entries()) for (const q of placed.slice(i + 1)) expect(overlaps(p, q)).toBe(false)
  })

  it("stacks a second row under the first", () => {
    const first = placeRow({ x: 240, y: 0 }, [{ w: 260, h: 300 }, { w: 260, h: 300 }], [])
    const occupied = first.map((s) => ({ ...s, w: 260, h: 300 }))
    const second = placeRow({ x: 240, y: 0 }, [{ w: 260, h: 300 }], occupied)
    expect(second).toEqual([{ x: 240, y: 340 }])
    expect(freeSpot({ x: 240, y: 0, w: 10, h: 10 }, occupied, 0)).toEqual({ x: 240, y: 300 })
  })

  it("estimates heights from content: notes grow with their text, captions add a line", () => {
    const short = cardRect(card("c_n", 0, 0, { kind: "note", w: 300, text: "hi" }))
    const long = cardRect(card("c_m", 0, 0, { kind: "note", w: 300, text: "word ".repeat(200) }))
    expect(long.h).toBeGreaterThan(short.h * 5)
    expect(cardRect(card("c_c", 0, 0, { caption: "A - low sun" })).h).toBeGreaterThan(cardRect(card("c_d", 0, 0)).h)
  })

  it("labels options A, B, C", () => {
    expect(optionLabels(3)).toEqual(["A", "B", "C"])
  })

  it("uses actual image dimensions for image cards and falls back cleanly", () => {
    const portrait = { w: 400, h: 800 }
    for (const kind of ["frame", "ref", "asset", "concept"] as const) {
      const c = card(`c_${kind}`, 0, 0, { kind, w: 200 })
      expect(cardHeight(c, portrait)).toBe(400)
      expect(cardRect(c, portrait)).toEqual({ x: 0, y: 0, w: 200, h: 400 })
    }
    const captioned = card("c_cap", 0, 0, { kind: "ref", w: 200, caption: "Tall ref" })
    expect(cardHeight(captioned, portrait)).toBeGreaterThan(400)

    // Non-image cards ignore imageDim, and invalid sizes fall back to defaults.
    const note = card("c_note", 0, 0, { kind: "note", w: 200, text: "hello" })
    expect(cardHeight(note, portrait)).toBe(cardHeight(note))
    const frame = card("c_frame", 0, 0, { kind: "frame", w: 320 })
    expect(cardHeight(frame, { w: 0, h: 100 })).toBe(180)
    expect(cardHeight(frame, { w: Number.NaN, h: 100 })).toBe(180)

    // Backward-compatible Array.prototype.map(cardRect) ignores the numeric index arg.
    const mapped = [frame, card("c_ref", 10, 20, { kind: "ref", w: 200 })].map(cardRect)
    expect(mapped).toEqual([
      { x: 0, y: 0, w: 320, h: 180 },
      { x: 10, y: 20, w: 200, h: 200 },
    ])
  })

  it("reads real image dimensions from disk via imageSize and feeds board layout helpers", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "river-layout-"))
    try {
      const tallPng = path.join(dir, "tall.png")
      const wideSvg = path.join(dir, "wide.svg")
      await writeFile(tallPng, pngHeader(200, 500))
      await writeFile(wideSvg, '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"></svg>', "utf8")

      const refCard = card("c_ref", 0, 0, { kind: "ref", w: 200, ref: "tall.png" })
      const assetCard = card("c_asset", 300, 0, { kind: "asset", w: 200, ref: "wide.svg" })
      const missingCard = card("c_missing", 600, 0, { kind: "frame", w: 320, ref: "missing.png" })

      expect(await measureCardHeight(refCard, tallPng)).toBe(500)
      expect(await measureCardRect(assetCard, wideSvg)).toEqual({ x: 300, y: 0, w: 200, h: 50 })
      expect(await measureCardHeight(missingCard, path.join(dir, "missing.png"))).toBe(180)

      const b: Board = {
        name: "main",
        cards: [refCard, assetCard, missingCard],
        marks: [mark("m_1", [0, 0, 10, 10])],
        edges: [{ id: "e_1", from: "m_1", to: "c_ref", madeBy: "asset-artist", createdAt: "2026-01-01T00:00:00.000Z" }],
      }
      const sizes = await measureBoardImageSizes(b, (c) => path.join(dir, c.ref))
      expect(sizes).toEqual({
        c_ref: { w: 200, h: 500 },
        c_asset: { w: 800, h: 200 },
      })
      expect(elementRect(b, "c_ref", sizes)).toEqual({ x: 0, y: 0, w: 200, h: 500 })
      expect(answerRects(b, "m_1", sizes)).toEqual([{ x: 0, y: 0, w: 200, h: 500 }])
      expect(occupiedRects(b, new Set(), sizes).slice(0, 3)).toEqual([
        { x: 0, y: 0, w: 200, h: 500 },
        { x: 300, y: 0, w: 200, h: 50 },
        { x: 600, y: 0, w: 320, h: 180 },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("concept script names", () => {
  it("knows draw.gd and draw_a.gd..draw_e.gd and refuses any other script", () => {
    expect(parseConceptScriptName("draw.gd")).toEqual({})
    expect(parseConceptScriptName("draw_c.gd")).toEqual({ variant: "c" })
    expect(parseConceptScriptName("draw_f.gd")).toBeUndefined()
    expect(assertConceptFile("k1", "concepts/k1/draw_e.gd")).toBe("concepts/k1/draw_e.gd")
    expect(assertConceptFile("k1", "concepts/k1/caption_e.txt")).toBe("concepts/k1/caption_e.txt")
    for (const bad of ["concepts/k1/draw_f.gd", "concepts/k1/sub/draw_a.gd", "concepts/k1/other.gd", "concepts/k1/DRAW_A.GD"]) {
      expect(() => assertConceptFile("k1", bad)).toThrow(/the only scripts are/)
    }
  })
})
