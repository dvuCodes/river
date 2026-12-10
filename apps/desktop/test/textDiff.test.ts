import { describe, expect, it } from "vitest"
import { diffTextLines, parseUnifiedDiff } from "../src/renderer/src/components/textDiff"

describe("diffTextLines", () => {
  it("computes context, removed, and added lines between oldText and newText", () => {
    const lines = diffTextLines("a\nb\nc", "a\nB\nc\nd")
    expect(lines).toEqual([
      { kind: "ctx", text: "  a" },
      { kind: "del", text: "- b" },
      { kind: "add", text: "+ B" },
      { kind: "ctx", text: "  c" },
      { kind: "add", text: "+ d" },
    ])
  })

  it("handles addition-only and deletion-only steps", () => {
    expect(diffTextLines(undefined, "new line")).toEqual([{ kind: "add", text: "+ new line" }])
    expect(diffTextLines("old line", undefined)).toEqual([{ kind: "del", text: "- old line" }])
    expect(diffTextLines(undefined, undefined)).toEqual([])
  })
})

describe("parseUnifiedDiff", () => {
  it("classifies hunks, additions, deletions, and header lines", () => {
    const diff = ["--- a/story.twee", "+++ b/story.twee", "@@ -1,2 +1,2 @@", "-Old", "+New", " Same"].join("\n")
    expect(parseUnifiedDiff(diff)).toEqual([
      { kind: "ctx", text: "--- a/story.twee" },
      { kind: "ctx", text: "+++ b/story.twee" },
      { kind: "hunk", text: "@@ -1,2 +1,2 @@" },
      { kind: "del", text: "-Old" },
      { kind: "add", text: "+New" },
      { kind: "ctx", text: " Same" },
    ])
  })
})
