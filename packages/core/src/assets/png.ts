/**
 * Zero-dependency PNG decoder/encoder and RGBA image helpers built on Node's `node:zlib`.
 */
import { deflateSync, inflateSync } from "node:zlib"

export interface RgbaImage {
  width: number
  height: number
  /** Tightly packed RGBA8 pixels of length `width * height * 4`. */
  data: Uint8Array
}

const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function readU32BE(buf: Uint8Array, off: number): number {
  return (((buf[off]! << 24) | (buf[off + 1]! << 16) | (buf[off + 2]! << 8) | buf[off + 3]!) >>> 0)
}

function writeU32BE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff
  buf[off + 1] = (val >>> 16) & 0xff
  buf[off + 2] = (val >>> 8) & 0xff
  buf[off + 3] = val & 0xff
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

const MAX_DECODE_PIXELS = 64_000_000

function isValidColorTypeBitDepth(colorType: number, bitDepth: number): boolean {
  switch (colorType) {
    case 0:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16
    case 2:
    case 4:
    case 6:
      return bitDepth === 8 || bitDepth === 16
    case 3:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8
    default:
      return false
  }
}

function samplesPerPixel(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1
    case 2:
      return 3
    case 3:
      return 1
    case 4:
      return 2
    case 6:
      return 4
    default:
      throw new Error(`river: unsupported PNG color type ${colorType}`)
  }
}

function unfilterScanline(
  filterType: number,
  raw: Uint8Array,
  rawOffset: number,
  out: Uint8Array,
  prev: Uint8Array | undefined,
  stride: number,
  bpp: number,
): void {
  for (let i = 0; i < stride; i++) {
    const x = raw[rawOffset + i]!
    const a = i >= bpp ? out[i - bpp]! : 0
    const b = prev ? prev[i]! : 0
    const c = prev && i >= bpp ? prev[i - bpp]! : 0
    let val: number
    switch (filterType) {
      case 0:
        val = x
        break
      case 1:
        val = (x + a) & 0xff
        break
      case 2:
        val = (x + b) & 0xff
        break
      case 3:
        val = (x + ((a + b) >>> 1)) & 0xff
        break
      case 4:
        val = (x + paethPredictor(a, b, c)) & 0xff
        break
      default:
        throw new Error(`river: invalid PNG filter type ${filterType}`)
    }
    out[i] = val
  }
}

function readSample(line: Uint8Array, pixelIdx: number, channel: number, channels: number, bitDepth: number): number {
  if (bitDepth === 8) {
    return line[pixelIdx * channels + channel]!
  }
  if (bitDepth === 16) {
    // High byte maps 16-bit [0..65535] cleanly to 8-bit [0..255].
    return line[(pixelIdx * channels + channel) * 2]!
  }
  // Sub-byte depths (1, 2, 4) only exist for single-channel grayscale (0) and indexed (3).
  const bitPos = pixelIdx * bitDepth
  const byteIdx = bitPos >>> 3
  const shift = 8 - bitDepth - (bitPos & 7)
  const mask = (1 << bitDepth) - 1
  return (line[byteIdx]! >>> shift) & mask
}

function scaleSubByte(v: number, bitDepth: number): number {
  if (bitDepth === 8 || bitDepth === 16) return v
  const max = (1 << bitDepth) - 1
  return Math.round((v / max) * 255)
}

function writeRgbaPixel(
  dst: Uint8Array,
  dstOff: number,
  line: Uint8Array,
  px: number,
  colorType: number,
  bitDepth: number,
  plte?: Uint8Array,
  trns?: Uint8Array,
): void {
  switch (colorType) {
    case 6: {
      dst[dstOff] = readSample(line, px, 0, 4, bitDepth)
      dst[dstOff + 1] = readSample(line, px, 1, 4, bitDepth)
      dst[dstOff + 2] = readSample(line, px, 2, 4, bitDepth)
      dst[dstOff + 3] = readSample(line, px, 3, 4, bitDepth)
      return
    }
    case 2: {
      const r = readSample(line, px, 0, 3, bitDepth)
      const g = readSample(line, px, 1, 3, bitDepth)
      const b = readSample(line, px, 2, 3, bitDepth)
      let a = 255
      if (trns && trns.length >= 6) {
        const tr = bitDepth === 16 ? trns[0]! : trns[1]!
        const tg = bitDepth === 16 ? trns[2]! : trns[3]!
        const tb = bitDepth === 16 ? trns[4]! : trns[5]!
        if (r === tr && g === tg && b === tb) a = 0
      }
      dst[dstOff] = r
      dst[dstOff + 1] = g
      dst[dstOff + 2] = b
      dst[dstOff + 3] = a
      return
    }
    case 3: {
      if (!plte) throw new Error("river: indexed PNG is missing PLTE chunk")
      const idx = readSample(line, px, 0, 1, bitDepth)
      const pOff = idx * 3
      dst[dstOff] = plte[pOff] ?? 0
      dst[dstOff + 1] = plte[pOff + 1] ?? 0
      dst[dstOff + 2] = plte[pOff + 2] ?? 0
      dst[dstOff + 3] = trns && idx < trns.length ? trns[idx]! : 255
      return
    }
    case 0: {
      const raw = readSample(line, px, 0, 1, bitDepth)
      const g = scaleSubByte(raw, bitDepth)
      let a = 255
      if (trns && trns.length >= 2) {
        if (bitDepth === 16) {
          const sample16 = (line[px * 2]! << 8) | line[px * 2 + 1]!
          const tVal = (trns[0]! << 8) | trns[1]!
          if (sample16 === tVal) a = 0
        } else {
          const tVal = (trns[0]! << 8) | trns[1]!
          if (raw === tVal) a = 0
        }
      }
      dst[dstOff] = g
      dst[dstOff + 1] = g
      dst[dstOff + 2] = g
      dst[dstOff + 3] = a
      return
    }
    case 4: {
      const g = readSample(line, px, 0, 2, bitDepth)
      const a = readSample(line, px, 1, 2, bitDepth)
      dst[dstOff] = g
      dst[dstOff + 1] = g
      dst[dstOff + 2] = g
      dst[dstOff + 3] = a
      return
    }
  }
}

const ADAM7_PASSES = [
  { x0: 0, y0: 0, dx: 8, dy: 8 },
  { x0: 4, y0: 0, dx: 8, dy: 8 },
  { x0: 0, y0: 4, dx: 4, dy: 8 },
  { x0: 2, y0: 0, dx: 4, dy: 4 },
  { x0: 0, y0: 2, dx: 2, dy: 4 },
  { x0: 1, y0: 0, dx: 2, dy: 2 },
  { x0: 0, y0: 1, dx: 1, dy: 2 },
] as const

/** Decode a PNG buffer (color types 0, 2, 3, 4, 6; bit depths 1/2/4/8/16; standard or Adam7) into RGBA8 pixels. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (bytes.length < 33) throw new Error("river: PNG data is too short")
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) throw new Error("river: invalid PNG signature")
  }

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let hasIhdr = false
  let plte: Uint8Array | undefined
  let trns: Uint8Array | undefined
  const idatChunks: Uint8Array[] = []

  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos)
    const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!)
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > bytes.length) throw new Error(`river: truncated PNG chunk "${type}"`)
    const chunk = bytes.subarray(dataStart, dataEnd)

    if (type === "IHDR") {
      if (len < 13) throw new Error("river: invalid PNG IHDR chunk")
      width = readU32BE(chunk, 0)
      height = readU32BE(chunk, 4)
      bitDepth = chunk[8]!
      colorType = chunk[9]!
      const compression = chunk[10]!
      const filterMethod = chunk[11]!
      interlace = chunk[12]!
      if (width === 0 || height === 0) throw new Error("river: PNG has zero dimensions")
      if (width * height > MAX_DECODE_PIXELS) {
        throw new Error(`river: PNG dimensions ${width}x${height} exceed maximum supported ${MAX_DECODE_PIXELS} pixels`)
      }
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error(`river: unsupported PNG compression/filter (${compression}/${filterMethod})`)
      }
      if (!isValidColorTypeBitDepth(colorType, bitDepth)) {
        throw new Error(`river: unsupported PNG colorType/bitDepth (${colorType}/${bitDepth})`)
      }
      if (interlace !== 0 && interlace !== 1) {
        throw new Error(`river: unsupported PNG interlace method ${interlace}`)
      }
      hasIhdr = true
    } else if (type === "PLTE") {
      plte = chunk
    } else if (type === "tRNS") {
      trns = chunk
    } else if (type === "IDAT") {
      idatChunks.push(chunk)
    } else if (type === "IEND") {
      break
    }

    pos = dataEnd + 4
  }

  if (!hasIhdr || idatChunks.length === 0) {
    throw new Error("river: PNG is missing IHDR or IDAT data")
  }

  let totalIdat = 0
  for (const c of idatChunks) totalIdat += c.length
  const compressed = new Uint8Array(totalIdat)
  let cOff = 0
  for (const c of idatChunks) {
    compressed.set(c, cOff)
    cOff += c.length
  }

  const channels = samplesPerPixel(colorType)
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8))
  // Bound inflated buffer size (with generous headroom for Adam7 pass filter bytes) to prevent zip-bomb OOMs.
  const maxInflatedBytes = Math.ceil((width * channels * bitDepth) / 8) * height + height * 8 + 1024
  let inflated: Uint8Array
  try {
    inflated = new Uint8Array(inflateSync(compressed, { maxOutputLength: maxInflatedBytes }))
  } catch (err) {
    throw new Error(`river: failed to decompress PNG IDAT data: ${(err as Error).message}`)
  }
  const out = new Uint8Array(width * height * 4)

  if (interlace === 0) {
    const stride = Math.ceil((width * channels * bitDepth) / 8)
    let rawOff = 0
    let prev: Uint8Array | undefined
    for (let y = 0; y < height; y++) {
      if (rawOff + 1 + stride > inflated.length) throw new Error("river: truncated PNG scanline data")
      const filterType = inflated[rawOff]!
      const line = new Uint8Array(stride)
      unfilterScanline(filterType, inflated, rawOff + 1, line, prev, stride, bpp)
      rawOff += 1 + stride
      for (let x = 0; x < width; x++) {
        writeRgbaPixel(out, (y * width + x) * 4, line, x, colorType, bitDepth, plte, trns)
      }
      prev = line
    }
  } else {
    let rawOff = 0
    for (const pass of ADAM7_PASSES) {
      const pw = Math.ceil((width - pass.x0) / pass.dx)
      const ph = Math.ceil((height - pass.y0) / pass.dy)
      if (pw <= 0 || ph <= 0) continue
      const stride = Math.ceil((pw * channels * bitDepth) / 8)
      let prev: Uint8Array | undefined
      for (let py = 0; py < ph; py++) {
        if (rawOff + 1 + stride > inflated.length) throw new Error("river: truncated Adam7 PNG scanline data")
        const filterType = inflated[rawOff]!
        const line = new Uint8Array(stride)
        unfilterScanline(filterType, inflated, rawOff + 1, line, prev, stride, bpp)
        rawOff += 1 + stride
        const y = pass.y0 + py * pass.dy
        for (let px = 0; px < pw; px++) {
          const x = pass.x0 + px * pass.dx
          writeRgbaPixel(out, (y * width + x) * 4, line, px, colorType, bitDepth, plte, trns)
        }
        prev = line
      }
    }
  }

  return { width, height, data: out }
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  writeU32BE(out, 0, data.length)
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(data, 8)
  const crc = crc32(out.subarray(4, 8 + data.length))
  writeU32BE(out, 8 + data.length, crc)
  return out
}

/** Encode an RGBA8 image into a standard 8-bit RGBA PNG (color type 6). */
export function encodePng(img: RgbaImage): Uint8Array {
  const { width, height, data } = img
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`river: invalid RGBA image dimensions ${width}x${height}`)
  }
  if (data.length !== width * height * 4) {
    throw new Error(`river: RGBA buffer length ${data.length} does not match ${width}x${height}x4`)
  }

  const ihdr = new Uint8Array(13)
  writeU32BE(ihdr, 0, width)
  writeU32BE(ihdr, 4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = new Uint8Array(height * (1 + stride))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride)
    raw[rowStart] = 0 // filter None
    raw.set(data.subarray(y * stride, (y + 1) * stride), rowStart + 1)
  }

  const compressed = new Uint8Array(deflateSync(raw))
  const ihdrChunk = makeChunk("IHDR", ihdr)
  const idatChunk = makeChunk("IDAT", compressed)
  const iendChunk = makeChunk("IEND", new Uint8Array(0))

  const out = new Uint8Array(PNG_SIG.length + ihdrChunk.length + idatChunk.length + iendChunk.length)
  let off = 0
  out.set(PNG_SIG, off)
  off += PNG_SIG.length
  out.set(ihdrChunk, off)
  off += ihdrChunk.length
  out.set(idatChunk, off)
  off += idatChunk.length
  out.set(iendChunk, off)
  return out
}

/** Create a new RGBA image filled with an optional constant `[r, g, b, a]` color (defaults to transparent black). */
export function createRgba(
  width: number,
  height: number,
  fill: readonly [number, number, number, number] = [0, 0, 0, 0],
): RgbaImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`river: invalid RGBA image dimensions ${width}x${height}`)
  }
  const data = new Uint8Array(width * height * 4)
  if (fill[0] !== 0 || fill[1] !== 0 || fill[2] !== 0 || fill[3] !== 0) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = fill[0]
      data[i + 1] = fill[1]
      data[i + 2] = fill[2]
      data[i + 3] = fill[3]
    }
  }
  return { width, height, data }
}

/** Crop a sub-rectangle from an RGBA image (out-of-bounds pixels default to transparent black). */
export function cropRgba(img: RgbaImage, x: number, y: number, w: number, h: number): RgbaImage {
  const out = createRgba(w, h)
  const srcX0 = Math.max(0, x)
  const srcY0 = Math.max(0, y)
  const srcX1 = Math.min(img.width, x + w)
  const srcY1 = Math.min(img.height, y + h)
  if (srcX1 <= srcX0 || srcY1 <= srcY0) return out
  const copyW = srcX1 - srcX0
  for (let sy = srcY0; sy < srcY1; sy++) {
    const dy = sy - y
    const dx = srcX0 - x
    const srcOff = (sy * img.width + srcX0) * 4
    const dstOff = (dy * w + dx) * 4
    out.data.set(img.data.subarray(srcOff, srcOff + copyW * 4), dstOff)
  }
  return out
}

/** Blit `src` onto `dst` at `(dx, dy)`. Defaults to overwrite (`blend: false`); set `blend: true` for alpha-over compositing. */
export function blitRgba(
  dst: RgbaImage,
  src: RgbaImage,
  dx: number,
  dy: number,
  opts?: { blend?: boolean },
): void {
  const blend = opts?.blend === true
  const x0 = Math.max(0, dx)
  const y0 = Math.max(0, dy)
  const x1 = Math.min(dst.width, dx + src.width)
  const y1 = Math.min(dst.height, dy + src.height)
  if (x1 <= x0 || y1 <= y0) return

  for (let y = y0; y < y1; y++) {
    const sy = y - dy
    for (let x = x0; x < x1; x++) {
      const sx = x - dx
      const sOff = (sy * src.width + sx) * 4
      const dOff = (y * dst.width + x) * 4
      if (!blend) {
        dst.data[dOff] = src.data[sOff]!
        dst.data[dOff + 1] = src.data[sOff + 1]!
        dst.data[dOff + 2] = src.data[sOff + 2]!
        dst.data[dOff + 3] = src.data[sOff + 3]!
      } else {
        const sa = src.data[sOff + 3]! / 255
        if (sa <= 0) continue
        const da = dst.data[dOff + 3]! / 255
        const outA = sa + da * (1 - sa)
        if (outA <= 0) continue
        dst.data[dOff] = Math.round((src.data[sOff]! * sa + dst.data[dOff]! * da * (1 - sa)) / outA)
        dst.data[dOff + 1] = Math.round((src.data[sOff + 1]! * sa + dst.data[dOff + 1]! * da * (1 - sa)) / outA)
        dst.data[dOff + 2] = Math.round((src.data[sOff + 2]! * sa + dst.data[dOff + 2]! * da * (1 - sa)) / outA)
        dst.data[dOff + 3] = Math.round(outA * 255)
      }
    }
  }
}

/** Nearest-neighbor resize of an RGBA image (preserves crisp pixel-art edges). */
export function scaleNearestRgba(img: RgbaImage, targetWidth: number, targetHeight: number): RgbaImage {
  if (targetWidth === img.width && targetHeight === img.height) {
    return { width: img.width, height: img.height, data: new Uint8Array(img.data) }
  }
  const out = createRgba(targetWidth, targetHeight)
  for (let y = 0; y < targetHeight; y++) {
    const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / targetHeight))
    for (let x = 0; x < targetWidth; x++) {
      const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / targetWidth))
      const sOff = (sy * img.width + sx) * 4
      const dOff = (y * targetWidth + x) * 4
      out.data[dOff] = img.data[sOff]!
      out.data[dOff + 1] = img.data[sOff + 1]!
      out.data[dOff + 2] = img.data[sOff + 2]!
      out.data[dOff + 3] = img.data[sOff + 3]!
    }
  }
  return out
}
