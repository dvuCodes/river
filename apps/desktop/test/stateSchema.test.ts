import { describe, expect, it } from "vitest"
import { defaultSpriteFramesPath, defaultStoryFileName, projectSlug, validateStateSchema } from "../src/shared/stateSchema"

describe("validateStateSchema", () => {
  it("accepts all six variable types including bounds, initials, and engine flag", () => {
    const res = validateStateSchema({
      hp: { type: "int", min: 0, max: 100, initial: 80 },
      morale: { type: "number", min: -1.5, max: 1.5, initial: 0.25, engine: true },
      has_key: { type: "bool", initial: false },
      mood: { type: "enum", values: ["calm", "tense", "calm"], initial: "tense" },
      hero_name: { type: "string", initial: "Mira" },
      inventory: { type: "set", initial: ["lantern", "key", "lantern"], engine: true },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.schema).toEqual({
      hp: { type: "int", min: 0, max: 100, initial: 80 },
      morale: { type: "number", min: -1.5, max: 1.5, initial: 0.25, engine: true },
      has_key: { type: "bool", initial: false },
      mood: { type: "enum", values: ["calm", "tense"], initial: "tense" },
      hero_name: { type: "string", initial: "Mira" },
      inventory: { type: "set", initial: ["key", "lantern"], engine: true },
    })
  })

  it("rejects invalid variable names, inverted bounds, non-integer int values, and out-of-range initials", () => {
    const res = validateStateSchema({
      "1bad": { type: "bool" },
      broken_int: { type: "int", min: 0, max: 10, initial: 3.5 },
      inverted: { type: "number", min: 10, max: 5 },
      too_high: { type: "int", min: 0, max: 5, initial: 9 },
      bad_enum: { type: "enum", values: ["a", "b"], initial: "c" },
      empty_enum: { type: "enum", values: [] },
      unknown: { type: "vector3" },
    })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.errors.length).toBe(7)
    expect(res.errors.some((e) => e.includes("1bad"))).toBe(true)
    expect(res.errors.some((e) => e.includes("broken_int"))).toBe(true)
    expect(res.errors.some((e) => e.includes("inverted"))).toBe(true)
    expect(res.errors.some((e) => e.includes("too_high"))).toBe(true)
    expect(res.errors.some((e) => e.includes("bad_enum"))).toBe(true)
    expect(res.errors.some((e) => e.includes("empty_enum"))).toBe(true)
    expect(res.errors.some((e) => e.includes("unknown"))).toBe(true)
  })
})

describe("projectSlug and defaultStoryFileName", () => {
  it("slugifies names safely and falls back when empty", () => {
    expect(projectSlug("Lantern Gate: Act I")).toBe("lantern-gate-act-i")
    expect(projectSlug("   ")).toBe("my-game")
    expect(projectSlug("!!!", "fallback")).toBe("fallback")
  })

  it("normalizes story filenames to a single .twee basename", () => {
    expect(defaultStoryFileName("chapter 2")).toBe("chapter-2.twee")
    expect(defaultStoryFileName("stories/act_1.twee")).toBe("act_1.twee")
    expect(defaultStoryFileName("sidequest.tw")).toBe("sidequest.twee")
    expect(defaultStoryFileName("   ")).toBe("chapter.twee")
  })
})

describe("defaultSpriteFramesPath", () => {
  it("derives sibling .tres output and res:// texture path", () => {
    expect(defaultSpriteFramesPath("assets/generated/hero_sheet.png")).toEqual({
      outRelPath: "assets/generated/hero_sheet_frames.tres",
      textureResPath: "res://assets/generated/hero_sheet.png",
    })
  })

  it("strips Godot project subfolder prefix from res:// path when configured", () => {
    expect(defaultSpriteFramesPath("game/assets/hero.png", "game")).toEqual({
      outRelPath: "game/assets/hero_frames.tres",
      textureResPath: "res://assets/hero.png",
    })
  })
})
