import type { SpriteRect } from "@river/core"

export interface SpriteFramesAnimationSpec {
  name: string
  spriteIds?: readonly string[]
  fps?: number
  loop?: boolean
}

export interface BuildGodotSpriteFramesOptions {
  /** Godot resource path for the backing spritesheet texture (e.g. `res://art/hero.png`). */
  textureResPath: string
  /** Optional paired tangent-space normal map path (e.g. `res://art/hero_n.png`) wrapped into a Godot 4 `CanvasTexture`. */
  normalTextureResPath?: string
  /** Optional Godot texture filter for the generated `CanvasTexture` (`"nearest"` default for pixel art, or `"linear"`). */
  textureFilter?: "nearest" | "linear"
  /** Sliced sprite rectangles on the sheet. */
  sprites: readonly SpriteRect[]
  /** Named animations; defaults to a single `"default"` animation containing all sprites in order. */
  animations?: readonly SpriteFramesAnimationSpec[]
  /** Default playback speed in frames per second when an animation omits `fps`. Defaults to `8`. */
  defaultFps?: number
}

export interface BuildGodotCanvasTextureOptions {
  /** Godot resource path for the diffuse/albedo texture (e.g. `res://art/tile.png`). */
  diffuseResPath: string
  /** Godot resource path for the paired tangent-space normal map (e.g. `res://art/tile_n.png`). */
  normalResPath: string
  /** Optional specular texture path. */
  specularResPath?: string
  /** Texture filtering mode (`"nearest"` = 1 for crisp pixel art; `"linear"` = 2). Defaults to `"nearest"`. */
  textureFilter?: "nearest" | "linear"
}

function escapeGodotString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")
}

function formatGodotFloat(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`river: expected finite number, got ${value}`)
  return Number.isInteger(value) ? `${value}.0` : String(value)
}

function formatGodotNum(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`river: expected finite number, got ${value}`)
  return String(value)
}

/**
 * Generate a Godot 4 `[gd_resource type="SpriteFrames" format=3]` `.tres` resource
 * using `[sub_resource type="AtlasTexture"]` entries for every sliced sprite frame.
 */
export function buildGodotSpriteFramesTres(opts: BuildGodotSpriteFramesOptions): string {
  const texturePath = opts.textureResPath.trim()
  if (!texturePath) {
    throw new Error("river: buildGodotSpriteFramesTres requires a non-empty textureResPath")
  }
  const defaultFps = opts.defaultFps ?? 8
  if (!Number.isFinite(defaultFps) || defaultFps <= 0) {
    throw new Error(`river: defaultFps must be a positive number, got ${defaultFps}`)
  }

  const spriteById = new Map<string, SpriteRect>()
  for (const sprite of opts.sprites) {
    if (!Number.isFinite(sprite.x) || !Number.isFinite(sprite.y) || !Number.isFinite(sprite.w) || !Number.isFinite(sprite.h) || sprite.w <= 0 || sprite.h <= 0) {
      throw new Error(`river: sprite "${sprite.id}" has invalid rect (${sprite.x}, ${sprite.y}, ${sprite.w}, ${sprite.h})`)
    }
    spriteById.set(sprite.id, sprite)
  }

  const rawAnims: readonly SpriteFramesAnimationSpec[] =
    opts.animations && opts.animations.length > 0
      ? opts.animations
      : [{ name: "default", spriteIds: opts.sprites.map((s) => s.id), fps: defaultFps, loop: true }]

  // Resolve animations and assign deterministic deduplicated AtlasTexture sub_resource IDs.
  const subResourceIds = new Map<string, string>()
  const orderedSprites: { subId: string; rect: SpriteRect }[] = []

  const registerSprite = (rect: SpriteRect): string => {
    const existing = subResourceIds.get(rect.id)
    if (existing) return existing
    const subId = `AtlasTexture_${orderedSprites.length}`
    subResourceIds.set(rect.id, subId)
    orderedSprites.push({ subId, rect })
    return subId
  }

  const resolvedAnims = rawAnims.map((anim) => {
    const name = anim.name.trim()
    if (!name) throw new Error("river: SpriteFrames animation name cannot be empty")
    const fps = anim.fps ?? defaultFps
    if (!Number.isFinite(fps) || fps <= 0) {
      throw new Error(`river: animation "${name}" fps must be a positive number, got ${fps}`)
    }
    const loop = anim.loop ?? true
    const frames = anim.spriteIds
      ? anim.spriteIds.map((id) => {
          const sprite = spriteById.get(id)
          if (!sprite) throw new Error(`river: animation "${name}" references unknown sprite id "${id}"`)
          return registerSprite(sprite)
        })
      : opts.sprites.map((sprite) => registerSprite(sprite))

    return { name, fps, loop, frames }
  })

  const normalPath = opts.normalTextureResPath?.trim()
  const extId = "1_atlas"
  const normalExtId = "2_normal"
  const canvasSubId = "CanvasTexture_1"
  const loadSteps = orderedSprites.length + (normalPath ? 4 : 2)
  const lines: string[] = [
    `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]`,
    "",
    `[ext_resource type="Texture2D" path="${escapeGodotString(texturePath)}" id="${extId}"]`,
  ]
  if (normalPath) {
    lines.push(`[ext_resource type="Texture2D" path="${escapeGodotString(normalPath)}" id="${normalExtId}"]`)
  }
  lines.push("")

  if (normalPath) {
    const filterCode = opts.textureFilter === "linear" ? 2 : 1
    lines.push(
      `[sub_resource type="CanvasTexture" id="${canvasSubId}"]`,
      `diffuse_texture = ExtResource("${extId}")`,
      `normal_texture = ExtResource("${normalExtId}")`,
      `texture_filter = ${filterCode}`,
      "",
    )
  }

  const atlasRef = normalPath ? `SubResource("${canvasSubId}")` : `ExtResource("${extId}")`
  for (const { subId, rect } of orderedSprites) {
    lines.push(
      `[sub_resource type="AtlasTexture" id="${subId}"]`,
      `atlas = ${atlasRef}`,
      `region = Rect2(${formatGodotNum(rect.x)}, ${formatGodotNum(rect.y)}, ${formatGodotNum(rect.w)}, ${formatGodotNum(rect.h)})`,
      "",
    )
  }

  const animBlocks = resolvedAnims.map((anim) => {
    const frameBlocks = anim.frames.map(
      (subId) => `{\n"duration": 1.0,\n"texture": SubResource("${subId}")\n}`,
    )
    return [
      "{",
      `"frames": [${frameBlocks.join(", ")}],`,
      `"loop": ${anim.loop ? "true" : "false"},`,
      `"name": &"${escapeGodotString(anim.name)}",`,
      `"speed": ${formatGodotFloat(anim.fps)}`,
      "}",
    ].join("\n")
  })

  lines.push("[resource]", `animations = [${animBlocks.join(", ")}]`, "")
  return lines.join("\n")
}

/**
 * Generate a standalone Godot 4 `[gd_resource type="CanvasTexture" format=3]` `.tres` resource
 * pairing a diffuse/albedo PNG with its tangent-space normal map (and optional specular map)
 * so 2D sprites and map tiles react dynamically to `PointLight2D` / `DirectionalLight2D`.
 */
export function buildGodotCanvasTextureTres(opts: BuildGodotCanvasTextureOptions): string {
  const diffusePath = opts.diffuseResPath.trim()
  const normalPath = opts.normalResPath.trim()
  if (!diffusePath) throw new Error("river: buildGodotCanvasTextureTres requires a non-empty diffuseResPath")
  if (!normalPath) throw new Error("river: buildGodotCanvasTextureTres requires a non-empty normalResPath")
  const specPath = opts.specularResPath?.trim()
  const loadSteps = specPath ? 4 : 3
  const filterCode = opts.textureFilter === "linear" ? 2 : 1
  const lines: string[] = [
    `[gd_resource type="CanvasTexture" load_steps=${loadSteps} format=3]`,
    "",
    `[ext_resource type="Texture2D" path="${escapeGodotString(diffusePath)}" id="1_diffuse"]`,
    `[ext_resource type="Texture2D" path="${escapeGodotString(normalPath)}" id="2_normal"]`,
  ]
  if (specPath) {
    lines.push(`[ext_resource type="Texture2D" path="${escapeGodotString(specPath)}" id="3_specular"]`)
  }
  lines.push(
    "",
    "[resource]",
    'diffuse_texture = ExtResource("1_diffuse")',
    'normal_texture = ExtResource("2_normal")',
  )
  if (specPath) {
    lines.push('specular_texture = ExtResource("3_specular")')
  }
  lines.push(`texture_filter = ${filterCode}`, "")
  return lines.join("\n")
}
