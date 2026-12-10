import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { deleteChat, listChats, loadChat, saveChat, type ChatThread } from "../../src/chats/chats"
import { project, removeDir, tempDir } from "../project/helpers"

let dir = ""

beforeEach(() => {
  dir = tempDir("river-chats-")
})

afterEach(() => {
  if (dir) removeDir(dir)
})

function makeThread(over: Partial<ChatThread> = {}): ChatThread {
  return {
    id: "c_alpha1",
    title: "First chat",
    mode: "build",
    updatedAt: "2026-01-01T10:00:00.000Z",
    messageCount: 2,
    items: [
      { role: "user", text: "Hello" },
      { role: "assistant", text: "Hi there" },
    ],
    ...over,
  }
}

describe("chats store", () => {
  it("returns an empty list when .river/chats does not exist", async () => {
    const p = project(dir)
    expect(await listChats(p)).toEqual([])
    expect(await loadChat(p, "c_missing")).toBeUndefined()
  })

  it("saves, loads, updates, and deletes chat threads under .river/chats/<id>.json", async () => {
    const p = project(dir)
    const thread = makeThread({
      id: "c_thread_01-a",
      backend: "claude",
      model: "sonnet",
      sessionId: "sess-123",
    })

    await saveChat(p, thread)
    const loaded = await loadChat(p, thread.id)
    expect(loaded).toEqual(thread)

    const updated = {
      ...thread,
      title: "Renamed chat",
      updatedAt: "2026-01-02T12:00:00.000Z",
      messageCount: 3,
      items: [...thread.items, { role: "user", text: "More" }],
    }
    await saveChat(p, updated)
    expect(await loadChat(p, thread.id)).toEqual(updated)

    expect(await deleteChat(p, thread.id)).toBe(true)
    expect(await loadChat(p, thread.id)).toBeUndefined()
    expect(await deleteChat(p, thread.id)).toBe(false)
  })

  it("lists chat metadata without items, sorted newest updatedAt first", async () => {
    const p = project(dir)
    await saveChat(p, makeThread({ id: "c_old", title: "Old", updatedAt: "2026-01-01T08:00:00.000Z" }))
    await saveChat(p, makeThread({ id: "c_newest", title: "Newest", updatedAt: "2026-01-03T08:00:00.000Z", backend: "codex" }))
    await saveChat(p, makeThread({ id: "c_mid", title: "Middle", updatedAt: "2026-01-02T08:00:00.000Z" }))

    const list = await listChats(p)
    expect(list.map((m) => m.id)).toEqual(["c_newest", "c_mid", "c_old"])
    expect(list[0]).toEqual({
      id: "c_newest",
      title: "Newest",
      mode: "build",
      backend: "codex",
      updatedAt: "2026-01-03T08:00:00.000Z",
      messageCount: 2,
    })
    expect("items" in list[0]!).toBe(false)
  })

  it("rejects invalid chat ids across save, load, and delete", async () => {
    const p = project(dir)
    const badIds = [
      "",
      "c_",
      "thread_1",
      "c_UpperCase",
      "c_has space",
      "c_../escape",
      "../c_escape",
      `c_${"a".repeat(41)}`,
    ]
    for (const id of badIds) {
      await expect(saveChat(p, makeThread({ id }))).rejects.toThrow(/invalid chat id/i)
      await expect(loadChat(p, id)).rejects.toThrow(/invalid chat id/i)
      await expect(deleteChat(p, id)).rejects.toThrow(/invalid chat id/i)
    }

    // Boundary: exactly 40 chars after c_ is valid
    const maxId = `c_${"a".repeat(40)}`
    await saveChat(p, makeThread({ id: maxId }))
    expect((await loadChat(p, maxId))?.id).toBe(maxId)
  })

  it("ignores dotfiles, non-chat files, and corrupt JSON when listing", async () => {
    const p = project(dir)
    await saveChat(p, makeThread({ id: "c_good", title: "Good" }))

    const chatsDir = path.join(dir, ".river", "chats")
    writeFileSync(path.join(chatsDir, ".c_good.json.abc123.tmp"), "{not json", "utf8")
    writeFileSync(path.join(chatsDir, "notes.json"), JSON.stringify({ hello: "world" }), "utf8")
    writeFileSync(path.join(chatsDir, "c_corrupt.json"), "{broken", "utf8")
    writeFileSync(path.join(chatsDir, "readme.txt"), "ignore me", "utf8")

    const list = await listChats(p)
    expect(list.map((m) => m.id)).toEqual(["c_good"])
    await expect(loadChat(p, "c_corrupt")).rejects.toThrow(/not valid JSON/i)
  })

  it("enforces path confinement when .river/chats symlinks outside the project root", async () => {
    const outside = tempDir("river-outside-")
    try {
      mkdirSync(path.join(dir, ".river"), { recursive: true })
      const linkPath = path.join(dir, ".river", "chats")
      try {
        symlinkSync(outside, linkPath, process.platform === "win32" ? "junction" : "dir")
      } catch {
        return
      }
      const p = project(dir)
      await expect(saveChat(p, makeThread({ id: "c_escape" }))).rejects.toThrow(/outside the project root/i)
      await expect(listChats(p)).rejects.toThrow(/outside the project root/i)
    } finally {
      removeDir(outside)
    }
  })
})
