import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadProject, loadSchema, loadStory, readBrief, type Project } from "@river/core"
import { createRiverTools, type AudioCliRunner, type RiverTool } from "../src/index"
import { tempProject } from "./helpers"

let dir: string
let project: Project
let tools: RiverTool[]

const call = (list: RiverTool[], name: string, input: unknown = {}) => {
  const t = list.find((x) => x.name === name)
  if (!t) throw new Error(`no tool ${name}`)
  return t.handler(input)
}

beforeEach(async () => {
  dir = tempProject()
  project = await loadProject(dir)
  tools = createRiverTools(project)
})

describe("game authoring MCP tools", () => {
  it("file_create, file_edit, and file_delete enforce manifest.editable and operate atomically", async () => {
    // Disallowed outside editable globs (default: data/**, tools/shots/**)
    await expect(call(tools, "file_create", { file: "src/secret.gd", content: "x\n" })).rejects.toThrow(/not matched by editable globs/)
    await expect(call(tools, "file_create", { file: "../escape.txt", content: "x\n" })).rejects.toThrow(/without '\.\.'/)
    await expect(call(tools, "file_create", { file: ".git/config", content: "x\n" })).rejects.toThrow(/protected/)

    // Create inside editable glob
    const created = await call(tools, "file_create", { file: "data/items.json", content: '{\n  "apple": 1\n}\n' })
    expect(created.text).toContain("Created data/items.json")
    expect(created.text).toContain('+  "apple": 1')
    expect(readFileSync(join(dir, "data/items.json"), "utf8")).toBe('{\n  "apple": 1\n}\n')

    // Fails if file already exists
    await expect(call(tools, "file_create", { file: "data/items.json", content: "{}\n" })).rejects.toThrow(/already exists/)

    // Edit via unique oldText -> newText (no ChangePlan required!)
    const edited = await call(tools, "file_edit", {
      file: "data/items.json",
      oldText: '"apple": 1',
      newText: '"apple": 5',
    })
    expect(edited.text).toContain("Edited data/items.json")
    expect(edited.text).toContain('-  "apple": 1')
    expect(edited.text).toContain('+  "apple": 5')
    expect(readFileSync(join(dir, "data/items.json"), "utf8")).toContain('"apple": 5')

    // Ambiguous or missing oldText fails cleanly
    await expect(call(tools, "file_edit", { file: "data/items.json", oldText: "missing", newText: "x" })).rejects.toThrow(/not found/)
    await call(tools, "file_create", { file: "data/dup.txt", content: "foo\nfoo\n" })
    await expect(call(tools, "file_edit", { file: "data/dup.txt", oldText: "foo", newText: "bar" })).rejects.toThrow(/occurs 2 times/)

    // Delete inside editable glob
    const deleted = await call(tools, "file_delete", { file: "data/items.json" })
    expect(deleted.text).toContain("Deleted data/items.json")
    expect(existsSync(join(dir, "data/items.json"))).toBe(false)

    // Delete outside editable fails
    await expect(call(tools, "file_delete", { file: "river.json" })).rejects.toThrow(/not matched by editable globs/)

    // Isolated/explicit config allows files outside editable globs (still inside root)
    const relaxed = createRiverTools(project, { allowOutsideEditable: true })
    await call(relaxed, "file_create", { file: "scripts/player.gd", content: "extends Node2D\n" })
    expect(readFileSync(join(dir, "scripts/player.gd"), "utf8")).toBe("extends Node2D\n")
  })

  it("state_schema_edit adds, updates, and removes variables with @river/core validation", async () => {
    const added = await call(tools, "state_schema_edit", {
      variable: "coins",
      decl: { type: "int", min: 0, max: 999, initial: 10 },
    })
    expect(added.text).toContain('Added "coins" to stories/state.json')
    expect(added.text).toContain('+  "coins"')

    const schema = await loadSchema(project)
    expect(schema.coins).toEqual({ type: "int", min: 0, max: 999, initial: 10 })

    // Invalid bounds rejected before touching disk
    await expect(
      call(tools, "state_schema_edit", { variable: "bad_range", decl: { type: "number", min: 10, max: 5, initial: 7 } }),
    ).rejects.toThrow(/cannot exceed max/)
    await expect(
      call(tools, "state_schema_edit", { variable: "mood", decl: { type: "enum", values: ["calm", "tense"], initial: "happy" } }),
    ).rejects.toThrow(/not in enum values/)
    expect((await loadSchema(project)).bad_range).toBeUndefined()

    // Update existing variable
    await call(tools, "state_schema_edit", {
      variable: "coins",
      decl: { type: "int", min: 0, max: 500, initial: 25 },
    })
    expect((await loadSchema(project)).coins).toEqual({ type: "int", min: 0, max: 500, initial: 25 })

    // Remove variable
    const removed = await call(tools, "state_schema_edit", { variable: "coins", remove: true })
    expect(removed.text).toContain('Removed "coins"')
    expect((await loadSchema(project)).coins).toBeUndefined()
  })

  it("manifest_edit safely updates shots, editable, copyBudgets, and imageGen with validation", async () => {
    const res = await call(tools, "manifest_edit", {
      editable: ["data/**", "scripts/**"],
      shots: [{ id: "title_screen", scene: "res://scenes/title.tscn", count: 1 }],
      copyBudgets: { "*": { bodyChars: 240 } },
      imageGen: { provider: "gemini", size: "2K" },
    })
    expect(res.text).toContain("Updated river.json (shots, editable, copyBudgets, imageGen)")
    expect(res.text).toContain('+      "id": "title_screen"')

    const reloaded = await loadProject(dir)
    expect(reloaded.manifest.editable).toEqual(["data/**", "scripts/**"])
    expect(reloaded.manifest.shots).toEqual([{ id: "title_screen", scene: "res://scenes/title.tscn", count: 1 }])
    expect(reloaded.manifest.copyBudgets).toEqual({ "*": { bodyChars: 240 } })
    expect(reloaded.manifest.imageGen).toMatchObject({ provider: "gemini", size: "2K" })

    // In-memory manifest updated so file_create now allows scripts/**
    await call(tools, "file_create", { file: "scripts/hello.gd", content: "extends Node\n" })
    expect(existsSync(join(dir, "scripts/hello.gd"))).toBe(true)

    // Duplicate shot ids or invalid imageGen size rejected before write
    await expect(
      call(tools, "manifest_edit", {
        shots: [
          { id: "dup", scene: "a.tscn", count: 1 },
          { id: "dup", scene: "b.tscn", count: 1 },
        ],
      }),
    ).rejects.toThrow(/duplicate shot id/)
    await expect(call(tools, "manifest_edit", { imageGen: { size: "99K" } })).rejects.toThrow(/invalid/)
  })

  it("story_create creates a valid Twee 3 file under manifest.stories", async () => {
    const res = await call(tools, "story_create", {
      file: "stories/chapter_two.twee",
      title: "Chapter Two",
      startPassage: "Harbor",
      tags: ["intro"],
      rawText: "@id harbor\n@end\n--\nFog rolls off the pier.",
    })
    expect(res.text).toContain('Created story stories/chapter_two.twee ("Chapter Two", start: Harbor)')
    expect(res.text).toContain("0 errors in the file now.")

    const loaded = await loadStory(project, "stories/chapter_two.twee")
    expect(loaded.diagnostics.filter((d) => d.severity === "error")).toEqual([])
    expect(loaded.story.title).toBe("Chapter Two")
    expect(loaded.story.start).toBe("Harbor")
    expect(loaded.story.ifid).toMatch(/^[0-9A-F-]{36}$/)
    expect(loaded.story.passages[0]).toMatchObject({ id: "harbor", name: "Harbor", tags: ["intro"], isEnding: true })

    // Refuses overwrite and refuses outside manifest.stories
    await expect(call(tools, "story_create", { file: "stories/chapter_two.twee", title: "Dup" })).rejects.toThrow(/already exists/)
    await expect(call(tools, "story_create", { file: "data/wrong.twee", title: "Wrong" })).rejects.toThrow(/must be inside stories\//)
  })

  it("brief_edit appends and updates sections via lock-safe atomic writes", async () => {
    mkdirSync(join(dir, ".river"), { recursive: true })
    writeFileSync(
      join(dir, ".river", "brief.md"),
      "# Park Walk\n\n## Visual Direction\n\nMorning sun.\n\n## Things the user turned down\n\n- Neon fog (j_1)\n",
    )

    const replaced = await call(tools, "brief_edit", {
      section: "Visual Direction",
      content: "Golden hour light with long shadows.",
    })
    expect(replaced.text).toContain("Updated .river/brief.md (## Visual Direction)")
    const afterReplace = await readBrief(dir)
    expect(afterReplace).toContain("Golden hour light with long shadows.")
    expect(afterReplace).not.toContain("Morning sun.")
    expect(afterReplace).toContain("- Neon fog (j_1)")

    await call(tools, "brief_edit", {
      section: "Audio Direction",
      content: "Warm acoustic chime cues and soft footsteps.",
    })
    const afterAdd = await readBrief(dir)
    expect(afterAdd).toContain("## Audio Direction\n\nWarm acoustic chime cues and soft footsteps.")
    expect(afterAdd).toContain("- Neon fog (j_1)")
  })

  it("audio_providers and audio_generate invoke the audio CLI runner and work end-to-end", async () => {
    const mockRunner: AudioCliRunner = vi.fn(async (_root, sub, args) => {
      if (sub === "providers") {
        return {
          providers: [
            { id: "procedural-wav", label: "Procedural WAV Synthesizer (Offline)", supportedKinds: ["sfx", "music"], envKeys: [], offline: true },
          ],
        }
      }
      return {
        file: "audio/coin.wav",
        absPath: join(dir, "audio/coin.wav"),
        bytes: 35324,
        mimeType: "audio/wav",
        durationSec: 0.4,
        sampleRate: 44100,
        channels: 1,
        provider: "procedural-wav",
        preset: "coin",
        args,
      }
    })
    const mockedTools = createRiverTools(project, { audioCliRunner: mockRunner })
    const listed = await call(mockedTools, "audio_providers")
    expect(listed.text).toContain("procedural-wav")
    expect(listed.text).toContain("offline=true")

    const gen = await call(mockedTools, "audio_generate", {
      prompt: "bright coin pickup chime",
      kind: "sfx",
      outFile: "audio/coin.wav",
      durationSec: 0.4,
      seed: 7,
    })
    expect(gen.text).toContain("Generated sfx audio at audio/coin.wav")
    expect(mockRunner).toHaveBeenCalledWith(
      project.root,
      "generate",
      ["--prompt=bright coin pickup chime", "--kind=sfx", "--out=audio/coin.wav", "--duration=0.4", "--seed=7"],
    )

    // Path traversal blocked before spawning CLI
    await expect(
      call(mockedTools, "audio_generate", { prompt: "coin", outFile: "../outside.wav" }),
    ).rejects.toThrow(/without '\.\.'/)

    // Real end-to-end call through default runAudioCli -> writes a genuine RIFF/WAVE file
    const real = await call(tools, "audio_generate", {
      prompt: "retro laser zap",
      kind: "sfx",
      outFile: "audio/laser.wav",
      durationSec: 0.25,
      seed: 3,
    })
    expect(real.text).toContain("Generated sfx audio at audio/laser.wav")
    const wav = readFileSync(join(dir, "audio/laser.wav"))
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE")
    expect(wav.length).toBeGreaterThan(44)
  }, 60_000)
})
