/**
 * The Agent chat's items and how streamed text lands in them. Kept apart from the view so it can be tested without
 * React or Electron.
 *
 * The agent sends a block of assistant text twice: piece by piece as "text-delta" events while the model writes it,
 * then whole as one "text" event. The deltas build a streaming item; the whole block then replaces what the deltas
 * wrote (so nothing is doubled) and the item stops streaming. Consecutive blocks with nothing in between join one
 * item, as they did before streaming.
 */
import type { AgentMode, PermissionRequest } from "@river/agent"

export type ChatMode = Exclude<AgentMode, "concept" | "writer">

export type CheckpointState = "idle" | "confirm" | "restoring" | "restored"

export interface AssistantItem {
  kind: "assistant"
  text: string
  /** Deltas are still arriving for the current block. */
  streaming?: boolean
  /** Where the current block starts in `text`: the final "text" event replaces everything after it. */
  streamFrom?: number
}

export interface ToolItem {
  kind: "tool"
  tool: string
  /** Input / call summary from the "tool" event. */
  summary: string
  /** Output summary from the matching "tool-result" event, once it finishes. */
  output?: string
  /** Optional structured input captured from a matching permission prompt or event. */
  input?: Record<string, unknown>
  ok?: boolean
}

export interface PermissionItem {
  kind: "permission"
  request: PermissionRequest
  decided?: "allow" | "deny"
}

export type ChatItem =
  | { kind: "user"; text: string; mode: AgentMode }
  | AssistantItem
  | ToolItem
  | PermissionItem
  | { kind: "checkpoint"; ref: string; state: CheckpointState; error?: string }
  | { kind: "note"; text: string }
  | { kind: "error"; text: string }

export interface AgentSessionState {
  items: ChatItem[]
  turnId: string | null
  sessionByMode: Partial<Record<ChatMode, string>>
}

export function createAgentSessionState(): AgentSessionState {
  return { items: [], turnId: null, sessionByMode: {} }
}

/** Clear chat items, active turn, and per-mode session ids (e.g. when switching projects). */
export function resetAgentSessionState(): AgentSessionState {
  return createAgentSessionState()
}

/** Count permission prompts still waiting on the user's decision. */
export function pendingApprovalCount(items: readonly ChatItem[]): number {
  let count = 0
  for (const item of items) {
    if (item.kind === "permission" && !item.decided) count++
  }
  return count
}

/** Append a new tool call item, ending any active streaming block first. */
export function withToolCall(items: readonly ChatItem[], tool: string, summary: string, input?: Record<string, unknown>): ChatItem[] {
  const next: ToolItem = { kind: "tool", tool, summary, ...(input ? { input } : {}) }
  return [...endStreaming(items), next]
}

/** Pair a tool result with the most recent unfinished call for the same tool, or append one if none matches. */
export function withToolResult(items: readonly ChatItem[], tool: string, output: string, ok: boolean): ChatItem[] {
  const settledItems = endStreaming(items)
  for (let i = settledItems.length - 1; i >= 0; i--) {
    const it = settledItems[i]
    if (it?.kind === "tool" && it.tool === tool && it.ok === undefined) {
      const updated: ToolItem = { ...it, output, ok }
      return [...settledItems.slice(0, i), updated, ...settledItems.slice(i + 1)]
    }
  }
  return [...settledItems, { kind: "tool", tool, summary: "", output, ok }]
}

/** Record an incoming permission prompt and attach its structured input to the matching pending tool call when present. */
export function withPermission(items: readonly ChatItem[], request: PermissionRequest): ChatItem[] {
  const settledItems = endStreaming(items)
  let enriched = settledItems
  for (let i = settledItems.length - 1; i >= 0; i--) {
    const it = settledItems[i]
    if (it?.kind === "tool" && it.tool === request.tool && it.ok === undefined && it.input === undefined) {
      enriched = [...settledItems.slice(0, i), { ...it, input: request.input }, ...settledItems.slice(i + 1)]
      break
    }
  }
  return [...enriched, { kind: "permission", request }]
}

/** Mark the permission prompt at `index` as allowed or denied. */
export function decidePermission(items: readonly ChatItem[], index: number, allow: boolean): ChatItem[] {
  return items.map((x, i) => (i === index && x.kind === "permission" ? { ...x, decided: allow ? "allow" : "deny" } : x))
}

const settled = (text: string): AssistantItem => ({ kind: "assistant", text })

/** A "text-delta" event: grow the streaming item, or start one (joining a finished assistant item right before it). */
export function withDelta(items: readonly ChatItem[], delta: string): ChatItem[] {
  if (!delta) return items as ChatItem[]
  const last = items[items.length - 1]
  if (last?.kind === "assistant") {
    const streamFrom = last.streaming ? (last.streamFrom ?? 0) : last.text.length
    return [...items.slice(0, -1), { kind: "assistant", text: last.text + delta, streaming: true, streamFrom }]
  }
  return [...items, { kind: "assistant", text: delta, streaming: true, streamFrom: 0 }]
}

/** A whole "text" block: it replaces the deltas streamed for it, or joins the assistant item before it. */
export function withText(items: readonly ChatItem[], text: string): ChatItem[] {
  const last = items[items.length - 1]
  if (last?.kind === "assistant") {
    const base = last.streaming ? last.text.slice(0, last.streamFrom ?? 0) : last.text
    return [...items.slice(0, -1), settled(base + text)]
  }
  return [...items, settled(text)]
}

/** The turn ended (done, error or stopped): an item still streaming keeps what arrived and stops streaming. */
export function endStreaming(items: readonly ChatItem[]): ChatItem[] {
  if (!items.some((x) => x.kind === "assistant" && x.streaming)) return items as ChatItem[]
  return items.map((x) => (x.kind === "assistant" && x.streaming ? settled(x.text) : x))
}
