import { writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  addThread,
  ensureBoard,
  listUnifiedReviews,
  loadBoard,
  loadProject,
  promoteThreadToBoardMark,
  reply,
  saveJob,
  saveMark,
  savePlan,
  type Job,
  type Project,
} from "../../src/index"
import { removeDir, tempDir } from "../project/helpers"

const dirs: string[] = []
async function makeProject(): Promise<Project> {
  const dir = tempDir("river-bridge-")
  dirs.push(dir)
  writeFileSync(
    path.join(dir, "river.json"),
    JSON.stringify({ name: "bridge", engine: "godot", stories: "stories", state: "stories/state.json", export: "export" }),
  )
  return loadProject(dir)
}

afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!)
})

describe("unified review/board bridge", () => {
  it("merges review threads (with linked plans) and board marks (with linked jobs) chronologically", async () => {
    const project = await makeProject()

    const thread = await addThread(
      project,
      { shotId: "title", rev: "abc1234", frame: 0, box: [10, 20, 120, 80] },
      "you",
      "Increase title contrast",
    )
    const plan = await savePlan(project, {
      threadId: thread.id,
      title: "Adjust title color",
      rationale: "Improve readability on dark background",
      steps: [{ file: "scenes/main.tscn", change: "Brighten title font color" }],
      recapture: ["title"],
    })

    await ensureBoard(project.root, "main")
    const job: Job = {
      id: "j_bridge01",
      kind: "concept",
      markId: "m_bridge01",
      board: "main",
      role: "concept-artist",
      model: "test-model",
      backend: "api-key",
      status: "answered",
      conceptId: "title_bg",
      baseSha: "a".repeat(40),
      branch: "river/job/j_bridge01",
      worktree: "/tmp/wt",
      projectSub: "",
      summary: "Delivered 2 options",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:05:00.000Z",
    }
    await saveJob(project.root, job)
    await saveMark(project.root, "main", {
      id: "m_bridge01",
      shape: "note",
      path: [100, 100],
      anchors: [],
      thread: [{ by: "you", at: "2026-01-01T00:00:00.000Z", text: "Need warm lantern glow" }],
      status: "answered",
      madeBy: "you",
      jobId: job.id,
      createdAt: "2026-01-01T00:00:00.000Z",
    })

    const items = await listUnifiedReviews(project)
    expect(items).toHaveLength(2)
    // Mark was created in 2026-01-01 so it precedes the newly created thread.
    expect(items[0]).toMatchObject({
      source: "mark",
      id: "m_bridge01",
      board: "main",
      status: "answered",
      summary: "Need warm lantern glow",
    })
    expect(items[0]!.job?.id).toBe("j_bridge01")

    expect(items[1]).toMatchObject({
      source: "thread",
      id: thread.id,
      shotId: "title",
      status: "planned",
      summary: "Increase title contrast",
    })
    expect(items[1]!.plan?.id).toBe(plan.id)
  })

  it("promotes a review thread to a board mark preserving all thread metadata and is idempotent", async () => {
    const project = await makeProject()
    const thread = await addThread(
      project,
      { shotId: "courtyard", rev: "deadbee", frame: 2, box: [40, 60, 200, 120] },
      "you",
      "Door handle is too small",
    )
    await reply(project, thread.id, "art-lead", "Agreed, scale it up 1.5x")

    const first = await promoteThreadToBoardMark(project, "review-board", "courtyard", thread.id)
    expect(first.created).toBe(true)
    expect(first.card.kind).toBe("frame")
    expect(first.card.ref).toBe("courtyard")
    expect(first.card.rev).toBe("deadbee")
    expect(first.card.frame).toBe(2)
    expect(first.mark.anchors).toEqual([first.card.id])
    expect(first.mark.thread.map((m) => [m.by, m.text])).toEqual([
      ["you", "Door handle is too small"],
      ["art-lead", "Agreed, scale it up 1.5x"],
    ])
    expect(first.mark.sourceThread).toEqual({
      threadId: thread.id,
      shotId: "courtyard",
      rev: "deadbee",
      frame: 2,
      box: [40, 60, 200, 120],
    })

    // Second call is idempotent and returns the same mark & card.
    const second = await promoteThreadToBoardMark(project, "review-board", "courtyard", thread.id)
    expect(second.created).toBe(false)
    expect(second.mark.id).toBe(first.mark.id)
    expect(second.card.id).toBe(first.card.id)

    const board = await loadBoard(project.root, "review-board")
    expect(board.cards).toHaveLength(1)
    expect(board.marks).toHaveLength(1)

    // Unified review list links the promoted mark back to its source thread.
    const unified = await listUnifiedReviews(project)
    const promoted = unified.find((i) => i.source === "mark" && i.id === first.mark.id)
    expect(promoted?.promotedFromThreadId).toBe(thread.id)

    // Unknown thread throws cleanly.
    await expect(promoteThreadToBoardMark(project, "review-board", "courtyard", "t_missing")).rejects.toThrow(/no review thread/)
  })
})
