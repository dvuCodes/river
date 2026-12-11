import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createRgba, decodePng, encodePng } from "@river/core"
import { afterAll, describe, expect, it } from "vitest"
import {
  convertProjectSpectrogramToWav,
  createGeminiSpectrogramAudioProvider,
  fftRadix2,
  generateCopyDescribeAnimation,
  generateDesignSheet,
  generateNormalMap,
  generatePoseGuidedAnimation,
  generateProjectAsset,
  generateStudioTurn,
  listAudioProviders,
  paintTiledMap,
  SPECTROGRAM_PROVIDER_ID,
  spectrogramPngToWav,
  type ImageGenerateInput,
} from "../src/index"

const scratch = mkdtempSync(path.join(tmpdir(), "river-nb3-pipeline-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

function makeProject(name: string, imageGen?: Record<string, unknown>): string {
  const root = path.join(scratch, name)
  mkdirSync(path.join(root, "stories"), { recursive: true })
  mkdirSync(path.join(root, "art"), { recursive: true })
  writeFileSync(
    path.join(root, "river.json"),
    JSON.stringify(
      {
        name,
        engine: "godot",
        stories: "stories",
        state: "stories/state.json",
        export: "stories/export",
        adapter: {},
        shots: [],
        ...(imageGen ? { imageGen } : {}),
      },
      null,
      2,
    ),
    "utf8",
  )
  writeFileSync(path.join(root, "stories", "state.json"), "{}\n", "utf8")
  return root
}

function solidPng(w: number, h: number, rgba: readonly [number, number, number, number]): Uint8Array {
  return encodePng(createRgba(w, h, rgba))
}

describe("Step 1: styleKey auto-attachment & pixelSnap post-processing", () => {
  it("prepends river.json imageGen.styleKey as Image 1 and applies pixelSnap in studio & direct generation", async () => {
    const root = makeProject("style-key-proj", {
      styleKey: "art/style_key.png",
      palette: ["#10141f", "#e63946", "#00d4aa"],
      pixelSnap: { cellSize: 2, sampleMode: "mode", alphaThreshold: 128 },
    })
    writeFileSync(path.join(root, "art", "style_key.png"), solidPng(8, 8, [16, 20, 31, 255]))

    const captured: ImageGenerateInput[] = []
    const mockGenerate = async (req: ImageGenerateInput & { provider?: string }) => {
      captured.push(req)
      const bytes = solidPng(16, 16, [228, 60, 72, 255]) // snaps to #e63946 (230, 57, 70)
      return { bytes, mimeType: "image/png" as const, width: 16, height: 16, provider: "gemini", model: "gemini-nano-banana-3" }
    }

    const studio = await generateStudioTurn({ workspaceRoot: root, prompt: "crystal shard" }, { generate: mockGenerate })
    expect(captured[0]!.references).toHaveLength(1)
    expect(captured[0]!.references![0]!.label).toContain("art/style_key.png")
    expect(captured[0]!.prompt).toContain("Style key lock")
    expect(studio.turn.width).toBe(8)
    expect(studio.turn.height).toBe(8)

    // Direct asset generation with styleKey opted out (styleKey: false)
    const direct = await generateProjectAsset(
      { workspaceRoot: root, prompt: "raw shard", outFile: "art/out.png", styleKey: false },
      { generate: mockGenerate },
    )
    expect(captured[1]!.references).toHaveLength(0)
    expect(direct.width).toBe(8)
    const decoded = decodePng(await readFile(path.join(root, "art", "out.png")))
    expect(Array.from(decoded.data.slice(0, 4))).toEqual([230, 57, 70, 255])
  })
})

describe("Step 2: paired normal map pass", () => {
  it("generates an alpha-locked, normalized tangent-space normal map from an existing sprite", async () => {
    const root = makeProject("normal-proj")
    const albedo = createRgba(8, 8, [0, 0, 0, 0])
    for (let y = 2; y < 6; y++) {
      for (let x = 2; x < 6; x++) {
        albedo.data.set([60, 220, 255, 255], (y * 8 + x) * 4)
      }
    }
    writeFileSync(path.join(root, "art", "crystal.png"), encodePng(albedo))

    const seen: ImageGenerateInput[] = []
    const res = await generateNormalMap(
      { workspaceRoot: root, sourceFile: "art/crystal.png", hint: "faceted hexagonal crystal" },
      {
        generate: async (req) => {
          seen.push(req)
          return {
            bytes: solidPng(16, 16, [220, 128, 180, 255]),
            mimeType: "image/png",
            width: 16,
            height: 16,
            provider: "gemini",
            model: "gemini-nano-banana-3",
          }
        },
      },
    )

    expect(res.file).toBe("art/crystal_n.png")
    expect(res.width).toBe(8)
    expect(res.height).toBe(8)
    expect(seen[0]!.prompt).toContain("faceted hexagonal crystal")
    expect(seen[0]!.references).toHaveLength(1)

    const normalImg = decodePng(await readFile(path.join(root, "art", "crystal_n.png")))
    // Outside silhouette -> flat #8080FF transparent
    expect(Array.from(normalImg.data.slice(0, 4))).toEqual([128, 128, 255, 0])
    // Inside silhouette -> opaque normalized vector tilted +X
    const innerOff = (3 * 8 + 3) * 4
    expect(normalImg.data[innerOff + 3]).toBe(255)
    expect(normalImg.data[innerOff]!).toBeGreaterThan(180)
  })
})

describe("Step 3: copy-describe animation, design sheet & pose-guided motion", () => {
  it("tiles base sprite 10x, runs one edit request, generates paired normal map, and exports Godot SpriteFrames", async () => {
    const root = makeProject("anim-proj", { styleKey: "art/key.png" })
    writeFileSync(path.join(root, "art", "key.png"), solidPng(8, 8, [20, 10, 40, 255]))
    writeFileSync(path.join(root, "art", "crystal.png"), solidPng(12, 12, [60, 230, 255, 255]))

    const calls: ImageGenerateInput[] = []
    const res = await generateCopyDescribeAnimation(
      {
        workspaceRoot: root,
        baseSpriteFile: "art/crystal.png",
        frames: Array.from({ length: 10 }, (_, i) => `Frame ${i + 1} shatter step`),
        outFile: "art/crystal_shatter.png",
        saveReferenceSheet: "art/crystal_ref_10x.png",
        withNormalMap: true,
        godotSpriteFramesOut: "art/crystal_shatter.tres",
        animationName: "shatter",
        fps: 12,
        loop: false,
      },
      {
        generate: async (req) => {
          calls.push(req)
          // First call: sprite sheet (60x24 = 5x2 of 12x12); second call: normal map
          const isNormal = req.prompt.includes("normal map")
          return {
            bytes: solidPng(60, 24, isNormal ? [128, 128, 255, 255] : [80, 210, 250, 255]),
            mimeType: "image/png",
            width: 60,
            height: 24,
            provider: "gemini",
            model: "gemini-nano-banana-3",
          }
        },
      },
    )

    expect(calls).toHaveLength(2)
    // First call carries [styleKey, 10x tiled sheet]
    expect(calls[0]!.references).toHaveLength(2)
    const tiledRef = decodePng(calls[0]!.references![1]!.bytes)
    expect(tiledRef.width).toBe(60)
    expect(tiledRef.height).toBe(24)
    expect(calls[0]!.prompt).toContain("10. Frame 10 shatter step")

    expect(res.cols).toBe(5)
    expect(res.rows).toBe(2)
    expect(res.sprites).toHaveLength(10)
    expect(res.normalMapFile).toBe("art/crystal_shatter_n.png")
    expect(res.godotSpriteFramesFile).toBe("art/crystal_shatter.tres")

    const tres = await readFile(path.join(root, "art", "crystal_shatter.tres"), "utf8")
    expect(tres).toContain('[sub_resource type="CanvasTexture" id="CanvasTexture_1"]')
    expect(tres).toContain('normal_texture = ExtResource("2_normal")')
    expect(tres).toContain('"name": &"shatter"')
    expect(tres).toContain('"loop": false')
  })

  it("generates a 4-view design sheet and paints an 8-frame procedural run animation over pose guides", async () => {
    const root = makeProject("pose-proj", { styleKey: "art/key.png" })
    writeFileSync(path.join(root, "art", "key.png"), solidPng(8, 8, [20, 10, 40, 255]))

    const mockGen = async (req: ImageGenerateInput & { provider?: string }) => ({
      bytes: solidPng(128, 64, [200, 120, 240, 255]),
      mimeType: "image/png" as const,
      width: 128,
      height: 64,
      provider: "gemini",
      model: "gemini-nano-banana-3",
    })

    const sheet = await generateDesignSheet(
      { workspaceRoot: root, characterPrompt: "Sola, glowing jungle mage", views: 4, outFile: "art/sola_sheet.png" },
      { generate: mockGen },
    )
    expect(sheet.views).toBe(4)

    const seenPose: ImageGenerateInput[] = []
    const anim = await generatePoseGuidedAnimation(
      {
        workspaceRoot: root,
        designSheetFile: "art/sola_sheet.png",
        posePreset: "run",
        direction: "se",
        frameCount: 8,
        cellSize: 32,
        savePoseGuide: "art/sola_run_pose.png",
        outFile: "art/sola_run_se.png",
        godotSpriteFramesOut: "art/sola_run_se.tres",
      },
      {
        generate: async (req) => {
          seenPose.push(req)
          return mockGen(req)
        },
      },
    )

    // References: [styleKey, designSheet, poseGuide]
    expect(seenPose[0]!.references).toHaveLength(3)
    expect(anim.cols).toBe(4)
    expect(anim.rows).toBe(2)
    expect(anim.frameCount).toBe(8)
    expect(anim.referenceSheetFile).toBe("art/sola_run_pose.png")
    expect(anim.godotSpriteFramesFile).toBe("art/sola_run_se.tres")
  })
})

describe("Step 4: spectrogram-to-audio Griffin-Lim synth & provider", () => {
  it("registers gemini-spectrogram in the global audio provider registry", () => {
    const ids = listAudioProviders().map((p) => p.id)
    expect(ids).toContain(SPECTROGRAM_PROVIDER_ID)
  })

  it("round-trips FFT/IFFT accurately", () => {
    const n = 128
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 5 * i) / n)
    const orig = Float64Array.from(re)
    fftRadix2(re, im, false)
    // Peak energy should be in bin 5
    expect(Math.hypot(re[5]!, im[5]!)).toBeGreaterThan(50)
    fftRadix2(re, im, true)
    for (let i = 0; i < n; i++) {
      expect(re[i]!).toBeCloseTo(orig[i]!, 5)
    }
  })

  it("reconstructs a pitched tone WAV from a bright band on a black spectrogram PNG (including bottom-quarter crop)", async () => {
    const w = 128
    const h = 128
    const img = createRgba(w, h, [0, 0, 0, 255])

    // Paint a bright horizontal magenta ribbon inside the bottom quarter (rows 96..127) at its vertical midpoint
    // Log scale 80 Hz..14000 Hz midpoint = sqrt(80 * 14000) ≈ 1058 Hz
    const midY = 96 + 16
    for (let x = 8; x < w - 8; x++) {
      for (let dy = -1; dy <= 1; dy++) {
        img.data.set([255, 60, 240, 255], ((midY + dy) * w + x) * 4)
      }
    }
    const pngBytes = encodePng(img)

    const wav = spectrogramPngToWav(pngBytes, {
      durationSec: 0.35,
      sampleRate: 22050,
      fftSize: 512,
      griffinLimIters: 8,
      cropRegion: { yStartFrac: 0.75, yEndFrac: 1.0 },
    })

    // Valid RIFF/WAVE header
    expect(Buffer.from(wav.wavBytes.subarray(0, 4)).toString("ascii")).toBe("RIFF")
    expect(Buffer.from(wav.wavBytes.subarray(8, 12)).toString("ascii")).toBe("WAVE")
    expect(wav.samples.length).toBeGreaterThan(4000)

    // Verify reconstructed waveform has non-trivial RMS and dominant spectral energy near ~1 kHz
    const fftN = 1024
    const start = Math.floor(wav.samples.length / 2) - fftN / 2
    const re = new Float64Array(fftN)
    const im = new Float64Array(fftN)
    for (let i = 0; i < fftN; i++) re[i] = wav.samples[start + i]!
    fftRadix2(re, im, false)
    let peakBin = 1
    let peakMag = 0
    for (let k = 1; k < fftN / 2; k++) {
      const m = Math.hypot(re[k]!, im[k]!)
      if (m > peakMag) {
        peakMag = m
        peakBin = k
      }
    }
    const peakHz = (peakBin * 22050) / fftN
    expect(peakHz).toBeGreaterThan(700)
    expect(peakHz).toBeLessThan(1500)

    // Also test mocked provider & project file conversion
    const provider = createGeminiSpectrogramAudioProvider({
      generate: async () => ({
        bytes: pngBytes,
        mimeType: "image/png",
        width: w,
        height: h,
        provider: "gemini",
        model: "gemini-nano-banana-3",
      }),
    })
    const genOut = await provider.generate({ prompt: "rising arcane bolt", kind: "sfx", durationSec: 0.3, sampleRate: 22050 })
    expect(genOut.ext).toBe("wav")
    expect(genOut.mimeType).toBe("audio/wav")

    const root = makeProject("spec-proj")
    writeFileSync(path.join(root, "art", "bolt_sheet.png"), pngBytes)
    const conv = await convertProjectSpectrogramToWav({
      workspaceRoot: root,
      spectrogramFile: "art/bolt_sheet.png",
      outFile: "audio/bolt.wav",
      bottomQuarterOnly: true,
      durationSec: 0.3,
      sampleRate: 22050,
      griffinLimIters: 6,
    })
    expect(conv.file).toBe("audio/bolt.wav")
    expect(conv.bytes).toBeGreaterThan(1000)

    // Overwrite protection & safe path checks
    await expect(
      convertProjectSpectrogramToWav({
        workspaceRoot: root,
        spectrogramFile: "art/bolt_sheet.png",
        outFile: "audio/bolt.wav",
        durationSec: 0.3,
        sampleRate: 22050,
      }),
    ).rejects.toThrow(/already exists/)
    await expect(
      convertProjectSpectrogramToWav({
        workspaceRoot: root,
        spectrogramFile: "art/bolt_sheet.png",
        outFile: "audio/NUL.wav",
        durationSec: 0.3,
      }),
    ).rejects.toThrow(/reserved/)
    await expect(
      convertProjectSpectrogramToWav({
        workspaceRoot: root,
        spectrogramFile: "art/bolt_sheet.png",
        outFile: "audio/nan.wav",
        durationSec: Number.NaN,
      }),
    ).rejects.toThrow(/durationSec/)
  })
})

describe("Step 5: neighbor-aware tiled map painter", () => {
  it("walks a 2x2 plan in scanline order, pastes completed top/left neighbor strips, stitches tiles, and emits normal + CanvasTexture", async () => {
    const root = makeProject("map-proj", { styleKey: "art/key.png" })
    writeFileSync(path.join(root, "art", "key.png"), solidPng(8, 8, [16, 20, 32, 255]))

    // 40x20 layout plan split into 2x2 tiles of 20x10 each:
    // Top-left: #2d6a4f (jungle), Top-right: #6c757d (stone), Bottom-left: #3a86ff (river), Bottom-right: #6c757d (stone)
    const plan = createRgba(40, 20)
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 40; x++) {
        const col: readonly [number, number, number, number] =
          y < 10 && x < 20
            ? [0x2d, 0x6a, 0x4f, 255]
            : y < 10 && x >= 20
              ? [0x6c, 0x75, 0x7d, 255]
              : y >= 10 && x < 20
                ? [0x3a, 0x86, 0xff, 255]
                : [0x6c, 0x75, 0x7d, 255]
        plan.data.set(col, (y * 40 + x) * 4)
      }
    }
    writeFileSync(path.join(root, "art", "arena_plan.png"), encodePng(plan))

    // Distinct painted tile colors so we can prove neighbor pixels were literally pasted into subsequent canvases!
    const tileColors: readonly (readonly [number, number, number, number])[] = [
      [11, 111, 211, 255], // tile (0,0)
      [22, 122, 222, 255], // tile (1,0)
      [33, 133, 233, 255], // tile (0,1)
      [44, 144, 244, 255], // tile (1,1)
    ]

    const tileInputs: { canvas: ReturnType<typeof decodePng>; prompt: string }[] = []
    let tileCall = 0
    const res = await paintTiledMap(
      {
        workspaceRoot: root,
        planFile: "art/arena_plan.png",
        outFile: "art/arena_map.png",
        legend: {
          "#2d6a4f": "mossy jungle floor",
          "#6c757d": "cracked stone lane",
          "#3a86ff": "glowing twilight river",
        },
        tileWidth: 20,
        tileHeight: 10,
        overlapPx: 3,
        saveTilesDir: "art/arena_tiles",
        withNormalMap: true,
        godotCanvasTextureOut: "art/arena_map.tres",
      },
      {
        generate: async (req) => {
          if (req.prompt.includes("normal map")) {
            return {
              bytes: solidPng(40, 20, [128, 128, 255, 255]),
              mimeType: "image/png",
              width: 40,
              height: 20,
              provider: "gemini",
              model: "gemini-nano-banana-3",
            }
          }
          const canvas = decodePng(req.references![1]!.bytes)
          tileInputs.push({ canvas, prompt: req.prompt })
          const color = tileColors[tileCall++]!
          return {
            bytes: solidPng(canvas.width, canvas.height, color),
            mimeType: "image/png",
            width: canvas.width,
            height: canvas.height,
            provider: "gemini",
            model: "gemini-nano-banana-3",
          }
        },
      },
    )

    expect(res.cols).toBe(2)
    expect(res.rows).toBe(2)
    expect(res.width).toBe(40)
    expect(res.height).toBe(20)
    expect(res.overlapPx).toBe(3)
    expect(tileInputs).toHaveLength(4)

    // Tile (0,0): no overlap -> 20x10; only mossy jungle legend detected
    expect(tileInputs[0]!.canvas.width).toBe(20)
    expect(tileInputs[0]!.canvas.height).toBe(10)
    expect(tileInputs[0]!.prompt).toContain("mossy jungle floor")
    expect(tileInputs[0]!.prompt).not.toContain("glowing twilight river")

    // Tile (1,0): leftOverlap=3 -> 23x10; left 3px border MUST contain tile (0,0)'s painted color [11, 111, 211, 255]!
    expect(tileInputs[1]!.canvas.width).toBe(23)
    expect(tileInputs[1]!.canvas.height).toBe(10)
    expect(Array.from(tileInputs[1]!.canvas.data.slice(0, 4))).toEqual([11, 111, 211, 255])

    // Tile (1,1): leftOverlap=3, topOverlap=3 -> 23x13;
    // top-left corner (0,0) comes from tile (0,0) [11, 111, 211], top strip (x=5,y=0) from tile (1,0) [22, 122, 222],
    // left strip (x=0,y=5) from tile (0,1) [33, 133, 233]!
    const c11 = tileInputs[3]!.canvas
    expect(c11.width).toBe(23)
    expect(c11.height).toBe(13)
    expect(Array.from(c11.data.slice(0, 4))).toEqual([11, 111, 211, 255])
    expect(Array.from(c11.data.slice(5 * 4, 6 * 4))).toEqual([22, 122, 222, 255])
    expect(Array.from(c11.data.slice((5 * 23 + 0) * 4, (5 * 23 + 1) * 4))).toEqual([33, 133, 233, 255])

    // Verify stitched master map contains all 4 quadrants cleanly
    const master = decodePng(await readFile(path.join(root, "art", "arena_map.png")))
    expect(Array.from(master.data.slice(0, 4))).toEqual([11, 111, 211, 255])
    expect(Array.from(master.data.slice(25 * 4, 26 * 4))).toEqual([22, 122, 222, 255])
    expect(Array.from(master.data.slice((15 * 40 + 5) * 4, (15 * 40 + 6) * 4))).toEqual([33, 133, 233, 255])
    expect(Array.from(master.data.slice((15 * 40 + 25) * 4, (15 * 40 + 26) * 4))).toEqual([44, 144, 244, 255])

    // Verify normal map + Godot CanvasTexture .tres + tiles manifest
    expect(res.normalMapFile).toBe("art/arena_map_n.png")
    expect(res.godotCanvasTextureFile).toBe("art/arena_map.tres")
    const tres = await readFile(path.join(root, "art", "arena_map.tres"), "utf8")
    expect(tres).toContain('[gd_resource type="CanvasTexture"')
    expect(tres).toContain('diffuse_texture = ExtResource("1_diffuse")')
    expect(tres).toContain('normal_texture = ExtResource("2_normal")')
    const tilesManifest = JSON.parse(await readFile(path.join(root, "art", "arena_tiles", "tiles.json"), "utf8"))
    expect(tilesManifest.tiles).toHaveLength(4)

    // Pre-flight validation fails BEFORE calling generate when godotCanvasTextureOut lacks withNormalMap
    let wastedCalls = 0
    await expect(
      paintTiledMap(
        {
          workspaceRoot: root,
          planFile: "art/arena_plan.png",
          outFile: "art/arena_map2.png",
          legend: { "#2d6a4f": "jungle" },
          godotCanvasTextureOut: "art/arena_map2.tres",
        },
        {
          generate: async () => {
            wastedCalls++
            throw new Error("should not run")
          },
        },
      ),
    ).rejects.toThrow(/withNormalMap/)
    expect(wastedCalls).toBe(0)

    // Downscaling pixelSnap keeps tiles.json & saved tile PNG coordinates consistent with finalMaster
    const downRes = await paintTiledMap(
      {
        workspaceRoot: root,
        planFile: "art/arena_plan.png",
        outFile: "art/arena_small.png",
        legend: { "#2d6a4f": "jungle", "#6c757d": "stone", "#3a86ff": "river" },
        tileWidth: 20,
        tileHeight: 10,
        overlapPx: 2,
        pixelSnap: { cellSize: 2, upscaleToSource: false },
        saveTilesDir: "art/arena_small_tiles",
      },
      {
        generate: async (req) => {
          const canvas = decodePng(req.references![1]!.bytes)
          return {
            bytes: solidPng(canvas.width, canvas.height, [40, 120, 80, 255]),
            mimeType: "image/png",
            width: canvas.width,
            height: canvas.height,
            provider: "gemini",
            model: "gemini-nano-banana-3",
          }
        },
      },
    )
    expect(downRes.width).toBe(20)
    expect(downRes.height).toBe(10)
    expect(downRes.tileWidth).toBe(10)
    expect(downRes.tileHeight).toBe(5)
    const smallTile = decodePng(await readFile(path.join(root, "art", "arena_small_tiles", "tile_r00_c00.png")))
    expect(smallTile.width).toBe(10)
    expect(smallTile.height).toBe(5)
  })
})
