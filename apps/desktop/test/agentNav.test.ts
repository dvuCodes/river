import { describe, expect, it } from "vitest"
import { resolveAgentNavigation } from "../src/renderer/src/views/agentNav"

describe("resolveAgentNavigation", () => {
  it("routes sprite generation tool calls and results to Assets and selects latest on completion", () => {
    expect(resolveAgentNavigation({ type: "tool", tool: "asset_studio_generate", summary: "generate hero sprite" })).toEqual({
      view: "assets",
      assetsTab: "controls",
      selectLatestAsset: false,
      refreshAssets: false,
    })
    expect(
      resolveAgentNavigation({ type: "tool-result", tool: "mcp__river__asset_studio_generate", ok: true, summary: "generated s_1" }),
    ).toEqual({
      view: "assets",
      assetsTab: "controls",
      selectLatestAsset: true,
      refreshAssets: true,
    })
  })

  it("routes audio_generate to Assets Audio tab and SVG edits to SVG tab", () => {
    expect(resolveAgentNavigation({ type: "tool", tool: "audio_generate", summary: "coin sfx" })).toEqual({
      view: "assets",
      assetsTab: "audio",
      refreshAssets: true,
    })
    expect(resolveAgentNavigation({ type: "tool-result", tool: "asset_studio_edit_svg", ok: true, summary: "edited" })).toEqual({
      view: "assets",
      assetsTab: "svg",
      selectLatestAsset: true,
      refreshAssets: true,
    })
  })

  it("routes capture, game, story, and board tools to their stages and ignores reads/errors", () => {
    expect(resolveAgentNavigation({ type: "capture", shotId: "title", files: ["frame_00.png"] })).toEqual({
      view: "frames",
      shotId: "title",
      refreshFrames: true,
    })
    expect(resolveAgentNavigation({ type: "tool", tool: "story_write_passage", summary: "edit Pond" })).toEqual({
      view: "story-map",
    })
    expect(resolveAgentNavigation({ type: "tool", tool: "board_add_card", summary: "pin ref" })).toEqual({
      view: "canvas",
    })
    expect(resolveAgentNavigation({ type: "tool", tool: "story_read", summary: "read" })).toBeNull()
    expect(resolveAgentNavigation({ type: "tool-result", tool: "asset_studio_generate", ok: false, summary: "denied" })).toBeNull()
  })
})
