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
  /** Sliced sprite rectangles on the sheet. */
  sprites: readonly SpriteRect[]
  /** Named animations; defaults to a single `"default"` animation containing all sprites in order. */
  animations?: readonly SpriteFramesAnimationSpec[]
  /** Default playback speed in frames per second when an animation omits `fps`. Defaults to `8`. */
  defaultFps?: number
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

  const extId = "1_atlas"
  const loadSteps = orderedSprites.length + 2
  const lines: string[] = [
    `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]`,
    "",
    `[ext_resource type="Texture2D" path="${escapeGodotString(texturePath)}" id="${extId}"]`,
    "",
  ]

  for (const { subId, rect } of orderedSprites) {
    lines.push(
      `[sub_resource type="AtlasTexture" id="${subId}"]`,
      `atlas = ExtResource("${extId}")`,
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
