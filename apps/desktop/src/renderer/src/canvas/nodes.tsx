import { Handle, type Node, type NodeProps, NodeResizeControl, Position, ResizeControlVariant } from "@xyflow/react"
import { type ReactNode, createContext, memo, useContext, useEffect, useRef, useState } from "react"
import type { WritingTakeView } from "@river/agent"
import type { Mark } from "@river/core"
import type { BoardCard, CardDTO, ConceptJob, ImageSize } from "../../../shared/api"
import { parseUnifiedDiff } from "../components/textDiff"
import { modelLabel } from "../models"
import { cx, errorText, liveClaim } from "../util"
import { type Pt, arrowPath, bounds, markBox, pointsOf, smoothPath, strokesOf } from "./geometry"

export const ME = "you"

export type CardNode = Node<{ dto: CardDTO }, "card">
export type MarkNode = Node<{ mark: Mark }, "mark">
export type BoardNode = CardNode | MarkNode

export interface CanvasActions {
  editText(id: string, text: string): void
  /** An empty caption goes back to what the card shows by default. */
  editCaption(id: string, caption: string): void
  resize(id: string, w: number): void
  /** Read the card from disk again. */
  refresh(id: string): void
  fail(err: unknown): void
  /** Open the review of a job's scripts. */
  review(jobId: string): void
  /** Ask why not, then dismiss a job's whole answer. */
  dismissJob(jobId: string): void
  /** A new answer to the user's replies on the mark: dispatches concept, writing, or asset revise. */
  reviseJob(jobId: string, kind: "concept" | "writing" | "asset"): Promise<void>
  /** Show the runner's log of a job started outside the app. */
  viewLog(jobId: string): void
  /** Cross-view jumps from Canvas cards. */
  openPassage?(story: string, passageId: string): void
  openFrame?(shotId: string, frame?: number): void
  openAssets?(): void
}
export const Actions = createContext<CanvasActions | null>(null)

/** Edges need a handle on both ends; connectors are drawn from the node boxes, so the handles stay invisible. */
function Anchors() {
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} className="anchor" />
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="anchor" />
    </>
  )
}

// ---------- cards ----------

const aspect = (size: ImageSize | undefined) => (size ? { aspectRatio: `${size.w} / ${size.h}` } : undefined)

/** Until it loads, the image keeps the size its header gave, so the card does not change height while images stream in. */
function CardImage({ url, size, alt }: { url: string | undefined; size: ImageSize | undefined; alt: string }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading")
  useEffect(() => setState("loading"), [url])
  if (!url || state === "failed") return <div className="cnode-img-missing" style={aspect(size)}>{state === "failed" ? "Image not found" : "No image yet"}</div>
  return (
    <img
      className="cnode-img"
      src={url}
      alt={alt}
      draggable={false}
      loading="lazy"
      decoding="async"
      style={state === "ok" ? undefined : aspect(size)}
      onLoad={() => setState("ok")}
      onError={() => setState("failed")}
    />
  )
}

/** `fresh`: a note of yours just placed, empty; it opens ready for typing. An agent's empty note does not take focus. */
function NoteBody({ id, text, fresh }: { id: string; text: string; fresh: boolean }) {
  const actions = useContext(Actions)!
  const [editing, setEditing] = useState(fresh)
  const [draft, setDraft] = useState(text)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) setDraft(text)
  }, [text, editing])
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [draft, editing])
  // React Flow keeps a new node hidden until it has measured it, and a hidden textarea cannot take focus.
  useEffect(() => {
    if (!editing) return
    let frame = 0
    let tries = 0
    const focus = () => {
      const el = area.current
      if (!el || document.activeElement === el) return
      el.focus()
      if (document.activeElement !== el && tries++ < 20) frame = requestAnimationFrame(focus)
    }
    focus()
    return () => cancelAnimationFrame(frame)
  }, [editing])
  const finish = () => {
    setEditing(false)
    if (draft !== text) actions.editText(id, draft)
  }
  // Switching view or board, or culling, unmounts the note without a blur: save what was typed.
  const unsaved = useRef<string | null>(null)
  unsaved.current = editing && draft !== text ? draft : null
  useEffect(
    () => () => {
      if (unsaved.current !== null) actions.editText(id, unsaved.current)
    },
    [actions, id],
  )
  if (!editing) {
    return (
      <div className="note-text" onDoubleClick={() => setEditing(true)}>
        {text || <span className="note-empty">Double-click to write</span>}
      </div>
    )
  }
  return (
    <textarea
      ref={area}
      className="note-text note-input nodrag nowheel"
      value={draft}
      placeholder="Write a note…"
      rows={2}
      onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
      onBlur={finish}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
    />
  )
}

type ConceptView = Extract<CardDTO["view"], { kind: "concept" }>

/**
 * Jobs whose answer has a summary note card on the board (a pending note with no label): that note carries the job's
 * actions, so its option cards (concept renders, or a writing job's labelled take notes) do not.
 */
export const AnswerNotes = createContext<ReadonlySet<string>>(new Set())

function useJobAction(cardId: string) {
  const actions = useContext(Actions)!
  const [busy, setBusy] = useState(false)
  const act = (fn: () => Promise<unknown>) => {
    setBusy(true)
    fn()
      .catch(actions.fail)
      .finally(() => {
        setBusy(false)
        actions.refresh(cardId)
      })
  }
  return { busy, act }
}

/** The answer as a whole: what the job is doing, and Review / Accept / Revise / Dismiss. */
function JobBar({ job, cardId }: { job: ConceptJob; cardId: string }) {
  const actions = useContext(Actions)!
  const { busy, act } = useJobAction(cardId)
  const writing = job.kind === "writing"
  const asset = job.kind === "asset"
  const scripts = job.scripts ?? []
  const rendered = scripts.filter((s) => s.render?.ok).length
  const failed = scripts.filter((s) => s.render && !s.render.ok).length
  const takes = job.takes ?? []
  const assets = job.assets ?? []
  const renderedAssets = assets.filter((a) => a.render?.ok).length
  const failedAssets = assets.filter((a) => a.render && !a.render.ok).length
  let line: ReactNode
  switch (job.status) {
    case "queued":
    case "running":
      // A writing job's table read also runs inside "running", after the takes are written.
      line = (
        <p className="job-line is-working">
          {asset ? "✦ Generating image asset options…" : writing ? "✦ The story writer is drafting…" : "✦ The concept artist is drawing…"}
        </p>
      )
      break
    case "approval":
      line = <p className="job-line">✦ {scripts.length > 1 ? `${scripts.length} scripts are` : "A script is"} waiting for you to review</p>
      break
    case "rendering":
      line = writing ? (
        <p className="job-line is-working is-looking">✦ Running table read…</p>
      ) : job.looking ? (
        <p className="job-line is-working is-looking">✦ looking at the renders…</p>
      ) : (
        <p className="job-line is-working">Running the approved scripts in Godot…</p>
      )
      break
    case "answered":
      line = asset ? (
        failedAssets > 0 ? (
          <p className="job-line">{renderedAssets} generated, {failedAssets} failed</p>
        ) : renderedAssets > 1 ? (
          <p className="job-line">{renderedAssets} options: keep what fits</p>
        ) : null
      ) : writing ? (
        takes.length > 0 ? <p className="job-line">{takes.length > 1 ? `${takes.length} takes: keep the one you want` : "One take: keep it, or reply on the mark"}</p> : null
      ) : failed > 0 ? (
        <p className="job-line">{rendered} rendered, {failed} failed to render</p>
      ) : null
      break
    case "failed":
      line = <p className="cnode-missing concept-error nodrag nowheel">{job.error ?? "The job failed."}</p>
      break
    default:
      line = null
  }
  const open = job.status !== "accepted" && job.status !== "dismissed"
  if (!open && !job.revisable) return null
  return (
    <div className="job-bar" data-job-status={job.status}>
      {line}
      <div className="concept-actions">
        {!writing && !asset && job.status === "approval" && (
          <button className="btn btn-primary nodrag" data-action="review" onClick={() => actions.review(job.id)}>
            Review {scripts.length > 1 ? `${scripts.length} scripts` : "script"}
          </button>
        )}
        {job.looking && (
          <button className="btn nodrag" data-action="stop-look" disabled={busy} title="Answer now, with the note as the agent first wrote it" onClick={() => act(() => window.river.jobStopLook(job.id))}>
            Stop looking
          </button>
        )}
        {job.status === "failed" && job.log && (
          <button className="btn nodrag" data-action="view-log" onClick={() => actions.viewLog(job.id)}>
            View log
          </button>
        )}
        {!writing && !asset && job.status === "answered" && rendered > 0 && (
          <button className="btn btn-primary nodrag" data-action="accept" disabled={busy} onClick={() => act(() => window.river.jobAccept(job.id))}>
            {rendered > 1 ? "Accept all" : "Accept"}
          </button>
        )}
        {asset && job.status === "answered" && renderedAssets > 0 && (
          <button className="btn btn-primary nodrag" data-action="accept" disabled={busy} onClick={() => act(() => window.river.assetJobAccept(job.id))}>
            {renderedAssets > 1 ? "Accept all" : "Accept"}
          </button>
        )}
        {job.revisable && (
          <button
            className="btn nodrag"
            data-action="revise"
            disabled={busy}
            title={
              asset
                ? "Regenerate image asset options from your replies on the mark"
                : writing
                  ? "Answer your replies on the mark with new takes"
                  : "Answer your replies on the mark with a new set of options"
            }
            onClick={() => act(() => actions.reviseJob(job.id, asset ? "asset" : writing ? "writing" : "concept"))}
          >
            Revise
          </button>
        )}
        {open && (
          <button className="btn nodrag" data-action="dismiss" disabled={busy} onClick={() => actions.dismissJob(job.id)}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  )
}

/** One option of a job's answer: its own progress, its render or the error Godot gave, and Keep. */
function ConceptBody({ card, view, frame }: { card: BoardCard; view: ConceptView; frame(content: ReactNode): ReactNode }) {
  const notes = useContext(AnswerNotes)
  const { busy, act } = useJobAction(card.id)
  const jobId = card.pending?.jobId
  const image = <CardImage url={view.url} size={view.size} alt={card.caption ?? `Concept ${view.id}`} />
  if (!jobId) return frame(image)
  if (view.missing || !view.job) return <p className="cnode-missing">{view.missing ?? "The job is missing."}</p>
  const job = view.job
  const script = job.scripts?.find((s) => s.variant === card.variant)
  const placeholder = (text: string, working = true) => frame(<div className={cx("concept-wait", working && "is-working")}>{text}</div>)
  // Keeping one option accepts just it; the job's own Accept takes all of them.
  const keepable = job.status === "answered" && script?.render?.ok && card.variant && (job.scripts ?? []).length > 1
  const keep = keepable && (
    <button className="keep-chip nodrag" data-action="keep" disabled={busy} title="Accept only this option" onClick={() => act(() => window.river.jobAccept(job.id, [card.variant!]))}>
      Keep {card.label ?? card.variant!.toUpperCase()}
    </button>
  )
  let body: ReactNode
  if (script?.render && !script.render.ok) {
    body = frame(
      <div className="render-error nodrag nowheel">
        <b>Godot could not render this option</b>
        <pre>{script.render.error}</pre>
      </div>,
    )
  } else
    switch (job.status) {
      case "queued":
      case "running":
        body = placeholder("✦ drawing…")
        break
      case "approval":
        body = placeholder("Waiting for you to review the script", false)
        break
      case "rendering":
        // The job file says which options rendered only once it is answered; while the agent looks, the renders are on disk.
        body = script?.render?.ok || (job.looking && view.url) ? frame(image) : job.looking ? placeholder("No picture", false) : placeholder("Rendering in Godot…")
        break
      case "failed":
        body = placeholder("No render", false)
        break
      default:
        body = frame(
          <>
            {image}
            {keep}
          </>,
        )
    }
  return (
    <div className="concept" data-job-status={job.status} data-variant={card.variant ?? ""}>
      {body}
      {!notes.has(job.id) && <JobBar job={job} cardId={card.id} />}
    </div>
  )
}

type AssetView = Extract<CardDTO["view"], { kind: "asset" }>

/** Generated image asset option (pending job option or accepted asset file), with checkerboard preview & Keep / Save to controls. */
function AssetBody({ card, view, frame }: { card: BoardCard; view: AssetView; frame(content: ReactNode): ReactNode }) {
  const notes = useContext(AnswerNotes)
  const { busy, act } = useJobAction(card.id)
  const [savingTo, setSavingTo] = useState(false)
  const [outPath, setOutPath] = useState("")
  const jobId = card.pending?.jobId
  const image = <CardImage url={view.url} size={view.size} alt={card.caption ?? view.acceptedPath ?? `Asset ${view.id}`} />
  const isTransparent = !card.pending || view.job?.assetSpec?.background !== "opaque"
  const preview = isTransparent ? <div className="asset-checkerboard">{image}</div> : image
  if (!jobId) return frame(preview)
  if (view.missing || !view.job) return <p className="cnode-missing">{view.missing ?? "The job is missing."}</p>
  const job = view.job
  const record = job.assets?.find((a) => a.variant === card.variant)
  const placeholder = (text: string, working = true) => frame(<div className={cx("concept-wait", working && "is-working")}>{text}</div>)
  let body: ReactNode
  if (record?.render && !record.render.ok) {
    body = frame(
      <div className="render-error nodrag nowheel">
        <b>Could not generate this option</b>
        <pre>{record.render.error}</pre>
      </div>,
    )
  } else {
    switch (job.status) {
      case "queued":
      case "running":
        body = view.url ? frame(preview) : placeholder("✦ generating…")
        break
      case "failed":
        body = placeholder("No image", false)
        break
      default: {
        const keepable = job.status === "answered" && record?.render?.ok && card.variant
        body = (
          <>
            {frame(
              <>
                {preview}
                {keepable && (
                  <button
                    className="keep-chip nodrag"
                    data-action="keep"
                    disabled={busy}
                    title="Accept this asset option into your project"
                    onClick={() => act(() => window.river.assetJobAccept(job.id, { variants: [card.variant!] }))}
                  >
                    Keep {card.label ?? card.variant!.toUpperCase()}
                  </button>
                )}
              </>,
            )}
            {keepable && (
              <div className="asset-save-tools">
                <button
                  type="button"
                  className="btn-link nodrag"
                  disabled={busy}
                  onClick={() => setSavingTo((v) => !v)}
                >
                  {savingTo ? "Hide save path" : "Save to…"}
                </button>
                {savingTo && (
                  <form
                    className="asset-save-row nodrag nowheel"
                    onPointerDown={(e) => e.stopPropagation()}
                    onSubmit={(e) => {
                      e.preventDefault()
                      const target = outPath.trim()
                      if (!target) return
                      void act(async () => {
                        await window.river.assetJobAccept(job.id, { variants: [card.variant!], outFile: target })
                        setSavingTo(false)
                      })
                    }}
                  >
                    <input
                      type="text"
                      className="nodrag nowheel"
                      value={outPath}
                      disabled={busy}
                      placeholder={`${job.assetSpec?.targetDir ?? "assets/generated"}/name.png`}
                      onChange={(e) => setOutPath(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                    />
                    <button type="submit" className="btn btn-primary" disabled={busy || !outPath.trim()}>
                      Save
                    </button>
                  </form>
                )}
              </div>
            )}
          </>
        )
      }
    }
  }
  return (
    <div className="concept asset" data-job-status={job.status} data-variant={card.variant ?? ""}>
      {body}
      {!notes.has(job.id) && <JobBar job={job} cardId={card.id} />}
    </div>
  )
}

type NoteView = Extract<CardDTO["view"], { kind: "note" }>

/**
 * A pending note of a job. The unlabelled one is the answer's summary and carries the job's bar; a labelled one is a
 * writing job's take (A, B, C…), with an expandable unified diff + lint viewer and its own Keep button.
 * A take note shows the bar only when there is no summary.
 */
function JobNote({ card, view }: { card: BoardCard; view: NoteView }) {
  const notes = useContext(AnswerNotes)
  const { busy, act } = useJobAction(card.id)
  const [diffOpen, setDiffOpen] = useState(false)
  const [takeState, setTakeState] = useState<{ kind: "idle" } | { kind: "loading" } | { kind: "ready"; take: WritingTakeView } | { kind: "error"; message: string }>({ kind: "idle" })
  const job = view.job
  const isTake = Boolean(card.label) && job?.kind === "writing"
  const variant = isTake ? (card.variant ?? card.label!).toLowerCase() : ""

  useEffect(() => {
    if (!diffOpen || !job || !isTake) return
    let live = true
    setTakeState({ kind: "loading" })
    void window.river.writeJobTakes(job.id).then(
      (views) => {
        if (!live) return
        const found = views.find((v) => v.variant.toLowerCase() === variant)
        if (!found) setTakeState({ kind: "error", message: `Take ${card.label ?? variant.toUpperCase()} was not found on the job branch.` })
        else setTakeState({ kind: "ready", take: found })
      },
      (err) => {
        if (live) setTakeState({ kind: "error", message: errorText(err) })
      },
    )
    return () => {
      live = false
    }
  }, [diffOpen, job?.id, isTake, variant, card.label])

  if (!job) return null
  if (!isTake) return <JobBar job={job} cardId={card.id} />
  const take = job.takes?.find((t) => t.variant === variant)
  const lint = take && (take.lintErrors ?? 0) + (take.lintWarnings ?? 0) > 0 ? `${take.lintErrors ?? 0} lint errors, ${take.lintWarnings ?? 0} warnings` : null
  return (
    <>
      {job.status === "answered" && (
        <>
          <div className="take-actions">
            {lint && <span className={cx("take-lint", (take?.lintErrors ?? 0) > 0 && "has-errors")}>{lint}</span>}
            <button
              type="button"
              className="btn-link take-diff-toggle nodrag"
              data-action="toggle-take-diff"
              aria-expanded={diffOpen}
              onClick={() => setDiffOpen((v) => !v)}
            >
              {diffOpen ? "Hide diff" : "View diff"}
            </button>
            <button className="keep-chip keep-take nodrag" data-action="keep-take" data-variant={variant} disabled={busy} title="Write this take into the story file" onClick={() => act(() => window.river.writeJobAccept(job.id, variant))}>
              Keep {card.label}
            </button>
          </div>
          {diffOpen && (
            <div
              className="take-diff-panel nodrag nowheel"
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              {takeState.kind === "loading" && <p className="take-diff-note">Loading diff…</p>}
              {takeState.kind === "error" && <p className="cnode-missing">{takeState.message}</p>}
              {takeState.kind === "ready" && (
                <>
                  <div className="take-diff-head mono">{takeState.take.storyFile}</div>
                  {takeState.take.error ? (
                    <p className="cnode-missing">{takeState.take.error}</p>
                  ) : takeState.take.diff ? (
                    <pre className="diff take-diff mono">
                      {parseUnifiedDiff(takeState.take.diff).map((line, i) => (
                        <span key={i} className={cx(line.kind === "add" && "d-add", line.kind === "del" && "d-del", line.kind === "hunk" && "d-hunk")}>
                          {line.text + "\n"}
                        </span>
                      ))}
                    </pre>
                  ) : (
                    <p className="take-diff-note">No textual changes to the story file.</p>
                  )}
                  <div className="take-diag-block">
                    {takeState.take.diagnostics.length === 0 ? (
                      <p className="take-diff-note">Lint: no new problems.</p>
                    ) : (
                      <ul className="take-diag-list">
                        {takeState.take.diagnostics.map((d, i) => (
                          <li key={i} className={cx("take-diag-item", `sev-${d.severity}`)}>
                            <span className={cx("sev-dot", `sev-${d.severity}`)} />
                            <span className="mono take-diag-code">{d.code}</span>
                            <span className="take-diag-msg">{d.message}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
      {!notes.has(job.id) && <JobBar job={job} cardId={card.id} />}
    </>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "") || url
  } catch {
    return url
  }
}

/** The line under an image card: the card's own caption, else what the card shows, with the licence for a reference. */
function captionOf(card: BoardCard, view: CardDTO["view"]): ReactNode {
  if (card.caption) return card.caption
  switch (view.kind) {
    case "ref": {
      const from = [card.source?.url && hostOf(card.source.url), card.source?.licence ?? "no licence"].filter(Boolean).join(", ")
      return `${card.source?.title ?? "Reference"} (${from})`
    }
    case "frame":
      return (
        <>
          <span className="mono">{view.shotId}</span>
          {view.frame !== undefined && <span> · frame {view.frame + 1}</span>}
          {view.rev && <span className="mono"> · {view.rev}</span>}
          {view.missing && <span> · {view.missing}</span>}
        </>
      )
    case "concept":
      return <span className="mono">concepts/{view.id}/</span>
    case "asset": {
      const model = view.job?.assetSpec?.model
      const dims = view.size ? `${view.size.w}×${view.size.h}` : null
      return (
        <>
          <span className="mono">{view.acceptedPath ?? view.id}</span>
          {dims && <span> · {dims}</span>}
          {model && <span> · {modelLabel(model)}</span>}
        </>
      )
    }
    default:
      return null
  }
}

/** The caption under an image card. Double-click writes your own; Enter or leaving the field saves it, Escape keeps the old one. */
function Caption({ id, card, view }: { id: string; card: BoardCard; view: CardDTO["view"] }) {
  const actions = useContext(Actions)!
  const [draft, setDraft] = useState<string | null>(null)
  const own = card.caption ?? ""
  // Switching view or board, or culling, unmounts the card without a blur: save what was typed.
  const unsaved = useRef<string | null>(null)
  unsaved.current = draft !== null && draft.trim() !== own ? draft.trim() : null
  useEffect(
    () => () => {
      if (unsaved.current !== null) actions.editCaption(id, unsaved.current)
    },
    [actions, id],
  )
  const shown = captionOf(card, view)
  const editable = !card.pending
  if (draft !== null) {
    const done = (save: boolean) => {
      if (save && unsaved.current !== null) actions.editCaption(id, unsaved.current)
      unsaved.current = null
      setDraft(null)
    }
    return (
      <textarea
        className="cnode-cap cnode-cap-input nodrag nowheel"
        autoFocus
        rows={2}
        value={draft}
        placeholder={typeof shown === "string" ? shown : "Write a caption"}
        aria-label="Caption"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
        onBlur={() => done(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            done(e.key === "Enter")
          }
        }}
      />
    )
  }
  if (!shown) return null
  return (
    <div
      className={cx("cnode-cap", editable && "is-editable")}
      title={editable ? "Double-click to edit the caption" : card.source?.url}
      onDoubleClick={
        editable
          ? (e) => {
              // The card's own double-click opens the lightbox.
              e.stopPropagation()
              setDraft(own)
            }
          : undefined
      }
    >
      {card.madeBy !== ME && <Star by={card.madeBy} />} {shown}
    </div>
  )
}

function Star({ by }: { by: string }) {
  return (
    <span className="star" title={`Made by ${by}`}>
      ✦
    </span>
  )
}

export const CardView = memo(function CardView({ id, data, selected }: NodeProps<CardNode>) {
  const actions = useContext(Actions)!
  const { card, view } = data.dto
  const agent = card.madeBy !== ME
  const pending = Boolean(card.pending)
  const badge = card.label && <span className="cnode-badge">{card.label}</span>
  const frame = (content: ReactNode) => (
    <div className="cnode-frame">
      {content}
      {badge}
    </div>
  )
  let body: ReactNode
  switch (view.kind) {
    case "note":
      body = (
        <>
          {agent && <Star by={card.madeBy} />}
          {card.caption && card.label && <div className="note-caption">{card.caption}</div>}
          <NoteBody id={id} text={card.text ?? ""} fresh={!card.text && !agent && !pending} />
          {view.job && <JobNote card={card} view={view} />}
          {pending && <span className="cnode-pending-tag">pending</span>}
        </>
      )
      break
    case "passage":
      body = (
        <>
          <div className="cnode-passage-body">
            <div className="cnode-title">
              {agent && <Star by={card.madeBy} />} {view.title}
            </div>
            {view.tags.length > 0 && (
              <div className="cnode-tags">
                {view.tags.map((t) => (
                  <span key={t} className="chip">
                    {t}
                  </span>
                ))}
              </div>
            )}
            {view.lines.map((l, i) => (
              <p key={i} className="cnode-line">
                {l}
              </p>
            ))}
            {view.missing && <p className="cnode-missing">{view.missing}</p>}
          </div>
          <div className="cnode-cap cnode-cap-row">
            <span>
              passage · <span className="mono">{view.story.split("/").pop()}</span>
            </span>
            {!view.missing && actions.openPassage && (
              <button
                type="button"
                className="cnode-jump nodrag"
                title="Open this passage in Story map (or double-click card)"
                onClick={(e) => {
                  e.stopPropagation()
                  actions.openPassage?.(view.story, view.passageId)
                }}
              >
                Story map ↗
              </button>
            )}
          </div>
        </>
      )
      break
    default: {
      body = (
        <>
          {view.kind === "concept" ? (
            <ConceptBody card={card} view={view} frame={frame} />
          ) : view.kind === "asset" ? (
            <AssetBody card={card} view={view} frame={frame} />
          ) : (
            frame(<CardImage url={view.url} size={view.size} alt={card.caption ?? card.source?.title ?? view.kind} />)
          )}
          <Caption id={id} card={card} view={view} />
          {!pending && view.kind === "frame" && actions.openFrame && (
            <div className="cnode-jump-bar">
              <button
                type="button"
                className="cnode-jump nodrag"
                data-action="jump-frame"
                title={`Open shot ${view.shotId} in Frames`}
                onClick={(e) => {
                  e.stopPropagation()
                  actions.openFrame?.(view.shotId, view.frame)
                }}
              >
                Open in Frames ↗
              </button>
            </div>
          )}
          {!pending && view.kind === "asset" && actions.openAssets && (
            <div className="cnode-jump-bar">
              <button
                type="button"
                className="cnode-jump nodrag"
                data-action="jump-assets"
                title="Open Asset Studio"
                onClick={(e) => {
                  e.stopPropagation()
                  actions.openAssets?.()
                }}
              >
                Open in Assets ↗
              </button>
            </div>
          )}
        </>
      )
    }
  }
  const imageLike = view.kind === "ref" || view.kind === "frame" || view.kind === "concept" || view.kind === "asset"
  // "cnode-frame" is the image box inside every image card, so a frame card's own class cannot be that.
  return (
    <div className={cx("cnode", card.kind === "frame" ? "cnode-shot" : `cnode-${card.kind}`, imageLike && "cnode-image", agent ? "by-agent" : "by-you", selected && "is-selected", pending && "is-pending")}>
      <Anchors />
      {selected && (
        <NodeResizeControl
          position="right"
          variant={ResizeControlVariant.Line}
          className="cnode-resize"
          minWidth={120}
          maxWidth={1200}
          onResizeEnd={(_e, p) => actions.resize(id, p.width)}
        />
      )}
      {body}
    </div>
  )
})

// ---------- marks ----------

function markD(m: Pick<Mark, "shape" | "path" | "breaks">): string {
  switch (m.shape) {
    case "arrow":
      return arrowPath(m.path)
    case "circle":
      return smoothPath(pointsOf(m.path), true)
    case "pin":
      return ""
    default:
      return strokesOf(m.path, m.breaks)
        .map((s) => smoothPath(s))
        .join("")
  }
}

function PinGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path className="mark-pin" d="M0 0C-2 -6 -8 -10 -8 -16a8 8 0 0 1 16 0C8 -10 2 -6 0 0z" />
      <circle className="mark-pin-dot" cx={0} cy={-16} r={2.6} />
    </g>
  )
}

/** The ink of a mark. `hit` adds a wide invisible stroke (or the pin glyph) that takes the pointer; nothing else does. */
export function MarkShapeView({ m, selected, hit, link }: { m: Pick<Mark, "shape" | "path" | "breaks" | "madeBy">; selected?: boolean; hit?: boolean; link?: boolean }) {
  const cls = cx("mark", m.madeBy === ME ? "by-you" : "by-agent", selected && "is-selected", link && "is-link", hit && "is-hit")
  if (m.shape === "pin") {
    return (
      <g className={cls}>
        <PinGlyph x={m.path[0] ?? 0} y={m.path[1] ?? 0} />
      </g>
    )
  }
  const d = markD(m)
  return (
    <g className={cls}>
      {selected && <path className="mark-halo" d={d} />}
      <path className="mark-ink" d={d} />
      {hit && <path className="mark-hit" d={d} />}
    </g>
  )
}

function statusDotAt(m: Mark): Pt {
  if (m.shape === "pin") return [(m.path[0] ?? 0) + 7, (m.path[1] ?? 0) - 24]
  // On the stroke, at the point nearest the top-right corner of its bounds.
  const b = bounds(m.path)
  let best: Pt = [b.x + b.w, b.y]
  let bestD = Infinity
  for (const [px, py] of pointsOf(m.path)) {
    const d = Math.hypot(px - (b.x + b.w), py - b.y)
    if (d < bestD) {
      bestD = d
      best = [px, py]
    }
  }
  return best
}

/** A mark is a node whose box is its bounds; the box lets the pointer through to the cards under it, only the ink is hit. */
export const MarkView = memo(function MarkView({ data, selected }: NodeProps<MarkNode>) {
  const m = data.mark
  const b = markBox(m.shape, m.path)
  const [dx, dy] = statusDotAt(m)
  const claim = liveClaim(m)
  return (
    <>
      <Anchors />
      <svg className={cx("mark-svg", m.status === "dismissed" && "is-dismissed")} width={b.w} height={b.h} viewBox={`${b.x} ${b.y} ${b.w} ${b.h}`} data-mark={m.id}>
        <MarkShapeView m={m} selected={selected} hit />
        <circle className={cx("mark-dot", `ms-${m.status}`)} cx={dx} cy={dy} r={4} />
        {claim && (
          <text className="mark-claim-badge" x={dx + 8} y={dy + 3.5}>
            ✦ {claim}
          </text>
        )}
      </svg>
    </>
  )
})

export function markNode(m: Mark, prev: BoardNode | undefined): MarkNode {
  if (prev?.type === "mark" && prev.data.mark === m) return prev
  const b = markBox(m.shape, m.path)
  return {
    id: m.id,
    type: "mark",
    position: { x: b.x, y: b.y },
    width: b.w,
    height: b.h,
    data: { mark: m },
    selected: prev?.selected ?? false,
    zIndex: 1,
    style: { pointerEvents: "none" },
  }
}

export function cardNode(dto: CardDTO, prev: BoardNode | undefined): CardNode {
  if (prev?.type === "card" && prev.data.dto === dto) return prev
  const n: CardNode = {
    id: dto.card.id,
    type: "card",
    position: { x: dto.card.x, y: dto.card.y },
    width: dto.card.w,
    data: { dto },
    selected: prev?.selected ?? false,
  }
  if (prev?.measured && prev.width === dto.card.w) n.measured = prev.measured
  return n
}
