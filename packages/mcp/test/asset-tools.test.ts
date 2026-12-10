import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ASSET_ROLE, ensureBoard, loadBoard, loadProject, saveCard, saveJob, saveMark, type Job } from "@river/core"
import { createRiverTools } from "../src/tools"
import type { AssetJobLaunch } from "../src/jobs"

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
  })
})
