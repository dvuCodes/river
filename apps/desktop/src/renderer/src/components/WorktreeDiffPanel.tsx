import { useState } from "react"
import type { ApplyWorktreeChangesResult, WorktreeFileChange } from "@river/core"
import { cx, errorText } from "../util"

function DiffBlock({ text }: { text: string }) {
  return (
    <pre className="diff mono wt-diff-pre">
      {text.split("\n").map((line, i) => (
        <span
          key={i}
          className={cx(
            line.startsWith("+") && !line.startsWith("+++") && "d-add",
            line.startsWith("-") && !line.startsWith("---") && "d-del",
            line.startsWith("@@") && "d-hunk",
          )}
        >
          {line + "\n"}
        </span>
      ))}
    </pre>
  )
}

export function WorktreeDiffPanel(props: {
  defaultBranch?: string
  onApplied?(result: ApplyWorktreeChangesResult): void
  onClose?(): void
}) {
  const { defaultBranch = "", onApplied, onClose } = props
  const [branch, setBranch] = useState(defaultBranch)
  const [changes, setChanges] = useState<WorktreeFileChange[] | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [applied, setApplied] = useState<ApplyWorktreeChangesResult | null>(null)

  const inspect = async () => {
    const b = branch.trim()
    if (!b || loading) return
    setLoading(true)
    setError(null)
    setApplied(null)
    try {
      const list = await window.river.worktreeDiff(b)
      setChanges(list)
      const initialExpanded: Record<string, boolean> = {}
      if (list.length <= 3) {
        for (const item of list) initialExpanded[item.path] = true
      }
      setExpanded(initialExpanded)
    } catch (err) {
      setChanges(null)
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }

  const applyAll = async () => {
    const b = branch.trim()
    if (!b || applying) return
    setApplying(true)
    setError(null)
    try {
      const res = await window.river.worktreeApply(b)
      setApplied(res)
      onApplied?.(res)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setApplying(false)
    }
  }

  const discardView = () => {
    setChanges(null)
    setExpanded({})
    setError(null)
    setApplied(null)
  }

  const toggleFile = (filePath: string) => {
    setExpanded((cur) => ({ ...cur, [filePath]: !cur[filePath] }))
  }

  return (
    <section className="wt-panel" aria-label="Worktree changes">
      <header className="wt-head">
        <span className="wt-title">Worktree Changes</span>
        <span className="tb-spacer" />
        {onClose && (
          <button type="button" className="icon-btn" onClick={onClose} title="Close worktree diff" aria-label="Close worktree diff">
            ×
          </button>
        )}
      </header>
      <form
        className="wt-form"
        onSubmit={(e) => {
          e.preventDefault()
          void inspect()
        }}
      >
        <input
          className="mono"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder="river/job/..."
          aria-label="Worktree branch name"
          spellCheck={false}
        />
        <button type="submit" className="btn" disabled={loading || !branch.trim()}>
          {loading ? "Loading…" : "Inspect"}
        </button>
      </form>
      {error && <div className="banner banner-err wt-banner">{error}</div>}
      {applied && (
        <div className="banner wt-banner wt-banner-ok">
          Applied {applied.applied.length} file{applied.applied.length === 1 ? "" : "s"}
          {applied.deleted.length > 0 ? `, deleted ${applied.deleted.length}` : ""}.
          {applied.checkpoint ? (
            <>
              {" "}
              Checkpoint <span className="mono">{applied.checkpoint}</span>
            </>
          ) : null}
        </div>
      )}
      {changes !== null && (
        <div className="wt-body">
          {changes.length === 0 ? (
            <p className="empty-note">No file differences on this branch.</p>
          ) : (
            <ul className="wt-list">
              {changes.map((c) => {
                const isOpen = Boolean(expanded[c.path])
                return (
                  <li key={c.path} className="wt-item">
                    <button
                      type="button"
                      className="wt-file-btn"
                      aria-expanded={isOpen}
                      onClick={() => toggleFile(c.path)}
                    >
                      <span className="wt-caret" aria-hidden>
                        {isOpen ? "▾" : "▸"}
                      </span>
                      <span className={cx("wt-status", `wt-st-${c.status}`)}>{c.status}</span>
                      <span className="wt-path mono" title={c.path}>
                        {c.path}
                      </span>
                    </button>
                    {isOpen && <DiffBlock text={c.diff || "(empty diff)"} />}
                  </li>
                )
              })}
            </ul>
          )}
          <footer className="wt-foot">
            <button type="button" className="btn" onClick={discardView} disabled={applying}>
              Clear
            </button>
            <span className="tb-spacer" />
            <button
              type="button"
              className="btn btn-primary"
              data-action="worktree-apply-all"
              disabled={applying || changes.length === 0}
              onClick={() => void applyAll()}
            >
              {applying ? "Applying…" : `Apply all changes (${changes.length})`}
            </button>
          </footer>
        </div>
      )}
    </section>
  )
}
