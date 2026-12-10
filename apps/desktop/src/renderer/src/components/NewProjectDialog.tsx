import { useEffect, useRef, useState } from "react"
import type { InitTemplate } from "@river/core"
import type { ProjectInfo } from "../../../shared/api"
import { projectSlug } from "../../../shared/stateSchema"
import { cx, errorText } from "../util"

const TEMPLATES: { id: InitTemplate; label: string; badge: string; desc: string }[] = [
  {
    id: "godot-2d",
    label: "Godot 4 (2D)",
    badge: "Engine + Runtime",
    desc: "Godot 4 project wired to RiverStory & RiverRunner, official addons/river runtime, starter story, state schema, and title shot.",
  },
  {
    id: "web-canvas",
    label: "Web Canvas (HTML5)",
    badge: "Zero-Install",
    desc: "HTML5 Canvas + JS game reading exported story JSON with keyboard/click choices and live HUD state.",
  },
  {
    id: "story-only",
    label: "Story Only",
    badge: "Narrative",
    desc: "Minimal Twee 3 story, state schema, brief, and narrative voice docs without a game engine.",
  },
]

export function NewProjectDialog(props: {
  onCreated(project: ProjectInfo): void
  onClose(): void
}) {
  const { onCreated, onClose } = props
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState("")
  const [template, setTemplate] = useState<InitTemplate>("godot-2d")
  const [parentDir, setParentDir] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const slug = projectSlug(name, "my-game")
  const previewPath = parentDir.trim()
    ? `${parentDir.trim().replace(/[\\/]+$/, "")}/${slug}`
    : `<choose folder>/${slug}`

  const browse = async () => {
    try {
      const picked = await window.river.pickDirectory("Choose parent folder for your new game project")
      if (picked) {
        setParentDir(picked)
        setErr(null)
      }
    } catch (e) {
      setErr(errorText(e))
    }
  }

  const create = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setErr("Enter a project name.")
      return
    }
    setBusy(true)
    setErr(null)
    try {
      const info = await window.river.initProject({
        name: trimmed,
        template,
        ...(parentDir.trim() ? { parentDir: parentDir.trim() } : {}),
      })
      if (!info) {
        setBusy(false)
        return
      }
      onCreated(info)
      onClose()
    } catch (e) {
      setErr(errorText(e))
      setBusy(false)
    }
  }

  return (
    <dialog ref={ref} className="dialog new-project-dialog" onClose={onClose} onCancel={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <header className="dialog-head">
          <h2>New Game Project</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <label className="field">
          <span>Project name</span>
          <input
            autoFocus
            type="text"
            value={name}
            disabled={busy}
            placeholder="Lantern Gate"
            onChange={(e) => {
              setName(e.target.value)
              setErr(null)
            }}
          />
        </label>

        <fieldset className="field template-fieldset">
          <legend>Template</legend>
          <div className="template-grid">
            {TEMPLATES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={cx("template-card", template === t.id && "is-on")}
                disabled={busy}
                onClick={() => setTemplate(t.id)}
              >
                <div className="template-card-head">
                  <strong>{t.label}</strong>
                  <span className="chip">{t.badge}</span>
                </div>
                <span className="template-card-desc">{t.desc}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <div className="field">
          <span>Parent folder</span>
          <div className="dir-pick-row">
            <input
              type="text"
              className="mono"
              value={parentDir}
              disabled={busy}
              placeholder="Click Browse… or leave blank to pick on Create"
              onChange={(e) => {
                setParentDir(e.target.value)
                setErr(null)
              }}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => void browse()}>
              Browse…
            </button>
          </div>
          <span className="dialog-note mono">Creates: {previewPath}</span>
        </div>

        {err && <p className="err-note">{err}</p>}

        <footer className="dialog-foot">
          <span className="tb-spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
