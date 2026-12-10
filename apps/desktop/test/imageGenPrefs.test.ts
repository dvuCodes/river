import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { listImageProviders } from "@river/agent"
import { DEFAULT_ASSETS_DIR, DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_PROVIDER } from "@river/core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  applyImageGenPrefsPatch,
  buildImageGenStatus,
  parseImageBaseUrl,
  parseTargetDir,
  type StoredImageGenPrefs,
} from "../src/main/imageGenPrefs"
import { riverFilePath } from "../src/main/riverFile"

describe("parseImageBaseUrl", () => {
  it("accepts http and https URLs, trims trailing slashes, and clears empty strings", () => {
    expect(parseImageBaseUrl("https://generativelanguage.googleapis.com///")).toBe("https://generativelanguage.googleapis.com")
    expect(parseImageBaseUrl("http://127.0.0.1:8787/proxy/")).toBe("http://127.0.0.1:8787/proxy")
    expect(parseImageBaseUrl("")).toBeUndefined()
    expect(parseImageBaseUrl("   ")).toBeUndefined()
  })

  it("rejects non-http(s) protocols and invalid URLs", () => {
    expect(() => parseImageBaseUrl("javascript:alert(1)")).toThrow(/http:\/\/ or https:\/\//)
    expect(() => parseImageBaseUrl("file:///etc/passwd")).toThrow(/http:\/\/ or https:\/\//)
    expect(() => parseImageBaseUrl("not-a-url")).toThrow(/Invalid image base URL/)
  })
})

describe("parseTargetDir", () => {
  it("normalizes relative folder paths and clears empty strings", () => {
    expect(parseTargetDir("assets/sprites/")).toBe("assets/sprites")
    expect(parseTargetDir("  assets\\ui\\icons  ")).toBe("assets/ui/icons")
    expect(parseTargetDir("")).toBeUndefined()
    expect(parseTargetDir("   ")).toBeUndefined()
  })

  it("rejects traversal, hidden dot segments, and invalid inputs", () => {
    expect(() => parseTargetDir("../escape")).toThrow()
    expect(() => parseTargetDir(".river/secrets")).toThrow()
    expect(() => parseTargetDir("/abs/path")).toThrow()
    expect(() => parseTargetDir(123)).toThrow()
  })
})

describe("applyImageGenPrefsPatch", () => {
  const providers = listImageProviders()

  it("updates provider, model, endpoint, mode, and asset defaults cleanly", () => {
    const start: StoredImageGenPrefs = {}
    const next = applyImageGenPrefsPatch(
      start,
      {
        provider: "gemini",
        model: "gemini-nano-banana-3",
        baseUrl: "https://example.test/v1/",
        apiMode: "generateContent",
        aspectRatio: "16:9",
        size: "2K",
        background: "opaque",
        count: 4,
        targetDir: "assets/scenes",
      },
      providers,
    )
    expect(next.provider).toBe("gemini")
    expect(next.model).toBe("gemini-nano-banana-3")
    expect(next.baseUrl).toBe("https://example.test/v1")
    expect(next.apiMode).toBe("generateContent")
    expect(next.defaults).toEqual({
      aspectRatio: "16:9",
      size: "2K",
      background: "opaque",
      count: 4,
      targetDir: "assets/scenes",
    })

    const cleared = applyImageGenPrefsPatch(next, { baseUrl: "", apiMode: "", targetDir: "" }, providers)
    expect(cleared.baseUrl).toBeUndefined()
    expect(cleared.apiMode).toBeUndefined()
    expect(cleared.defaults?.targetDir).toBeUndefined()
  })

  it("resets model to the new provider default when switching providers without specifying model", () => {
    const customProviders = [
      ...providers,
      {
        id: "mock-studio",
        label: "Mock Studio",
        defaultModel: "mock-v2",
        knownModels: ["mock-v2"],
        envKeys: ["MOCK_KEY"],
        capabilities: {
          transparentBackground: false,
          svgLayers: false,
          colorFontControl: false,
          adaptiveSceneEffects: false,
          referenceImages: false,
          maxReferenceImages: 0,
          multiTurnRevision: false,
          supportedSizes: ["1K"] as const,
          supportedAspectRatios: ["1:1"] as const,
          supportedMimeTypes: ["image/png"] as const,
        },
      },
    ]
    const current: StoredImageGenPrefs = { provider: "gemini", model: "gemini-nano-banana-3" }
    const switched = applyImageGenPrefsPatch(current, { provider: "mock-studio" }, customProviders)
    expect(switched.provider).toBe("mock-studio")
    expect(switched.model).toBe("mock-v2")

    const withExplicitModel = applyImageGenPrefsPatch(current, { provider: "mock-studio", model: "mock-custom" }, customProviders)
    expect(withExplicitModel.model).toBe("mock-custom")
  })

  it("rejects unknown provider or out-of-range options", () => {
    expect(() => applyImageGenPrefsPatch({}, { provider: "unknown" }, providers)).toThrow(/Unknown image provider/)
    expect(() => applyImageGenPrefsPatch({}, { aspectRatio: "21:9" as never }, providers)).toThrow(/Invalid aspect ratio/)
    expect(() => applyImageGenPrefsPatch({}, { size: "8K" as never }, providers)).toThrow(/Invalid image size/)
    expect(() => applyImageGenPrefsPatch({}, { background: "checkerboard" as never }, providers)).toThrow(/Invalid background/)
    expect(() => applyImageGenPrefsPatch({}, { count: 9 }, providers)).toThrow(/between 1 and 5/)
    expect(() => applyImageGenPrefsPatch({}, { apiMode: "soap" as never }, providers)).toThrow(/Unknown API mode/)
  })
})

describe("buildImageGenStatus", () => {
  const providers = listImageProviders()

  it("merges stored prefs over project imageGen config and built-in defaults", () => {
    const status = buildImageGenStatus({
      prefs: {
        defaults: { size: "4K" },
      },
      projectImageGen: {
        provider: "gemini",
        model: "gemini-3-pro-image-preview",
        assetsDir: "assets/props",
        aspectRatio: "4:3",
        size: "2K",
        background: "opaque",
        count: 2,
      },
      providers,
      hasStoredKey: false,
      envKeyName: "GEMINI_API_KEY",
      encryptionAvailable: true,
    })

    expect(status.provider).toBe("gemini")
    expect(status.model).toBe("gemini-3-pro-image-preview")
    expect(status.keySource).toBe("env")
    expect(status.hasKey).toBe(true)
    expect(status.defaults).toEqual({
      aspectRatio: "4:3",
      size: "4K",
      background: "opaque",
      count: 2,
      targetDir: "assets/props",
    })
  })

  it("prioritizes stored key over env key and reports none when neither is set", () => {
    const stored = buildImageGenStatus({
      prefs: {},
      providers,
      hasStoredKey: true,
      envKeyName: "GEMINI_API_KEY",
      encryptionAvailable: true,
    })
    expect(stored.keySource).toBe("stored")
    expect(stored.hasKey).toBe(true)

    const none = buildImageGenStatus({
      prefs: {},
      providers,
      hasStoredKey: false,
      encryptionAvailable: false,
    })
    expect(none.keySource).toBe("none")
    expect(none.hasKey).toBe(false)
    expect(none.provider).toBe(DEFAULT_IMAGE_PROVIDER)
    expect(none.model).toBe(DEFAULT_IMAGE_MODEL)
    expect(none.defaults.targetDir).toBe(DEFAULT_ASSETS_DIR)
  })
})

describe("riverFilePath for generated assets", () => {
  let base: string
  let root: string

  beforeEach(() => {
    base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-asset-file-")))
    root = path.join(base, "game")
    mkdirSync(path.join(root, "assets", "generated"), { recursive: true })
    writeFileSync(path.join(root, "assets", "generated", "hero.png"), "png")
    mkdirSync(path.join(base, "outside"), { recursive: true })
    writeFileSync(path.join(base, "outside", "secret.png"), "png")
  })

  afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }))

  it("resolves generated assets inside the project and rejects traversal", () => {
    expect(riverFilePath({ root }, "river-file://project/assets/generated/hero.png")).toBe(
      path.join(root, "assets", "generated", "hero.png"),
    )
    expect(riverFilePath({ root }, "river-file://project/assets%2F..%2F..%2Foutside%2Fsecret.png")).toBeNull()
  })
})
