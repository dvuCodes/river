import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  extractStoryAudioCues,
  lintNarrative,
  loadAudioManifest,
  loadProject,
  parseTwee3,
  type AudioManifest,
  type StateSchema,
} from "../../src/index"
import { removeDir, tempDir } from "../project/helpers"

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!)
})

const schema: StateSchema = {
  flag: { type: "bool", initial: false },
}

const sampleStory = parseTwee3(
  [
    ":: StoryData",
    '{ "ifid": "11111111-2222-4333-8444-555555555555", "start": "Intro" }',
    "",
    ":: Intro",
    "@id intro",
    '@meta music="forest_ambience"',
    "@cue vo intro_01",
    "--",
    "The gate creaks.",
    "@cue sfx gate_creak",
    '[[Enter->End]] @set flag = true @cue sfx footsteps',
    "",
    ":: End",
    "@id end",
    "@when flag",
    "@end",
    "--",
    "Inside.",
  ].join("\n"),
  "audio.twee",
).story

describe("audio manifest, cue extraction, and narrative lint", () => {
  it("extracts sfx, vo, and music cues from passage rules, inline prose, choices, and @meta music", () => {
    const cues = extractStoryAudioCues(sampleStory)
    expect(cues.map((c) => [c.kind, c.name, c.source])).toEqual([
      ["vo", "intro_01", "passage-cue"],
      ["music", "forest_ambience", "passage-meta"],
      ["sfx", "gate_creak", "prose-cue"],
      ["sfx", "footsteps", "choice-cue"],
    ])
  })

  it("loads optional audio/cues.json and validates its schema", async () => {
    const dir = tempDir("river-audio-")
    dirs.push(dir)
    writeFileSync(
      path.join(dir, "river.json"),
      JSON.stringify({ name: "audio", engine: "none", stories: "stories", state: "stories/state.json", export: "export" }),
    )
    const project = await loadProject(dir)
    expect(await loadAudioManifest(project)).toBeUndefined()

    const manifest: AudioManifest = {
      cues: {
        forest_ambience: { file: "audio/music/forest.ogg", kind: "music", loop: true, volume: 0.7 },
        intro_01: { file: "audio/vo/intro_01.wav", kind: "vo" },
        gate_creak: { file: "audio/sfx/creak.ogg", kind: "sfx" },
      },
    }
    mkdirSync(path.join(dir, "audio"), { recursive: true })
    writeFileSync(path.join(dir, "audio/cues.json"), JSON.stringify(manifest))
    expect(await loadAudioManifest(project)).toEqual(manifest)

    // Invalid kind throws a clear validation error.
    writeFileSync(path.join(dir, "audio/cues.json"), JSON.stringify({ cues: { bad: { file: "a.ogg", kind: "invalid" } } }))
    await expect(loadAudioManifest(project)).rejects.toThrow(/invalid/)
  })

  it("flags missing-audio-cue in lintNarrative only when audioCues is provided", () => {
    // Omitted audioCues -> no missing-audio-cue diagnostics.
    expect(lintNarrative(sampleStory, schema).filter((d) => d.code === "missing-audio-cue")).toEqual([])

    // With AudioManifest missing footsteps (and wrong kind for gate_creak).
    const manifest: AudioManifest = {
      cues: {
        forest_ambience: { file: "audio/music/forest.ogg", kind: "music", loop: true },
        intro_01: { file: "audio/vo/intro_01.wav", kind: "vo" },
        gate_creak: { file: "audio/music/creak.ogg", kind: "music" },
      },
    }
    const missingFromManifest = lintNarrative(sampleStory, schema, { audioCues: manifest }).filter(
      (d) => d.code === "missing-audio-cue",
    )
    expect(missingFromManifest).toHaveLength(2)
    expect(missingFromManifest.map((d) => d.message)).toEqual([
      expect.stringContaining('sfx cue "gate_creak"'),
      expect.stringContaining('sfx cue "footsteps"'),
    ])

    // With a Set of cue names containing all 4 cues -> 0 missing-audio-cue warnings.
    const knownSet = new Set(["forest_ambience", "intro_01", "gate_creak", "footsteps"])
    expect(lintNarrative(sampleStory, schema, { audioCues: knownSet }).filter((d) => d.code === "missing-audio-cue")).toEqual([])
  })
})
