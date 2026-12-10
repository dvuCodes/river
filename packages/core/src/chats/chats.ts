import { readdir, readFile, unlink } from "node:fs/promises"
import { writeAtomic } from "../boards/boards"
import { safePath } from "../project/safe-path"
import type { Project } from "../project/types"
import { IO_CONCURRENCY, mapLimit } from "../util/map-limit"

export interface ChatThreadMeta {
  id: string
  title: string
  mode: string
  backend?: string
  model?: string
  sessionId?: string
  updatedAt: string
  messageCount: number
}

export type ChatThread = ChatThreadMeta & { items: unknown[] }

const CHATS_REL = ".river/chats"
const CHAT_ID = /^c_[a-z0-9_-]{1,40}$/

function assertChatId(id: string): void {
  if (typeof id !== "string" || !CHAT_ID.test(id)) {
    throw new Error(`river: invalid chat id ${JSON.stringify(id)} (expected ^c_[a-z0-9_-]{1,40}$)`)
  }
}

function chatsDir(project: Pick<Project, "root">): string {
  return safePath(project, CHATS_REL)
}

function chatFile(project: Pick<Project, "root">, id: string): string {
  assertChatId(id)
  return safePath(project, `${CHATS_REL}/${id}.json`)
}

function toMeta(thread: ChatThread): ChatThreadMeta {
  const meta: ChatThreadMeta = {
    id: thread.id,
    title: thread.title,
    mode: thread.mode,
    updatedAt: thread.updatedAt,
    messageCount: thread.messageCount,
  }
  if (thread.backend !== undefined) meta.backend = thread.backend
  if (thread.model !== undefined) meta.model = thread.model
  if (thread.sessionId !== undefined) meta.sessionId = thread.sessionId
  return meta
}

function parseThread(raw: unknown, file: string): ChatThread {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`river: chat file ${file} is not a JSON object`)
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.id !== "string" || !CHAT_ID.test(obj.id)) {
    throw new Error(`river: chat file ${file} has invalid id`)
  }
  if (typeof obj.title !== "string" || typeof obj.mode !== "string" || typeof obj.updatedAt !== "string") {
    throw new Error(`river: chat file ${file} is missing required metadata fields`)
  }
  if (typeof obj.messageCount !== "number" || !Number.isFinite(obj.messageCount)) {
    throw new Error(`river: chat file ${file} has invalid messageCount`)
  }
  if (!Array.isArray(obj.items)) {
    throw new Error(`river: chat file ${file} has invalid items array`)
  }
  const thread: ChatThread = {
    id: obj.id,
    title: obj.title,
    mode: obj.mode,
    updatedAt: obj.updatedAt,
    messageCount: obj.messageCount,
    items: obj.items,
  }
  if (typeof obj.backend === "string") thread.backend = obj.backend
  if (typeof obj.model === "string") thread.model = obj.model
  if (typeof obj.sessionId === "string") thread.sessionId = obj.sessionId
  return thread
}

function compareUpdatedDesc(a: ChatThreadMeta, b: ChatThreadMeta): number {
  const ta = Date.parse(a.updatedAt)
  const tb = Date.parse(b.updatedAt)
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta
  if (a.updatedAt !== b.updatedAt) return b.updatedAt < a.updatedAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** List all chat threads under `.river/chats/`, sorted newest `updatedAt` first. */
export async function listChats(project: Pick<Project, "root">): Promise<ChatThreadMeta[]> {
  const dir = chatsDir(project)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []
    throw err
  }
  const ids = names
    .filter((n) => n.endsWith(".json") && !n.startsWith("."))
    .map((n) => n.slice(0, -".json".length))
    .filter((id) => CHAT_ID.test(id))
    .sort()

  const loaded = await mapLimit(ids, IO_CONCURRENCY, async (id): Promise<ChatThreadMeta | undefined> => {
    try {
      const thread = await loadChat(project, id)
      return thread ? toMeta(thread) : undefined
    } catch {
      return undefined
    }
  })

  return loaded.filter((m): m is ChatThreadMeta => m !== undefined).sort(compareUpdatedDesc)
}

/** Load one chat thread from `.river/chats/<id>.json`, or `undefined` when missing. */
export async function loadChat(project: Pick<Project, "root">, id: string): Promise<ChatThread | undefined> {
  const file = chatFile(project, id)
  let text: string
  try {
    text = await readFile(file, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw err
  }
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""))
  } catch (err) {
    throw new Error(`river: chat file ${file} is not valid JSON: ${(err as Error).message}`)
  }
  return parseThread(raw, file)
}

/** Atomically save a chat thread to `.river/chats/<id>.json`. */
export async function saveChat(project: Pick<Project, "root">, thread: ChatThread): Promise<ChatThread> {
  assertChatId(thread.id)
  if (!Array.isArray(thread.items)) {
    throw new Error(`river: chat thread ${thread.id} items must be an array`)
  }
  const file = chatFile(project, thread.id)
  const payload: ChatThread = {
    ...toMeta(thread),
    items: thread.items,
  }
  await writeAtomic(file, JSON.stringify(payload, null, 2) + "\n")
  return payload
}

/** Delete `.river/chats/<id>.json`. Returns true if the file existed and was removed, false if already absent. */
export async function deleteChat(project: Pick<Project, "root">, id: string): Promise<boolean> {
  const file = chatFile(project, id)
  try {
    await unlink(file)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false
    throw err
  }
}
