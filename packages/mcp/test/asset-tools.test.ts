import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ASSET_ROLE, ensureBoard, loadBoard, loadProject, saveCard, saveJob, saveMark, type Job } from "@river/core"
import { createRiverTools } from "../src/tools"
import type { AssetJobLaunch, AssetStudioSubcommand } from "../src/jobs"

const example = fileURLToPath(new URL("../../../examples/park-walk/", import.meta.url))

function makePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

let root: string

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-mcp-assets-")))
  cpSync(example, root, { recursive: true })
  await ensureBoard(root, "main")
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

describe("asset_request and asset cards in MCP", () => {
  it("validates mark and forwards options to assetJobLauncher; unavailable in concept/writing server", async () => {
    const project = await loadProject(root)
    const mark = await saveMark(root, "main", {
      shape: "pin",
      path: [100, 100],
      anchors: [],
      thread: [{ by: "you", at: new Date().toISOString(), text: "Generate a lantern sprite" }],
      madeBy: "you",
    })

    const launched: AssetJobLaunch[] = []
    const tools = createRiverTools(project, {
      author: "claude-code",
      assetJobLauncher: async (l) => {
        launched.push(l)
        return { log: path.join(root, ".river", "logs", `${l.jobId}.log`) }
      },
    })
    const assetReq = tools.find((t) => t.name === "asset_request")!
    expect(assetReq).toBeDefined()

    const res = await assetReq.handler({
      markId: mark.id,
      provider: "gemini",
      model: "gemini-nano-banana-3",
      count: 2,
      aspectRatio: "16:9",
      size: "2K",
      background: "transparent",
      typographyStyle: "bold geometric",
      atmosphere: "misty twilight",
      apiMode: "generateContent",
      targetDir: "assets/sprites",
    })
    expect(launched).toHaveLength(1)
    expect(launched[0]).toMatchObject({
      root,
      board: "main",
      markId: mark.id,
      by: "claude-code",
      provider: "gemini",
      model: "gemini-nano-banana-3",
      count: 2,
      aspectRatio: "16:9",
      size: "2K",
      background: "transparent",
      typographyStyle: "bold geometric",
      atmosphere: "misty twilight",
      apiMode: "generateContent",
      targetDir: "assets/sprites",
    })
    expect(res.text).toContain(launched[0]!.jobId)

    await expect(assetReq.handler({ markId: "m_missing" })).rejects.toThrow(/no mark "m_missing"/)

    expect(createRiverTools(project, { conceptId: "j_c1" }).some((t) => t.name === "asset_request")).toBe(false)
    expect(createRiverTools(project, { writingId: "j_w1" }).some((t) => t.name === "asset_request")).toBe(false)
  })

  it("recognizes pending and settled asset images via board_add_card and shows them with card_view", async () => {
    const project = await loadProject(root)
    const png = makePng(256, 256)
    const job: Job = {
      id: "j_asset01",
      kind: "asset",
      markId: "m_1",
      board: "main",
      role: ASSET_ROLE,
      model: "gemini-nano-banana-3",
      backend: "image-gen",
      status: "answered",
      conceptId: "j_asset01",
      baseSha: "",
      branch: "",
      worktree: "",
      projectSub: "",
      assets: [{ variant: "a", file: "asset_a.png", mimeType: "image/png", width: 256, height: 256, render: { ok: true } }],
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    }
    await saveJob(root, job)
    mkdirSync(path.join(root, ".river", "jobs", job.id), { recursive: true })
    writeFileSync(path.join(root, ".river", "jobs", job.id, "asset_a.png"), png)

    const tools = createRiverTools(project, { author: "claude-code" })
    const addCard = tools.find((t) => t.name === "board_add_card")!
    const viewCard = tools.find((t) => t.name === "card_view")!

    const addedPending = await addCard.handler({ file: ".river/jobs/j_asset01/asset_a.png" })
    const pendingId = /card (c_\w+)/.exec(addedPending.text)![1]!
    const board = await loadBoard(root, "main")
    expect(board.cards.find((c) => c.id === pendingId)).toMatchObject({ kind: "asset", ref: "j_asset01", variant: "a", pending: { jobId: "j_asset01" } })

    const viewed = await viewCard.handler({ cardId: pendingId })
    expect(viewed.images).toEqual([{ data: png.toString("base64"), mimeType: "image/png" }])

    // Settled asset card works directly via card_view as well.
    mkdirSync(path.join(root, "assets", "sprites"), { recursive: true })
    writeFileSync(path.join(root, "assets", "sprites", "lantern.png"), png)
    const settled = await saveCard(root, "main", {
      kind: "asset",
      x: 400,
      y: 100,
      w: 260,
      ref: "assets/sprites/lantern.png",
      madeBy: ASSET_ROLE,
    })
    const viewedSettled = await viewCard.handler({ cardId: settled.id })
    expect(viewedSettled.images).toEqual([{ data: png.toString("base64"), mimeType: "image/png" }])

    // Pending SVG asset card works via board_add_card + card_view too.
    const svgJob: Job = {
      ...job,
      id: "j_asset_svg01",
      conceptId: "j_asset_svg01",
      assets: [{ variant: "a", file: "asset_a.svg", mimeType: "image/svg+xml", width: 200, height: 100, render: { ok: true } }],
    }
    await saveJob(root, svgJob)
    mkdirSync(path.join(root, ".river", "jobs", svgJob.id), { recursive: true })
    writeFileSync(
      path.join(root, ".river", "jobs", svgJob.id, "asset_a.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><g id="icon"><circle cx="50" cy="50" r="30" fill="#00f5d4"/></g></svg>',
    )
    const addedSvg = await addCard.handler({ file: ".river/jobs/j_asset_svg01/asset_a.svg" })
    const svgCardId = /card (c_\w+)/.exec(addedSvg.text)![1]!
    const viewedSvg = await viewCard.handler({ cardId: svgCardId })
    expect(viewedSvg.images).toEqual([])
    expect(viewedSvg.text).toContain("SVG .river/jobs/j_asset_svg01/asset_a.svg: 200x100")
    expect(viewedSvg.text).toContain("layer icon: visible")
  })

  it("exposes asset_studio_list, asset_studio_generate, asset_studio_edit_svg, and asset_studio_save via CLI runner", async () => {
    const project = await loadProject(root)
    const calls: { sub: AssetStudioSubcommand; args: readonly string[] }[] = []
    const tools = createRiverTools(project, {
      author: "claude-code",
      assetStudioRunner: async (_root, sub, args) => {
        calls.push({ sub, args })
        if (sub === "list") return { sessions: [{ id: "s_abc12", title: "HUD", updatedAt: "2026-12-10T00:00:00.000Z", turns: [] }] }
        if (sub === "show") {
          return {
            session: { id: "s_abc12", title: "HUD", updatedAt: "2026-12-10T00:00:00.000Z", turns: [] },
            turn: { id: "t_1_a", index: 1, prompt: "HUD", file: "turn_1.svg", mimeType: "image/svg+xml", width: 320, height: 120, provider: "gemini", model: "gemini-nano-banana-3" },
            doc: { width: 320, height: 120, viewBox: "0 0 320 120", layers: [{ id: "bg", label: "bg", visible: true, elementCount: 1, colors: ["#121622"] }], texts: [{ index: 0, text: "HP 100" }], colors: ["#121622"] },
          }
        }
        if (sub === "generate") {
          return {
            session: { id: "s_abc12", title: "HUD", updatedAt: "2026-12-10T00:00:00.000Z", turns: [] },
            turn: { id: "t_1_a", index: 1, prompt: "HUD", file: "turn_1.svg", mimeType: "image/svg+xml", width: 320, height: 120, provider: "gemini", model: "gemini-nano-banana-3" },
            doc: { width: 320, height: 120, viewBox: "0 0 320 120", layers: [{ id: "bg", label: "bg", visible: true, elementCount: 1, colors: [] }], texts: [], colors: [] },
          }
        }
        if (sub === "edit-svg") {
          return {
            session: { id: "s_abc12", title: "HUD", updatedAt: "2026-12-10T00:00:00.000Z", turns: [] },
            turn: { id: "t_1_a", index: 1, prompt: "HUD", file: "turn_1.svg", mimeType: "image/svg+xml", width: 320, height: 120, provider: "gemini", model: "gemini-nano-banana-3" },
            doc: { width: 320, height: 120, viewBox: "0 0 320 120", layers: [{ id: "bg", label: "bg", visible: false, elementCount: 1, colors: [] }], texts: [{ index: 0, text: "SHIELD" }], colors: [] },
          }
        }
        return { file: "assets/generated/hud.svg", absPath: path.join(root, "assets/generated/hud.svg"), mimeType: "image/svg+xml", width: 320, height: 120 }
      },
    })
    const call = (name: string, input: unknown = {}) => tools.find((t) => t.name === name)!.handler(input)

    const listed = await call("asset_studio_list")
    expect(listed.text).toContain('s_abc12  "HUD"')
    const shown = await call("asset_studio_list", { sessionId: "s_abc12", turnId: "t_1_a" })
    expect(shown.text).toContain("layer bg: visible")
    expect(shown.text).toContain('text[0]: "HP 100"')

    const gen = await call("asset_studio_generate", {
      prompt: "Sci-fi HUD",
      format: "svg",
      typographyStyle: "bold geometric",
      atmosphere: "neon glow",
      apiMode: "interactions",
      useBrief: false,
    })
    expect(gen.text).toContain("Generated studio turn #1 (t_1_a)")
    expect(calls.find((c) => c.sub === "generate")!.args).toEqual(
      expect.arrayContaining([
        "--prompt=Sci-fi HUD",
        "--format=svg",
        "--typography=bold geometric",
        "--atmosphere=neon glow",
        "--api-mode=interactions",
        "--no-brief",
      ]),
    )

    const edited = await call("asset_studio_edit_svg", {
      sessionId: "s_abc12",
      turnId: "t_1_a",
      layerVisibility: { bg: false },
      colorMap: { "#00f5d4": "#ff3b5c" },
    })
    expect(edited.text).toContain("Updated SVG turn t_1_a")
    expect(calls.find((c) => c.sub === "edit-svg")!.args).toEqual(
      expect.arrayContaining(["--session=s_abc12", "--turn=t_1_a"]),
    )

    const saved = await call("asset_studio_save", {
      sessionId: "s_abc12",
      turnId: "t_1_a",
      outFile: "assets/generated/hud.svg",
      overwrite: true,
    })
    expect(saved.text).toContain("Saved studio turn t_1_a (session s_abc12) to assets/generated/hud.svg")
    expect(calls.find((c) => c.sub === "save")!.args).toEqual([
      "--session=s_abc12",
      "--turn=t_1_a",
      "--out=assets/generated/hud.svg",
      "--overwrite",
    ])

    // Mutating studio tools are unavailable on concept/writing job servers, while read-only asset_studio_list stays available.
    const conceptNames = createRiverTools(project, { conceptId: "j_c1" }).map((t) => t.name)
    expect(conceptNames).toContain("asset_studio_list")
    expect(conceptNames).not.toContain("asset_studio_generate")
    expect(conceptNames).not.toContain("asset_studio_edit_svg")
    expect(conceptNames).not.toContain("asset_studio_save")
  })
})
