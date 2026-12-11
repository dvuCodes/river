import { describe, expect, it } from "vitest"
import {
  AGENT_WIDTH_DEFAULT,
  AGENT_WIDTH_MAX,
  AGENT_WIDTH_MIN,
  PRESET_BY_ID,
  PRESET_SPECS,
  createInitialWorkspaceState,
  resolveViewportBand,
  resolveVisibleTiles,
  workspaceReducer,
} from "../src/renderer/src/layout/workspaceModel"

describe("workspaceModel", () => {
  it("creates distinct initial states for normal and smoke modes", () => {
    expect(createInitialWorkspaceState(false)).toEqual({
      preset: "all-in",
      stage: "story-map",
      lastStage: "story-map",
      agentOpen: true,
      agentWidthPx: AGENT_WIDTH_DEFAULT,
      maximizedTile: null,
      commandPaletteOpen: false,
    })

    expect(createInitialWorkspaceState(true)).toEqual({
      preset: "narrative",
      stage: "story-map",
      lastStage: "story-map",
      agentOpen: false,
      agentWidthPx: AGENT_WIDTH_DEFAULT,
      maximizedTile: null,
      commandPaletteOpen: false,
    })
  })

  it("switches presets, moves to each preset's default stage, and clears maximize", () => {
    const base = workspaceReducer(createInitialWorkspaceState(true), { type: "TOGGLE_MAXIMIZE", tile: "stage" })
    const visuals = workspaceReducer(base, { type: "SET_PRESET", preset: "visuals" })
    expect(visuals.preset).toBe("visuals")
    expect(visuals.stage).toBe("frames")
    expect(visuals.lastStage).toBe("frames")
    expect(visuals.agentOpen).toBe(true)
    expect(visuals.maximizedTile).toBeNull()

    const playtest = workspaceReducer(visuals, { type: "SET_PRESET", preset: "playtest" })
    expect(playtest.stage).toBe("story-map")
    expect(PRESET_BY_ID[playtest.preset].showCompanion).toBe(true)
    expect(PRESET_SPECS.map((p) => p.shortcut)).toEqual(["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4"])
  })

  it("navigates stages, clears maximize only on stage change, and preserves lastStage for legacy agent view", () => {
    const start = workspaceReducer(createInitialWorkspaceState(false), { type: "TOGGLE_MAXIMIZE", tile: "stage" })
    const sameStage = workspaceReducer(start, { type: "NAVIGATE_STAGE", stage: "story-map" })
    expect(sameStage).toBe(start)
    expect(sameStage.maximizedTile).toBe("stage")

    const assets = workspaceReducer(start, { type: "NAVIGATE_STAGE", stage: "assets" })
    expect(assets.stage).toBe("assets")
    expect(assets.lastStage).toBe("assets")
    expect(assets.maximizedTile).toBeNull()

    const fullAgent = workspaceReducer(assets, { type: "NAVIGATE_STAGE", stage: "agent" })
    expect(fullAgent.stage).toBe("agent")
    expect(fullAgent.lastStage).toBe("assets")
  })

  it("clamps agent width within bounds and ignores non-finite values", () => {
    const initial = createInitialWorkspaceState(false)
    expect(workspaceReducer(initial, { type: "SET_AGENT_WIDTH", widthPx: 120 }).agentWidthPx).toBe(AGENT_WIDTH_MIN)
    expect(workspaceReducer(initial, { type: "SET_AGENT_WIDTH", widthPx: 980 }).agentWidthPx).toBe(AGENT_WIDTH_MAX)
    expect(workspaceReducer(initial, { type: "SET_AGENT_WIDTH", widthPx: 444.6 }).agentWidthPx).toBe(445)
    expect(workspaceReducer(initial, { type: "SET_AGENT_WIDTH", widthPx: Number.NaN }).agentWidthPx).toBe(AGENT_WIDTH_DEFAULT)
  })

  it("toggles and clears tile maximize state and syncs agent close", () => {
    const initial = createInitialWorkspaceState(false)
    const maxStage = workspaceReducer(initial, { type: "TOGGLE_MAXIMIZE", tile: "stage" })
    expect(maxStage.maximizedTile).toBe("stage")

    const maxAgent = workspaceReducer(maxStage, { type: "TOGGLE_MAXIMIZE", tile: "agent" })
    expect(maxAgent.maximizedTile).toBe("agent")

    const closedAgent = workspaceReducer(maxAgent, { type: "TOGGLE_AGENT" })
    expect(closedAgent.agentOpen).toBe(false)
    expect(closedAgent.maximizedTile).toBeNull()

    const maxCompanion = workspaceReducer(initial, { type: "TOGGLE_MAXIMIZE", tile: "companion" })
    expect(workspaceReducer(maxCompanion, { type: "TOGGLE_MAXIMIZE", tile: "companion" }).maximizedTile).toBeNull()
    expect(workspaceReducer(maxCompanion, { type: "CLEAR_MAXIMIZE" }).maximizedTile).toBeNull()
  })

  it("toggles and sets command palette state", () => {
    const initial = createInitialWorkspaceState(false)
    const opened = workspaceReducer(initial, { type: "TOGGLE_COMMAND_PALETTE" })
    expect(opened.commandPaletteOpen).toBe(true)
    const closed = workspaceReducer(opened, { type: "SET_COMMAND_PALETTE", open: false })
    expect(closed.commandPaletteOpen).toBe(false)
  })

  it("resolves viewport bands at 1400px and 1024px thresholds", () => {
    expect(resolveViewportBand(1600)).toBe("wide")
    expect(resolveViewportBand(1400)).toBe("wide")
    expect(resolveViewportBand(1399)).toBe("medium")
    expect(resolveViewportBand(1024)).toBe("medium")
    expect(resolveViewportBand(1023)).toBe("compact")
    expect(resolveViewportBand(640)).toBe("compact")
  })

  it("resolves visible tiles across wide, medium, compact, legacy agent, and maximized states", () => {
    const allIn = createInitialWorkspaceState(false)
    expect(resolveVisibleTiles(allIn, "wide")).toEqual({
      showAgent: true,
      showStage: true,
      showCompanion: true,
      agentAsDrawer: false,
    })
    expect(resolveVisibleTiles(allIn, "medium")).toEqual({
      showAgent: true,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })
    expect(resolveVisibleTiles(allIn, "compact")).toEqual({
      showAgent: true,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: true,
    })

    const closedCompact = workspaceReducer(allIn, { type: "SET_AGENT_OPEN", open: false })
    expect(resolveVisibleTiles(closedCompact, "compact")).toEqual({
      showAgent: false,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })

    const allInOnFrames = workspaceReducer(allIn, { type: "NAVIGATE_STAGE", stage: "frames" })
    expect(resolveVisibleTiles(allInOnFrames, "wide")).toEqual({
      showAgent: true,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })

    const narrative = workspaceReducer(allIn, { type: "SET_PRESET", preset: "narrative" })
    expect(resolveVisibleTiles(narrative, "wide")).toEqual({
      showAgent: true,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })

    const legacyAgent = workspaceReducer(allIn, { type: "NAVIGATE_STAGE", stage: "agent" })
    expect(resolveVisibleTiles(legacyAgent, "wide")).toEqual({
      showAgent: false,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })

    expect(resolveVisibleTiles(workspaceReducer(allIn, { type: "TOGGLE_MAXIMIZE", tile: "agent" }), "compact")).toEqual({
      showAgent: true,
      showStage: false,
      showCompanion: false,
      agentAsDrawer: false,
    })
    expect(resolveVisibleTiles(workspaceReducer(allIn, { type: "TOGGLE_MAXIMIZE", tile: "stage" }), "wide")).toEqual({
      showAgent: false,
      showStage: true,
      showCompanion: false,
      agentAsDrawer: false,
    })
    expect(resolveVisibleTiles(workspaceReducer(allIn, { type: "TOGGLE_MAXIMIZE", tile: "companion" }), "medium")).toEqual({
      showAgent: false,
      showStage: false,
      showCompanion: true,
      agentAsDrawer: false,
    })
  })
})
