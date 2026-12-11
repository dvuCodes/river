import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { CheckDataResult, Diagnostic } from "@river/core"
import type { PassageDTO, PlaySnapshot, ProjectInfo, StoryDTO } from "../../../shared/api"
import { NarrativeQaPanel } from "../components/NarrativeQaPanel"
import { StoryMap } from "../components/StoryMap"
import { cx, errorText, isSmoke, useSmokeReady } from "../util"
import { buildLintAgentPrompt, buildPassageAgentPrompt } from "./narrativeHelpers"
import { PathsView } from "./PathsView"
import { PlaytestView } from "./PlaytestView"

const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 } as const

export function StoryToolbar(props: {
  stories: string[]
  storyRel: string
  onStory(rel: string): void
  story: StoryDTO | null
  onGoto(id: string): void
  children?: ReactNode
}) {
  const { stories, storyRel, onStory, story, onGoto, children } = props
  const [query, setQuery] = useState("")
  const [miss, setMiss] = useState(false)
  const go = () => {
    const q = query.trim().toLowerCase()
    if (!q || !story) return
    const hit =
      story.passages.find((p) => p.name.toLowerCase() === q || p.id === q) ??
      story.passages.find((p) => p.name.toLowerCase().includes(q))
    setMiss(!hit)
    if (hit) onGoto(hit.id)
  }
  return (
    <div className="toolbar">
      <label className="tb-field">
        <span className="tb-label">Story</span>
        <select value={storyRel} onChange={(e) => onStory(e.target.value)}>
          {stories.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <form
        className={cx("tb-search", miss && "is-miss")}
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <input
          list="passage-names"
          placeholder="Go to passage…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setMiss(false)
          }}
        />
        <datalist id="passage-names">
          {story?.passages.map((p) => <option key={p.id} value={p.name} />)}
        </datalist>
      </form>
      <div className="tb-spacer" />
      {children}
    </div>
  )
}

function Inspector(props: {
  passage: PassageDTO
  storyRel: string
  board: string
  onSaved(story: StoryDTO): void
  onAskAgent?(prompt: string): void
  onClose(): void
}) {
  const { passage, storyRel, board, onSaved, onAskAgent, onClose } = props
  const [draft, setDraft] = useState(passage.rawText)
  const [name, setName] = useState(passage.name)
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const base = useRef(passage.rawText)

  // Follow outside changes (live reload) unless the user has unsaved edits.
  useEffect(() => {
    if (draft === base.current) setDraft(passage.rawText)
    base.current = passage.rawText
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passage.rawText])
  useEffect(() => setName(passage.name), [passage.name])
  useEffect(() => setStatus(null), [passage.id])
  const tagsText = passage.tags.join(" ")
  const [tagDraft, setTagDraft] = useState(tagsText)
  const tagBase = useRef(tagsText)
  // As with the text: follow outside changes to the tags unless the user is editing them.
  useEffect(() => {
    const prev = tagBase.current
    tagBase.current = tagsText
    setTagDraft((d) => (d === prev ? tagsText : d))
  }, [tagsText])
  const [confirmDelete, setConfirmDelete] = useState(false)

  const dirty = draft !== passage.rawText
  const run = async (fn: () => Promise<StoryDTO>, okText: string) => {
    setBusy(true)
    try {
      const story = await fn()
      onSaved(story)
      setStatus({ kind: "ok", text: okText })
    } catch (err) {
      setStatus({ kind: "err", text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  const pin = async () => {
    try {
      await window.river.boardPin(board, { kind: "passage", ref: `${storyRel}#${passage.id}` })
      setStatus({ kind: "ok", text: `Pinned to the ${board} board.` })
    } catch (err) {
      setStatus({ kind: "err", text: errorText(err) })
    }
  }
  const save = () => run(() => window.river.savePassage(storyRel, passage.id, draft), "Saved to the story file.")
  const rename = () => run(() => window.river.renamePassage(storyRel, passage.id, name), "Renamed, and links to it updated.")
  const tagList = tagDraft.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean)
  const tagsDirty = tagList.join(" ") !== tagsText
  const saveTags = () => {
    if (tagsDirty && !busy) void run(() => window.river.setPassageTags(storyRel, passage.id, tagList), "Tags saved.")
  }
  const remove = async () => {
    setBusy(true)
    try {
      const story = await window.river.deletePassage(storyRel, passage.id)
      onSaved(story)
      onClose()
    } catch (err) {
      setStatus({ kind: "err", text: errorText(err) })
      setConfirmDelete(false)
      setBusy(false)
    }
  }

  return (
    <aside className="inspector">
      <header className="insp-head">
        <span className="insp-kicker">Passage</span>
        <span className="insp-id mono">@id {passage.id}</span>
        <button className="btn insp-pin" data-pin-passage={passage.id} onClick={() => void pin()} title="Add this passage to the storyboard canvas">
          Pin to canvas
        </button>
        {onAskAgent && (
          <button
            className="btn btn-agent"
            data-action="ask-agent-passage"
            onClick={() => onAskAgent(buildPassageAgentPrompt(storyRel, passage))}
            title="Open Agent with this passage's context"
          >
            Ask Agent
          </button>
        )}
        <button
          className={cx("btn", confirmDelete && "btn-danger")}
          data-delete-passage={passage.id}
          disabled={busy || passage.isStart}
          title={passage.isStart ? "This is the story's start passage, so it cannot be deleted" : confirmDelete ? "Click again to delete this passage from the story file" : "Delete this passage (links to it are kept; lint reports them as broken)"}
          onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
          onBlur={() => setConfirmDelete(false)}
        >
          {confirmDelete ? "Confirm delete" : "Delete"}
        </button>
        <button className="icon-btn" onClick={onClose} title="Close inspector" aria-label="Close inspector">
          ×
        </button>
      </header>
      <form
        className="insp-rename"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && name !== passage.name) void rename()
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Passage name" />
        <button type="submit" className="btn" disabled={busy || !name.trim() || name === passage.name}>
          Rename
        </button>
      </form>
      <dl className="insp-facts">
        <dt>tags</dt>
        <dd>
          <form
            className="insp-tags"
            onSubmit={(e) => {
              e.preventDefault()
              saveTags()
            }}
          >
            <input
              className="mono"
              value={tagDraft}
              placeholder="none · e.g. interrupt night"
              spellCheck={false}
              aria-label="Passage tags"
              data-passage-tags={passage.id}
              onChange={(e) => setTagDraft(e.target.value)}
              onBlur={saveTags}
              onKeyDown={(e) => {
                if (e.key === "Escape") setTagDraft(tagsText)
              }}
            />
            {tagsDirty && (
              // Keep focus in the input so its blur does not save a second time.
              <button type="submit" className="btn" disabled={busy} onMouseDown={(e) => e.preventDefault()}>
                Apply
              </button>
            )}
          </form>
        </dd>
        {passage.when && (
          <>
            <dt>when</dt>
            <dd className="mono cond">{passage.when}</dd>
          </>
        )}
        {passage.onEnter && (
          <>
            <dt>on enter</dt>
            <dd className="mono">{passage.onEnter}</dd>
          </>
        )}
        <dt>line</dt>
        <dd className="mono">{passage.line}</dd>
      </dl>
      <textarea
        className="insp-text mono"
        value={draft}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault()
            if (dirty) void save()
          }
        }}
      />
      <footer className="insp-foot">
        {status ? <span className={cx("insp-status", status.kind === "err" && "is-err")}>{status.text}</span> : <span className="insp-hint">{dirty ? "Unsaved changes · Ctrl+S" : "Raw Twee text with River rules"}</span>}
        <button className="btn" disabled={!dirty || busy} onClick={() => setDraft(passage.rawText)}>
          Revert
        </button>
        <button className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
          Save
        </button>
      </footer>
    </aside>
  )
}

function useAnchoredPopover(open: boolean, onClose: () => void) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)

  const syncPos = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    setPos({
      top: Math.round(rect.bottom + 6),
      right: Math.max(8, Math.round(window.innerWidth - rect.right)),
    })
  }, [])

  useEffect(() => {
    if (!open) return
    syncPos()
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("resize", syncPos)
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("resize", syncPos)
    }
  }, [open, onClose, syncPos])

  const style: CSSProperties | undefined = pos
    ? { position: "fixed", top: pos.top, right: pos.right, zIndex: 200 }
    : undefined

  return { triggerRef, popRef, style }
}

function AddPassage(props: {
  storyRel: string
  story: StoryDTO
  prefill?: { name: string; nonce: number } | undefined
  onAdded(story: StoryDTO, id: string): void
}) {
  const { storyRel, story, prefill, onAdded } = props
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [tags, setTags] = useState("")
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = useCallback(() => {
    setOpen(false)
    setErr(null)
  }, [])
  const { triggerRef, popRef, style } = useAnchoredPopover(open, close)
  useEffect(() => {
    if (!prefill) return
    setName(prefill.name)
    setTags("")
    setErr(null)
    setOpen(true)
  }, [prefill])
  const taken = story.passages.some((p) => p.name === name.trim())
  const submit = async () => {
    const n = name.trim()
    if (!n || taken) return
    setBusy(true)
    try {
      const tagList = tags.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean)
      const next = await window.river.addPassage(storyRel, n, "", tagList)
      const added = next.passages.find((p) => p.name === n)
      onAdded(next, added?.id ?? "")
      setName("")
      setTags("")
      close()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="tb-pop-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={cx("btn", open && "is-on")}
        data-action="add-passage"
        onClick={() => (open ? close() : setOpen(true))}
        title="Add a passage to this story"
      >
        + Passage
      </button>
      {open &&
        style &&
        createPortal(
          <div ref={popRef} className="tb-pop add-passage" style={style}>
            <form
              className="tb-pop-form"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              <label className="field">
                <span>Name</span>
                <input autoFocus value={name} placeholder="The old bridge" onChange={(e) => (setName(e.target.value), setErr(null))} aria-label="New passage name" />
              </label>
              <label className="field">
                <span>Tags (optional)</span>
                <input value={tags} placeholder="interrupt, night" onChange={(e) => setTags(e.target.value)} aria-label="New passage tags" />
              </label>
              {taken && <p className="err-note">A passage with this name already exists.</p>}
              {err && <p className="err-note">{err}</p>}
              <footer className="tb-pop-foot">
                <button type="button" className="btn" onClick={close}>
                  Cancel
                </button>
                <button className="btn btn-primary" data-action="add-passage-confirm" disabled={busy || !name.trim() || taken}>
                  {busy ? "Adding…" : "Add"}
                </button>
              </footer>
            </form>
          </div>,
          document.body,
        )}
    </div>
  )
}

type StoryMorePanel = "menu" | "new-story" | "check-data"

function StoryMoreMenu(props: {
  storyRel: string
  hasStory: boolean
  hasCheckData: boolean
  onCreated(rel: string, project: ProjectInfo): void
  onImported(rel: string, project: ProjectInfo, note: string): void
  onStatus(status: { ok: boolean; text: string }, autoClearMs?: number): void
  onError(msg: string): void
}) {
  const { storyRel, hasStory, hasCheckData, onCreated, onImported, onStatus, onError } = props
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<StoryMorePanel>("menu")
  const [fileName, setFileName] = useState("")
  const [title, setTitle] = useState("")
  const [createErr, setCreateErr] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<"create" | "import" | "export" | "check" | null>(null)
  const [checkResult, setCheckResult] = useState<CheckDataResult | null>(null)
  const [checkErr, setCheckErr] = useState<string | null>(null)

  const close = useCallback(() => {
    setOpen(false)
    setPanel("menu")
    setCreateErr(null)
  }, [])
  const { triggerRef, popRef, style } = useAnchoredPopover(open, close)

  useEffect(() => {
    setCheckResult(null)
    setCheckErr(null)
  }, [storyRel])

  const createStory = async () => {
    const f = fileName.trim()
    if (!f) return
    setBusyAction("create")
    setCreateErr(null)
    try {
      const res = await window.river.createStory(f, title.trim() || undefined)
      setFileName("")
      setTitle("")
      close()
      onCreated(res.rel, res.project)
    } catch (e) {
      setCreateErr(errorText(e))
    } finally {
      setBusyAction(null)
    }
  }

  const importTwine = async () => {
    setBusyAction("import")
    try {
      const res = await window.river.importTwine()
      if (!res) return
      const first = res.imported[0]
      if (first) {
        onImported(first, res.project, `Imported ${res.imported.length} story file${res.imported.length === 1 ? "" : "s"} (${res.imported.join(", ")})`)
      }
      close()
    } catch (e) {
      onError(errorText(e))
      close()
    } finally {
      setBusyAction(null)
    }
  }

  const exportStory = async () => {
    setBusyAction("export")
    try {
      const r = await window.river.exportStory(storyRel)
      onStatus({ ok: true, text: `Wrote ${r.outFile} · ${r.passageCount} passages` }, 5_000)
      close()
    } catch (e) {
      onStatus({ ok: false, text: errorText(e) })
      close()
    } finally {
      setBusyAction(null)
    }
  }

  const runCheckData = async () => {
    setPanel("check-data")
    setBusyAction("check")
    setCheckErr(null)
    try {
      setCheckResult(await window.river.checkData())
    } catch (e) {
      setCheckResult(null)
      setCheckErr(errorText(e))
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div className="tb-pop-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={cx("btn tb-more-btn", open && "is-on")}
        data-action="story-more-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Story file actions"
        onClick={() => (open ? close() : (setPanel("menu"), setOpen(true)))}
      >
        ⋯
      </button>
      {open &&
        style &&
        createPortal(
          <div
            ref={popRef}
            className={cx("tb-pop", panel === "menu" && "tb-more-menu", panel === "check-data" && "check-data")}
            style={style}
            role={panel === "menu" ? "menu" : "dialog"}
            aria-label="Story file actions"
            data-check-data={panel === "check-data" && !busyAction ? (checkResult ? (checkResult.ok ? "pass" : "fail") : checkErr ? "error" : undefined) : undefined}
          >
            {panel === "menu" && (
              <div className="tb-menu-list">
                <button
                  type="button"
                  role="menuitem"
                  className="tb-menu-item"
                  data-action="add-story"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setCreateErr(null)
                    setPanel("new-story")
                  }}
                >
                  <span>+ New story</span>
                  <span className="tb-menu-hint">.twee</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tb-menu-item"
                  data-action="import-twine"
                  disabled={busyAction !== null}
                  onClick={() => void importTwine()}
                >
                  <span>{busyAction === "import" ? "Importing…" : "Import Twine"}</span>
                  <span className="tb-menu-hint">HTML</span>
                </button>
                {hasStory && (
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-menu-item"
                    data-action="export-story"
                    disabled={busyAction !== null}
                    onClick={() => void exportStory()}
                  >
                    <span>{busyAction === "export" ? "Exporting…" : "Export"}</span>
                    <span className="tb-menu-hint">JSON</span>
                  </button>
                )}
                {hasCheckData && (
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-menu-item"
                    data-action="check-data"
                    disabled={busyAction !== null}
                    onClick={() => void runCheckData()}
                  >
                    <span>
                      {busyAction === "check"
                        ? "Checking…"
                        : checkResult
                          ? checkResult.ok
                            ? "✓ Check Data"
                            : "✕ Check Data"
                          : "Check Data"}
                    </span>
                    <span className="tb-menu-hint">verify</span>
                  </button>
                )}
              </div>
            )}

            {panel === "new-story" && (
              <form
                className="tb-pop-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void createStory()
                }}
              >
                <header className="tb-pop-head">
                  <span className="tb-label">New story</span>
                  <span className="tb-spacer" />
                  <button type="button" className="link-btn" onClick={() => setPanel("menu")}>
                    Back
                  </button>
                </header>
                <label className="field">
                  <span>File name</span>
                  <input autoFocus value={fileName} placeholder="chapter_2.twee" onChange={(e) => (setFileName(e.target.value), setCreateErr(null))} aria-label="New story file name" />
                </label>
                <label className="field">
                  <span>Title (optional)</span>
                  <input value={title} placeholder="Chapter Two" onChange={(e) => setTitle(e.target.value)} aria-label="New story title" />
                </label>
                {createErr && <p className="err-note">{createErr}</p>}
                <footer className="tb-pop-foot">
                  <button type="button" className="btn" onClick={close}>
                    Cancel
                  </button>
                  <button className="btn btn-primary" disabled={busyAction === "create" || !fileName.trim()}>
                    {busyAction === "create" ? "Creating…" : "Create"}
                  </button>
                </footer>
              </form>
            )}

            {panel === "check-data" && (
              <>
                <header className="tb-pop-head">
                  {busyAction === "check" ? (
                    <span className="tb-label">Checking data…</span>
                  ) : (
                    <span className={cx("check-verdict", checkResult?.ok ? "is-pass" : "is-fail")}>
                      {checkResult ? (checkResult.ok ? "Passed" : "Failed") : "Could not run"}
                    </span>
                  )}
                  {checkResult && <span className="mono sec-hint check-cmd">{checkResult.command}</span>}
                  <span className="tb-spacer" />
                  <button type="button" className="link-btn" onClick={() => setPanel("menu")}>
                    Back
                  </button>
                  <button type="button" className="icon-btn" onClick={close} aria-label="Close">
                    ×
                  </button>
                </header>
                {busyAction === "check" && <p className="sec-hint">Exporting stories and running checkData…</p>}
                {checkErr && <p className="err-note">{checkErr}</p>}
                {checkResult?.problem && <p className="err-note">{checkResult.problem}</p>}
                {checkResult && !busyAction && (checkResult.output.trim() ? <pre className="check-output mono">{checkResult.output}</pre> : <p className="sec-hint">The command printed nothing.</p>)}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  )
}

function LintPanel(props: {
  diagnostics: Diagnostic[]
  story: StoryDTO
  storyRel: string
  onPick(id: string): void
  onAskAgent?(prompt: string): void
}) {
  const { diagnostics, story, storyRel, onPick, onAskAgent } = props
  const [collapsed, setCollapsed] = useState(false)
  const sorted = useMemo(() => [...diagnostics].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]), [diagnostics])
  const counts = { error: 0, warn: 0, info: 0 }
  for (const d of diagnostics) counts[d.severity]++
  const nameOf = (id?: string) => (id ? (story.passages.find((p) => p.id === id)?.name ?? id) : "")
  return (
    <section className={cx("lint", collapsed && "is-collapsed")}>
      <header className="lint-head" onClick={() => setCollapsed((c) => !c)}>
        <span className="lint-title">Lint</span>
        <span className="lint-count sev-error">{counts.error} errors</span>
        <span className="lint-count sev-warn">{counts.warn} warnings</span>
        <span className="lint-count sev-info">{counts.info} info</span>
        <span className="tb-spacer" />
        <span className="lint-toggle">{collapsed ? "Show" : "Hide"}</span>
      </header>
      {!collapsed && (
        <ul className="lint-list">
          {sorted.length === 0 && <li className="lint-clean">No problems. Every passage is reachable and every condition can be met.</li>}
          {sorted.map((d, i) => (
            <li key={i} className="lint-item">
              <button className="lint-row" disabled={!d.passageId} onClick={() => d.passageId && onPick(d.passageId)}>
                <span className={cx("sev-dot", `sev-${d.severity}`)} />
                <span className="lint-code mono">{d.code}</span>
                <span className="lint-msg">{d.message}</span>
                <span className="lint-where">
                  {nameOf(d.passageId)}
                  {d.span ? ` · L${d.span.line}` : ""}
                </span>
              </button>
              {onAskAgent && (
                <button
                  type="button"
                  className="btn-tiny lint-ask"
                  title="Ask Agent to fix this lint issue"
                  onClick={() => onAskAgent(buildLintAgentPrompt(storyRel, d, nameOf(d.passageId) || undefined))}
                >
                  Ask Agent
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

type SyncState =
  | { kind: "idle" }
  | { kind: "syncing" }
  | { kind: "synced"; outFile: string; passageCount: number }
  | { kind: "blocked"; errorCount: number; message: string }

export function StoryMapView(props: {
  stories: string[]
  storyRel: string
  onStory(rel: string): void
  story: StoryDTO | null
  storyError: string | null
  selectedId: string | undefined
  onSelect(id: string | undefined): void
  onStoryChanged(story: StoryDTO): void
  onAutoExported?(): void
  onProjectUpdated?(project: ProjectInfo, nextStoryRel?: string): void
  onAskAgent?(prompt: string): void
  onPlayFrom(name: string): void
  playSnap?: PlaySnapshot | null
  setPlaySnap?(s: PlaySnapshot | null): void
  playReq?: { from?: string | undefined; nonce: number }
  playStartedNonce?: number | null
  setPlayStartedNonce?(n: number): void
  storyStale?: boolean
  externalFocus?: { storyRel?: string | undefined; id: string; nonce: number } | undefined
  /** The canvas board that pins go to. */
  board: string
  /** river.json has a checkData command: show the Check data button. */
  hasCheckData?: boolean
  active?: boolean
}) {
  const {
    stories,
    storyRel,
    onStory,
    story,
    storyError,
    selectedId,
    onSelect,
    onStoryChanged,
    onAutoExported,
    onProjectUpdated,
    onAskAgent,
    onPlayFrom,
    playSnap = null,
    setPlaySnap,
    playReq = { nonce: 0 },
    playStartedNonce = null,
    setPlayStartedNonce,
    storyStale = false,
    externalFocus,
    board,
    hasCheckData,
    active = true,
  } = props
  const [focus, setFocus] = useState<{ id: string; nonce: number }>()
  const [mapReady, setMapReady] = useState(false)
  const [qaOpen, setQaOpen] = useState(false)
  const [pathsOpen, setPathsOpen] = useState(false)
  const [playtestOpen, setPlaytestOpen] = useState(false)
  const [localPlayReq, setLocalPlayReq] = useState<{ from?: string | undefined; nonce: number }>(playReq)
  const [syncState, setSyncState] = useState<SyncState>({ kind: "idle" })
  const [addPrefill, setAddPrefill] = useState<{ name: string; nonce: number } | undefined>()
  const [importStatus, setImportStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const statusTimer = useRef<number | undefined>(undefined)
  const saveTimer = useRef<number | undefined>(undefined)
  const pendingMoves = useRef<{ rel: string; positions: Record<string, [number, number]> } | null>(null)
  const syncSeqRef = useRef(0)
  useSmokeReady("story-map", active && mapReady && Boolean(story))

  const showToolbarStatus = useCallback((next: { ok: boolean; text: string }, autoClearMs?: number) => {
    window.clearTimeout(statusTimer.current)
    setImportStatus(next)
    if (autoClearMs) {
      statusTimer.current = window.setTimeout(() => setImportStatus(null), autoClearMs)
    }
  }, [])

  useEffect(() => () => window.clearTimeout(statusTimer.current), [])

  const lintErrorCount = useMemo(
    () => (story ? story.diagnostics.filter((d) => d.severity === "error").length : 0),
    [story],
  )

  useEffect(() => {
    setSyncState({ kind: "idle" })
  }, [storyRel])

  const triggerAutoExport = useCallback(
    async (nextStory: StoryDTO) => {
      const seq = ++syncSeqRef.current
      const errCount = nextStory.diagnostics.filter((d) => d.severity === "error").length
      if (errCount > 0) {
        setSyncState({
          kind: "blocked",
          errorCount: errCount,
          message: `Blocked by ${errCount} lint error${errCount === 1 ? "" : "s"}`,
        })
        return
      }
      setSyncState({ kind: "syncing" })
      try {
        const res = await window.river.autoExportStory(storyRel)
        if (seq !== syncSeqRef.current) return
        if (res.ok) {
          setSyncState({ kind: "synced", outFile: res.outFile, passageCount: res.passageCount })
          onAutoExported?.()
        } else {
          setSyncState({ kind: "blocked", errorCount: res.errorCount, message: res.message })
        }
      } catch (err) {
        if (seq !== syncSeqRef.current) return
        setSyncState({ kind: "blocked", errorCount: 1, message: errorText(err) })
      }
    },
    [storyRel, onAutoExported],
  )

  const handleStorySaved = useCallback(
    (nextStory: StoryDTO) => {
      onStoryChanged(nextStory)
      void triggerAutoExport(nextStory)
    },
    [onStoryChanged, triggerAutoExport],
  )

  const askAgentFixLint = useCallback(() => {
    if (!onAskAgent || !story) return
    const errs = story.diagnostics.filter((d) => d.severity === "error")
    if (errs.length === 1 && errs[0]) {
      const passageName = errs[0].passageId ? story.passages.find((p) => p.id === errs[0]!.passageId)?.name : undefined
      onAskAgent(buildLintAgentPrompt(storyRel, errs[0], passageName))
      return
    }
    const list = errs
      .slice(0, 12)
      .map((d) => `- [${d.code}] ${d.message}${d.passageId ? ` (passage ${d.passageId})` : ""}`)
      .join("\n")
    onAskAgent(`Fix the ${errs.length} lint error${errs.length === 1 ? "" : "s"} in ${storyRel} so it can export cleanly to the game:\n\n${list}`)
  }, [onAskAgent, story, storyRel])

  const lastExternalFocusRef = useRef<number | null>(null)
  useEffect(() => {
    if (!externalFocus || !story) return
    if (lastExternalFocusRef.current === externalFocus.nonce) return
    if (externalFocus.storyRel && story.file !== externalFocus.storyRel && storyRel !== externalFocus.storyRel) return
    if (externalFocus.storyRel && story.file !== externalFocus.storyRel) return
    if (!story.passages.some((p) => p.id === externalFocus.id)) return
    lastExternalFocusRef.current = externalFocus.nonce
    setQaOpen(false)
    setPathsOpen(false)
    setFocus({ id: externalFocus.id, nonce: externalFocus.nonce })
  }, [externalFocus, story, storyRel])

  const selected = story?.passages.find((p) => p.id === selectedId)
  const goto = (id: string) => {
    onSelect(id)
    setFocus({ id, nonce: Date.now() })
  }
  const effectivePlayReq = playReq.nonce > localPlayReq.nonce ? playReq : localPlayReq
  const playFromPassage = (name: string) => {
    if (isSmoke || !setPlaySnap || !setPlayStartedNonce) {
      onPlayFrom(name)
      return
    }
    setLocalPlayReq((r) => ({ from: name, nonce: Math.max(r.nonce, playReq.nonce) + 1 }))
    setPathsOpen(false)
    setPlaytestOpen(true)
  }
  const displaySync: SyncState =
    lintErrorCount > 0
      ? {
          kind: "blocked",
          errorCount: lintErrorCount,
          message: `Blocked by ${lintErrorCount} lint error${lintErrorCount === 1 ? "" : "s"}`,
        }
      : syncState
  // Drags are saved into the story file's passage headers, debounced; moves in quick succession are merged.
  const flushMoves = () => {
    window.clearTimeout(saveTimer.current)
    const pending = pendingMoves.current
    pendingMoves.current = null
    if (!pending) return
    void window.river.savePositions(pending.rel, pending.positions).catch((err) => console.error("position save failed", errorText(err)))
  }
  const onMoved = (moved: Record<string, [number, number]>) => {
    if (pendingMoves.current && pendingMoves.current.rel !== storyRel) flushMoves()
    pendingMoves.current = { rel: storyRel, positions: { ...pendingMoves.current?.positions, ...moved } }
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(flushMoves, 400)
  }
  // Leaving the view or switching stories must not drop a pending save.
  const flushRef = useRef(flushMoves)
  flushRef.current = flushMoves
  useEffect(() => () => flushRef.current(), [storyRel])

  return (
    <div className="view">
      <StoryToolbar stories={stories} storyRel={storyRel} onStory={onStory} story={story} onGoto={goto}>
        {story && displaySync.kind === "syncing" && (
          <span className="sync-pill is-syncing" data-sync-status="syncing" title="Exporting story JSON to game">
            ◌ Syncing…
          </span>
        )}
        {story && displaySync.kind === "synced" && (
          <span
            className="sync-pill is-synced"
            data-sync-status="synced"
            title={`Exported ${displaySync.passageCount} passages to ${displaySync.outFile}`}
          >
            ● Synced
          </span>
        )}
        {story && displaySync.kind === "blocked" && (
          <button
            type="button"
            className="sync-pill is-blocked"
            data-sync-status="blocked"
            onClick={askAgentFixLint}
            title={`${displaySync.message}. Click to ask Agent to fix.`}
          >
            ● Blocked ({displaySync.errorCount})
          </button>
        )}
        {importStatus && (
          <span className={cx("tb-status", !importStatus.ok && "is-err")} title={importStatus.text} onClick={() => setImportStatus(null)}>
            {importStatus.text}
          </span>
        )}
        {story && (
          <AddPassage
            storyRel={storyRel}
            story={story}
            prefill={addPrefill}
            onAdded={(next, id) => {
              handleStorySaved(next)
              if (id) {
                onSelect(id)
                // The map lays the new card out on the next render; center on it after that.
                window.setTimeout(() => setFocus({ id, nonce: Date.now() }), 60)
              }
            }}
          />
        )}
        {story && (
          <button
            className={cx("btn", pathsOpen && "is-on")}
            data-action="toggle-paths-overlay"
            onClick={() => {
              setPathsOpen((v) => !v)
              setPlaytestOpen(false)
            }}
            title="Inspect all branching paths and state filters in an overlay"
          >
            Paths
          </button>
        )}
        {story && setPlaySnap && setPlayStartedNonce && (
          <button
            className={cx("btn", playtestOpen && "is-on")}
            data-action="toggle-playtest-drawer"
            onClick={() => {
              setPlaytestOpen((v) => !v)
              setPathsOpen(false)
            }}
            title="Open live Playtest drawer side-by-side with the Story Map"
          >
            Playtest
          </button>
        )}
        {story && (
          <button
            className={cx("btn", qaOpen && "is-on")}
            data-action="toggle-narrative-qa"
            onClick={() => setQaOpen((v) => !v)}
            title="Toggle Pacing, Monte Carlo Simulation, Table Read, and i18n export"
          >
            QA
          </button>
        )}
        <StoryMoreMenu
          storyRel={storyRel}
          hasStory={Boolean(story)}
          hasCheckData={Boolean(hasCheckData)}
          onCreated={(rel, proj) => {
            showToolbarStatus({ ok: true, text: `Created ${rel}` }, 5_000)
            if (onProjectUpdated) onProjectUpdated(proj, rel)
            else onStory(rel)
          }}
          onImported={(rel, proj, note) => {
            showToolbarStatus({ ok: true, text: note }, 5_000)
            if (onProjectUpdated) onProjectUpdated(proj, rel)
            else onStory(rel)
          }}
          onStatus={showToolbarStatus}
          onError={(msg) => showToolbarStatus({ ok: false, text: msg })}
        />
        <button className="btn btn-primary" disabled={!selected} title="Playtest from the selected passage" onClick={() => selected && playFromPassage(selected.name)}>
          ▶ Play
        </button>
      </StoryToolbar>
      {storyError ? (
        <div className="empty-state">
          <h2>This story did not load</h2>
          <pre className="mono">{storyError}</pre>
        </div>
      ) : !story ? (
        <div className="empty-state">
          <p>Loading story…</p>
        </div>
      ) : (
        <div className="story-stage-body">
          <div className={cx("mapview", (selected || qaOpen) && "has-inspector")}>
            <div className="map-col">
              <div className="map-wrap">
                <StoryMap
                  story={story}
                  selectedId={selectedId}
                  onSelect={onSelect}
                  onMoved={onMoved}
                  onCreateMissing={(missingName) => setAddPrefill({ name: missingName, nonce: Date.now() })}
                  focus={focus}
                  onReady={() => setMapReady(true)}
                />
                <MapLegend />
              </div>
              <LintPanel diagnostics={story.diagnostics} story={story} storyRel={storyRel} onPick={goto} onAskAgent={onAskAgent} />
            </div>
            {qaOpen ? (
              <NarrativeQaPanel storyRel={storyRel} story={story} onFocusPassage={goto} onClose={() => setQaOpen(false)} />
            ) : (
              selected && (
                <Inspector
                  key={selected.id}
                  passage={selected}
                  storyRel={storyRel}
                  board={board}
                  onSaved={handleStorySaved}
                  onAskAgent={onAskAgent}
                  onClose={() => onSelect(undefined)}
                />
              )
            )}
          </div>
          {pathsOpen && (
            <div className="story-overlay" role="dialog" aria-label="Paths overlay">
              <div className="story-overlay-head">
                <span className="story-overlay-title">Paths</span>
                <span className="tb-spacer" />
                <button type="button" className="btn" onClick={() => setPathsOpen(false)}>
                  Close Paths
                </button>
              </div>
              <div className="story-overlay-body">
                <PathsView
                  active={false}
                  stories={stories}
                  storyRel={storyRel}
                  onStory={onStory}
                  story={story}
                  selectedId={selectedId}
                  onSelect={(id) => {
                    onSelect(id)
                  }}
                />
              </div>
            </div>
          )}
          {playtestOpen && setPlaySnap && setPlayStartedNonce && (
            <aside className="story-playtest-drawer" aria-label="Playtest drawer">
              <div className="story-overlay-head">
                <span className="story-overlay-title">Playtest</span>
                <span className="tb-spacer" />
                <button type="button" className="icon-btn" onClick={() => setPlaytestOpen(false)} aria-label="Close playtest drawer">
                  ×
                </button>
              </div>
              <div className="story-overlay-body">
                <PlaytestView
                  active={false}
                  stories={stories}
                  storyRel={storyRel}
                  onStory={onStory}
                  story={story}
                  snap={playSnap}
                  setSnap={setPlaySnap}
                  startReq={effectivePlayReq}
                  startedNonce={playStartedNonce}
                  setStartedNonce={setPlayStartedNonce}
                  storyStale={storyStale && playSnap !== null}
                  onEditPassage={(passageId) => {
                    goto(passageId)
                  }}
                />
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  )
}

export function MapLegend() {
  return (
    <div className="legend">
      <span>
        <i className="lg-line" /> choice
      </span>
      <span>
        <i className="lg-line lg-dash" /> has @when
      </span>
      <span>
        <i className="lg-line lg-broken" /> broken link
      </span>
    </div>
  )
}
