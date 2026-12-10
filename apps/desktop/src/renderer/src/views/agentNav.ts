import type { AgentEvent } from "@river/agent"
import type { ViewId } from "../../../shared/api"

export type AssetsTabId = "controls" | "sprites" | "svg" | "audio"

export interface AgentNavTarget {
  view: ViewId
  assetsTab?: AssetsTabId
  selectLatestAsset?: boolean
  shotId?: string
  refreshAssets?: boolean
  refreshFrames?: boolean
}

const ASSET_TOOLS = new Set(["asset_studio_generate", "asset_studio_edit_svg", "asset_studio_save", "asset_request"])
const GAME_TOOLS = new Set(["frames_capture", "runtime_probe", "game_check", "game_export"])
const STORY_TOOLS = new Set([
  "story_write_passage",
  "story_add_passage",
  "story_rename_passage",
  "story_delete_passage",
  "story_batch_edit",
  "story_create",
])
const BOARD_TOOLS = new Set(["board_add_card", "board_add_note", "mark_reply", "concept_request", "writing_request"])

function cleanToolName(raw: string): string {
  return raw.replace(/^mcp__river__/, "")
}

/**
 * Map a live AgentEvent to the Stage view that should follow the agent's action.
 * Returns null for non-navigating events (text deltas, read-only lookups, done, errors).
 */
export function resolveAgentNavigation(event: AgentEvent): AgentNavTarget | null {
  if (event.type === "capture") {
    return { view: "frames", shotId: event.shotId, refreshFrames: true }
  }
  if (event.type !== "tool" && event.type !== "tool-result") return null
  if (event.type === "tool-result" && !event.ok) return null

  const tool = cleanToolName(event.tool)
  if (tool === "audio_generate") {
    return { view: "assets", assetsTab: "audio", refreshAssets: true }
  }
  if (ASSET_TOOLS.has(tool)) {
    return {
      view: "assets",
      assetsTab: tool === "asset_studio_edit_svg" ? "svg" : "controls",
      selectLatestAsset: event.type === "tool-result",
      refreshAssets: event.type === "tool-result",
    }
  }
  if (GAME_TOOLS.has(tool)) {
    return { view: "frames", refreshFrames: event.type === "tool-result" }
  }
  if (STORY_TOOLS.has(tool)) {
    return { view: "story-map" }
  }
  if (BOARD_TOOLS.has(tool)) {
    return { view: "canvas" }
  }
  return null
}
