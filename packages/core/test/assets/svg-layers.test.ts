import { writeFile } from "node:fs/promises"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  applySvgEdits,
  assertAssetTargetPath,
  formatToMime,
  imageSize,
  imageSizeFromBytes,
  isHexColor,
  isSvgMarkup,
  mimeForExt,
  mimeToFormat,
  normalizeHexColor,
  parseSvgDocument,
  sanitizeSvg,
} from "../../src/index"

const dirs: string[] = []
function tempDir() {
  const d = mkdtempSync(path.join(tmpdir(), "river-svg-"))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 3 })
})

const SAMPLE_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <defs><linearGradient id="g1"><stop offset="0%" stop-color="#00f5d4"/></linearGradient></defs>
  <g id="backdrop" data-label="Backdrop">
    <rect x="0" y="0" width="640" height="360" fill="#121622"/>
  </g>
  <g id="hero" data-label="Hero Fighter">
    <path d="M10 10 L40 40" stroke="#00f5d4" fill="#ff3b5c"/>
    <circle cx="30" cy="30" r="8" fill="#00f5d4"/>
  </g>
  <g id="hud-labels" data-label="HUD Text">
    <text id="title" x="20" y="40" font-family="Orbitron" font-size="24" fill="#ffffff">CYBER-STEEL</text>
  </g>
</svg>`

describe("SVG sanitization, layers, live text edits, and asset helpers", () => {
  it("strips dangerous tags, event handlers, and javascript URIs while keeping vector layers", () => {
    const dirty = `<svg viewBox="0 0 100 100" onload="alert(1)"><style>@import url("https://evil.test/x.css"); .a { fill: url(javascript:alert(3)); }</style><script>evil()</script><foreignObject><div>x</div></foreignObject><animate attributeName="href" to="javascript:alert(4)"/><g id="body"><a href="javascript:alert(2)"><image href="data:image/svg+xml;base64,PHN2Zz4=" /><rect width="10" height="10" onclick="hack()" fill="#00f5d4"/></a></g></svg>`
    const clean = sanitizeSvg(dirty)
    expect(clean).not.toMatch(/<script/i)
    expect(clean).not.toMatch(/<foreignObject/i)
    expect(clean).not.toMatch(/<animate/i)
    expect(clean).not.toMatch(/@import/i)
    expect(clean).not.toMatch(/data:image\/svg\+xml/i)
    expect(clean).not.toMatch(/onload=/i)
    expect(clean).not.toMatch(/onclick=/i)
    expect(clean).not.toMatch(/javascript:/i)
    expect(clean).toContain('<g id="body">')
    expect(clean).toContain('fill="#00f5d4"')
  })

  it("preserves all groups during reorder even when duplicate ids appear", () => {
    const dup = `<svg viewBox="0 0 64 64"><g id="part"><rect width="10" height="10" fill="#111111"/></g><g id="part"><circle cx="20" cy="20" r="5" fill="#222222"/></g></svg>`
    const doc = parseSvgDocument(dup)
    expect(doc.layers.map((l) => l.id)).toEqual(["part", "part-2"])
    const reordered = applySvgEdits(dup, { layerOrder: ["part-2", "part"] })
    expect(reordered.indexOf("<circle")).toBeLessThan(reordered.indexOf("<rect"))
  })

  it("parses SVG dimensions, top-level layers, live text nodes, and HEX palette", async () => {
    expect(isSvgMarkup(SAMPLE_SVG)).toBe(true)
    const parsed = parseSvgDocument(SAMPLE_SVG)
    expect(parsed.width).toBe(640)
    expect(parsed.height).toBe(360)
    expect(parsed.viewBox).toBe("0 0 640 360")
    expect(parsed.layers.map((l) => ({ id: l.id, label: l.label, visible: l.visible, count: l.elementCount }))).toEqual([
      { id: "backdrop", label: "Backdrop", visible: true, count: 1 },
      { id: "hero", label: "Hero Fighter", visible: true, count: 2 },
      { id: "hud-labels", label: "HUD Text", visible: true, count: 1 },
    ])
    expect(parsed.texts).toEqual([
      { index: 0, id: "title", text: "CYBER-STEEL", fontFamily: "Orbitron", fill: "#ffffff", fontSize: "24" },
    ])
    expect(parsed.colors).toEqual(expect.arrayContaining(["#00f5d4", "#121622", "#ff3b5c", "#ffffff"]))

    const bytes = Buffer.from(SAMPLE_SVG, "utf8")
    expect(imageSizeFromBytes(bytes)).toEqual({ w: 640, h: 360, mimeType: "image/svg+xml" })

    const dir = tempDir()
    const svgPath = path.join(dir, "sheet.svg")
    await writeFile(svgPath, SAMPLE_SVG, "utf8")
    expect(await imageSize(svgPath)).toEqual({ w: 640, h: 360 })
  })

  it("applies layer visibility, reordering, HEX color remapping, and live text/font edits", () => {
    const edited = applySvgEdits(SAMPLE_SVG, {
      layerVisibility: { backdrop: false },
      layerOrder: ["hud-labels", "hero", "backdrop"],
      colorMap: { "#00f5d4": "#facc15" },
      textEdits: {
        0: { text: "ROBOT REBELLION", fontFamily: "Press Start 2P", fill: "#ff3b5c", fontSize: "18" },
      },
    })

    const reparsed = parseSvgDocument(edited)
    expect(reparsed.layers.map((l) => l.id)).toEqual(["hud-labels", "hero", "backdrop"])
    expect(reparsed.layers.find((l) => l.id === "backdrop")?.visible).toBe(false)
    expect(reparsed.layers.find((l) => l.id === "hero")?.visible).toBe(true)
    expect(reparsed.colors).toContain("#facc15")
    expect(reparsed.colors).not.toContain("#00f5d4")
    expect(reparsed.texts[0]).toEqual({
      index: 0,
      id: "title",
      text: "ROBOT REBELLION",
      fontFamily: "Press Start 2P",
      fill: "#ff3b5c",
      fontSize: "18",
    })
  })

  it("supports svg format helpers, target path validation, and hex normalization", () => {
    expect(formatToMime("svg")).toBe("image/svg+xml")
    expect(mimeToFormat("image/svg+xml")).toBe("svg")
    expect(mimeForExt("assets/hud.svg")).toBe("image/svg+xml")
    expect(normalizeHexColor("#0fA")).toBe("#00ffaa")
    expect(isHexColor("#121622")).toBe(true)
    expect(isHexColor("not-a-hex")).toBe(false)

    const root = tempDir()
    expect(assertAssetTargetPath({ root }, "assets/generated/hero.svg", "image/svg+xml")).toBe("assets/generated/hero.svg")
    expect(() => assertAssetTargetPath({ root }, "assets/generated/hero.png", "image/svg+xml")).toThrow(/does not match image type/)
  })
})
