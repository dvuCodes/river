import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { SpriteRect } from "@river/core"
import { afterAll, describe, expect, it } from "vitest"
import { parseTresHeader } from "../src/inspect"
import { buildGodotCanvasTextureTres, buildGodotSpriteFramesTres } from "../src/sprite-frames"

const bin = process.env.GODOT_BIN
const scratch = mkdtempSync(path.join(tmpdir(), "river-godot-sprite-frames-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

const SPRITES: SpriteRect[] = [
  { id: "idle_0", name: "idle_0", x: 0, y: 0, w: 32, h: 32 },
  { id: "idle_1", name: "idle_1", x: 32, y: 0, w: 32, h: 32 },
  { id: "run_0", name: "run_0", x: 0, y: 32, w: 32, h: 32 },
  { id: "run_1", name: "run_1", x: 32, y: 32, w: 32, h: 32 },
]

describe("buildGodotSpriteFramesTres", () => {
  it("generates a default animation with AtlasTexture sub-resources for every sprite", () => {
    const tres = buildGodotSpriteFramesTres({
      textureResPath: "res://art/hero.png",
      sprites: SPRITES,
      defaultFps: 10,
    })

    expect(tres).toContain('[gd_resource type="SpriteFrames" load_steps=6 format=3]')
    expect(tres).toContain('[ext_resource type="Texture2D" path="res://art/hero.png" id="1_atlas"]')
    expect(tres).toContain("region = Rect2(0, 0, 32, 32)")
    expect(tres).toContain("region = Rect2(32, 32, 32, 32)")
    expect(tres).toContain('"name": &"default"')
    expect(tres).toContain('"speed": 10.0')

    const header = parseTresHeader(tres)
    expect(header.type).toBe("SpriteFrames")
    expect(header.format).toBe(3)
    expect(header.extResources).toEqual([{ id: "1_atlas", type: "Texture2D", path: "res://art/hero.png" }])
  })

  it("supports multiple named animations, custom fps/loop, and deduplicates shared AtlasTexture frames", () => {
    const tres = buildGodotSpriteFramesTres({
      textureResPath: "res://art/hero.png",
      sprites: SPRITES,
      animations: [
        { name: "idle", spriteIds: ["idle_0", "idle_1"], fps: 6, loop: true },
        { name: "run", spriteIds: ["run_0", "run_1", "idle_0"], fps: 12.5, loop: false },
      ],
    })

    // idle_0 is shared between idle and run, so only 4 sub_resources should exist (not 5).
    const subCount = (tres.match(/\[sub_resource type="AtlasTexture"/g) ?? []).length
    expect(subCount).toBe(4)
    expect(tres).toContain('"name": &"idle"')
    expect(tres).toContain('"speed": 6.0')
    expect(tres).toContain('"loop": true')
    expect(tres).toContain('"name": &"run"')
    expect(tres).toContain('"speed": 12.5')
    expect(tres).toContain('"loop": false')
  })

  it("throws on unknown spriteIds or empty textureResPath", () => {
    expect(() =>
      buildGodotSpriteFramesTres({
        textureResPath: "",
        sprites: SPRITES,
      }),
    ).toThrow(/textureResPath/)

    expect(() =>
      buildGodotSpriteFramesTres({
        textureResPath: "res://art/hero.png",
        sprites: SPRITES,
        animations: [{ name: "idle", spriteIds: ["missing"] }],
      }),
    ).toThrow(/unknown sprite id "missing"/)
  })

  it("wraps diffuse + normal map into a Godot 4 CanvasTexture when normalTextureResPath is provided", () => {
    const tres = buildGodotSpriteFramesTres({
      textureResPath: "res://art/hero.png",
      normalTextureResPath: "res://art/hero_n.png",
      sprites: SPRITES,
    })

    expect(tres).toContain('[gd_resource type="SpriteFrames" load_steps=8 format=3]')
    expect(tres).toContain('[ext_resource type="Texture2D" path="res://art/hero.png" id="1_atlas"]')
    expect(tres).toContain('[ext_resource type="Texture2D" path="res://art/hero_n.png" id="2_normal"]')
    expect(tres).toContain('[sub_resource type="CanvasTexture" id="CanvasTexture_1"]')
    expect(tres).toContain('diffuse_texture = ExtResource("1_atlas")')
    expect(tres).toContain('normal_texture = ExtResource("2_normal")')
    expect(tres).toContain("texture_filter = 1")
    expect(tres).toContain('atlas = SubResource("CanvasTexture_1")')

    const header = parseTresHeader(tres)
    expect(header.extResources).toHaveLength(2)
  })
})

describe("buildGodotCanvasTextureTres", () => {
  it("generates a standalone CanvasTexture resource pairing diffuse, normal, and optional specular maps", () => {
    const tres = buildGodotCanvasTextureTres({
      diffuseResPath: "res://maps/arena.png",
      normalResPath: "res://maps/arena_n.png",
      specularResPath: "res://maps/arena_s.png",
      textureFilter: "nearest",
    })

    expect(tres).toContain('[gd_resource type="CanvasTexture" load_steps=4 format=3]')
    expect(tres).toContain('diffuse_texture = ExtResource("1_diffuse")')
    expect(tres).toContain('normal_texture = ExtResource("2_normal")')
    expect(tres).toContain('specular_texture = ExtResource("3_specular")')
    expect(tres).toContain("texture_filter = 1")
  })
})

describe.skipIf(!bin)("buildGodotSpriteFramesTres live Godot load (GODOT_BIN)", { timeout: 60_000 }, () => {
  it("loads cleanly as a real SpriteFrames resource in headless Godot with expected animations and atlas regions", () => {
    const dir = path.join(scratch, "live-frames")
    mkdirSync(path.join(dir, "art"), { recursive: true })

    writeFileSync(
      path.join(dir, "project.godot"),
      [
        "config_version=5",
        "",
        "[application]",
        'config/name="sprite-frames-test"',
        "",
        "[debug]",
        "file_logging/enable_file_logging=false",
        "file_logging/enable_file_logging.pc=false",
        "",
      ].join("\n"),
      "utf8",
    )

    // Use Godot itself to write a real 64x64 RGBA8 PNG texture, then import it so ExtResource("res://art/sheet.png") loads cleanly.
    const makePngScript = `extends SceneTree
func _initialize() -> void:
	var img: Image = Image.create(64, 64, false, Image.FORMAT_RGBA8)
	img.fill(Color(0.2, 0.6, 0.9, 1.0))
	var err: Error = img.save_png("res://art/sheet.png")
	quit(0 if err == OK else 1)
`
    writeFileSync(path.join(dir, "make_png.gd"), makePngScript, "utf8")
    execFileSync(bin!, ["--headless", "--path", dir, "-s", "res://make_png.gd"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })

    const tres = buildGodotSpriteFramesTres({
      textureResPath: "res://art/sheet.png",
      sprites: SPRITES,
      animations: [
        { name: "idle", spriteIds: ["idle_0", "idle_1"], fps: 6, loop: true },
        { name: "run", spriteIds: ["run_0", "run_1"], fps: 12, loop: false },
      ],
    })
    writeFileSync(path.join(dir, "art", "hero.tres"), tres, "utf8")

    // Import project resources so res://art/sheet.png becomes a valid Texture2D.
    execFileSync(bin!, ["--headless", "--path", dir, "--import"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })

    const verifyScript = `extends SceneTree
func _initialize() -> void:
	var sf: SpriteFrames = load("res://art/hero.tres") as SpriteFrames
	if sf == null:
		printerr("FAIL: SpriteFrames failed to load")
		quit(1)
		return
	if not sf.has_animation(&"idle") or not sf.has_animation(&"run"):
		printerr("FAIL: missing animations: " + str(sf.get_animation_names()))
		quit(1)
		return
	if sf.get_frame_count(&"idle") != 2 or sf.get_frame_count(&"run") != 2:
		printerr("FAIL: unexpected frame counts")
		quit(1)
		return
	if sf.get_animation_speed(&"idle") != 6.0 or sf.get_animation_loop(&"idle") != true:
		printerr("FAIL: idle metadata mismatch")
		quit(1)
		return
	if sf.get_animation_speed(&"run") != 12.0 or sf.get_animation_loop(&"run") != false:
		printerr("FAIL: run metadata mismatch")
		quit(1)
		return
	var f0: AtlasTexture = sf.get_frame_texture(&"idle", 0) as AtlasTexture
	var f1: AtlasTexture = sf.get_frame_texture(&"run", 1) as AtlasTexture
	if f0 == null or f0.region != Rect2(0, 0, 32, 32):
		printerr("FAIL: idle[0] region mismatch: " + str(f0))
		quit(1)
		return
	if f1 == null or f1.region != Rect2(32, 32, 32, 32):
		printerr("FAIL: run[1] region mismatch: " + str(f1))
		quit(1)
		return
	if f0.atlas == null or f0.atlas.get_size() != Vector2(64, 64):
		printerr("FAIL: atlas texture size mismatch")
		quit(1)
		return
	print("SPRITE_FRAMES_VERIFIED")
	quit(0)
`
    writeFileSync(path.join(dir, "verify_frames.gd"), verifyScript, "utf8")
    const out = execFileSync(bin!, ["--headless", "--path", dir, "-s", "res://verify_frames.gd"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    expect(out).toContain("SPRITE_FRAMES_VERIFIED")
  })
})
