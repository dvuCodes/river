import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { exportStory, initProject, lint, loadProject, loadSchema, loadStory, type InitTemplate } from "../../src/index"
import { removeDir, tempDir } from "./helpers"

const dirs: string[] = []
const makeDir = () => {
  const d = tempDir("river-init-")
  dirs.push(d)
  return d
}

afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!)
})

describe("initProject", () => {
  it("scaffolds godot-2d with RiverStory/RiverRunner script, title shot, and lint-clean starter story", async () => {
    const dir = makeDir()
    const res = await initProject(dir, { name: "Lantern Gate", template: "godot-2d" })
    expect(res.template).toBe("godot-2d")
    expect(res.files).toEqual(
      expect.arrayContaining([
        ".gitignore",
        ".river/brief.md",
        ".river/voice.md",
        "project.godot",
        "river.json",
        "scenes/main.tscn",
        "scripts/main.gd",
        "stories/main.twee",
        "stories/state.json",
        "tools/shots/title.gd",
      ]),
    )

    const project = await loadProject(res.root)
    expect(project.manifest.name).toBe("Lantern Gate")
    expect(project.manifest.engine).toBe("godot")
    expect(project.manifest.adapter).toEqual({
      godot: { bin: "$GODOT_BIN", project: "." },
    })
    expect(project.manifest.shots).toEqual([
      { id: "title", scene: "res://scenes/main.tscn", setup: "res://tools/shots/title.gd", count: 1 },
    ])
    expect(project.manifest.editable).toEqual(["data/**", "scripts/**", "scenes/**", "tools/shots/**"])

    const projectGodot = readFileSync(path.join(res.root, "project.godot"), "utf8")
    expect(projectGodot).toContain('[editor_plugins]\n\nenabled=PackedStringArray("res://addons/river/plugin.cfg")')

    const mainGd = readFileSync(path.join(res.root, "scripts/main.gd"), "utf8")
    expect(mainGd).toContain("RiverStory.load_from_file")
    expect(mainGd).toContain("RiverRunner.new()")
    expect(mainGd).toContain("passage_entered.connect")
    expect(mainGd).toContain("state_changed.connect")
    expect(mainGd).toContain("cue_triggered.connect")

    const schema = await loadSchema(project)
    const { story, diagnostics: parseDiags } = await loadStory(project, "stories/main.twee")
    expect(parseDiags).toEqual([])
    expect(lint(story, schema)).toEqual([])
    expect(exportStory(story, schema, "main").start).toBe("start")
  })

  it("scaffolds web-canvas as a zero-install playable HTML5 Canvas + JS game", async () => {
    const dir = makeDir()
    const res = await initProject(dir, { name: "Canvas Quest", template: "web-canvas" })
    expect(res.template).toBe("web-canvas")
    expect(res.files).toEqual(
      expect.arrayContaining([
        ".gitignore",
        ".river/brief.md",
        ".river/voice.md",
        "game.js",
        "index.html",
        "river.json",
        "stories/main.twee",
        "stories/state.json",
      ]),
    )
    expect(existsSync(path.join(res.root, "project.godot"))).toBe(false)

    const project = await loadProject(res.root)
    expect(project.manifest.engine).toBe("web")
    const html = readFileSync(path.join(res.root, "index.html"), "utf8")
    const js = readFileSync(path.join(res.root, "game.js"), "utf8")
    expect(html).toContain("<canvas")
    expect(html).toContain("game.js")
    expect(js).toContain("stories/export/main.json")
    expect(js).toContain("keydown")
    expect(js).toContain("click")

    const schema = await loadSchema(project)
    const { story, diagnostics: parseDiags } = await loadStory(project, "stories/main.twee")
    expect(parseDiags).toEqual([])
    expect(lint(story, schema)).toEqual([])
  })

  it("scaffolds story-only with engine none and lint-clean story", async () => {
    const dir = makeDir()
    const res = await initProject(dir, { name: "Quiet Ink", template: "story-only" })
    expect(res.template).toBe("story-only")
    expect(res.files).toEqual([
      ".gitignore",
      ".river/brief.md",
      ".river/voice.md",
      "river.json",
      "stories/main.twee",
      "stories/state.json",
    ])

    const project = await loadProject(res.root)
    expect(existsSync(path.join(res.root, ".git"))).toBe(true)
    expect(project.manifest.engine).toBe("none")
    const schema = await loadSchema(project)
    const { story, diagnostics: parseDiags } = await loadStory(project, "stories/main.twee")
    expect(parseDiags).toEqual([])
    expect(lint(story, schema)).toEqual([])
  })

  it("refuses to overwrite an existing river.json unless force is true", async () => {
    const dir = makeDir()
    await initProject(dir, { name: "First", template: "story-only" })
    await expect(initProject(dir, { name: "Second", template: "web-canvas" })).rejects.toThrow(/already exists/)
    expect((await loadProject(dir)).manifest.name).toBe("First")

    const forced = await initProject(dir, { name: "Second", template: "web-canvas", force: true })
    expect((await loadProject(forced.root)).manifest.name).toBe("Second")
    expect((await loadProject(forced.root)).manifest.engine).toBe("web")
  })

  it("rejects empty names and unknown templates", async () => {
    const dir = makeDir()
    await expect(initProject(dir, { name: "   ", template: "story-only" })).rejects.toThrow(/name/)
    await expect(initProject(dir, { name: "Test", template: "unity" as InitTemplate })).rejects.toThrow(/unknown template/)
  })
})
