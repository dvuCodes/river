import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  ASSET_ROLE,
  RESERVED_AUTHORS,
  assertAssetTargetPath,
  assertAssetsDir,
  cardImageFile,
  defaultAssetPath,
  extForMime,
  formatBoard,
  imageSize,
  imageSizeFromBytes,
  isPngWithAlpha,
  jobAssetName,
  jobKind,
  loadProject,
  mimeForExt,
  type Board,
  type Card,
} from "../../src/index"

function buildPngHeader(width: number, height: number, colorType = 6): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = colorType
  return buf
}

function buildGifHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(14)
  buf.write("GIF89a", 0, "ascii")
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  return buf
}

function buildWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write("RIFF", 0, "ascii")
  buf.write("WEBP", 8, "ascii")
  buf.write("VP8X", 12, "ascii")
  buf.writeUIntLE(width - 1, 24, 3)
  buf.writeUIntLE(height - 1, 27, 3)
  return buf
}

function buildJpegHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(13)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0
  buf.writeUInt16BE(11, 4)
  buf[6] = 8
  buf.writeUInt16BE(height, 7)
  buf.writeUInt16BE(width, 9)
  return buf
}

let tempDir: string
let projectDir: string
let outsideDir: string

beforeEach(() => {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-assets-core-")))
  projectDir = path.join(tempDir, "game")
  outsideDir = path.join(tempDir, "outside")
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 })
})

describe("imageSizeFromBytes and imageSize", () => {
  it("parses PNG, JPEG, WebP, and GIF dimensions and alpha channels", async () => {
    const pngRgba = buildPngHeader(1024, 768, 6)
    expect(imageSizeFromBytes(pngRgba)).toEqual({ w: 1024, h: 768, mimeType: "image/png" })
    expect(isPngWithAlpha(pngRgba)).toBe(true)

    const pngRgb = buildPngHeader(64, 32, 2)
    expect(imageSizeFromBytes(pngRgb)).toEqual({ w: 64, h: 32, mimeType: "image/png" })
    expect(isPngWithAlpha(pngRgb)).toBe(false)

    expect(imageSizeFromBytes(buildGifHeader(120, 90))).toEqual({ w: 120, h: 90, mimeType: "image/gif" })
    expect(imageSizeFromBytes(buildWebpVp8x(512, 256))).toEqual({ w: 512, h: 256, mimeType: "image/webp" })
    expect(imageSizeFromBytes(buildJpegHeader(800, 600))).toEqual({ w: 800, h: 600, mimeType: "image/jpeg" })
    expect(imageSizeFromBytes(Buffer.from("not an image"))).toBeUndefined()

    const file = path.join(projectDir, "test.png")
    writeFileSync(file, pngRgba)
    expect(await imageSize(file)).toEqual({ w: 1024, h: 768 })
    expect(await imageSize(path.join(projectDir, "missing.png"))).toBeUndefined()
  })
})

describe("asset path guards and helpers", () => {
  it("computes extensions, MIME types, and default paths", () => {
    expect(extForMime("image/png")).toBe(".png")
    expect(extForMime("image/jpeg")).toBe(".jpg")
    expect(mimeForExt("assets/hydrant.JPEG")).toBe("image/jpeg")
    expect(mimeForExt("assets/hydrant.txt")).toBeUndefined()
    expect(jobAssetName("b", "image/png")).toBe("asset_b.png")
    expect(defaultAssetPath("assets/generated", "j_abc12345", "a")).toBe("assets/generated/j_abc12345/asset_a.png")
  })

  it("validates asset target paths and blocks traversal, reserved names, bad MIME, and symlink escapes", () => {
    const project = { root: projectDir }
    expect(assertAssetTargetPath(project, "assets\\sprites\\hydrant.png", "image/png")).toBe("assets/sprites/hydrant.png")
    expect(assertAssetsDir(project, "assets/generated")).toBe("assets/generated")

    expect(() => assertAssetTargetPath(project, "../escape.png")).toThrow(/without '\.\.'/)
    expect(() => assertAssetTargetPath(project, ".git/hooks/a.png")).toThrow(/start or end with '\.'/)
    expect(() => assertAssetTargetPath(project, ".river/jobs/a.png")).toThrow(/start or end with '\.'/)
    expect(() => assertAssetTargetPath(project, "assets/CON.png")).toThrow(/reserved/)
    expect(() => assertAssetTargetPath(project, "assets/sprite.txt")).toThrow(/extension/)
    expect(() => assertAssetTargetPath(project, "assets/sprite.jpg", "image/png")).toThrow(/does not match image type/)

    const link = path.join(projectDir, "linked_out")
    let linked = false
    try {
      symlinkSync(outsideDir, link, process.platform === "win32" ? "junction" : "dir")
      linked = true
    } catch {
      // Unprivileged Windows environments without Developer Mode cannot create symlinks; skip symlink check only if OS forbids it.
    }
    if (linked) {
      expect(() => assertAssetTargetPath(project, "linked_out/puddle.png")).toThrow(/outside the project root/)
      expect(() => assertAssetsDir(project, "linked_out")).toThrow(/outside the project root/)
    }
  })
})

describe("manifest imageGen and asset board types", () => {
  it("loads imageGen defaults from river.json and rejects invalid presets", async () => {
    const baseManifest = {
      name: "Test Game",
      engine: "godot",
      stories: "stories",
      state: "stories/state.json",
      export: "stories/export",
      imageGen: {
        provider: "gemini",
        model: "gemini-nano-banana-3",
        assetsDir: "assets/sprites",
        aspectRatio: "16:9",
        size: "2K",
        background: "transparent",
        count: 3,
        stylePrompt: "16-bit pixel art, warm lighting",
      },
    }
    writeFileSync(path.join(projectDir, "river.json"), JSON.stringify(baseManifest))
    const loaded = await loadProject(projectDir)
    expect(loaded.manifest.imageGen).toEqual(baseManifest.imageGen)

    writeFileSync(
      path.join(projectDir, "river.json"),
      JSON.stringify({ ...baseManifest, imageGen: { aspectRatio: "7:1" } }),
    )
    await expect(loadProject(projectDir)).rejects.toThrow(/river\.json.*invalid/i)
  })

  it("formats pending and settled asset cards and registers asset role", () => {
    expect(RESERVED_AUTHORS).toContain(ASSET_ROLE)
    expect(jobKind({ kind: "asset" })).toBe("asset")

    const pendingCard: Card = {
      id: "c_1",
      kind: "asset",
      x: 100,
      y: 200,
      w: 260,
      ref: "j_1234abcd",
      variant: "b",
      label: "B",
      madeBy: ASSET_ROLE,
      pending: { markId: "m_1", jobId: "j_1234abcd" },
      createdAt: "2026-12-09T00:00:00.000Z",
    }
    const settledCard: Card = {
      id: "c_2",
      kind: "asset",
      x: 400,
      y: 200,
      w: 260,
      ref: "assets/sprites/hydrant.png",
      madeBy: ASSET_ROLE,
      createdAt: "2026-12-09T00:00:00.000Z",
    }
    expect(cardImageFile(pendingCard)).toBe(".river/jobs/j_1234abcd/asset_b.png")
    expect(cardImageFile(settledCard)).toBe("assets/sprites/hydrant.png")

    const board: Board = { name: "main", cards: [pendingCard, settledCard], marks: [], edges: [] }
    const formatted = formatBoard(board)
    expect(formatted).toContain("c_1  asset")
    expect(formatted).toContain(".river/jobs/j_1234abcd/asset_b.png")
    expect(formatted).toContain("c_2  asset")
    expect(formatted).toContain("assets/sprites/hydrant.png")
  })
})
