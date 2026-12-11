import type { ReactNode } from "react"
import type { ViewId } from "../../../shared/api"
import { cx } from "../util"

export interface IconRailProps {
  stage: ViewId
  agentVisible: boolean
  agentRunning: boolean
  pendingApprovals: number
  hasLintErrors: boolean
  onNavigate(view: ViewId): void
  onToggleAgent(): void
  onOpenProjectDrawer(): void
  onNewProject(): void
  onOpenSettings(): void
}

const STAGE_NAV: readonly { id: ViewId; label: string; title: string; icon: ReactNode }[] = [
  {
    id: "story-map",
    label: "Story",
    title: "Story Map",
    icon: (
      <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="1.75" y="2.25" width="5.25" height="4.25" rx="1" />
        <rect x="10" y="2.25" width="5.25" height="4.25" rx="1" />
        <rect x="10" y="10.5" width="5.25" height="4.25" rx="1" />
        <path d="M7 4.4h3M8.5 4.4v8.2H10" />
      </svg>
    ),
  },
  {
    id: "frames",
    label: "Game",
    title: "Game Preview & Frames",
    icon: (
      <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="1.75" y="3.25" width="13.5" height="10.5" rx="1.5" />
        <path d="M7 6.2v4.6L11.1 8.5z" />
      </svg>
    ),
  },
  {
    id: "assets",
    label: "Assets",
    title: "Asset Studio",
    icon: (
      <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="2.25" y="2.25" width="5.25" height="5.25" rx="1" />
        <rect x="9.5" y="2.25" width="5.25" height="5.25" rx="1" />
        <rect x="2.25" y="9.5" width="5.25" height="5.25" rx="1" />
        <path d="M12.1 9.7v4.8M9.7 12.1h4.8" />
      </svg>
    ),
  },
  {
    id: "canvas",
    label: "Board",
    title: "Storyboard Canvas",
    icon: (
      <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="1.75" y="2.75" width="6.25" height="5.25" rx="1" />
        <rect x="9.5" y="6.25" width="5.75" height="7" rx="1" />
        <path d="M2.75 12.25c1.5-1.9 3.1-1.9 4.4 0 1.2 1.7 2.1.8 2.1-.2" />
      </svg>
    ),
  },
]

function isStageActive(stage: ViewId, id: ViewId): boolean {
  if (id === "story-map") return stage === "story-map" || stage === "paths" || stage === "playtest"
  return stage === id
}

export function IconRail(props: IconRailProps) {
  const {
    stage,
    agentVisible,
    agentRunning,
    pendingApprovals,
    hasLintErrors,
    onNavigate,
    onToggleAgent,
    onOpenProjectDrawer,
    onNewProject,
    onOpenSettings,
  } = props

  return (
    <nav className="sidebar icon-rail" aria-label="Studio navigation">
      <div className="rail-section">
        {STAGE_NAV.map((item) => {
          const active = isStageActive(stage, item.id)
          return (
            <button
              key={item.id}
              type="button"
              className={cx("nav-item", active && "is-on")}
              aria-current={active ? "page" : undefined}
              title={item.title}
              onClick={() => onNavigate(item.id)}
            >
              {item.icon}
              <span className="sr-only">{item.label}</span>
              {item.id === "story-map" && hasLintErrors ? <span className="nav-dot" title="Lint errors" /> : null}
            </button>
          )
        })}
      </div>

      <div className="rail-divider" aria-hidden />

      <div className="rail-section">
        <button
          type="button"
          className={cx("nav-item nav-agent-toggle", agentVisible && "is-on")}
          data-action="toggle-agent-rail"
          aria-pressed={agentVisible}
          title={agentVisible ? "Collapse Agent Cockpit (Ctrl+B)" : "Open Agent Cockpit (Ctrl+B)"}
          onClick={onToggleAgent}
        >
          <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M2.5 3.75h12v7.25H8l-3.25 2.75V11H2.5z" />
            <path d="M5.75 7.25h5.5" />
          </svg>
          <span className="sr-only">Agent</span>
          {pendingApprovals > 0 && !agentVisible ? (
            <span
              className="nav-badge"
              data-pending-approvals={pendingApprovals}
              title={`${pendingApprovals} pending approval${pendingApprovals === 1 ? "" : "s"}`}
            >
              {pendingApprovals}
            </span>
          ) : agentRunning ? (
            <span className="nav-pulse" title="Agent working" />
          ) : null}
        </button>
      </div>

      <div className="sidebar-foot">
        <button
          type="button"
          className="rail-action-btn"
          data-action="open-project-drawer"
          title="Project settings, brief, voice, state, engine, checkpoints"
          aria-label="Project drawer"
          onClick={onOpenProjectDrawer}
        >
          <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M2.25 4.75a1.25 1.25 0 0 1 1.25-1.25h3.1l1.4 1.5h5.5a1.25 1.25 0 0 1 1.25 1.25v6.25a1.25 1.25 0 0 1-1.25 1.25h-10a1.25 1.25 0 0 1-1.25-1.25z" />
          </svg>
        </button>

        <button
          type="button"
          className="rail-action-btn"
          data-action="new-project"
          title="New game project"
          aria-label="New game project"
          onClick={onNewProject}
        >
          <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="2.5" y="2.5" width="12" height="12" rx="2" />
            <path d="M8.5 5.5v6M5.5 8.5h6" />
          </svg>
        </button>

        <button
          type="button"
          className="nav-item"
          title="Settings"
          onClick={onOpenSettings}
        >
          <svg viewBox="0 0 17 17" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="8.5" cy="8.5" r="2.35" />
            <path d="M8.5 1.8v2.1M8.5 13.1v2.1M1.8 8.5h2.1M13.1 8.5h2.1M3.75 3.75l1.5 1.5M11.75 11.75l1.5 1.5M3.75 13.25l1.5-1.5M11.75 5.25l1.5-1.5" />
          </svg>
          <span className="sr-only">Settings</span>
        </button>
      </div>
    </nav>
  )
}
