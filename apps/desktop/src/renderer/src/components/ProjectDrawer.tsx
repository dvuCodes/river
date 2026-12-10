import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { GodotProjectInspection } from "@river/adapter-godot"
import type { Checkpoint, StateSchema, VarDecl } from "@river/core"
import type { GodotCheckCombinedDTO, ProjectDocsDTO, ProjectInfo } from "../../../shared/api"
import { validateStateSchema } from "../../../shared/stateSchema"
import { cx, errorText, shortTime } from "../util"

type DrawerTab = "docs" | "schema" | "engine" | "checkpoints"
type VarType = VarDecl["type"]

interface SchemaRow {
  id: string
  name: string
  type: VarType
  min: string
  max: string
  initial: string
  values: string
  engine: boolean
}

const VAR_TYPES: readonly VarType[] = ["int", "number", "bool", "enum", "string", "set"]

function schemaToRows(schema: StateSchema): SchemaRow[] {
  return Object.entries(schema).map(([name, decl], idx) => ({
    id: `row_${idx}_${name}`,
    name,
    type: decl.type,
    min: "min" in decl && decl.min !== undefined ? String(decl.min) : "",
    max: "max" in decl && decl.max !== undefined ? String(decl.max) : "",
    initial:
      decl.type === "bool"
        ? String(decl.initial ?? false)
        : decl.type === "set"
          ? (decl.initial ?? []).join(", ")
          : decl.initial !== undefined
            ? String(decl.initial)
            : "",
    values: decl.type === "enum" ? decl.values.join(", ") : "",
    engine: Boolean(decl.engine),
  }))
}

function parseOptionalNumber(raw: string, isInt: boolean): number | undefined | "invalid" {
  const t = raw.trim()
  if (!t) return undefined
  const n = Number(t)
  if (!Number.isFinite(n)) return "invalid"
  if (isInt && !Number.isInteger(n)) return "invalid"
  return n
}

function rowsToSchema(rows: readonly SchemaRow[]): { ok: true; schema: StateSchema } | { ok: false; errors: string[] } {
  const raw: Record<string, unknown> = {}
  const errors: string[] = []
  const seen = new Set<string>()

  for (const r of rows) {
    const name = r.name.trim()
    if (!name) {
      errors.push("Every variable must have a name.")
      continue
    }
    if (seen.has(name)) {
      errors.push(`Duplicate variable name "${name}".`)
      continue
    }
    seen.add(name)

    const base = r.engine ? { engine: true } : {}
    if (r.type === "number" || r.type === "int") {
      const isInt = r.type === "int"
      const min = parseOptionalNumber(r.min, isInt)
      const max = parseOptionalNumber(r.max, isInt)
      const initial = parseOptionalNumber(r.initial, isInt)
      if (min === "invalid") errors.push(`Variable "${name}": min must be a valid ${r.type}.`)
      if (max === "invalid") errors.push(`Variable "${name}": max must be a valid ${r.type}.`)
      if (initial === "invalid") errors.push(`Variable "${name}": initial must be a valid ${r.type}.`)
      if (min !== "invalid" && max !== "invalid" && initial !== "invalid") {
        raw[name] = {
          type: r.type,
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(initial !== undefined ? { initial } : {}),
          ...base,
        }
      }
    } else if (r.type === "bool") {
      raw[name] = { type: "bool", initial: r.initial === "true", ...base }
    } else if (r.type === "enum") {
      const values = [...new Set(r.values.split(",").map((s) => s.trim()).filter(Boolean))]
      const initial = r.initial.trim()
      raw[name] = {
        type: "enum",
        values,
        ...(initial ? { initial } : {}),
        ...base,
      }
    } else if (r.type === "string") {
      raw[name] = {
        type: "string",
        ...(r.initial !== "" ? { initial: r.initial } : {}),
        ...base,
      }
    } else if (r.type === "set") {
      const items = [...new Set(r.initial.split(",").map((s) => s.trim()).filter(Boolean))].sort()
      raw[name] = {
        type: "set",
        ...(items.length > 0 ? { initial: items } : {}),
        ...base,
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return validateStateSchema(raw)
}

export function ProjectDrawer(props: {
  project: ProjectInfo
  initialTab?: DrawerTab
  onSchemaSaved(): void
  onRestored(): void
  onClose(): void
}) {
  const { project, initialTab = "docs", onSchemaSaved, onRestored, onClose } = props
  const ref = useRef<HTMLDialogElement>(null)
  const [tab, setTab] = useState<DrawerTab>(initialTab)

  // Brief & Voice + Schema state
  const [docs, setDocs] = useState<ProjectDocsDTO | null>(null)
  const [docKind, setDocKind] = useState<"brief" | "voice">("brief")
  const [briefDraft, setBriefDraft] = useState("")
  const [voiceDraft, setVoiceDraft] = useState("")
  const [docBusy, setDocBusy] = useState(false)
  const [docStatus, setDocStatus] = useState<{ ok: boolean; text: string } | null>(null)

  const [rows, setRows] = useState<SchemaRow[]>([])
  const [schemaBusy, setSchemaBusy] = useState(false)
  const [schemaStatus, setSchemaStatus] = useState<{ ok: boolean; text: string } | null>(null)

  // Godot engine state
  const [godotBusy, setGodotBusy] = useState<string | null>(null)
  const [godotNote, setGodotNote] = useState<string | null>(null)
  const [godotErr, setGodotErr] = useState<string | null>(null)
  const [installedFiles, setInstalledFiles] = useState<string[] | null>(null)
  const [checkResult, setCheckResult] = useState<GodotCheckCombinedDTO | null>(null)
  const [inspection, setInspection] = useState<GodotProjectInspection | null>(null)

  // Checkpoints state
  const [checkpoints, setCheckpoints] = useState<Checkpoint[] | null>(null)
  const [cpErr, setCpErr] = useState<string | null>(null)
  const [cpNote, setCpNote] = useState<string | null>(null)
  const [cpBusy, setCpBusy] = useState(false)
  const [confirmRestoreRef, setConfirmRestoreRef] = useState<string | null>(null)
  const [keepCount, setKeepCount] = useState("10")

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const loadDocs = useCallback(async () => {
    try {
      const d = await window.river.readProjectDocs()
      setDocs(d)
      setBriefDraft(d.brief)
      setVoiceDraft(d.voice)
      setRows(schemaToRows(d.schema))
    } catch (e) {
      setDocStatus({ ok: false, text: errorText(e) })
    }
  }, [])

  const loadCheckpoints = useCallback(async () => {
    setCpBusy(true)
    setCpErr(null)
    try {
      setCheckpoints(await window.river.listCheckpoints())
    } catch (e) {
      setCheckpoints([])
      setCpErr(errorText(e))
    } finally {
      setCpBusy(false)
    }
  }, [])

  useEffect(() => {
    void loadDocs()
  }, [loadDocs])

  useEffect(() => {
    if (tab === "checkpoints" && checkpoints === null && !cpBusy) {
      void loadCheckpoints()
    }
  }, [tab, checkpoints, cpBusy, loadCheckpoints])

  const briefDirty = docs !== null && briefDraft !== docs.brief
  const voiceDirty = docs !== null && voiceDraft !== docs.voice
  const activeDirty = docKind === "brief" ? briefDirty : voiceDirty

  const saveActiveDoc = async () => {
    setDocBusy(true)
    setDocStatus(null)
    try {
      const text = docKind === "brief" ? briefDraft : voiceDraft
      await window.river.saveProjectDoc(docKind, text)
      setDocs((cur) =>
        cur
          ? docKind === "brief"
            ? { ...cur, brief: text, briefExists: true }
            : { ...cur, voice: text, voiceExists: true }
          : cur,
      )
      setDocStatus({ ok: true, text: `Saved ${docKind === "brief" ? ".river/brief.md" : ".river/voice.md"}.` })
    } catch (e) {
      setDocStatus({ ok: false, text: errorText(e) })
    } finally {
      setDocBusy(false)
    }
  }

  const builtSchema = useMemo(() => rowsToSchema(rows), [rows])

  const addVarRow = () => {
    let n = rows.length + 1
    while (rows.some((r) => r.name === `var_${n}`)) n++
    setRows((cur) => [
      ...cur,
      {
        id: `row_${Date.now()}_${n}`,
        name: `var_${n}`,
        type: "int",
        min: "0",
        max: "100",
        initial: "0",
        values: "",
        engine: false,
      },
    ])
    setSchemaStatus(null)
  }

  const updateRow = (id: string, patch: Partial<SchemaRow>) => {
    setRows((cur) =>
      cur.map((r) => {
        if (r.id !== id) return r
        const next = { ...r, ...patch }
        if (patch.type && patch.type !== r.type) {
          if (patch.type === "bool") {
            next.initial = "false"
            next.min = ""
            next.max = ""
            next.values = ""
          } else if (patch.type === "enum") {
            next.values = next.values || "low, medium, high"
            next.initial = next.values.split(",")[0]?.trim() ?? ""
            next.min = ""
            next.max = ""
          } else if (patch.type === "string" || patch.type === "set") {
            next.initial = ""
            next.min = ""
            next.max = ""
            next.values = ""
          } else {
            next.initial = "0"
            next.min = ""
            next.max = ""
            next.values = ""
          }
        }
        return next
      }),
    )
    setSchemaStatus(null)
  }

  const saveSchema = async () => {
    if (!builtSchema.ok) {
      setSchemaStatus({ ok: false, text: builtSchema.errors.join("\n") })
      return
    }
    setSchemaBusy(true)
    setSchemaStatus(null)
    try {
      const saved = await window.river.saveStateSchema(builtSchema.schema)
      setDocs((cur) => (cur ? { ...cur, schema: saved } : cur))
      setRows(schemaToRows(saved))
      setSchemaStatus({ ok: true, text: `Saved ${docs?.stateFile ?? "stories/state.json"}.` })
      onSchemaSaved()
    } catch (e) {
      setSchemaStatus({ ok: false, text: errorText(e) })
    } finally {
      setSchemaBusy(false)
    }
  }

  const runInstallRuntime = async () => {
    setGodotBusy("install")
    setGodotErr(null)
    setGodotNote(null)
    try {
      const res = await window.river.godotInstallRuntime()
      setInstalledFiles(res.files)
      setGodotNote(`Installed ${res.files.length} Godot 4 runtime addon file${res.files.length === 1 ? "" : "s"} into addons/river/.`)
    } catch (e) {
      setGodotErr(errorText(e))
    } finally {
      setGodotBusy(null)
    }
  }

  const runGodotCheck = async () => {
    setGodotBusy("check")
    setGodotErr(null)
    setGodotNote(null)
    try {
      const res = await window.river.godotCheck()
      setCheckResult(res)
    } catch (e) {
      setGodotErr(errorText(e))
    } finally {
      setGodotBusy(null)
    }
  }

  const runGodotInspect = async () => {
    setGodotBusy("inspect")
    setGodotErr(null)
    setGodotNote(null)
    try {
      const res = await window.river.godotInspect()
      setInspection(res)
    } catch (e) {
      setGodotErr(errorText(e))
    } finally {
      setGodotBusy(null)
    }
  }

  const runGodotOpen = async (mode: "editor" | "play") => {
    setGodotBusy(`open-${mode}`)
    setGodotErr(null)
    setGodotNote(null)
    try {
      const res = await window.river.godotOpen(mode)
      setGodotNote(`Launched Godot ${mode} (${res.bin}).`)
    } catch (e) {
      setGodotErr(errorText(e))
    } finally {
      setGodotBusy(null)
    }
  }

  const restoreCp = async (cpRef: string) => {
    setCpBusy(true)
    setCpErr(null)
    setCpNote(null)
    try {
      await window.river.restoreCheckpoint(cpRef)
      setConfirmRestoreRef(null)
      setCpNote(`Restored working tree to ${cpRef}. (.river/ data was preserved.)`)
      onRestored()
    } catch (e) {
      setCpErr(errorText(e))
    } finally {
      setCpBusy(false)
    }
  }

  const pruneCp = async () => {
    const keep = Number(keepCount)
    if (!Number.isInteger(keep) || keep < 0) {
      setCpErr("Keep count must be a whole number (0 or more).")
      return
    }
    setCpBusy(true)
    setCpErr(null)
    setCpNote(null)
    try {
      const res = await window.river.pruneCheckpoints(keep)
      setCheckpoints(res.remaining)
      setCpNote(
        res.pruned.length === 0
          ? `Nothing pruned (${res.remaining.length} checkpoint${res.remaining.length === 1 ? "" : "s"} kept).`
          : `Pruned ${res.pruned.length} older checkpoint${res.pruned.length === 1 ? "" : "s"}; ${res.remaining.length} remaining.`,
      )
    } catch (e) {
      setCpErr(errorText(e))
    } finally {
      setCpBusy(false)
    }
  }

  return (
    <dialog ref={ref} className="dialog project-drawer" onClose={onClose} onCancel={onClose}>
      <div className="drawer-shell">
        <header className="dialog-head drawer-head">
          <div className="drawer-title-col">
            <h2>{project.name}</h2>
            <span className="mono sec-hint">{project.root}</span>
          </div>
          <div className="seg" role="tablist" aria-label="Project sections">
            <button type="button" role="tab" aria-selected={tab === "docs"} className={cx("seg-btn", tab === "docs" && "is-on")} onClick={() => setTab("docs")}>
              Brief &amp; Voice{briefDirty || voiceDirty ? " •" : ""}
            </button>
            <button type="button" role="tab" aria-selected={tab === "schema"} className={cx("seg-btn", tab === "schema" && "is-on")} onClick={() => setTab("schema")}>
              State Schema
            </button>
            <button type="button" role="tab" aria-selected={tab === "engine"} className={cx("seg-btn", tab === "engine" && "is-on")} onClick={() => setTab("engine")}>
              Engine (Godot)
            </button>
            <button type="button" role="tab" aria-selected={tab === "checkpoints"} className={cx("seg-btn", tab === "checkpoints" && "is-on")} onClick={() => setTab("checkpoints")}>
              Checkpoints
            </button>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="drawer-body">
          {tab === "docs" && (
            <div className="drawer-panel">
              <div className="drawer-subbar">
                <div className="seg" role="tablist" aria-label="Project documents">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docKind === "brief"}
                    className={cx("seg-btn", docKind === "brief" && "is-on")}
                    onClick={() => {
                      setDocKind("brief")
                      setDocStatus(null)
                    }}
                  >
                    .river/brief.md{briefDirty ? " •" : ""}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docKind === "voice"}
                    className={cx("seg-btn", docKind === "voice" && "is-on")}
                    onClick={() => {
                      setDocKind("voice")
                      setDocStatus(null)
                    }}
                  >
                    .river/voice.md{voiceDirty ? " •" : ""}
                  </button>
                </div>
                <span className="sec-hint">
                  {docKind === "brief"
                    ? "Premise, visual direction, and art constraints sent to agents."
                    : "Tone, dialogue voice, and lines that landed or were cut."}
                </span>
              </div>
              <textarea
                className="drawer-doc-editor mono"
                value={docKind === "brief" ? briefDraft : voiceDraft}
                spellCheck={false}
                placeholder={docKind === "brief" ? "# Project Brief\n\nDescribe the premise, visual direction, and guardrails…" : "# Narrative Voice\n\nDescribe tone, pacing, and character voices…"}
                onChange={(e) => {
                  if (docKind === "brief") setBriefDraft(e.target.value)
                  else setVoiceDraft(e.target.value)
                  setDocStatus(null)
                }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "s") {
                    e.preventDefault()
                    if (activeDirty && !docBusy) void saveActiveDoc()
                  }
                }}
              />
              <footer className="drawer-foot">
                {docStatus ? (
                  <span className={docStatus.ok ? "ok-note" : "err-note"}>{docStatus.text}</span>
                ) : (
                  <span className="sec-hint">{activeDirty ? "Unsaved changes · Ctrl+S" : "Up to date"}</span>
                )}
                <span className="tb-spacer" />
                <button
                  type="button"
                  className="btn"
                  disabled={!activeDirty || docBusy}
                  onClick={() => {
                    if (!docs) return
                    if (docKind === "brief") setBriefDraft(docs.brief)
                    else setVoiceDraft(docs.voice)
                    setDocStatus(null)
                  }}
                >
                  Revert
                </button>
                <button type="button" className="btn btn-primary" disabled={!activeDirty || docBusy} onClick={() => void saveActiveDoc()}>
                  {docBusy ? "Saving…" : "Save"}
                </button>
              </footer>
            </div>
          )}

          {tab === "schema" && (
            <div className="drawer-panel">
              <div className="drawer-subbar">
                <span className="mono sec-hint">{docs?.stateFile ?? "stories/state.json"}</span>
                <span className="sec-hint">
                  {rows.length} variable{rows.length === 1 ? "" : "s"} · validated before atomic write
                </span>
                <span className="tb-spacer" />
                <button type="button" className="btn" onClick={addVarRow}>
                  + Add variable
                </button>
              </div>
              <div className="schema-list">
                {rows.length === 0 ? (
                  <p className="empty-note">No state variables declared yet. Click "+ Add variable" to define game state.</p>
                ) : (
                  rows.map((row) => {
                    const enumOptions = row.values
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)
                    return (
                      <div key={row.id} className="schema-row">
                        <input
                          className="mono schema-name"
                          value={row.name}
                          aria-label="Variable name"
                          placeholder="variable_name"
                          onChange={(e) => updateRow(row.id, { name: e.target.value })}
                        />
                        <select
                          className="schema-type"
                          value={row.type}
                          aria-label="Variable type"
                          onChange={(e) => updateRow(row.id, { type: e.target.value as VarType })}
                        >
                          {VAR_TYPES.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                        <div className="schema-params">
                          {(row.type === "int" || row.type === "number") && (
                            <>
                              <label className="schema-mini">
                                <span>min</span>
                                <input className="mono" value={row.min} placeholder="−∞" onChange={(e) => updateRow(row.id, { min: e.target.value })} />
                              </label>
                              <label className="schema-mini">
                                <span>max</span>
                                <input className="mono" value={row.max} placeholder="∞" onChange={(e) => updateRow(row.id, { max: e.target.value })} />
                              </label>
                              <label className="schema-mini">
                                <span>initial</span>
                                <input className="mono" value={row.initial} placeholder="0" onChange={(e) => updateRow(row.id, { initial: e.target.value })} />
                              </label>
                            </>
                          )}
                          {row.type === "bool" && (
                            <label className="schema-mini">
                              <span>initial</span>
                              <select value={row.initial === "true" ? "true" : "false"} onChange={(e) => updateRow(row.id, { initial: e.target.value })}>
                                <option value="false">false</option>
                                <option value="true">true</option>
                              </select>
                            </label>
                          )}
                          {row.type === "enum" && (
                            <>
                              <label className="schema-mini schema-wide">
                                <span>values</span>
                                <input
                                  className="mono"
                                  value={row.values}
                                  placeholder="a, b, c"
                                  onChange={(e) => updateRow(row.id, { values: e.target.value })}
                                />
                              </label>
                              <label className="schema-mini">
                                <span>initial</span>
                                <select value={row.initial} onChange={(e) => updateRow(row.id, { initial: e.target.value })}>
                                  <option value="">(first)</option>
                                  {enumOptions.map((v) => (
                                    <option key={v} value={v}>
                                      {v}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </>
                          )}
                          {row.type === "string" && (
                            <label className="schema-mini schema-wide">
                              <span>initial</span>
                              <input className="mono" value={row.initial} placeholder='""' onChange={(e) => updateRow(row.id, { initial: e.target.value })} />
                            </label>
                          )}
                          {row.type === "set" && (
                            <label className="schema-mini schema-wide">
                              <span>initial items</span>
                              <input
                                className="mono"
                                value={row.initial}
                                placeholder="tag1, tag2"
                                onChange={(e) => updateRow(row.id, { initial: e.target.value })}
                              />
                            </label>
                          )}
                        </div>
                        <label className="schema-engine" title="Engine-owned variable (changed by game engine outside story passages)">
                          <input type="checkbox" checked={row.engine} onChange={(e) => updateRow(row.id, { engine: e.target.checked })} />
                          <span>engine</span>
                        </label>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Delete variable"
                          aria-label={`Delete ${row.name}`}
                          onClick={() => {
                            setRows((cur) => cur.filter((x) => x.id !== row.id))
                            setSchemaStatus(null)
                          }}
                        >
                          ×
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
              {!builtSchema.ok && <p className="err-note">{builtSchema.errors.join("\n")}</p>}
              <footer className="drawer-foot">
                {schemaStatus && <span className={schemaStatus.ok ? "ok-note" : "err-note"}>{schemaStatus.text}</span>}
                <span className="tb-spacer" />
                <button
                  type="button"
                  className="btn"
                  disabled={schemaBusy || !docs}
                  onClick={() => {
                    if (docs) setRows(schemaToRows(docs.schema))
                    setSchemaStatus(null)
                  }}
                >
                  Reset
                </button>
                <button type="button" className="btn btn-primary" disabled={schemaBusy || !builtSchema.ok} onClick={() => void saveSchema()}>
                  {schemaBusy ? "Saving…" : "Save schema"}
                </button>
              </footer>
            </div>
          )}

          {tab === "engine" && (
            <div className="drawer-panel drawer-scroll">
              <div className="engine-actions">
                <button type="button" className="btn" disabled={godotBusy !== null} onClick={() => void runInstallRuntime()}>
                  {godotBusy === "install" ? "Installing…" : "Install Godot 4 Runtime Addon"}
                </button>
                <button type="button" className="btn" disabled={godotBusy !== null} onClick={() => void runGodotCheck()}>
                  {godotBusy === "check" ? "Checking…" : "Check GDScript & Tables"}
                </button>
                <button type="button" className="btn" disabled={godotBusy !== null} onClick={() => void runGodotInspect()}>
                  {godotBusy === "inspect" ? "Inspecting…" : "Inspect Godot Project"}
                </button>
                <span className="tb-spacer" />
                <button type="button" className="btn btn-primary" disabled={godotBusy !== null} onClick={() => void runGodotOpen("editor")}>
                  {godotBusy === "open-editor" ? "Opening…" : "Open in Godot"}
                </button>
                <button type="button" className="btn" disabled={godotBusy !== null} onClick={() => void runGodotOpen("play")}>
                  {godotBusy === "open-play" ? "Launching…" : "Run in Godot"}
                </button>
              </div>
              <p className="sec-hint">
                Configured engine: <span className="mono">{project.engine}</span>. Opening or checking GDScript uses{" "}
                <span className="mono">adapter.godot.bin</span> in <span className="mono">river.json</span> or <span className="mono">GODOT_BIN</span>.
              </p>

              {godotErr && <div className="banner banner-err drawer-banner">{godotErr}</div>}
              {godotNote && <div className="ok-note">{godotNote}</div>}

              {installedFiles && (
                <section className="drawer-card">
                  <h4>Installed Runtime Addon ({installedFiles.length} files)</h4>
                  <ul className="mono drawer-file-list">
                    {installedFiles.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </section>
              )}

              {checkResult && (
                <section className="drawer-card">
                  <div className="drawer-card-head">
                    <h4>GDScript &amp; Data Table Diagnostics</h4>
                    <span className={cx("check-verdict", checkResult.ok ? "is-pass" : "is-fail")}>
                      {checkResult.ok ? "Passed" : "Issues found"}
                    </span>
                    <span className="sec-hint mono">{checkResult.checkedScripts.length} scripts checked</span>
                  </div>
                  {!checkResult.godotAvailable && checkResult.godotError && (
                    <p className="err-note">{checkResult.godotError}</p>
                  )}
                  {checkResult.godotDiagnostics.length === 0 && checkResult.godotAvailable && (
                    <p className="ok-note">GDScript check passed with 0 diagnostics.</p>
                  )}
                  {checkResult.godotDiagnostics.length > 0 && (
                    <ul className="diag-table">
                      {checkResult.godotDiagnostics.map((d, i) => (
                        <li key={i} className="diag-row">
                          <span className={cx("sev-dot", d.severity === "error" ? "sev-error" : "sev-warn")} />
                          <span className="mono diag-loc">
                            {d.file}:{d.line}
                            {d.column !== undefined ? `:${d.column}` : ""}
                          </span>
                          <span>{d.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {checkResult.tableDiagnostics.length === 0 ? (
                    <p className="ok-note">Data tables validated with 0 errors.</p>
                  ) : (
                    <ul className="diag-table">
                      {checkResult.tableDiagnostics.map((d, i) => (
                        <li key={i} className="diag-row">
                          <span className={cx("sev-dot", `sev-${d.severity}`)} />
                          <span className="mono diag-loc">
                            {d.span ? `${d.span.file}:${d.span.line}` : d.code}
                          </span>
                          <span>{d.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {inspection && (
                <section className="drawer-card">
                  <div className="drawer-card-head">
                    <h4>Godot Project Inspection</h4>
                    {inspection.applicationName && <span className="chip">{inspection.applicationName}</span>}
                    {inspection.viewportWidth && inspection.viewportHeight && (
                      <span className="chip mono">
                        {inspection.viewportWidth}×{inspection.viewportHeight}
                      </span>
                    )}
                    {inspection.mainScene && <span className="sec-hint mono">main: {inspection.mainScene}</span>}
                  </div>

                  <div className="inspect-grid">
                    <div>
                      <h5>Autoloads ({inspection.autoloads.length})</h5>
                      {inspection.autoloads.length === 0 ? (
                        <p className="empty-note">None</p>
                      ) : (
                        <ul className="inspect-list mono">
                          {inspection.autoloads.map((a) => (
                            <li key={a.name}>
                              <strong>{a.name}</strong> → {a.path}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <h5>InputMap Actions ({inspection.inputActions.length})</h5>
                      {inspection.inputActions.length === 0 ? (
                        <p className="empty-note">None</p>
                      ) : (
                        <div className="chip-wrap">
                          {inspection.inputActions.map((act) => (
                            <span key={act} className="chip mono">
                              {act}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <h5>Scenes ({inspection.scenes.length}) · Scripts ({inspection.scripts.length}) · Resources ({inspection.resources.length})</h5>
                  {inspection.scenes.length === 0 ? (
                    <p className="empty-note">No .tscn scene files found.</p>
                  ) : (
                    <ul className="inspect-list mono">
                      {inspection.scenes.map((sc) => (
                        <li key={sc.path}>
                          <strong>{sc.path}</strong> · {sc.nodes.length} node{sc.nodes.length === 1 ? "" : "s"}
                          {sc.connections.length > 0 ? ` · ${sc.connections.length} signal${sc.connections.length === 1 ? "" : "s"}` : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          )}

          {tab === "checkpoints" && (
            <div className="drawer-panel drawer-scroll">
              <div className="drawer-subbar">
                <button type="button" className="btn" disabled={cpBusy} onClick={() => void loadCheckpoints()}>
                  {cpBusy ? "Loading…" : "Refresh"}
                </button>
                <span className="sec-hint">
                  {checkpoints ? `${checkpoints.length} checkpoint${checkpoints.length === 1 ? "" : "s"}` : ""}
                </span>
                <span className="tb-spacer" />
                <label className="tb-field">
                  <span className="tb-label">Keep newest</span>
                  <input
                    className="mono cp-keep-input"
                    type="number"
                    min={0}
                    value={keepCount}
                    onChange={(e) => setKeepCount(e.target.value)}
                  />
                </label>
                <button type="button" className="btn" disabled={cpBusy || !checkpoints || checkpoints.length === 0} onClick={() => void pruneCp()}>
                  Prune older
                </button>
              </div>
              {cpErr && <div className="banner banner-err drawer-banner">{cpErr}</div>}
              {cpNote && <p className="ok-note">{cpNote}</p>}
              <ul className="cp-list">
                {checkpoints && checkpoints.length === 0 && !cpErr && (
                  <li className="empty-note">No git checkpoints yet. River creates checkpoints automatically before agent turns.</li>
                )}
                {checkpoints?.map((cp) => (
                  <li key={cp.ref} className="cp-row">
                    <div className="cp-main">
                      <span className="cp-label">{cp.label || "(untitled checkpoint)"}</span>
                      <span className="mono sec-hint">
                        {cp.ref} · {cp.sha.slice(0, 8)} · {shortTime(cp.at)}
                      </span>
                    </div>
                    {confirmRestoreRef === cp.ref ? (
                      <div className="cp-actions">
                        <span className="sec-hint">Restore game files?</span>
                        <button type="button" className="btn" disabled={cpBusy} onClick={() => setConfirmRestoreRef(null)}>
                          Cancel
                        </button>
                        <button type="button" className="btn btn-danger" disabled={cpBusy} onClick={() => void restoreCp(cp.ref)}>
                          Confirm restore
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="btn" disabled={cpBusy} onClick={() => setConfirmRestoreRef(cp.ref)}>
                        Restore
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </dialog>
  )
}
