import type { ProjectInfo } from "../../../shared/api"
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl"
import { cx } from "../util"
import { PRESET_SPECS, type WorkspacePreset } from "./workspaceModel"

export function RiverMark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden>
      <path d="M2 8c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
      <path d="M2 13c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
      <path d="M2 18c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
    </svg>
  )
}

const PRESET_OPTIONS: readonly SegmentedOption<WorkspacePreset>[] = PRESET_SPECS.map((spec) => ({
  id: spec.id,
  label: spec.label,
  title: spec.description,
  dataAction: `preset-${spec.id}`,
}))

export interface StudioTopBarProps {
  project: ProjectInfo
  preset: WorkspacePreset
  agentVisible: boolean
  agentRunning: boolean
  pendingApprovals: number
  onPickProject(): void
  onOpenCommandPalette(): void
  onSelectPreset(preset: WorkspacePreset): void
  onToggleAgent(): void
  onPlay(): void
}

export function StudioTopBar(props: StudioTopBarProps) {
  const {
    project,
    preset,
    agentVisible,
    agentRunning,
    pendingApprovals,
    onPickProject,
    onOpenCommandPalette,
    onSelectPreset,
    onToggleAgent,
    onPlay,
  } = props

  return (
    <header className="studio-topbar">
      <div className="topbar-left">
        <div className="topbar-brand">
          <RiverMark />
          <span className="topbar-wordmark">River</span>
        </div>

        <button
          type="button"
          className="project-pill"
          title={`${project.root} — click to switch project`}
          onClick={onPickProject}
        >
          <span className="project-pill-name">{project.name}</span>
          <span className="project-pill-engine mono">{project.engine}</span>
        </button>
      </div>

      <div className="topbar-center">
        <button
          type="button"
          className="cmd-trigger"
          data-action="open-command-palette"
          onClick={onOpenCommandPalette}
          title="Open Command Palette (Ctrl+K)"
        >
          <svg
            className="cmd-trigger-icon"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.4 10.4L13.5 13.5" />
          </svg>
          <span className="cmd-trigger-text">Search passages, views, actions...</span>
          <kbd className="cmdk-kbd">Ctrl+K</kbd>
        </button>

        <SegmentedControl
          options={PRESET_OPTIONS}
          value={preset}
          onChange={onSelectPreset}
          size="sm"
          ariaLabel="Workspace preset"
          className="topbar-presets"
        />
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className={cx("topbar-agent-btn", agentVisible && "is-on")}
          aria-pressed={agentVisible}
          title={agentVisible ? "Hide Agent Cockpit (Ctrl+B)" : "Show Agent Cockpit (Ctrl+B)"}
          onClick={onToggleAgent}
        >
          <span>Agent</span>
          {pendingApprovals > 0 ? (
            <span className="topbar-status-dot is-warn" title={`${pendingApprovals} pending approval${pendingApprovals === 1 ? "" : "s"}`} />
          ) : agentRunning ? (
            <span className="topbar-status-dot is-running" title="Agent working" />
          ) : null}
        </button>

        <button
          type="button"
          className="btn btn-primary topbar-play-btn"
          data-action="topbar-play"
          title={project.hasWebPreview ? "Open Game Preview" : "Start Playtest"}
          onClick={onPlay}
        >
          <svg viewBox="0 0 14 14" width="11" height="11" fill="currentColor" aria-hidden>
            <path d="M3.2 2.2L11.4 7 3.2 11.8z" />
          </svg>
          <span>Play</span>
        </button>
      </div>
    </header>
  )
}
