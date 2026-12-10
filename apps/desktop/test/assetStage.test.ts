import { describe, expect, it } from "vitest"
import type { AssetStudioSessionDTO, ProjectAssetFileDTO } from "../src/shared/api"
import {
  extFromMime,
  findBundleForFile,
  formatAssetBytes,
  formatBundleCountLabel,
  formatFromMime,
  formatLabelFromMime,
  groupProjectAssets,
  inferCategoryFromBucket,
  projectAssetFileName,
  projectAssetStem,
  reconcileAssetStageSelection,
  resolveStageAsset,
  suggestBundleExportPath,
  type AssetStageSelection,
} from "../src/renderer/src/views/assetStage"

const projectFile = (relPath: string, mimeType: ProjectAssetFileDTO["mimeType"] = "image/png", mtimeMs = 1000): ProjectAssetFileDTO => ({
  relPath,
  mimeType,
  sizeBytes: 4096,
  mtimeMs,
  url: `river-file://project/${relPath}?v=${mtimeMs}`,
})

const studioSession = (id: string, title = "Hero Strip"): AssetStudioSessionDTO => ({
  id,
  title,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  turns: [
    {
      id: `${id}_t1`,
      index: 1,
      createdAt: "2026-01-01T00:00:00Z",
      prompt: "pixel knight sprite",
      provider: "gemini",
      model: "gemini-nano-banana-3",
      format: "png",
      mimeType: "image/png",
      aspectRatio: "1:1",
      size: "1K",
      background: "transparent",
      file: "turn_01.png",
      width: 512,
      height: 512,
      hasAlpha: true,
      url: `river-file://project/.river/assets/${id}/turn_01.png?v=1`,
    },
  ],
})

describe("assetStage selection and resolution", () => {
  it("resolves a selected project asset even when there are no studio sessions", () => {
    const files = [projectFile("assets/sprites/lantern_sealed.png"), projectFile("assets/ui/hud.svg", "image/svg+xml")]
    const sel: AssetStageSelection = { kind: "project", relPath: "assets/sprites/lantern_sealed.png" }

    const resolved = resolveStageAsset(sel, [], files)
    expect(resolved).toEqual({
      kind: "project",
      file: files[0],
      key: "project:assets/sprites/lantern_sealed.png",
      url: "river-file://project/assets/sprites/lantern_sealed.png?v=1000",
      mimeType: "image/png",
      formatLabel: "PNG",
      isSvg: false,
      label: "assets/sprites/lantern_sealed.png",
      stem: "lantern_sealed",
    })
  })

  it("marks SVG project assets with isSvg=true and SVG format label", () => {
    const files = [projectFile("assets/ui/hud.svg", "image/svg+xml")]
    const resolved = resolveStageAsset({ kind: "project", relPath: "assets/ui/hud.svg" }, [], files)
    expect(resolved?.kind).toBe("project")
    expect(resolved?.isSvg).toBe(true)
    expect(resolved?.formatLabel).toBe("SVG")
  })

  it("returns null for empty selection so the generator welcome card is shown", () => {
    const files = [projectFile("assets/sprites/lantern_sealed.png")]
    expect(resolveStageAsset({ kind: "empty" }, [], files)).toBeNull()
  })

  it("preserves a selected project asset across background refreshes and reflects updated URLs", () => {
    const sessions = [studioSession("s_1")]
    const filesV1 = [projectFile("assets/sprites/lantern_sealed.png", "image/png", 1000)]
    const filesV2 = [projectFile("assets/sprites/lantern_sealed.png", "image/png", 2500)]
    const current: AssetStageSelection = { kind: "project", relPath: "assets/sprites/lantern_sealed.png" }

    const next = reconcileAssetStageSelection(current, sessions, filesV2, false)
    expect(next).toEqual(current)
    expect(resolveStageAsset(next, sessions, filesV2)?.url).toBe("river-file://project/assets/sprites/lantern_sealed.png?v=2500")
    expect(resolveStageAsset(current, sessions, filesV1)?.url).toBe("river-file://project/assets/sprites/lantern_sealed.png?v=1000")
  })

  it("clears project asset selection if the file is removed from disk", () => {
    const current: AssetStageSelection = { kind: "project", relPath: "assets/sprites/deleted.png" }
    const next = reconcileAssetStageSelection(current, [], [projectFile("assets/sprites/other.png")], false)
    expect(next).toEqual({ kind: "empty" })
  })

  it("falls back to a sibling variant when an active variant is deleted from a multi-variant bundle", () => {
    const current: AssetStageSelection = {
      kind: "project",
      relPath: "assets/sprites/knight_walk.png",
      bundleId: "sprites/knight",
    }
    const remaining = [projectFile("assets/sprites/knight_idle.png")]
    expect(reconcileAssetStageSelection(current, [], remaining, false)).toEqual({
      kind: "project",
      relPath: "assets/sprites/knight_idle.png",
      bundleId: "sprites/knight",
    })
  })

  it("falls back to empty when the last file in the active bundle is deleted", () => {
    const current: AssetStageSelection = {
      kind: "project",
      relPath: "assets/sprites/knight_idle.png",
      bundleId: "sprites/knight",
    }
    const remaining = [projectFile("assets/sprites/slime_idle.png")]
    expect(reconcileAssetStageSelection(current, [], remaining, false)).toEqual({ kind: "empty" })
  })

  it("falls back cleanly when the active studio session or active turn is deleted", () => {
    const s1 = studioSession("s_1", "Knight")
    const s2 = studioSession("s_2", "Slime")
    const s2WithTwoTurns: AssetStudioSessionDTO = {
      ...s2,
      turns: [
        ...s2.turns,
        { ...s2.turns[0]!, id: "s_2_t2", index: 2, file: "turn_02.png" },
      ],
    }

    expect(
      reconcileAssetStageSelection(
        { kind: "session", sessionId: "s_1", turnId: "s_1_t1" },
        [s2WithTwoTurns],
        [],
        false,
      ),
    ).toEqual({
      kind: "session",
      sessionId: "s_2",
      turnId: "s_2_t2",
    })

    expect(
      reconcileAssetStageSelection(
        { kind: "session", sessionId: "s_1", turnId: "s_1_t1" },
        [],
        [],
        false,
      ),
    ).toEqual({ kind: "empty" })

    expect(
      reconcileAssetStageSelection(
        { kind: "session", sessionId: "s_2", turnId: "s_2_t2" },
        [s2],
        [],
        false,
      ),
    ).toEqual({
      kind: "session",
      sessionId: "s_2",
      turnId: "s_2_t1",
    })
  })

  it("auto-selects the newest studio session on initial load but preserves + New empty state on later refreshes", () => {
    const sessions = [studioSession("s_1")]
    const files = [projectFile("assets/sprites/lantern_sealed.png")]

    expect(reconcileAssetStageSelection({ kind: "empty" }, sessions, files, true)).toEqual({
      kind: "session",
      sessionId: "s_1",
      turnId: "s_1_t1",
    })
    expect(reconcileAssetStageSelection({ kind: "empty" }, sessions, files, false)).toEqual({
      kind: "empty",
    })
  })

  it("formats asset metadata helpers cleanly", () => {
    expect(extFromMime("image/png")).toBe(".png")
    expect(extFromMime("image/webp")).toBe(".webp")
    expect(extFromMime("image/jpeg")).toBe(".jpg")
    expect(extFromMime("image/svg+xml")).toBe(".svg")
    expect(formatFromMime("image/png")).toBe("png")
    expect(formatFromMime("image/webp")).toBe("webp")
    expect(formatFromMime("image/jpeg")).toBe("jpeg")
    expect(formatFromMime("image/svg+xml")).toBe("svg")
    expect(formatLabelFromMime("image/png")).toBe("PNG")
    expect(formatLabelFromMime("image/webp")).toBe("WEBP")
    expect(formatLabelFromMime("image/jpeg")).toBe("JPEG")
    expect(formatLabelFromMime("image/svg+xml")).toBe("SVG")
    expect(projectAssetFileName("assets/sprites/knight_idle.png")).toBe("knight_idle.png")
    expect(projectAssetFileName("assets\\backdrops\\crypt.webp")).toBe("crypt.webp")
    expect(projectAssetStem("assets/sprites/knight_idle.png")).toBe("knight_idle")
    expect(projectAssetStem("assets\\backdrops\\crypt.webp")).toBe("crypt")
    expect(formatAssetBytes(512)).toBe("512 B")
    expect(formatAssetBytes(2048)).toBe("2.0 KB")
    expect(formatAssetBytes(24 * 1024)).toBe("24 KB")
    expect(formatAssetBytes(2.5 * 1024 * 1024)).toBe("2.5 MB")

    const spriteBundle = groupProjectAssets([
      projectFile("assets/sprites/knight_idle.png"),
      projectFile("assets/sprites/knight_walk.png"),
      projectFile("assets/sprites/knight_jump.png"),
    ])[0]!.bundles[0]!
    const singleSprite = groupProjectAssets([projectFile("assets/sprites/hero.png")])[0]!.bundles[0]!
    const backdropMulti = groupProjectAssets([
      projectFile("assets/backdrops/crypt_base.png"),
      projectFile("assets/backdrops/crypt_lit.png"),
    ])[0]!.bundles[0]!
    const backdropSingle = groupProjectAssets([projectFile("assets/backdrops/crypt_hall.png")])[0]!.bundles[0]!

    expect(formatBundleCountLabel(spriteBundle)).toBe("3 animations")
    expect(formatBundleCountLabel(singleSprite)).toBe("1 sprite")
    expect(formatBundleCountLabel(backdropMulti)).toBe("2 variants")
    expect(formatBundleCountLabel(backdropSingle)).toBe("1 asset")
  })
})

describe("project asset bundling", () => {
  it("bundles flat multi-word sprite animations into one entity with Idle as cover", () => {
    const files = [
      projectFile("assets/sprites/stag_warden_walk.png", "image/png", 1000),
      projectFile("assets/sprites/stag_warden_attack.png", "image/png", 2000),
      projectFile("assets/sprites/stag_warden_idle.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.key).toBe("sprites")
    expect(groups[0]?.label).toBe("Sprites")
    expect(groups[0]?.bundles).toHaveLength(1)

    const bundle = groups[0]!.bundles[0]!
    expect(bundle.id).toBe("sprites/stag_warden")
    expect(bundle.name).toBe("Stag Warden")
    expect(bundle.slug).toBe("stag_warden")
    expect(bundle.usesEntitySubdir).toBe(false)
    expect(bundle.dir).toBe("assets/sprites")
    expect(bundle.latestMtimeMs).toBe(2000)
    expect(bundle.cover.label).toBe("Idle")
    expect(bundle.items.map((v) => v.label)).toEqual(["Idle", "Attack", "Walk"])
  })

  it("absorbs unrecognized animation verbs into an existing base entity in the same directory", () => {
    const files = [
      projectFile("assets/sprites/knight_idle.png", "image/png", 1000),
      projectFile("assets/sprites/knight_walk.png", "image/png", 1100),
      projectFile("assets/sprites/knight_slam.png", "image/png", 1200),
      projectFile("assets/sprites/knight_heavy_attack.png", "image/png", 1250),
      projectFile("assets/sprites/stag_warden_idle.png", "image/png", 900),
      projectFile("assets/sprites/stag_warden_lunge.png", "image/png", 950),
      projectFile("assets/sprites/stag_warden_rear_attack.png", "image/png", 960),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    const bundles = groups[0]!.bundles
    expect(bundles.map((b) => b.name)).toEqual(["Knight", "Stag Warden"])
    expect(bundles[0]!.items.map((v) => v.label)).toEqual(["Idle", "Heavy Attack", "Slam", "Walk"])
    expect(bundles[1]!.items.map((v) => v.label)).toEqual(["Idle", "Lunge", "Rear Attack"])
  })

  it("groups sibling files with all-unrecognized suffixes under their shared entity prefix", () => {
    const files = [
      projectFile("assets/sprites/stag_leap.png"),
      projectFile("assets/sprites/stag_roar.png"),
      projectFile("assets/sprites/stag_graze.png"),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.bundles).toHaveLength(1)
    const stag = groups[0]!.bundles[0]!
    expect(stag.name).toBe("Stag")
    expect(stag.items.map((v) => v.label)).toEqual(["Graze", "Leap", "Roar"])
  })

  it("does not falsely merge distinct entities that share a modifier adjective", () => {
    const files = [
      projectFile("assets/sprites/dark_knight_idle.png", "image/png", 2000),
      projectFile("assets/sprites/dark_slime_idle.png", "image/png", 1500),
      projectFile("assets/sprites/red_dragon.png", "image/png", 1200),
      projectFile("assets/sprites/red_potion.png", "image/png", 1100),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.bundles.map((b) => b.name)).toEqual([
      "Dark Knight",
      "Dark Slime",
      "Red Dragon",
      "Red Potion",
    ])
  })

  it("separates asset categories and orders Sprites before Backdrops", () => {
    const files = [
      projectFile("assets/backdrops/crypt_hall.png", "image/png", 5000),
      projectFile("assets/sprites/lantern_sealed.png", "image/png", 1000),
      projectFile("assets/sprites/lantern_open.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups.map((g) => ({ key: g.key, label: g.label }))).toEqual([
      { key: "sprites", label: "Sprites" },
      { key: "backdrops", label: "Backdrops" },
    ])
    expect(groups[0]!.bundles[0]!.name).toBe("Lantern")
    expect(groups[0]!.bundles[0]!.items.map((v) => v.label)).toEqual(["Open", "Sealed"])
    expect(groups[1]!.bundles[0]!.name).toBe("Crypt Hall")
    expect(groups[1]!.bundles[0]!.items.map((v) => v.label)).toEqual(["Base"])
  })

  it("groups entity subfolders and merges flat files matching the same category and slug", () => {
    const files = [
      projectFile("assets/sprites/stag/idle.png", "image/png", 1000),
      projectFile("assets/sprites/stag/run.png", "image/png", 1200),
      projectFile("assets/sprites/stag_jump.png", "image/png", 1500),
      projectFile("assets/generated/hero-fighter/sprite_01.png", "image/png", 900),
    ]

    const groups = groupProjectAssets(files)
    expect(groups.map((g) => g.key)).toEqual(["sprites", "generated"])

    const stag = groups[0]!.bundles[0]!
    expect(stag.id).toBe("sprites/stag")
    expect(stag.name).toBe("Stag")
    expect(stag.usesEntitySubdir).toBe(true)
    expect(stag.dir).toBe("assets/sprites/stag")
    expect(stag.items.map((v) => v.label)).toEqual(["Idle", "Jump", "Run"])

    const hero = groups[1]!.bundles[0]!
    expect(hero.id).toBe("generated/hero_fighter")
    expect(hero.name).toBe("Hero Fighter")
    expect(hero.usesEntitySubdir).toBe(true)
    expect(hero.dir).toBe("assets/generated/hero-fighter")
    expect(hero.items.map((v) => v.label)).toEqual(["Sprite 01"])
  })

  it("locates the owning bundle and variant for any member path", () => {
    const files = [
      projectFile("assets/sprites/knight_idle.png"),
      projectFile("assets/sprites/knight_walk.png"),
    ]
    const groups = groupProjectAssets(files)

    const match = findBundleForFile(groups, "assets/sprites/knight_walk.png")
    expect(match?.bundle.id).toBe("sprites/knight")
    expect(match?.variant.label).toBe("Walk")
    expect(findBundleForFile(groups, "assets/sprites/missing.png")).toBeNull()
  })

  it("maps bucket folders to AssetCategory values", () => {
    expect(inferCategoryFromBucket("sprites")).toBe("sprite")
    expect(inferCategoryFromBucket("sprite")).toBe("sprite")
    expect(inferCategoryFromBucket("tilesets")).toBe("tileset")
    expect(inferCategoryFromBucket("tiles")).toBe("tileset")
    expect(inferCategoryFromBucket("props")).toBe("prop")
    expect(inferCategoryFromBucket("items")).toBe("prop")
    expect(inferCategoryFromBucket("fx")).toBe("fx")
    expect(inferCategoryFromBucket("vfx")).toBe("fx")
    expect(inferCategoryFromBucket("ui")).toBe("ui")
    expect(inferCategoryFromBucket("hud")).toBe("ui")
    expect(inferCategoryFromBucket("backdrops")).toBe("backdrop")
    expect(inferCategoryFromBucket("backgrounds")).toBe("backdrop")
    expect(inferCategoryFromBucket("generated")).toBeUndefined()
    expect(inferCategoryFromBucket("assets")).toBeUndefined()
  })

  it("suggests bundle export paths that round-trip back into the same bundle", () => {
    const flatFiles = [
      projectFile("assets/sprites/stag_idle.png", "image/png", 1000),
      projectFile("assets/sprites/stag_walk.png", "image/png", 1100),
    ]
    const flatBundle = groupProjectAssets(flatFiles)[0]!.bundles[0]!
    const flatPath = suggestBundleExportPath(flatBundle, "Glowing Trim!", "png")
    expect(flatPath).toBe("assets/sprites/stag_glowing_trim.png")
    expect(suggestBundleExportPath(flatBundle, "   ", ".webp")).toBe("assets/sprites/stag_variant.webp")

    const flatRegrouped = groupProjectAssets([...flatFiles, projectFile(flatPath, "image/png", 1200)])
    expect(flatRegrouped[0]!.bundles).toHaveLength(1)
    expect(flatRegrouped[0]!.bundles[0]!.items.map((v) => v.file.relPath)).toContain(flatPath)

    const subdirFiles = [projectFile("assets/sprites/stag/idle.png", "image/png", 1000)]
    const subdirBundle = groupProjectAssets(subdirFiles)[0]!.bundles[0]!
    const subdirPath = suggestBundleExportPath(subdirBundle, "Jump Attack", ".png")
    expect(subdirPath).toBe("assets/sprites/stag/jump_attack.png")

    const subdirRegrouped = groupProjectAssets([...subdirFiles, projectFile(subdirPath, "image/png", 1200)])
    expect(subdirRegrouped[0]!.bundles).toHaveLength(1)
    expect(subdirRegrouped[0]!.bundles[0]!.items.map((v) => v.label)).toEqual(["Idle", "Jump Attack"])
  })

  it("keeps unrelated files in non-bucket root folders as separate bundles", () => {
    const files = [
      projectFile("custom/hero_idle.png", "image/png", 2000),
      projectFile("custom/slime_walk.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("custom")
    expect(groups[0]!.label).toBe("Custom")
    expect(groups[0]!.bundles.map((b) => b.name)).toEqual(["Hero", "Slime"])
    expect(groups[0]!.bundles[0]!.usesEntitySubdir).toBe(false)
  })

  it("merges flat files with unrecognized suffixes into an existing entity subfolder bundle", () => {
    const files = [
      projectFile("assets/sprites/stag/idle.png", "image/png", 1000),
      projectFile("assets/sprites/stag_roar.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.bundles).toHaveLength(1)
    const stag = groups[0]!.bundles[0]!
    expect(stag.id).toBe("sprites/stag")
    expect(stag.name).toBe("Stag")
    expect(stag.usesEntitySubdir).toBe(true)
    expect(stag.items.map((v) => v.label)).toEqual(["Idle", "Roar"])
  })

  it("round-trips standalone modifier-word assets while keeping distinct modifier-prefixed entities separate", () => {
    const files = [
      projectFile("assets/sprites/gold.png", "image/png", 3000),
      projectFile("assets/sprites/gold_trim.png", "image/png", 2900),
      projectFile("assets/sprites/dark_knight_idle.png", "image/png", 2000),
      projectFile("assets/sprites/dark_slime_idle.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.bundles.map((b) => b.name)).toEqual(["Gold", "Dark Knight", "Dark Slime"])
    expect(groups[0]!.bundles[0]!.items.map((v) => v.label)).toEqual(["Base", "Trim"])
  })

  it("does not merge non-sprite backdrop singletons that share a first word", () => {
    const files = [
      projectFile("assets/backdrops/forest_shrine.png", "image/png", 2000),
      projectFile("assets/backdrops/forest_clearing.png", "image/png", 1500),
    ]

    const groups = groupProjectAssets(files)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("backdrops")
    expect(groups[0]!.bundles.map((b) => b.name)).toEqual(["Forest Shrine", "Forest Clearing"])
  })
})
