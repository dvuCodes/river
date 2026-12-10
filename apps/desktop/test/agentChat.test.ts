import { describe, expect, it } from "vitest"
import type { PermissionRequest } from "@river/agent"
import {
  type ChatItem,
  createAgentSessionState,
  decidePermission,
  endStreaming,
  pendingApprovalCount,
  resetAgentSessionState,
  withDelta,
  withPermission,
  withText,
  withToolCall,
  withToolResult,
} from "../src/renderer/src/views/agentChat"

const user: ChatItem = { kind: "user", text: "Write the bridge scene", mode: "story" }

const req = (id: string, tool = "story_write_passage"): PermissionRequest => ({
  id,
  tool,
  summary: `Write passage (${id})`,
  input: { passageId: "bridge", text: "Rain falls." },
})

describe("streamed assistant text", () => {
  it("builds a streaming item from deltas, then the whole block replaces it without doubling", () => {
    let items: ChatItem[] = [user]
    items = withDelta(items, "The ")
    items = withDelta(items, "river ")
    expect(items.at(-1)).toMatchObject({ kind: "assistant", text: "The river ", streaming: true })
    items = withText(items, "The river is high.")
    expect(items).toEqual([user, { kind: "assistant", text: "The river is high." }])
  })

  it("joins a second block to the first, as whole blocks did before streaming", () => {
    let items: ChatItem[] = [user]
    items = withText(withDelta(items, "One."), "One.")
    items = withDelta(items, " Tw")
    expect(items.at(-1)).toMatchObject({ text: "One. Tw", streaming: true })
    items = withText(items, " Two.")
    expect(items).toEqual([user, { kind: "assistant", text: "One. Two." }])
  })

  it("keeps a tool line between blocks as its own item", () => {
    let items: ChatItem[] = withText([user], "Reading.")
    items = [...items, { kind: "tool", tool: "story_read", summary: "bridge.twee" }]
    items = withText(withDelta(items, "Done"), "Done.")
    expect(items.map((x) => x.kind)).toEqual(["user", "assistant", "tool", "assistant"])
    expect(items.at(-1)).toEqual({ kind: "assistant", text: "Done." })
  })

  it("works without deltas (a backend that does not stream)", () => {
    expect(withText(withText([user], "a"), "b")).toEqual([user, { kind: "assistant", text: "ab" }])
  })

  it("stops streaming when the turn ends, keeping what arrived", () => {
    const items = withDelta([user], "Half a sent")
    expect(endStreaming(items)).toEqual([user, { kind: "assistant", text: "Half a sent" }])
    const quiet = withText([user], "x")
    expect(endStreaming(quiet)).toBe(quiet)
  })
})

describe("session reset and pending approval badge state", () => {
  it("resets items, active turn, and per-mode session ids", () => {
    const populated = {
      ...createAgentSessionState(),
      items: [user, { kind: "permission" as const, request: req("p1") }],
      turnId: "turn-1",
      sessionByMode: { story: "sess-a", plan: "sess-b" },
    }
    expect(pendingApprovalCount(populated.items)).toBe(1)

    const cleared = resetAgentSessionState()
    expect(cleared).toEqual({ items: [], turnId: null, sessionByMode: {} })
    expect(pendingApprovalCount(cleared.items)).toBe(0)
  })

  it("tracks pending approvals and decrements when allowed or denied", () => {
    let items: ChatItem[] = [user]
    items = withPermission(items, req("p1"))
    items = withPermission(items, req("p2"))
    expect(pendingApprovalCount(items)).toBe(2)

    items = decidePermission(items, 1, true)
    expect(pendingApprovalCount(items)).toBe(1)

    items = decidePermission(items, 2, false)
    expect(pendingApprovalCount(items)).toBe(0)
  })
})

describe("expandable tool call pairing", () => {
  it("pairs a tool call with its permission input and final tool result", () => {
    let items: ChatItem[] = withDelta([user], "Checking...")
    items = withToolCall(items, "story_write_passage", "Write bridge passage")
    items = withPermission(items, req("p1", "story_write_passage"))
    items = withToolResult(items, "story_write_passage", "Saved bridge.twee", true)

    const tool = items.find((x) => x.kind === "tool")
    expect(tool).toEqual({
      kind: "tool",
      tool: "story_write_passage",
      summary: "Write bridge passage",
      input: { passageId: "bridge", text: "Rain falls." },
      output: "Saved bridge.twee",
      ok: true,
    })
  })

  it("appends a standalone tool row when a tool-result arrives without a matching open call", () => {
    const items = withToolResult([user], "story_lint", "2 errors", false)
    expect(items.at(-1)).toEqual({
      kind: "tool",
      tool: "story_lint",
      summary: "",
      output: "2 errors",
      ok: false,
    })
  })
})
