import { type FileHandle, open } from "node:fs/promises"
import type { ImageMimeType } from "./assets"
import { isSvgMarkup, parseSvgDocument } from "./svg-layers"

export type ParsedImageMimeType = ImageMimeType | "image/gif"

export interface ImageHeaderSize {
  w: number
  h: number
  mimeType: ParsedImageMimeType
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function isPngHeader(head: Buffer): boolean {
  return head.length >= 24 && head.readUInt32BE(0) === 0x89504e47 && head.readUInt32BE(4) === 0x0d0a1a0a && head.toString("ascii", 12, 16) === "IHDR"
}

function jpegSizeFromBytes(buf: Buffer): { w: number; h: number } | undefined {
  let pos = 2
  for (let i = 0; i < 100; i++) {
    if (pos + 4 > buf.length || buf[pos] !== 0xff) return undefined
    const marker = buf[pos + 1]!
    if (marker === 0xff) {
      pos += 1
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (pos + 9 > buf.length) return undefined
      const h = buf.readUInt16BE(pos + 5)
      const w = buf.readUInt16BE(pos + 7)
      return w > 0 && h > 0 ? { w, h } : undefined
    }
    const segLen = buf.readUInt16BE(pos + 2)
    if (segLen < 2) return undefined
    pos += 2 + segLen
  }
  return undefined
}

/** Parse pixel dimensions and MIME type from image header bytes (PNG, GIF, WebP, JPEG); undefined for anything else. */
export function imageSizeFromBytes(bytes: Uint8Array): ImageHeaderSize | undefined {
  const buf = asBuffer(bytes)
  if (buf.length < 12) return undefined
  if (isPngHeader(buf)) {
    const w = buf.readUInt32BE(16)
    const h = buf.readUInt32BE(20)
    return w > 0 && h > 0 ? { w, h, mimeType: "image/png" } : undefined
  }
  if (buf.length >= 10 && buf.toString("ascii", 0, 4) === "GIF8") {
    const w = buf.readUInt16LE(6)
    const h = buf.readUInt16LE(8)
    return w > 0 && h > 0 ? { w, h, mimeType: "image/gif" } : undefined
  }
  if (buf.length >= 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    let w = 0
    let h = 0
    switch (buf.toString("ascii", 12, 16)) {
      case "VP8X":
        w = 1 + buf.readUIntLE(24, 3)
        h = 1 + buf.readUIntLE(27, 3)
        break
      case "VP8 ":
        w = buf.readUInt16LE(26) & 0x3fff
        h = buf.readUInt16LE(28) & 0x3fff
        break
      case "VP8L": {
        const bits = buf.readUInt32LE(21)
        w = 1 + (bits & 0x3fff)
        h = 1 + ((bits >>> 14) & 0x3fff)
        break
      }
      default:
        return undefined
    }
    return w > 0 && h > 0 ? { w, h, mimeType: "image/webp" } : undefined
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const size = jpegSizeFromBytes(buf)
    return size ? { ...size, mimeType: "image/jpeg" } : undefined
  }
  const headText = buf.subarray(0, Math.min(buf.length, 65_536)).toString("utf8")
  if (isSvgMarkup(headText)) {
    const { width, height } = parseSvgDocument(headText)
    return width > 0 && height > 0 ? { w: width, h: height, mimeType: "image/svg+xml" } : undefined
  }
  return undefined
}

/** True when bytes start with a valid PNG that carries an alpha channel (color type 4 or 6) or a tRNS chunk. */
export function isPngWithAlpha(bytes: Uint8Array): boolean {
  const buf = asBuffer(bytes)
  if (buf.length < 26 || !isPngHeader(buf)) return false
  const colorType = buf[25]!
  if (colorType === 4 || colorType === 6) return true
  let pos = 8
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const kind = buf.toString("ascii", pos + 4, pos + 8)
    if (kind === "tRNS") return true
    if (kind === "IEND") break
    pos += 12 + len
  }
  return false
}

/** Pixel size from the file header (PNG, GIF, WebP, JPEG, SVG) without decoding the image; undefined for anything else. */
export async function imageSize(abs: string): Promise<{ w: number; h: number } | undefined> {
  let fh: FileHandle
  try {
    fh = await open(abs, "r")
  } catch {
    return undefined
  }
  try {
    const head = Buffer.alloc(32)
    const { bytesRead } = await fh.read(head, 0, 32, 0)
    if (bytesRead < 10) return undefined
    const prefix = head.subarray(0, bytesRead)
    if (prefix[0] === 0xff && prefix[1] === 0xd8) return await jpegSizeFromHandle(fh)
    const leadingText = prefix.toString("utf8").replace(/^\uFEFF/, "").trimStart()
    if (leadingText.startsWith("<")) {
      const svgHead = Buffer.alloc(65_536)
      const svgRead = await fh.read(svgHead, 0, svgHead.length, 0)
      const parsedSvg = imageSizeFromBytes(svgHead.subarray(0, svgRead.bytesRead))
      return parsedSvg ? { w: parsedSvg.w, h: parsedSvg.h } : undefined
    }
    const parsed = imageSizeFromBytes(prefix)
    if (parsed) return { w: parsed.w, h: parsed.h }
    return undefined
  } catch {
    return undefined
  } finally {
    await fh.close()
  }
}

async function jpegSizeFromHandle(fh: FileHandle): Promise<{ w: number; h: number } | undefined> {
  const b = Buffer.alloc(9)
  let pos = 2
  for (let i = 0; i < 100; i++) {
    const { bytesRead } = await fh.read(b, 0, 9, pos)
    if (bytesRead < 4 || b[0] !== 0xff) return undefined
    const marker = b[1]!
    if (marker === 0xff) {
      pos += 1
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (bytesRead < 9) return undefined
      const h = b.readUInt16BE(5)
      const w = b.readUInt16BE(7)
      return w > 0 && h > 0 ? { w, h } : undefined
    }
    const segLen = b.readUInt16BE(2)
    if (segLen < 2) return undefined
    pos += 2 + segLen
  }
  return undefined
}
