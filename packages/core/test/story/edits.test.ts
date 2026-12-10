import { describe, expect, it } from "vitest"
import { parseTwee3 } from "../../src/formats/twee3"
import { applyStoryEdits, newPassage, StoryEditsSchema, StoryEditSchema, touchedPassages, type StoryEdit } from "../../src/story/edits"
import { passageById } from "../../src/story/model"

const makeStory = () =>
  parseTwee3(
    [
      ":: StoryData",
      '{ "ifid": "9B1D7C2E-3F4A-4B5C-8D6E-7F8091A2B3C4", "start": "Start" }',
      "",
      ":: Start",
      "--",
      "At the gate.",
      "[[Go->Pond]]",
      "",
      ":: Pond [encounter]",
      "--",
      "Ducks.",
      "[[Leave->End]]",
      "",
      ":: End",
      "@end",
      "--",
      "Done.",
    ].join("\n"),
    "stories/walk.twee",
  ).story

describe("story edits", () => {
  it("applies write, add, rename, and delete in order without mutating the input story", () => {
    const before = makeStory()
    const edits: StoryEdit[] = [
      { op: "write", passageId: "start", rawText: "--\nUpdated gate.\n[[Go->Pond]]" },
      { op: "add", name: "Bench", tags: ["rest"], rawText: "--\nSit down.\n[[Back->Start]]" },
      { op: "rename", passageId: "pond", newName: "Duck Pond" },
      { op: "delete", passageId: "end" },
    ]
    const after = applyStoryEdits(before, edits)

    // Input is untouched.
    expect(passageById(before, "pond")!.name).toBe("Pond")
    expect(passageById(before, "end")).toBeDefined()
    expect(passageById(before, "bench")).toBeUndefined()

    // Output reflects all edits, including link rewrite on rename.
    expect(passageById(after, "start")!.rawText).toContain("Updated gate.")
    expect(passageById(after, "start")!.choices[0]!.target).toBe("Duck Pond")
    expect(passageById(after, "pond")!.name).toBe("Duck Pond")
    expect(passageById(after, "bench")).toMatchObject({ name: "Bench", tags: ["rest"] })
    expect(passageById(after, "end")).toBeUndefined()

    // touchedPassages lists written, added, and renamed passages once, excluding deleted ones.
    const touched = touchedPassages(after, [
      ...edits,
      { op: "write", passageId: "start", rawText: "--\nAgain" },
    ])
    expect(touched.map((p) => p.id)).toEqual(["start", "bench", "pond"])
  })

  it("escapes header metacharacters and leading :: lines in newPassage", () => {
    const p = newPassage("Room [1]", ["tag_a"], "Line one\n:: Not a header", "f.twee")
    expect(p.name).toBe("Room [1]")
    expect(p.tags).toEqual(["tag_a"])
    expect(p.rawText).toContain(":: Not a header")
    expect(() => newPassage("Bad\nName", [], "hi", "f.twee")).toThrow("one line")
  })

  it("reports the 1-based edit index and operation when an edit fails", () => {
    const s = makeStory()
    expect(() =>
      applyStoryEdits(s, [
        { op: "write", passageId: "start", rawText: "--\nOk" },
        { op: "delete", passageId: "missing_id" },
      ]),
    ).toThrow(/edit 2 \(delete missing_id\):/)

    expect(() =>
      applyStoryEdits(s, [{ op: "add", name: "Pond", rawText: "dup" }]),
    ).toThrow(/edit 1 \(add "Pond"\):/)
  })

  it("validates edit shapes with StoryEditSchema and StoryEditsSchema", () => {
    expect(StoryEditSchema.safeParse({ op: "write", passageId: "a", rawText: "x" }).success).toBe(true)
    expect(StoryEditSchema.safeParse({ op: "add", name: "A", rawText: "x", tags: ["ok"] }).success).toBe(true)
    expect(StoryEditSchema.safeParse({ op: "add", name: "A\nB", rawText: "x" }).success).toBe(false)
    expect(StoryEditSchema.safeParse({ op: "add", name: "A", rawText: "x", tags: ["bad tag"] }).success).toBe(false)
    expect(StoryEditsSchema.safeParse([]).success).toBe(false)
    expect(StoryEditsSchema.safeParse([{ op: "delete", passageId: "a" }]).success).toBe(true)
  })
})
