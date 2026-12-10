import { useEffect, useState } from "react"
import type { GodotCheckCombinedDTO, ProjectInfo } from "../../../shared/api"
import { cx, errorText, isSmoke, useSmokeReady } from "../util"
import { type AgentIntent, FramesView } from "./FramesView"

type GameMode = "preview" | "frames"

export function GameView(props: {
  project: ProjectInfo
  tick: number
  previewReloadNonce: number
  board: string
  focusShot?: { shotId: string; frame?: number | undefined; nonce: number } | undefined
  onAgent(i: AgentIntent): void
  onOpenBoard(): void
  onAskAgent?(prompt: string): void
  active?: boolean
}) {
  const { project, tick, previewReloadNonce, board, focusShot, onAgent, onOpenBoard, onAskAgent, active = true } = props
  const hasWebPreview = Boolean(project.hasWebPreview)
  const isGodot = project.engine === "godot"
  const [mode, setMode] = useState<GameMode>(() => (hasWebPreview && !isSmoke ? "preview" : "frames"))
  const [localReload, setLocalReload] = useState(0)
  const [godotBusy, setGodotBusy] = useState<"play" | "editor" | "check" | null>(null)
  const [godotError, setGodotError] = useState<string | null>(null)
  const [checkResult, setCheckResult] = useState<GodotCheckCombinedDTO | null>(null)
  const [checkExpanded, setCheckExpanded] = useState(false)

  // Keep mode valid if project changes (e.g. web preview added/removed).
  useEffect(() => {
    if (!hasWebPreview && mode === "preview") setMode("frames")
  }, [hasWebPreview, mode])

  // Jumping to a specific shot/frame always opens Frames & Diffs.
  useEffect(() => {
    if (focusShot) setMode("frames")
  }, [focusShot])

  // FramesView emits smokeReady("frames") when mounted; when in preview mode, emit it here so smoke navigation never stalls.
  useSmokeReady("frames", active && mode === "preview")

  const openGodot = async (kind: "play" | "editor") => {
    setGodotBusy(kind)
    setGodotError(null)
    try {
      await window.river.godotOpen(kind)
    } catch (err) {
      setGodotError(errorText(err))
    } finally {
      setGodotBusy(null)
    }
  }

  const runGodotCheck = async () => {
    setGodotBusy("check")
    setGodotError(null)
    try {
      const res = await window.river.godotCheck()
      setCheckResult(res)
      setCheckExpanded(!res.ok)
    } catch (err) {
      setCheckResult(null)
      setGodotError(errorText(err))
    } finally {
      setGodotBusy(null)
    }
  }

  const iframeNonce = previewReloadNonce + localReload
  const totalCheckErrors =
    (checkResult?.godotDiagnostics.filter((d) => d.severity === "error").length ?? 0) +
    (checkResult?.tableDiagnostics.filter((d) => d.severity === "error").length ?? 0)

  const askAgentToFixGodot = () => {
    if (!onAskAgent || !checkResult) return
    const lines = [
      ...checkResult.godotDiagnostics.map((d) => `${d.file ?? "script"}:${d.line ?? 0} [${d.severity}] ${d.message}`),
      ...checkResult.tableDiagnostics.map((d) => `[${d.severity}] ${d.code}: ${d.message}`),
    ].slice(0, 12)
    onAskAgent(`Fix the Godot/GDScript check errors in this project:\n\n${lines.join("\n")}`)
  }

  return (
    <div className="view game-view">
      <div className="toolbar game-topbar">
        <span className="tb-label">Game</span>
        <span className="chip mono game-engine-pill" title="Configured game engine in river.json">
          engine · {project.engine}
        </span>
        {hasWebPreview && (
          <div className="seg" role="tablist" aria-label="Game stage mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "preview"}
              className={cx("seg-btn", mode === "preview" && "is-on")}
              data-action="game-mode-preview"
              onClick={() => setMode("preview")}
            >
              Live Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "frames"}
              className={cx("seg-btn", mode === "frames" && "is-on")}
              data-action="game-mode-frames"
              onClick={() => setMode("frames")}
            >
              Frames &amp; Diffs
            </button>
          </div>
        )}
        <div className="tb-spacer" />
        {mode === "preview" && hasWebPreview && (
          <button
            type="button"
            className="btn"
            data-action="reload-web-preview"
            onClick={() => setLocalReload((n) => n + 1)}
            title="Reload embedded web-canvas preview"
          >
            ↻ Reload
          </button>
        )}
        {isGodot && (
          <>
            <button
              type="button"
              className="btn"
              data-action="godot-check"
              disabled={godotBusy !== null}
              onClick={() => void runGodotCheck()}
              title="Validate GDScript files and data tables with Godot"
            >
              {godotBusy === "check" ? "Checking…" : "Check GDScript"}
            </button>
            <button
              type="button"
              className="btn"
              data-action="godot-editor"
              disabled={godotBusy !== null}
              onClick={() => void openGodot("editor")}
              title="Open this project in the Godot Editor"
            >
              {godotBusy === "editor" ? "Opening…" : "Open Editor"}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-action="godot-run"
              disabled={godotBusy !== null}
              onClick={() => void openGodot("play")}
              title="Run this project in Godot"
            >
              {godotBusy === "play" ? "Launching…" : "▶ Run in Godot"}
            </button>
          </>
        )}
      </div>

      {godotError && (
        <div className="banner banner-err game-banner">
          <span>{godotError}</span>
          <button type="button" className="icon-btn" onClick={() => setGodotError(null)} aria-label="Dismiss error">
            ×
          </button>
        </div>
      )}

      {checkResult && (
        <div className={cx("game-check-bar", checkResult.ok ? "is-pass" : "is-fail")}>
          <div className="game-check-head">
            <span className="game-check-verdict">
              {checkResult.ok
                ? `✓ GDScript check passed (${checkResult.checkedScripts.length} script${checkResult.checkedScripts.length === 1 ? "" : "s"})`
                : `✕ GDScript check failed (${totalCheckErrors || checkResult.godotDiagnostics.length + checkResult.tableDiagnostics.length} issue${totalCheckErrors === 1 ? "" : "s"})`}
            </span>
            {!checkResult.godotAvailable && checkResult.godotError && (
              <span className="sec-hint mono">{checkResult.godotError}</span>
            )}
            <span className="tb-spacer" />
            {!checkResult.ok && onAskAgent && (
              <button type="button" className="btn-tiny" onClick={askAgentToFixGodot}>
                Ask Agent to fix
              </button>
            )}
            {(checkResult.godotDiagnostics.length > 0 || checkResult.tableDiagnostics.length > 0) && (
              <button type="button" className="btn-tiny" onClick={() => setCheckExpanded((v) => !v)}>
                {checkExpanded ? "Hide details" : "Details"}
              </button>
            )}
            <button type="button" className="icon-btn" onClick={() => setCheckResult(null)} aria-label="Dismiss check result">
              ×
            </button>
          </div>
          {checkExpanded && (
            <ul className="game-check-list mono">
              {checkResult.godotDiagnostics.map((d, i) => (
                <li key={`g-${i}`} className={cx("game-check-item", `sev-${d.severity}`)}>
                  <span>{d.file ? `${d.file}${d.line ? `:${d.line}` : ""}` : "godot"}</span>
                  <span>{d.message}</span>
                </li>
              ))}
              {checkResult.tableDiagnostics.map((d, i) => (
                <li key={`t-${i}`} className={cx("game-check-item", `sev-${d.severity}`)}>
                  <span>{d.code}</span>
                  <span>{d.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="game-body">
        {mode === "preview" && hasWebPreview ? (
          <div className="game-preview-wrap">
            <iframe
              key={iframeNonce}
              className="game-preview-frame"
              title={`${project.name} live preview`}
              sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
              src={`river-file://project/index.html?r=${iframeNonce}`}
            />
          </div>
        ) : (
          <FramesView
            active={active && mode === "frames"}
            tick={tick}
            board={board}
            focusShot={focusShot}
            onAgent={onAgent}
            onOpenBoard={onOpenBoard}
          />
        )}
      </div>
    </div>
  )
}
