import { computeUniformCellSize, type SpriteRect } from "@river/core/sprite-slicer"

export interface LoadedRaster {
  img: HTMLImageElement
  width: number
  height: number
  rgba: Uint8ClampedArray
}

export function loadRasterImage(url: string): Promise<LoadedRaster> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => {
      const width = img.naturalWidth
      const height = img.naturalHeight
      if (width <= 0 || height <= 0) {
        reject(new Error("Loaded image has zero dimensions."))
        return
      }
      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext("2d", { willReadFrequently: true })
      if (!ctx) {
        reject(new Error("Could not acquire 2D canvas context."))
        return
      }
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, width, height).data
      resolve({ img, width, height, rgba: data })
    }
    img.onerror = () => reject(new Error("Could not decode image for sprite slicing."))
    img.src = url
  })
}

export function renderSpriteThumbDataUrl(img: HTMLImageElement, rect: SpriteRect, maxDim = 96): string {
  const w = Math.max(1, Math.round(rect.w))
  const h = Math.max(1, Math.round(rect.h))
  const scale = Math.min(1, maxDim / Math.max(w, h))
  const cw = Math.max(1, Math.round(w * scale))
  const ch = Math.max(1, Math.round(h * scale))
  const canvas = document.createElement("canvas")
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext("2d")
  if (!ctx) return ""
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, cw, ch)
  return canvas.toDataURL("image/png")
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error("Failed to encode PNG bytes from canvas."))
        return
      }
      const buf = await blob.arrayBuffer()
      resolve(new Uint8Array(buf))
    }, "image/png")
  })
}

export async function cropSpriteToPngBytes(img: HTMLImageElement, rect: SpriteRect): Promise<Uint8Array> {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(rect.w))
  canvas.height = Math.max(1, Math.round(rect.h))
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Could not acquire 2D canvas context.")
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height)
  return canvasToPngBytes(canvas)
}

/**
 * Pack selected sprites into an evenly spaced horizontal sprite strip (bottom-center aligned),
 * ready for Godot Sprite2D (hframes) / AnimatedSprite2D.
 */
export async function packUniformStripToPngBytes(
  img: HTMLImageElement,
  sprites: readonly SpriteRect[],
  padding = 2,
): Promise<{ bytes: Uint8Array; width: number; height: number; cellW: number; cellH: number }> {
  if (sprites.length === 0) throw new Error("Select at least one sprite to pack.")
  const { cellW, cellH } = computeUniformCellSize(sprites, padding)
  const pad = Math.max(0, Math.round(padding))
  const width = cellW * sprites.length
  const height = cellH
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Could not acquire 2D canvas context.")
  ctx.imageSmoothingEnabled = false
  for (let i = 0; i < sprites.length; i++) {
    const s = sprites[i]!
    const dx = i * cellW + Math.floor((cellW - s.w) / 2)
    const dy = cellH - pad - s.h
    ctx.drawImage(img, s.x, s.y, s.w, s.h, dx, dy, s.w, s.h)
  }
  const bytes = await canvasToPngBytes(canvas)
  return { bytes, width, height, cellW, cellH }
}
