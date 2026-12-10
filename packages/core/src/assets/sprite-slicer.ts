/**
 * Pure, zero-dependency RGBA sprite sheet detector and slicer.
 * Shared between Node and Electron renderer via `@river/core/sprite-slicer`.
 */

export interface SpriteRect {
  id: string
  name: string
  x: number
  y: number
  w: number
  h: number
}

export interface AutoSliceOptions {
  /** Pixels with alpha > alphaThreshold count as foreground (default 16). */
  alphaThreshold?: number
  /** Minimum pixel width or height for a detected sprite after merging (default 12). */
  minSize?: number
  /** Max pixel gap between bounding boxes to merge detached parts like FX sparks or outlines. */
  mergeGap?: number
  /** Extra transparent pixels to include around each detected box (default 0). */
  padding?: number
  /** Treat pixels close to the image's corner RGB color as background (for opaque sheets). */
  keyCornerBg?: boolean
  /** Max per-channel RGB delta when keyCornerBg is enabled (default 24). */
  bgTolerance?: number
  /** Cap returned sprite count to protect the UI on noisy images (default 128). */
  maxSprites?: number
}

export interface GridSliceOptions {
  rgba?: Uint8Array | Uint8ClampedArray
  alphaThreshold?: number
  /** Omit cells that contain no foreground pixels (default true when rgba is provided). */
  skipEmpty?: boolean
  /** Shrink each cell box tightly around its non-transparent pixels (default false). */
  trimCells?: boolean
}

interface RawBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
  pixels: number
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

export function defaultMergeGap(width: number, height: number): number {
  const dim = Math.min(width, height)
  return clamp(Math.round(dim * 0.025), 6, 28)
}

export function sanitizeSpriteName(raw: string, fallback: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
  return clean || fallback
}

function sampleCornerColor(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ]
  let r = 0
  let g = 0
  let b = 0
  for (const idx of corners) {
    r += rgba[idx] ?? 0
    g += rgba[idx + 1] ?? 0
    b += rgba[idx + 2] ?? 0
  }
  return [Math.round(r / 4), Math.round(g / 4), Math.round(b / 4)]
}

function buildForegroundMask(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold: number,
  keyCornerBg: boolean,
  bgTolerance: number,
): Uint8Array {
  const total = width * height
  const mask = new Uint8Array(total)
  if (keyCornerBg) {
    const [bgR, bgG, bgB] = sampleCornerColor(rgba, width, height)
    for (let i = 0; i < total; i++) {
      const off = i * 4
      const a = rgba[off + 3] ?? 0
      if (a <= alphaThreshold) continue
      const dr = Math.abs((rgba[off] ?? 0) - bgR)
      const dg = Math.abs((rgba[off + 1] ?? 0) - bgG)
      const db = Math.abs((rgba[off + 2] ?? 0) - bgB)
      if (dr > bgTolerance || dg > bgTolerance || db > bgTolerance) {
        mask[i] = 1
      }
    }
  } else {
    for (let i = 0; i < total; i++) {
      if ((rgba[i * 4 + 3] ?? 0) > alphaThreshold) mask[i] = 1
    }
  }
  return mask
}

function mergeNearbyBoxes(boxes: RawBox[], gap: number): RawBox[] {
  if (boxes.length <= 1) return boxes.map((b) => ({ ...b }))
  const list = boxes.map((b) => ({ ...b }))
  const effectiveGap = Math.max(0, Math.round(gap))
  let mergedAny = true
  while (mergedAny) {
    mergedAny = false
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      if (!a) continue
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        if (!b) continue
        if (
          a.minX - effectiveGap <= b.maxX &&
          b.minX - effectiveGap <= a.maxX &&
          a.minY - effectiveGap <= b.maxY &&
          b.minY - effectiveGap <= a.maxY
        ) {
          a.minX = Math.min(a.minX, b.minX)
          a.minY = Math.min(a.minY, b.minY)
          a.maxX = Math.max(a.maxX, b.maxX)
          a.maxY = Math.max(a.maxY, b.maxY)
          a.pixels += b.pixels
          list.splice(j, 1)
          j--
          mergedAny = true
        }
      }
    }
  }
  return list
}

function sortReadingOrder(boxes: RawBox[]): RawBox[] {
  if (boxes.length <= 1) return boxes
  const byTop = [...boxes].sort((a, b) => a.minY - b.minY || a.minX - b.minX)
  const rows: { minY: number; maxY: number; items: RawBox[] }[] = []
  for (const box of byTop) {
    const midY = (box.minY + box.maxY) / 2
    let placed = false
    for (const row of rows) {
      const overlap = Math.min(row.maxY, box.maxY) - Math.max(row.minY, box.minY)
      const minH = Math.min(row.maxY - row.minY + 1, box.maxY - box.minY + 1)
      if ((midY >= row.minY && midY <= row.maxY) || overlap >= minH * 0.35) {
        row.items.push(box)
        row.minY = Math.min(row.minY, box.minY)
        row.maxY = Math.max(row.maxY, box.maxY)
        placed = true
        break
      }
    }
    if (!placed) rows.push({ minY: box.minY, maxY: box.maxY, items: [box] })
  }
  rows.sort((a, b) => a.minY - b.minY)
  const sorted: RawBox[] = []
  for (const row of rows) {
    row.items.sort((a, b) => a.minX - b.minX)
    sorted.push(...row.items)
  }
  return sorted
}

/**
 * Detect individual sprites in an RGBA buffer via 8-connected components + bounding-box gap merging.
 */
export function detectSpritesFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: AutoSliceOptions = {},
): SpriteRect[] {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return []

  const alphaThreshold = clamp(Math.round(opts.alphaThreshold ?? 16), 0, 254)
  const minSize = Math.max(1, Math.round(opts.minSize ?? 12))
  const mergeGap = opts.mergeGap !== undefined ? Math.max(0, Math.round(opts.mergeGap)) : defaultMergeGap(width, height)
  const padding = Math.max(0, Math.round(opts.padding ?? 0))
  const keyCornerBg = Boolean(opts.keyCornerBg)
  const bgTolerance = clamp(Math.round(opts.bgTolerance ?? 24), 1, 255)
  const maxSprites = clamp(Math.round(opts.maxSprites ?? 128), 1, 512)

  const mask = buildForegroundMask(rgba, width, height, alphaThreshold, keyCornerBg, bgTolerance)
  const visited = new Uint8Array(width * height)
  const stack = new Int32Array(width * height)
  const rawBoxes: RawBox[] = []

  const neighborDx = [-1, 0, 1, -1, 1, -1, 0, 1]
  const neighborDy = [-1, -1, -1, 0, 0, 1, 1, 1]

  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      const start = rowOff + x
      if (mask[start] === 0 || visited[start] === 1) continue

      let top = 0
      stack[top++] = start
      visited[start] = 1

      let minX = x
      let maxX = x
      let minY = y
      let maxY = y
      let pixels = 0

      while (top > 0) {
        const idx = stack[--top]!
        const cx = idx % width
        const cy = (idx - cx) / width
        pixels++
        if (cx < minX) minX = cx
        if (cx > maxX) maxX = cx
        if (cy < minY) minY = cy
        if (cy > maxY) maxY = cy

        for (let n = 0; n < 8; n++) {
          const nx = cx + neighborDx[n]!
          const ny = cy + neighborDy[n]!
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
          const nIdx = ny * width + nx
          if (mask[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1
            stack[top++] = nIdx
          }
        }
      }

      if (pixels >= 4) {
        rawBoxes.push({ minX, minY, maxX, maxY, pixels })
      }
    }
  }

  if (rawBoxes.length === 0) return []

  const merged = mergeNearbyBoxes(rawBoxes, mergeGap).filter((b) => {
    const w = b.maxX - b.minX + 1
    const h = b.maxY - b.minY + 1
    return Math.max(w, h) >= minSize && b.pixels >= Math.max(8, minSize)
  })

  const ordered = sortReadingOrder(merged).slice(0, maxSprites)
  return ordered.map((b, i) => {
    const x0 = clamp(b.minX - padding, 0, width - 1)
    const y0 = clamp(b.minY - padding, 0, height - 1)
    const x1 = clamp(b.maxX + padding, x0, width - 1)
    const y1 = clamp(b.maxY + padding, y0, height - 1)
    const num = String(i + 1).padStart(2, "0")
    return {
      id: `sprite_${i + 1}`,
      name: `sprite_${num}`,
      x: x0,
      y: y0,
      w: x1 - x0 + 1,
      h: y1 - y0 + 1,
    }
  })
}

/**
 * Slice a sprite sheet or tileset into a uniform `cols × rows` grid.
 */
export function sliceGridSprites(
  width: number,
  height: number,
  cols: number,
  rows: number,
  opts: GridSliceOptions = {},
): SpriteRect[] {
  const c = clamp(Math.round(cols), 1, 64)
  const r = clamp(Math.round(rows), 1, 64)
  if (width <= 0 || height <= 0) return []
  const alphaThreshold = clamp(Math.round(opts.alphaThreshold ?? 16), 0, 254)
  const hasRgba = Boolean(opts.rgba && opts.rgba.length >= width * height * 4)
  const skipEmpty = opts.skipEmpty ?? hasRgba
  const trimCells = Boolean(opts.trimCells && hasRgba)

  const out: SpriteRect[] = []
  let idx = 1
  for (let row = 0; row < r; row++) {
    const y0 = Math.floor((row * height) / r)
    const y1 = Math.floor(((row + 1) * height) / r)
    for (let col = 0; col < c; col++) {
      const x0 = Math.floor((col * width) / c)
      const x1 = Math.floor(((col + 1) * width) / c)
      if (x1 <= x0 || y1 <= y0) continue

      let sx = x0
      let sy = y0
      let sw = x1 - x0
      let sh = y1 - y0

      if (hasRgba && (skipEmpty || trimCells)) {
        const rgba = opts.rgba!
        let minX = x1
        let minY = y1
        let maxX = x0 - 1
        let maxY = y0 - 1
        for (let y = y0; y < y1; y++) {
          const rowOff = y * width
          for (let x = x0; x < x1; x++) {
            if ((rgba[(rowOff + x) * 4 + 3] ?? 0) > alphaThreshold) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        const empty = maxX < minX || maxY < minY
        if (empty && skipEmpty) continue
        if (!empty && trimCells) {
          sx = minX
          sy = minY
          sw = maxX - minX + 1
          sh = maxY - minY + 1
        }
      }

      const num = String(idx).padStart(2, "0")
      out.push({
        id: `sprite_${idx}`,
        name: `tile_${row + 1}_${col + 1}_${num}`,
        x: sx,
        y: sy,
        w: sw,
        h: sh,
      })
      idx++
    }
  }
  return out
}

/** Merge two or more selected sprites into a single bounding box, keeping the first selected name. */
export function mergeSpriteRects(rects: readonly SpriteRect[], selectedIds: ReadonlySet<string>): { rects: SpriteRect[]; mergedId: string | null } {
  const chosen = rects.filter((r) => selectedIds.has(r.id))
  if (chosen.length < 2) return { rects: [...rects], mergedId: null }

  const minX = Math.min(...chosen.map((r) => r.x))
  const minY = Math.min(...chosen.map((r) => r.y))
  const maxX = Math.max(...chosen.map((r) => r.x + r.w))
  const maxY = Math.max(...chosen.map((r) => r.y + r.h))
  const first = chosen[0]!
  const combined: SpriteRect = {
    id: first.id,
    name: first.name,
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
  }

  const next: SpriteRect[] = []
  let inserted = false
  for (const r of rects) {
    if (selectedIds.has(r.id)) {
      if (!inserted) {
        next.push(combined)
        inserted = true
      }
    } else {
      next.push(r)
    }
  }
  return { rects: next, mergedId: combined.id }
}

/** Compute uniform cell dimensions large enough to fit all sprites (for Godot Sprite2D / AnimatedSprite2D strips). */
export function computeUniformCellSize(sprites: readonly SpriteRect[], padding = 0): { cellW: number; cellH: number } {
  if (sprites.length === 0) return { cellW: 0, cellH: 0 }
  const pad = Math.max(0, Math.round(padding))
  const maxW = Math.max(...sprites.map((s) => s.w))
  const maxH = Math.max(...sprites.map((s) => s.h))
  return { cellW: maxW + pad * 2, cellH: maxH + pad * 2 }
}

/** Build a clean JSON atlas descriptor for exported sprite slices. */
export function buildSpriteAtlasJson(
  sheetFile: string,
  sheetWidth: number,
  sheetHeight: number,
  sprites: readonly SpriteRect[],
): string {
  const frames: Record<string, { x: number; y: number; w: number; h: number }> = {}
  const used = new Set<string>()
  for (let i = 0; i < sprites.length; i++) {
    const s = sprites[i]!
    const base = sanitizeSpriteName(s.name, `sprite_${i + 1}`)
    let key = base
    let n = 2
    while (used.has(key)) key = `${base}_${n++}`
    used.add(key)
    frames[key] = { x: s.x, y: s.y, w: s.w, h: s.h }
  }
  return JSON.stringify(
    {
      sheet: sheetFile,
      size: { w: sheetWidth, h: sheetHeight },
      count: sprites.length,
      frames,
    },
    null,
    2,
  )
}
