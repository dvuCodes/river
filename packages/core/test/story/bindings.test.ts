import { describe, expect, it } from "vitest"
import { parseTwee3 } from "../../src/formats/twee3"
import { extractPassageBindings } from "../../src/story/bindings"
import type { StateSchema } from "../../src/story/types"

const SCHEMA: StateSchema = {
  timer: { type: "number", min: 0, max: 60, initial: 60, engine: true },
  stamina: { type: "int", min: 0, max: 100, initial: 100, engine: true },
  max_stamina: { type: "int", min: 0, max: 100, initial: 100, engine: true },
  alarm: { type: "bool", initial: false, engine: true },
  gear: { type: "set", initial: [], engine: true },
  bond: { type: "number", min: 0, max: 100, initial: 50 },
  mood: { type: "enum", values: ["CALM", "EXCITED"], initial: "CALM" },
}

describe("extractPassageBindings", () => {
  it("extracts shots, cues, meta.music, and engine variables across passage rules, choices, and templates", () => {
    const twee = [
      ":: StoryTitle",
      "Bindings Test",
      "",
      ":: StoryData",
      '{"ifid":"11111111-1111-4111-8111-111111111111","start":"Start"}',
      "",
      ":: Start",
      "@id start",
      "@shot intro_cam",
      "@when timer > 0 and bond >= 10",
      "@set bond += 5, alarm = true",
      "@meta music=\"park_theme\"",
      "@cue sfx bell_ring vol=0.8",
      "@cue camera shake 0.3",
      "--",
      "You have {timer}s left and bond {bond}.",
      "@cue vo \"narrator_intro\" pitch=1.1",
      "{when has(gear, \"whistle\"): Whistle ready.}",
      "[[Sprint->Finish]] @cost stamina 20 @set bond += 1 @when stamina < max_stamina @cue sfx footsteps @cue music chase_theme",
      "[[Wait->Finish]] @cue sfx bell_ring vol=0.8",
      "",
      ":: Finish",
      "@id finish",
      "@end",
      "--",
      "All done.",
      "",
      ":: Helpers [script]",
      "console.log('ignored')",
      "",
      ":: Theme [stylesheet]",
      "body { color: red; }",
      "",
    ].join("\n")

    const { story, diagnostics } = parseTwee3(twee, "test.twee")
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([])

    const bindings = extractPassageBindings(story, SCHEMA)

    // Excludes [script] and [stylesheet] passages
    expect(Object.keys(bindings).sort()).toEqual(["finish", "start"])

    expect(bindings.start).toEqual({
      passageId: "start",
      shot: "intro_cam",
      cues: [
        { kind: "sfx", name: "bell_ring", args: "vol=0.8" },
        { kind: "other", name: "camera", args: "shake 0.3" },
        { kind: "music", name: "park_theme" },
        { kind: "vo", name: "narrator_intro", args: "pitch=1.1" },
        { kind: "sfx", name: "footsteps" },
        { kind: "music", name: "chase_theme" },
      ],
      engineVars: ["alarm", "gear", "max_stamina", "stamina", "timer"],
    })

    expect(bindings.finish).toEqual({
      passageId: "finish",
      cues: [],
      engineVars: [],
    })
    expect("shot" in bindings.finish!).toBe(false)
  })

  it("ignores non-engine variables and visit conditions, and handles choice meta.music and template hints", () => {
    const twee = [
      ":: StoryTitle",
      "Minimal",
      "",
      ":: StoryData",
      '{"ifid":"22222222-2222-4222-8222-222222222222","start":"Hub"}',
      "",
      ":: Hub",
      "@id hub",
      "@when not visited(hub) and mood == CALM",
      "@set bond += 10",
      "--",
      "Mood is {mood}.",
      "[[Go->Hub]] @meta music=\"calm_loop\" @hint \"Needs {stamina} stamina\" @cue flash",
      "",
    ].join("\n")

    const { story } = parseTwee3(twee, "minimal.twee")
    const bindings = extractPassageBindings(story, SCHEMA)

    expect(bindings.hub).toEqual({
      passageId: "hub",
      cues: [
        { kind: "other", name: "flash" },
        { kind: "music", name: "calm_loop" },
      ],
      engineVars: ["stamina"],
    })
  })
})
