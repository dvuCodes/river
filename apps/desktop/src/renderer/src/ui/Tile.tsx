import type { ReactNode } from "react"
import type { TileId } from "../layout/workspaceModel"
import { cx } from "../util"

export interface TileProps {
  id?: string
  tileId?: TileId
  title: string
  subtitle?: string
  headerCenter?: ReactNode
  actions?: ReactNode
  maximized?: boolean
  onToggleMaximize?: () => void
  className?: string
  bodyClassName?: string
  children: ReactNode
}

function MaximizeIcon({ maximized }: { maximized: boolean }) {
  if (maximized) {
    return (
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 2.5v3.5H2.5" />
        <path d="M10 13.5V10h3.5" />
        <path d="M6 6L2.5 2.5" />
        <path d="M10 10l3.5 3.5" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9.5 2.5h4v4" />
      <path d="M6.5 13.5h-4v-4" />
      <path d="M13.5 2.5L9.2 6.8" />
      <path d="M2.5 13.5l4.3-4.3" />
    </svg>
  )
}

export function Tile(props: TileProps) {
  const {
    id,
    tileId,
    title,
    subtitle,
    headerCenter,
    actions,
    maximized = false,
    onToggleMaximize,
    className,
    bodyClassName,
    children,
  } = props

  return (
    <section
      id={id}
      data-tile={tileId}
      data-maximized={maximized ? "true" : undefined}
      className={cx("tile", maximized && "is-maximized", className)}
    >
      <header className="tile-head">
        <div className="tile-title-group">
          <span className="tile-title">{title}</span>
          {subtitle ? <span className="tile-subtitle">{subtitle}</span> : null}
        </div>
        {headerCenter ? <div className="tile-center">{headerCenter}</div> : null}
        <div className="tile-actions">
          {actions}
          {onToggleMaximize ? (
            <button
              type="button"
              className="tile-max-btn"
              aria-label={maximized ? `Restore ${title}` : `Maximize ${title}`}
              aria-pressed={maximized}
              title={maximized ? "Restore tile" : "Maximize tile"}
              data-action={tileId ? `tile-maximize-${tileId}` : undefined}
              onClick={onToggleMaximize}
            >
              <MaximizeIcon maximized={maximized} />
            </button>
          ) : null}
        </div>
      </header>
      <div className={cx("tile-body", bodyClassName)}>{children}</div>
    </section>
  )
}
