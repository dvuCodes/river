import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  ensureBoard,
  listCheckpoints,
  loadBoard,
  loadJob,
  loadMark,
  readBrief,
  replyToMark,
  saveCard,
  saveJob,
  saveMark,
  type Job,
  type Mark,
} from "@river/core"
import {
  ASSET_ROLE,
  acceptAssetJob,
  acceptJob,
  approveJobScripts,
  dismissAssetJob,
  generateProjectAsset,
  recoverJobs,
  reviseAssetJob,
  reviseJob,
  startAssetJob,
  type AssetJobDeps,
} from "../src/index"
import { EXAMPLE, removeDir } from "./helpers"

function makePng(width: number, height: number, tagByte = 1): Buffer {
  const buf = Buffer.alloc(34)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  buf[33] = tagByte
  return buf
}

let tempDir: string
let gameDir: string
let mark: Mark

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  })
}

beforeEach(async () => {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "river-asset-jobs-")))
  gameDir = path.join(tempDir, "game")
  cpSync(EXAMPLE, gameDir, { recursive: true })
  git(tempDir, "init", "-q", "-b", "main")
  git(tempDir, "add", "-A")
  git(tempDir, "commit", "-q", "-m", "init")
  await ensureBoard(gameDir, "main")
  const passage = await saveCard(gameDir, "main", {
    kind: "passage",
    x: 100,
    y: 50,
    w: 240,
    ref: "stories/park_walk.twee#pond",
    madeBy: "you",
  })
  mkdirSync(path.join(gameDir, ".river", "refs"), { recursive: true })
  writeFileSync(path.join(gameDir, ".river", "refs", "ref1.png"), makePng(64, 64, 9))
  const refCard = await saveCard(gameDir, "main", {
    kind: "ref",
    x: 100,
    y: 260,
    w: 240,
    ref: ".river/refs/ref1.png",
    source: { licence: "CC0", title: "Stone lantern" },
    madeBy: "you",
  })
  mark = await saveMark(gameDir, "main", {
    shape: "circle",
    path: [80, 30, 360, 30, 360, 420, 80, 420],
    anchors: [passage.id, refCard.id],
    thread: [{ by: "you", at: new Date().toISOString(), text: "Create a stone lantern sprite for the pond" }],
    madeBy: "you",
  })
})

afterEach(() => removeDir(tempDir))

describe("asset jobs", () => {
  it("generates options, attaches brief/style/ref images, lays out board cards, and accepts one option cleanly", async () => {
    writeFileSync(path.join(gameDir, ".river", "brief.md"), "Warm twilight palette, crisp silhouettes.\n")
    const manifestPath = path.join(gameDir, "river.json")
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>
    manifest.imageGen = { stylePrompt: "16-bit pixel art, #33241f outline", assetsDir: "assets/sprites" }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

    const seenPrompts: string[] = []
    const seenRefCounts: number[] = []
    let seq = 0
    const deps: AssetJobDeps = {
      generate: async (req) => {
        seq++
        seenPrompts.push(req.prompt)
        seenRefCounts.push(req.references?.length ?? 0)
        return {
          bytes: makePng(512, 512, seq),
          mimeType: "image/png",
          width: 512,
          height: 512,
          provider: "gemini",
          model: req.model ?? "gemini-nano-banana-3",
          interactionId: `int_opt_${seq}`,
          text: `Lantern take ${seq}`,
        }
      },
    }

    const job = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark.id, count: 3, aspectRatio: "1:1", size: "1K", background: "transparent" },
      deps,
    )

    expect(job.kind).toBe("asset")
    expect(job.role).toBe(ASSET_ROLE)
    expect(job.backend).toBe("image-gen")
    expect(job.status).toBe("answered")
    expect(job.assets).toHaveLength(3)
    expect(seenRefCounts).toEqual([1, 1, 1])
    expect(seenPrompts.some((p) => p.includes("16-bit pixel art, #33241f outline"))).toBe(true)
    expect(seenPrompts.some((p) => p.includes("Warm twilight palette"))).toBe(true)

    const boardAfterGen = await loadBoard(gameDir, "main")
    const pendingAssetCards = boardAfterGen.cards.filter((c) => c.pending?.jobId === job.id && c.kind === "asset")
    expect(pendingAssetCards).toHaveLength(3)
    expect(pendingAssetCards.map((c) => c.label)).toEqual(["A", "B", "C"])

    // Concept functions reject asset jobs cleanly.
    await expect(approveJobScripts(gameDir, job.id, {})).rejects.toThrow(/not a concept job/)
    await expect(acceptJob(gameDir, job.id)).rejects.toThrow(/not a concept job/)
    await expect(reviseJob(gameDir, job.id, { model: "claude-sonnet-5-5", backend: "claude-code" })).rejects.toThrow(/not a concept job/)

    const accepted = await acceptAssetJob(gameDir, job.id, { variants: ["b"], outFile: "assets/sprites/lantern.png" })
    expect(accepted.status).toBe("accepted")
    const savedAbs = path.join(gameDir, "assets", "sprites", "lantern.png")
    expect(existsSync(savedAbs)).toBe(true)
    expect(readFileSync(savedAbs)).toEqual(makePng(512, 512, 2))
    expect(existsSync(path.join(gameDir, ".river", "jobs", job.id))).toBe(false)
    expect((await listCheckpoints(gameDir)).length).toBeGreaterThan(0)

    const boardAfterAccept = await loadBoard(gameDir, "main")
    const keptCards = boardAfterAccept.cards.filter((c) => c.kind === "asset")
    expect(keptCards).toHaveLength(1)
    expect(keptCards[0]!.pending).toBeUndefined()
    expect(keptCards[0]!.ref).toBe("assets/sprites/lantern.png")
    expect((await loadMark(gameDir, "main", mark.id))?.status).toBe("accepted")
  })

  it("handles partial and total option failures cleanly", async () => {
    let n = 0
    const partial = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark.id, count: 2 },
      {
        generate: async () => {
          n++
          if (n === 2) throw new Error("Simulated transient error")
          return { bytes: makePng(256, 256, 5), mimeType: "image/png", width: 256, height: 256, provider: "gemini", model: "gemini-nano-banana-3" }
        },
      },
    )
    expect(partial.status).toBe("answered")
    expect(partial.assets?.[0]?.render).toEqual({ ok: true })
    expect(partial.assets?.[1]?.render).toEqual({ ok: false, error: "Simulated transient error" })
    await dismissAssetJob(gameDir, partial.id, "Trying clean start")

    const mark2 = await saveMark(gameDir, "main", {
      shape: "pin",
      path: [500, 100],
      anchors: [],
      thread: [{ by: "you", at: new Date().toISOString(), text: "Draw an oak bench" }],
      madeBy: "you",
    })
    const failed = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark2.id, count: 1 },
      { generate: async () => { throw new Error("Rate limit") } },
    )
    expect(failed.status).toBe("failed")
    expect(failed.error).toContain("Rate limit")

    // A new ask on a failed mark replaces the failed attempt automatically.
    const retried = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark2.id, count: 1 },
      {
        generate: async () => ({
          bytes: makePng(256, 256, 7),
          mimeType: "image/png",
          width: 256,
          height: 256,
          provider: "gemini",
          model: "gemini-nano-banana-3",
        }),
      },
    )
    expect(retried.status).toBe("answered")
    expect((await loadJob(gameDir, failed.id)).status).toBe("dismissed")
    expect((await loadMark(gameDir, "main", mark2.id))?.jobId).toBe(retried.id)
  })

  it("revises from a targeted variant using previousInteractionId and parent image reference", async () => {
    const parent = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark.id, count: 2 },
      {
        generate: async (req) => ({
          bytes: makePng(256, 256, req.prompt.includes("Option A") ? 11 : 12),
          mimeType: "image/png",
          width: 256,
          height: 256,
          provider: "gemini",
          model: "gemini-nano-banana-3",
          interactionId: req.prompt.includes("Option A") ? "int_a" : "int_b",
        }),
      },
    )
    await replyToMark(gameDir, "main", mark.id, "you", "Make the lantern glow warmer amber")

    let seenPrevId: string | undefined
    let seenRefBytes: Uint8Array | undefined
    const rev = await reviseAssetJob(
      gameDir,
      parent.id,
      { fromVariant: "b", count: 1 },
      {
        generate: async (req) => {
          seenPrevId = req.previousInteractionId
          seenRefBytes = req.references?.[0]?.bytes
          return {
            bytes: makePng(256, 256, 20),
            mimeType: "image/png",
            width: 256,
            height: 256,
            provider: "gemini",
            model: "gemini-nano-banana-3",
            interactionId: "int_rev_1",
          }
        },
      },
    )
    expect(rev.parentJobId).toBe(parent.id)
    expect(rev.status).toBe("answered")
    expect(seenPrevId).toBe("int_b")
    expect(Buffer.from(seenRefBytes!)).toEqual(makePng(256, 256, 12))
  })

  it("preserves previousInteractionId across all options on multi-variant revisions (count > 1)", async () => {
    const parent = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark.id, count: 2 },
      {
        generate: async (req) => ({
          bytes: makePng(256, 256, req.prompt.includes("Option A") ? 11 : 12),
          mimeType: "image/png",
          width: 256,
          height: 256,
          provider: "gemini",
          model: "gemini-nano-banana-3",
          interactionId: req.prompt.includes("Option A") ? "int_a" : "int_b",
        }),
      },
    )
    await replyToMark(gameDir, "main", mark.id, "you", "Give 3 mossier variations of option B")

    const seenPrevIds: (string | undefined)[] = []
    let seq = 0
    const rev = await reviseAssetJob(
      gameDir,
      parent.id,
      { fromVariant: "b", count: 3 },
      {
        generate: async (req) => {
          seq++
          seenPrevIds.push(req.previousInteractionId)
          return {
            bytes: makePng(256, 256, 30 + seq),
            mimeType: "image/png",
            width: 256,
            height: 256,
            provider: "gemini",
            model: "gemini-nano-banana-3",
            interactionId: `int_rev_multi_${seq}`,
          }
        },
      },
    )
    expect(rev.parentJobId).toBe(parent.id)
    expect(rev.status).toBe("answered")
    expect(rev.assets).toHaveLength(3)
    expect(seenPrevIds).toEqual(["int_b", "int_b", "int_b"])
  })

  it("aborts live generation on dismiss, logs dismiss reasons to brief.md, and rejects tampered PNGs", async () => {
    let sawAbort = false
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const runPromise = startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark.id, count: 1 },
      {
        generate: async (_req, _auth, opts) => {
          notifyStarted()
          await new Promise<void>((resolve) => {
            opts?.signal?.addEventListener("abort", () => {
              sawAbort = true
              resolve()
            })
          })
          throw new Error("aborted")
        },
      },
    )
    await started
    const runningJob = (await loadBoard(gameDir, "main")).cards.find((c) => c.pending?.jobId)?.pending?.jobId
    expect(runningJob).toBeTruthy()
    const dismissed = await dismissAssetJob(gameDir, runningJob!, "Too dark")
    await runPromise
    expect(sawAbort).toBe(true)
    expect(dismissed.status).toBe("dismissed")
    expect(await readBrief(gameDir)).toContain("Too dark")

    const mark3 = await saveMark(gameDir, "main", {
      shape: "pin",
      path: [10, 10],
      anchors: [],
      thread: [{ by: "you", at: new Date().toISOString(), text: "Wooden signpost" }],
      madeBy: "you",
    })
    const job3 = await startAssetJob(
      { workspaceRoot: gameDir, board: "main", markId: mark3.id, count: 1 },
      {
        generate: async () => ({
          bytes: makePng(128, 128, 30),
          mimeType: "image/png",
          width: 128,
          height: 128,
          provider: "gemini",
          model: "gemini-nano-banana-3",
        }),
      },
    )
    // Tamper pending asset bytes on disk to trigger sha256 check failure.
    writeFileSync(path.join(gameDir, ".river", "jobs", job3.id, "asset_a.png"), makePng(128, 128, 99))
    await expect(acceptAssetJob(gameDir, job3.id)).rejects.toThrow(/sha256/)
  })

  it("works in a non-git project, recovers orphaned running asset jobs, and supports direct generation", async () => {
    const plainDir = path.join(tempDir, "plain-game")
    cpSync(EXAMPLE, plainDir, { recursive: true })
    await ensureBoard(plainDir, "main")
    mkdirSync(path.join(plainDir, ".river", "refs"), { recursive: true })
    writeFileSync(path.join(plainDir, ".river", "refs", "style.png"), makePng(64, 64, 4))

    const direct = await generateProjectAsset(
      {
        workspaceRoot: plainDir,
        prompt: "A warm pixel-art fire hydrant",
        outFile: "assets/sprites/hydrant.png",
        references: [".river/refs/style.png"],
      },
      {
        generate: async (req) => {
          expect(req.references).toHaveLength(1)
          return {
            bytes: makePng(256, 256, 44),
            mimeType: "image/png",
            width: 256,
            height: 256,
            provider: "gemini",
            model: "gemini-nano-banana-3",
          }
        },
      },
    )
    expect(direct.file).toBe("assets/sprites/hydrant.png")
    expect(existsSync(path.join(plainDir, "assets", "sprites", "hydrant.png"))).toBe(true)

    // Cannot overwrite without overwrite flag.
    await expect(
      generateProjectAsset(
        { workspaceRoot: plainDir, prompt: "Hydrant v2", outFile: "assets/sprites/hydrant.png" },
        { generate: async () => { throw new Error("should not call provider") } },
      ),
    ).rejects.toThrow(/already exists/)

    // Orphaned running asset job recovers as failed in non-git project too.
    const stale: Job = {
      id: "j_orphan01",
      kind: "asset",
      markId: mark.id,
      board: "main",
      role: ASSET_ROLE,
      model: "gemini-nano-banana-3",
      backend: "image-gen",
      status: "running",
      conceptId: "j_orphan01",
      baseSha: "",
      branch: "",
      worktree: "",
      projectSub: "",
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    }
    await saveJob(plainDir, stale)
    const recovered = await recoverJobs(plainDir)
    expect(recovered.map((j) => j.id)).toEqual(["j_orphan01"])
    expect(recovered[0]!.status).toBe("failed")
  })
})
