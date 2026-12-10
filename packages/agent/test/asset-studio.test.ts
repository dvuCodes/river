import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { applySvgEdits } from "@river/core"
import { afterEach, describe, expect, it } from "vitest"
import {
  deleteAssetSession,
  generateStudioTurn,
  listAssetSessions,
  listProjectAssetFiles,
  loadAssetSession,
  readStudioTurnSvg,
  saveStudioTurnToProject,
  updateStudioTurnSvg,
  type ImageGenerateInput,
} from "../src/index"

const dirs: string[] = []

function makePng(width: number, height: number, colorType = 6): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = colorType
  return buf
}

function makeProject(): string {
  const root = mkdtempSync(path.join(tmpdir(), "river-studio-"))
  dirs.push(root)
  mkdirSync(path.join(root, "stories"), { recursive: true })
  writeFileSync(
    path.join(root, "river.json"),
    JSON.stringify({
      name: "Cyber-Steel",
      engine: "godot",
      stories: "stories",
      state: "stories/state.json",
      export: "stories/export",
      imageGen: {
        assetsDir: "assets/generated",
        stylePrompt: "16-bit crisp pixel art with dark outlines",
      },
    }),
  )
  writeFileSync(path.join(root, "stories", "state.json"), "{}")
  return root
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 3 })
})

describe("Asset Studio multi-turn sessions and live SVG layer edits", () => {
  it("chains previousInteractionId and parent image reference across multi-turn edits", async () => {
    const root = makeProject()
    const seen: ImageGenerateInput[] = []
    const png1 = makePng(256, 256, 6)
    const png2 = makePng(256, 256, 6)

    const turn1 = await generateStudioTurn(
      {
        workspaceRoot: root,
        prompt: "Cyber samurai fighter idle pose",
        category: "sprite",
        background: "transparent",
        colorFont: { palette: ["#00f5d4", "#121622"], outlineColor: "#121622" },
        sceneEffects: { lighting: "neon-cyber", shadows: "crisp", reflections: "metallic" },
      },
      {
        generate: async (req) => {
          seen.push(req)
          return {
            bytes: png1,
            mimeType: "image/png",
            width: 256,
            height: 256,
            provider: "gemini",
            model: "gemini-nano-banana-3",
            interactionId: "int_turn_1",
          }
        },
      },
    )

    expect(turn1.turn.index).toBe(1)
    expect(turn1.turn.hasAlpha).toBe(true)
    expect(turn1.turn.interactionId).toBe("int_turn_1")

    const turn2 = await generateStudioTurn(
      {
        workspaceRoot: root,
        sessionId: turn1.session.id,
        prompt: "Keep the same fighter, switch to glowing plasma slash pose",
      },
      {
        generate: async (req) => {
          seen.push(req)
          return {
            bytes: png2,
            mimeType: "image/png",
            width: 256,
            height: 256,
            provider: "gemini",
            model: "gemini-nano-banana-3",
            interactionId: "int_turn_2",
          }
        },
      },
    )

    expect(turn2.session.turns).toHaveLength(2)
    expect(turn2.turn.parentTurnId).toBe(turn1.turn.id)
    expect(seen[1]?.previousInteractionId).toBe("int_turn_1")
    expect(seen[1]?.references).toHaveLength(1)
    expect(seen[1]?.prompt).toContain("Multi-turn edit consistency")
    expect(seen[1]?.prompt).toContain("#00f5d4")

    const exported = await saveStudioTurnToProject(root, turn2.session.id, turn2.turn.id, {
      outFile: "assets/generated/hero_slash.png",
    })
    expect(exported.file).toBe("assets/generated/hero_slash.png")
    expect(Buffer.from(readFileSync(path.join(root, "assets/generated/hero_slash.png")))).toEqual(png2)

    const listed = await listProjectAssetFiles(root)
    expect(listed.map((f) => f.relPath)).toContain("assets/generated/hero_slash.png")
  })

  it("generates layered SVG, supports zero-roundtrip layer/text/color edits, and deletes cleanly", async () => {
    const root = makeProject()
    const svgRaw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><g id="bg"><rect width="320" height="120" fill="#121622"/></g><g id="hud"><text font-family="Orbitron" fill="#00f5d4">HP 100</text></g></svg>`

    const created = await generateStudioTurn(
      {
        workspaceRoot: root,
        prompt: "Sci-fi HUD health bar with live text",
        category: "ui",
        format: "svg",
        svgLayers: true,
        background: "transparent",
        colorFont: { fontFamily: "Orbitron", palette: ["#00f5d4"] },
      },
      {
        generate: async () => ({
          bytes: Buffer.from(svgRaw, "utf8"),
          mimeType: "image/svg+xml",
          width: 320,
          height: 120,
          provider: "gemini",
          model: "gemini-nano-banana-3",
          interactionId: "int_svg_1",
        }),
      },
    )

    expect(created.turn.mimeType).toBe("image/svg+xml")
    expect(created.turn.hasAlpha).toBe(true)

    const { svg, doc } = await readStudioTurnSvg(root, created.session.id, created.turn.id)
    expect(doc.layers.map((l) => l.id)).toEqual(["bg", "hud"])
    expect(doc.texts[0]?.text).toBe("HP 100")

    const editedSvg = applySvgEdits(svg, {
      layerVisibility: { bg: false },
      colorMap: { "#00f5d4": "#ff3b5c" },
      textEdits: { 0: { text: "SHIELD 250", fontFamily: "Press Start 2P" } },
    })
    const saved = await updateStudioTurnSvg(root, created.session.id, created.turn.id, editedSvg)
    expect(saved.doc.layers.find((l) => l.id === "bg")?.visible).toBe(false)
    expect(saved.doc.texts[0]?.text).toBe("SHIELD 250")
    expect(saved.doc.texts[0]?.fontFamily).toBe("Press Start 2P")

    const exported = await saveStudioTurnToProject(root, created.session.id, created.turn.id, {
      outFile: "assets/generated/hud_bar.svg",
    })
    expect(exported.file).toBe("assets/generated/hud_bar.svg")
    expect(readFileSync(path.join(root, "assets/generated/hud_bar.svg"), "utf8")).toContain("SHIELD 250")

    expect((await listAssetSessions(root)).map((s) => s.id)).toContain(created.session.id)
    expect((await loadAssetSession(root, created.session.id)).turns[0]?.exportedPaths).toContain("assets/generated/hud_bar.svg")

    await deleteAssetSession(root, created.session.id)
    expect(await listAssetSessions(root)).toHaveLength(0)
  })
})
