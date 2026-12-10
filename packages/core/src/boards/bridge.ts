import type { ChangePlan, Project, ReviewStatus, ReviewThread } from "../project/types"
import { listPlans, listThreads } from "../review/review"
import { ensureBoard, listBoards, listJobs, loadBoard, saveCard, saveMark } from "./boards"
import type { Card, Job, Mark, MarkStatus } from "./types"

export type UnifiedReviewSource = "thread" | "mark"

export interface UnifiedReviewItem {
  /** Stable key: `thread:<threadId>` or `mark:<board>:<markId>`. */
  key: string
  source: UnifiedReviewSource
  id: string
  status: ReviewStatus | MarkStatus
  /** ISO timestamp used for chronological ordering (oldest first). */
  createdAt: string
  /** ISO timestamp of the latest message, plan, or job update. */
  updatedAt: string
  /** First message text (or plan title), if present. */
  summary: string
  /** Present when `source === "thread"`. */
  shotId?: string
  thread?: ReviewThread
  plan?: ChangePlan
  /** Present when `source === "mark"`. */
  board?: string
  mark?: Mark
  job?: Job
  /** Present when a board mark was promoted from a Frames review thread. */
  promotedFromThreadId?: string
}

export interface PromoteThreadResult {
  board: string
  card: Card
  mark: Mark
  thread: ReviewThread
  created: boolean
}

function mapReviewStatusToMarkStatus(status: ReviewStatus): MarkStatus {
  switch (status) {
    case "open": return "open"
    case "planned": return "working"
    case "accepted":
    case "done": return "accepted"
    case "wontfix": return "dismissed"
  }
}

function latestIso(values: (string | undefined)[]): string {
  let best = ""
  for (const v of values) {
    if (v && v > best) best = v
  }
  return best
}

/**
 * Merge Frames review threads (`.river/review/*.json`, with linked `ChangePlan`s) and
 * Canvas board marks (`.river/boards/<board>/marks/*.json`, with linked `Job`s) into one
 * chronological list ordered oldest-first by `createdAt`.
 */
export async function listUnifiedReviews(project: Project): Promise<UnifiedReviewItem[]> {
  const [threads, plans, boardNames, jobs] = await Promise.all([
    listThreads(project),
    listPlans(project),
    listBoards(project.root),
    listJobs(project.root),
  ])
  const boards = await Promise.all(boardNames.map((name) => loadBoard(project.root, name)))

  const plansById = new Map<string, ChangePlan>()
  const plansByThread = new Map<string, ChangePlan>()
  for (const plan of plans) {
    plansById.set(plan.id, plan)
    if (plan.threadId) {
      const prev = plansByThread.get(plan.threadId)
      if (!prev || plan.createdAt >= prev.createdAt) plansByThread.set(plan.threadId, plan)
    }
  }

  const jobsById = new Map<string, Job>()
  for (const job of jobs) jobsById.set(job.id, job)

  const items: UnifiedReviewItem[] = []

  for (const thread of threads) {
    const plan = (thread.planId ? plansById.get(thread.planId) : undefined) ?? plansByThread.get(thread.id)
    const firstMsg = thread.messages[0]
    const lastMsg = thread.messages[thread.messages.length - 1]
    const createdAt = firstMsg?.at ?? plan?.createdAt ?? ""
    const updatedAt = latestIso([lastMsg?.at, plan?.approvedAt, plan?.createdAt, createdAt])
    items.push({
      key: `thread:${thread.id}`,
      source: "thread",
      id: thread.id,
      status: thread.status,
      createdAt,
      updatedAt,
      summary: firstMsg?.text ?? plan?.title ?? "",
      shotId: thread.target.shotId,
      thread,
      ...(plan ? { plan } : {}),
    })
  }

  for (const board of boards) {
    for (const mark of board.marks) {
      const job = mark.jobId ? jobsById.get(mark.jobId) : undefined
      const firstMsg = mark.thread[0]
      const lastMsg = mark.thread[mark.thread.length - 1]
      const createdAt = mark.createdAt || firstMsg?.at || ""
      const updatedAt = latestIso([lastMsg?.at, job?.updatedAt, createdAt])
      items.push({
        key: `mark:${board.name}:${mark.id}`,
        source: "mark",
        id: mark.id,
        status: mark.status,
        createdAt,
        updatedAt,
        summary: firstMsg?.text ?? job?.summary ?? "",
        board: board.name,
        mark,
        ...(job ? { job } : {}),
        ...(mark.sourceThread ? { promotedFromThreadId: mark.sourceThread.threadId } : {}),
      })
    }
  }

  return items.sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  )
}

/**
 * Promote a Frames review thread onto a Canvas board mark anchored to a frame card for `shotId`,
 * preserving all thread messages and target metadata (`rev`, `frame`, `box`, `planId`).
 * Idempotent: if a mark for `threadId` already exists on `boardName`, returns it without duplicating.
 */
export async function promoteThreadToBoardMark(
  project: Project,
  boardName: string,
  shotId: string,
  threadId: string,
): Promise<PromoteThreadResult> {
  const threads = await listThreads(project, shotId)
  const thread = threads.find((t) => t.id === threadId)
  if (!thread) throw new Error(`river: no review thread ${threadId} on shot ${shotId}`)

  await ensureBoard(project.root, boardName)
  const board = await loadBoard(project.root, boardName)

  const existingMark = board.marks.find((m) => m.sourceThread?.threadId === threadId)
  if (existingMark) {
    const anchoredCard =
      board.cards.find((c) => existingMark.anchors.includes(c.id)) ??
      board.cards.find((c) => c.kind === "frame" && c.ref === shotId)
    if (anchoredCard) {
      return { board: boardName, card: anchoredCard, mark: existingMark, thread, created: false }
    }
  }

  let card =
    board.cards.find(
      (c) =>
        c.kind === "frame" &&
        c.ref === shotId &&
        (c.rev === undefined || c.rev === thread.target.rev) &&
        (thread.target.frame === undefined || c.frame === undefined || c.frame === thread.target.frame),
    ) ?? board.cards.find((c) => c.kind === "frame" && c.ref === shotId)

  if (!card) {
    const rightEdge = board.cards.reduce((max, c) => Math.max(max, c.x + c.w), -40)
    card = await saveCard(project.root, boardName, {
      kind: "frame",
      ref: shotId,
      rev: thread.target.rev,
      ...(thread.target.frame !== undefined ? { frame: thread.target.frame } : {}),
      x: board.cards.length === 0 ? 0 : rightEdge + 40,
      y: 0,
      w: 480,
      madeBy: thread.messages[0]?.author ?? "you",
    })
  }

  const box = thread.target.box
  let shape: Mark["shape"] = "pin"
  let markPath: number[] = [card.x + 24, card.y + 24]
  if (box && box.length === 4 && box.every((n) => typeof n === "number" && Number.isFinite(n))) {
    const [bx, by, bw, bh] = box
    // Draw a rectangle stroke anchored on the card while preserving exact pixel box in sourceThread.box.
    const x1 = card.x + Math.max(8, Math.min(card.w - 16, bx * 0.25))
    const y1 = card.y + Math.max(8, Math.min(240, by * 0.25))
    const w = Math.max(16, Math.min(card.w - (x1 - card.x) - 8, bw * 0.25))
    const h = Math.max(16, Math.min(200, bh * 0.25))
    shape = "pen"
    markPath = [x1, y1, x1 + w, y1, x1 + w, y1 + h, x1, y1 + h, x1, y1]
  }

  const createdAt = thread.messages[0]?.at ?? new Date().toISOString()
  const mark = await saveMark(project.root, boardName, {
    shape,
    path: markPath,
    anchors: [card.id],
    thread: thread.messages.map((m) => ({ by: m.author, at: m.at, text: m.text })),
    status: mapReviewStatusToMarkStatus(thread.status),
    madeBy: thread.messages[0]?.author ?? "you",
    sourceThread: {
      threadId: thread.id,
      shotId: thread.target.shotId,
      rev: thread.target.rev,
      ...(thread.target.frame !== undefined ? { frame: thread.target.frame } : {}),
      ...(box ? { box: [...box] as [number, number, number, number] } : {}),
      ...(thread.planId ? { planId: thread.planId } : {}),
    },
    createdAt,
  })

  return { board: boardName, card, mark, thread, created: true }
}
