import { describe, expect, it } from "vitest"
import { parseInline, parseMarkdown } from "../src/renderer/src/views/markdown"

describe("parseMarkdown", () => {
  it("parses headings, paragraphs, unordered and ordered lists, and fenced code blocks", () => {
    const src = [
      "# Scene Outline",
      "",
      "Intro with **bold**, *italic*, and `story_read`.",
      "",
      "- First beat",
      "- Second beat with _emphasis_",
      "",
      "1. Check lint",
      "2. Save file",
      "",
      "```twee",
      ":: Bridge",
      "Rain on the stones.",
      "```",
    ].join("\n")

    const blocks = parseMarkdown(src)
    expect(blocks).toEqual([
      { kind: "heading", level: 1, children: [{ kind: "text", text: "Scene Outline" }] },
      {
        kind: "paragraph",
        children: [
          { kind: "text", text: "Intro with " },
          { kind: "strong", children: [{ kind: "text", text: "bold" }] },
          { kind: "text", text: ", " },
          { kind: "em", children: [{ kind: "text", text: "italic" }] },
          { kind: "text", text: ", and " },
          { kind: "code", text: "story_read" },
          { kind: "text", text: "." },
        ],
      },
      {
        kind: "list",
        ordered: false,
        items: [
          [{ kind: "text", text: "First beat" }],
          [{ kind: "text", text: "Second beat with " }, { kind: "em", children: [{ kind: "text", text: "emphasis" }] }],
        ],
      },
      {
        kind: "list",
        ordered: true,
        items: [[{ kind: "text", text: "Check lint" }], [{ kind: "text", text: "Save file" }]],
      },
      {
        kind: "code",
        lang: "twee",
        text: ":: Bridge\nRain on the stones.",
      },
    ])
  })

  it("handles unclosed code fences gracefully while streaming", () => {
    const blocks = parseMarkdown("```ts\nconst x = 1")
    expect(blocks).toEqual([{ kind: "code", lang: "ts", text: "const x = 1" }])
  })

  it("does not italicize snake_case identifiers or markers inside inline code", () => {
    expect(parseInline("Call story_read_passage and `a *b* _c_` now.")).toEqual([
      { kind: "text", text: "Call story_read_passage and " },
      { kind: "code", text: "a *b* _c_" },
      { kind: "text", text: " now." },
    ])
  })

  it("keeps raw HTML as plain text nodes", () => {
    const blocks = parseMarkdown("<script>alert(1)</script>")
    expect(blocks).toEqual([{ kind: "paragraph", children: [{ kind: "text", text: "<script>alert(1)</script>" }] }])
  })
})
