import type { ViewId } from "../../../shared/api"

export type WorkspacePreset = "all-in" | "narrative" | "visuals" | "playtest"
export type TileId = "agent" | "stage" | "companion"
export type ViewportBand = "wide" | "medium" | "compact"

export interface PresetSpec {
  id: WorkspacePreset
  label: string
  shortcut: string
  showAgent: boolean
  showCompanion: boolean
  defaultStage: ViewId
  description: string
}

export const PRESET_BY_ID: Readonly<Record<WorkspacePreset, PresetSpec>> = {
  "all-in": {
    id: "all-in",
    label: "All-In",
    shortcut: "Ctrl+1",
    showAgent: true,
    showCompanion: true,
    defaultStage: "story-map",
    description: "Agent, story map, and live companion side by side",
  },
  narrative: {
    id: "narrative",
    label: "Narrative",
    shortcut: "Ctrl+2",
    showAgent: true,
    showCompanion: false,
    defaultStage: "story-map",
    description: "Focused story map and agent without companion rail",
  },
  visuals: {
    id: "visuals",
    label: "Visuals",
    shortcut: "Ctrl+3",
    showAgent: true,
    showCompanion: false,
    defaultStage: "frames",
    description: "Game frames, assets, and storyboard with agent",
  },
  playtest: {
    id: "playtest",
    label: "Playtest",
    shortcut: "Ctrl+4",
    showAgent: true,
    showCompanion: true,
    defaultStage: "story-map",
    description: "Story map paired with interactive playtest companion",
  },
}

export const PRESET_SPECS: readonly PresetSpec[] = [
  PRESET_BY_ID["all-in"],
  PRESET_BY_ID.narrative,
  PRESET_BY_ID.visuals,
  PRESET_BY_ID.playtest,
]

export const AGENT_WIDTH_MIN = 300
export const AGENT_WIDTH_MAX = 640
export const AGENT_WIDTH_DEFAULT = 380

export interface WorkspaceState {
  preset: WorkspacePreset
  stage: ViewId
  lastStage: ViewId
  agentOpen: boolean
  agentWidthPx: number
  maximizedTile: TileId | null
  commandPaletteOpen: boolean
}

export type WorkspaceAction =
  | { type: "SET_PRESET"; preset: WorkspacePreset }
  | { type: "NAVIGATE_STAGE"; stage: ViewId }
  | { type: "TOGGLE_AGENT" }
  | { type: "SET_AGENT_OPEN"; open: boolean }
  | { type: "SET_AGENT_WIDTH"; widthPx: number }
  | { type: "TOGGLE_MAXIMIZE"; tile: TileId }
  | { type: "CLEAR_MAXIMIZE" }
  | { type: "SET_COMMAND_PALETTE"; open: boolean }
  | { type: "TOGGLE_COMMAND_PALETTE" }

export interface VisibleTiles {
  showAgent: boolean
  showStage: boolean
  showCompanion: boolean
  agentAsDrawer: boolean
}

function clampAgentWidth(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return AGENT_WIDTH_DEFAULT
  return Math.min(AGENT_WIDTH_MAX, Math.max(AGENT_WIDTH_MIN, Math.round(widthPx)))
}

export function createInitialWorkspaceState(isSmoke: boolean): WorkspaceState {
  if (isSmoke) {
    return {
      preset: "narrative",
      stage: "story-map",
      lastStage: "story-map",
      agentOpen: false,
      agentWidthPx: AGENT_WIDTH_DEFAULT,
      maximizedTile: null,
      commandPaletteOpen: false,
    }
  }
  return {
    preset: "all-in",
    stage: "story-map",
    lastStage: "story-map",
    agentOpen: true,
    agentWidthPx: AGENT_WIDTH_DEFAULT,
    maximizedTile: null,
    commandPaletteOpen: false,
  }
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "SET_PRESET": {
      const spec = PRESET_BY_ID[action.preset]
      const nextStage = spec.defaultStage
      return {
        ...state,
        preset: action.preset,
        stage: nextStage,
        lastStage: nextStage === "agent" ? state.lastStage : nextStage,
        agentOpen: spec.showAgent,
        maximizedTile: null,
      }
    }
    case "NAVIGATE_STAGE": {
      if (action.stage === state.stage) return state
      return {
        ...state,
        stage: action.stage,
        lastStage: action.stage === "agent" ? state.lastStage : action.stage,
        maximizedTile: null,
      }
    }
    case "TOGGLE_AGENT": {
      const nextOpen = !state.agentOpen
      return {
        ...state,
        agentOpen: nextOpen,
        maximizedTile: !nextOpen && state.maximizedTile === "agent" ? null : state.maximizedTile,
      }
    }
    case "SET_AGENT_OPEN": {
      if (action.open === state.agentOpen) return state
      return {
        ...state,
        agentOpen: action.open,
        maximizedTile: !action.open && state.maximizedTile === "agent" ? null : state.maximizedTile,
      }
    }
    case "SET_AGENT_WIDTH": {
      const nextWidth = clampAgentWidth(action.widthPx)
      if (nextWidth === state.agentWidthPx) return state
      return { ...state, agentWidthPx: nextWidth }
    }
    case "TOGGLE_MAXIMIZE": {
      return {
        ...state,
        maximizedTile: state.maximizedTile === action.tile ? null : action.tile,
      }
    }
    case "CLEAR_MAXIMIZE": {
      if (state.maximizedTile === null) return state
      return { ...state, maximizedTile: null }
    }
    case "SET_COMMAND_PALETTE": {
      if (state.commandPaletteOpen === action.open) return state
      return { ...state, commandPaletteOpen: action.open }
    }
    case "TOGGLE_COMMAND_PALETTE": {
      return { ...state, commandPaletteOpen: !state.commandPaletteOpen }
    }
  }
}

export function resolveViewportBand(widthPx: number): ViewportBand {
  if (widthPx >= 1400) return "wide"
  if (widthPx >= 1024) return "medium"
  return "compact"
}

export function resolveVisibleTiles(state: WorkspaceState, band: ViewportBand): VisibleTiles {
  if (state.maximizedTile === "agent") {
    return { showAgent: true, showStage: false, showCompanion: false, agentAsDrawer: false }
  }
  if (state.maximizedTile === "stage") {
    return { showAgent: false, showStage: true, showCompanion: false, agentAsDrawer: false }
  }
  if (state.maximizedTile === "companion") {
    return { showAgent: false, showStage: false, showCompanion: true, agentAsDrawer: false }
  }
  if (state.stage === "agent") {
    return { showAgent: false, showStage: true, showCompanion: false, agentAsDrawer: false }
  }
  const presetSpec = PRESET_BY_ID[state.preset]
  const showCompanion = presetSpec.showCompanion && band === "wide" && state.stage === "story-map"
  const agentAsDrawer = band === "compact" && state.agentOpen
  return {
    showAgent: state.agentOpen,
    showStage: true,
    showCompanion,
    agentAsDrawer,
  }
}
