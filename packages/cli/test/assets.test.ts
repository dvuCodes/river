import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { loadBoard, readBrief } from "@river/core"
import { run } from "../src/index"

const example = fileURLToPath(new URL("../../../examples/park-walk/", import.meta.url))

function makePng(width: number, height: number, tag: number): Buffer {
  const buf = Buffer.alloc(34)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  buf[33] = tag
  return buf
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
}

async function cli(argv: string[]) {
  let out = ""
  let err = ""
  const stdout = new Writable({ write(c, _e, cb) { out += String(c); cb() } })
  const stderr = new Writable({ write(c, _e, cb) { err += String(c); cb() } })
  const code = await run(argv, { stdout, stderr })
  return { code, out, err }
}

let root: string
let prevKey: string | undefined
const servers: ReturnType<typeof createServer>[] = []

async function startGeminiStub(opts: { svg?: string } = {}) {
  let count = 0
  const calls: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    const body = await readJsonBody(req)
    calls.push(body)
    count++
    const wantsSvg = Boolean(opts.svg) && JSON.stringify(body).includes("SVG")
    if (wantsSvg) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          id: `int_cli_${count}`,
          status: "completed",
          output_image: { mime_type: "image/svg+xml", data: Buffer.from(opts.svg!, "utf8").toString("base64") },
        }),
      )
      return
    }
    const png = makePng(512, 512, count)
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify({
        id: `int_cli_${count}`,
        status: "completed",
        output_image: { mime_type: "image/png", data: png.toString("base64") },
      }),
    )
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port}`, calls }
}

beforeEach(() => {
  prevKey = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = "cli-test-gemini-key"
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-cli-assets-")))
  cpSync(example, root, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
    })
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-q", "-m", "init")
})

afterEach(async () => {
  if (prevKey === undefined) delete process.env.GEMINI_API_KEY
  else process.env.GEMINI_API_KEY = prevKey
  while (servers.length > 0) {
    const srv = servers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

describe("river asset and asset-job CLI", { timeout: 60_000 }, () => {
  it("lists image providers and generates direct assets with reference images", async () => {
    const providers = await cli(["asset", "providers"])
    expect(providers.code).toBe(0)
    expect(providers.out).toContain("gemini  Google Gemini (Nano Banana 3)")
    expect(providers.out).toContain("default model: gemini-nano-banana-3")

    const stub = await startGeminiStub()
    mkdirSync(path.join(root, ".river", "refs"), { recursive: true })
    writeFileSync(path.join(root, ".river", "refs", "style.png"), makePng(64, 64, 99))

    const gen = await cli([
      "asset",
      "generate",
      root,
      "--prompt",
      "A bright red fire hydrant",
      "--out",
      "assets/sprites/hydrant.png",
      "--ref",
      ".river/refs/style.png",
      "--aspect",
      "1:1",
      "--size",
      "2K",
      "--background",
      "transparent",
      "--base-url",
      stub.baseUrl,
    ])
    expect(gen.code).toBe(0)
    expect(gen.out).toContain("wrote assets/sprites/hydrant.png (512x512, image/png, gemini/gemini-nano-banana-3)")
    expect(existsSync(path.join(root, "assets", "sprites", "hydrant.png"))).toBe(true)
    expect(readFileSync(path.join(root, "assets", "sprites", "hydrant.png"))).toEqual(makePng(512, 512, 1))
    expect(stub.calls).toHaveLength(1)
  })

  it("runs asset-job start, show, mark reply hint, revise, accept, and dismiss", async () => {
    const stub = await startGeminiStub()
    const markId = (await cli(["mark", "add", "--root", root, "--text", "Stone bench beside pond"])).out.trim()

    const started = await cli([
      "asset-job",
      "start",
      "--root",
      root,
      "--mark",
      markId,
      "--count",
      "2",
      "--aspect",
      "16:9",
      "--size",
      "2K",
      "--background",
      "transparent",
      "--base-url",
      stub.baseUrl,
    ])
    expect(started.code).toBe(0)
    const jobId = /job (j_[a-z0-9]+)/.exec(started.out)![1]!
    expect(started.out).toContain("(asset)")
    expect(started.out).toContain("option A")
    expect(started.out).toContain("option B")

    const shown = await cli(["asset-job", "show", "--root", root, "--job", jobId])
    expect(shown.code).toBe(0)
    expect(shown.out).toContain("gemini/gemini-nano-banana-3 16:9 2K transparent")

    const reply = await cli(["mark", "reply", "--root", root, "--mark", markId, "--text", "Make the stone mossy"])
    expect(reply.code).toBe(0)
    expect(reply.out).toContain(`next: river asset-job revise --root ${root} --job ${jobId}`)

    const revised = await cli([
      "asset-job",
      "revise",
      "--root",
      root,
      "--job",
      jobId,
      "--from-variant",
      "b",
      "--count",
      "1",
      "--base-url",
      stub.baseUrl,
    ])
    expect(revised.code).toBe(0)
    const revJobId = /job (j_[a-z0-9]+)/.exec(revised.out)![1]!
    expect(stub.calls.at(-1)?.previous_interaction_id).toBe("int_cli_2")

    const accepted = await cli([
      "asset-job",
      "accept",
      "--root",
      root,
      "--job",
      revJobId,
      "--variants",
      "a",
      "--out",
      "assets/sprites/bench.png",
    ])
    expect(accepted.code).toBe(0)
    expect(accepted.out).toContain("accepted -> assets/sprites/bench.png")
    expect(existsSync(path.join(root, "assets", "sprites", "bench.png"))).toBe(true)
    const board = await loadBoard(root, "main")
    expect(board.cards.some((c) => c.kind === "asset" && c.ref === "assets/sprites/bench.png" && !c.pending)).toBe(true)

    const dismissed = await cli(["asset-job", "dismiss", "--root", root, "--job", jobId, "--reason", "Superseded by moss pass"])
    expect(dismissed.code).toBe(0)
    expect(await readBrief(root)).toContain("Superseded by moss pass")
  })

  it("exits 2 on invalid asset flags or missing required options", async () => {
    expect((await cli(["asset", "generate", root, "--out", "a.png"])).code).toBe(2)
    expect((await cli(["asset", "generate", root, "--prompt", "hi"])).code).toBe(2)
    expect((await cli(["asset", "generate", root, "--prompt", "hi", "--out", "a.png", "--aspect", "99:1"])).code).toBe(2)
    expect((await cli(["asset", "generate", root, "--prompt", "hi", "--out", "a.png", "--size", "8K"])).code).toBe(2)
    expect((await cli(["asset", "generate", root, "--prompt", "hi", "--out", "a.png", "--background", "green"])).code).toBe(2)
    expect((await cli(["asset", "generate", root, "--prompt", "hi", "--out", "a.png", "--provider", "unknown"])).code).toBe(2)
    expect((await cli(["asset-job", "start", "--root", root, "--mark", "m_1", "--count", "9"])).code).toBe(2)
    expect((await cli(["asset-job", "revise", "--root", root, "--job", "j_1", "--from-variant", "z"])).code).toBe(2)
  })

  it("runs asset-studio list, generate, show, edit-svg, and save in text and --json modes", async () => {
    const svgRaw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><g id="bg"><rect width="320" height="120" fill="#121622"/></g><g id="hud"><text font-family="Orbitron" fill="#00f5d4">HP 100</text></g></svg>`
    const stub = await startGeminiStub({ svg: svgRaw })

    const empty = await cli(["asset-studio", "list", root, "--json"])
    expect(empty.code).toBe(0)
    expect(JSON.parse(empty.out)).toEqual({ sessions: [] })

    const gen = await cli([
      "asset-studio",
      "generate",
      root,
      "--prompt",
      "Sci-fi HUD bar with live text",
      "--title",
      "HUD Bar",
      "--format",
      "svg",
      "--category",
      "ui",
      "--palette",
      "#00f5d4,#121622",
      "--font",
      "Orbitron",
      "--typography",
      "bold geometric",
      "--atmosphere",
      "crisp neon",
      "--base-url",
      stub.baseUrl,
      "--json",
    ])
    expect(gen.code).toBe(0)
    const genData = JSON.parse(gen.out) as {
      session: { id: string; title: string; turns: { id: string }[] }
      turn: { id: string; mimeType: string; index: number }
      doc: { layers: { id: string }[]; texts: { text: string }[] }
    }
    expect(genData.session.title).toBe("HUD Bar")
    expect(genData.turn.mimeType).toBe("image/svg+xml")
    expect(genData.doc.layers.map((l) => l.id)).toEqual(["bg", "hud"])
    expect(genData.doc.texts[0]?.text).toBe("HP 100")

    const listedText = await cli(["asset-studio", "list", root])
    expect(listedText.code).toBe(0)
    expect(listedText.out).toContain(genData.session.id)
    expect(listedText.out).toContain('"HUD Bar"')

    const shown = await cli([
      "asset-studio",
      "show",
      root,
      "--session",
      genData.session.id,
      "--turn",
      genData.turn.id,
      "--json",
    ])
    expect(shown.code).toBe(0)
    const shownData = JSON.parse(shown.out) as { svg: string; doc: { texts: { text: string }[] } }
    expect(shownData.svg).toContain("HP 100")
    expect(shownData.doc.texts[0]?.text).toBe("HP 100")

    const edited = await cli([
      "asset-studio",
      "edit-svg",
      root,
      "--session",
      genData.session.id,
      "--turn",
      genData.turn.id,
      "--edits",
      JSON.stringify({
        layerVisibility: { bg: false },
        colorMap: { "#00f5d4": "#ff3b5c" },
        textEdits: { 0: { text: "SHIELD 250", fontFamily: "Press Start 2P" } },
      }),
      "--json",
    ])
    expect(edited.code).toBe(0)
    const editData = JSON.parse(edited.out) as {
      svg: string
      doc: { layers: { id: string; visible: boolean }[]; texts: { text: string; fontFamily?: string }[] }
    }
    expect(editData.doc.layers.find((l) => l.id === "bg")?.visible).toBe(false)
    expect(editData.doc.texts[0]?.text).toBe("SHIELD 250")
    expect(editData.doc.texts[0]?.fontFamily).toBe("Press Start 2P")
    expect(editData.svg).toContain("#ff3b5c")

    const saved = await cli([
      "asset-studio",
      "save",
      root,
      "--session",
      genData.session.id,
      "--turn",
      genData.turn.id,
      "--out",
      "assets/generated/hud_bar.svg",
      "--json",
    ])
    expect(saved.code).toBe(0)
    const savedData = JSON.parse(saved.out) as { file: string; mimeType: string; width: number; height: number }
    expect(savedData).toMatchObject({ file: "assets/generated/hud_bar.svg", mimeType: "image/svg+xml", width: 320, height: 120 })
    expect(readFileSync(path.join(root, "assets", "generated", "hud_bar.svg"), "utf8")).toContain("SHIELD 250")

    // Multi-turn follow-up chains previousInteractionId.
    const turn2 = await cli([
      "asset-studio",
      "generate",
      root,
      "--session",
      genData.session.id,
      "--prompt",
      "Render a raster preview",
      "--format",
      "png",
      "--base-url",
      stub.baseUrl,
      "--json",
    ])
    expect(turn2.code).toBe(0)
    expect(stub.calls.at(-1)?.previous_interaction_id).toBe("int_cli_1")

    // Usage errors exit 2.
    expect((await cli(["asset-studio", "nope", root])).code).toBe(2)
    expect((await cli(["asset-studio", "show", root])).code).toBe(2)
    expect((await cli(["asset-studio", "generate", root])).code).toBe(2)
    expect((await cli(["asset-studio", "edit-svg", root, "--session", genData.session.id, "--turn", genData.turn.id])).code).toBe(2)
    expect((await cli(["asset-studio", "save", root, "--session", genData.session.id])).code).toBe(2)
  })
})
