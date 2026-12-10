import { useCallback, useEffect, useMemo, useState } from "react"
import type { I18nExportFormat, I18nExtractResultDTO, NarrativeQaDTO, StoryDTO } from "../../../shared/api"
import { computeVisitCoverage } from "../views/narrativeHelpers"
import { cx, errorText } from "../util"

type QaTab = "pacing" | "simulation" | "table-read" | "i18n"

export function NarrativeQaPanel(props: {
  storyRel: string
  story: StoryDTO
  onFocusPassage(id: string): void
  onClose(): void
}) {
  const { storyRel, story, onFocusPassage, onClose } = props
  const [tab, setTab] = useState<QaTab>("pacing")
  const [runs, setRuns] = useState(200)
  const [seed, setSeed] = useState(1)
  const [data, setData] = useState<NarrativeQaDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [transcriptIdx, setTranscriptIdx] = useState(0)

  const [i18nFormat, setI18nFormat] = useState<I18nExportFormat>("csv")
  const [i18nResult, setI18nResult] = useState<I18nExtractResultDTO | null>(null)
  const [i18nBusy, setI18nBusy] = useState(false)
  const [i18nNote, setI18nNote] = useState<string | null>(null)

  const nameOf = useCallback(
    (id: string) => story.passages.find((p) => p.id === id)?.name ?? id,
    [story.passages],
  )

  const runQa = useCallback(
    async (runCount: number, runSeed: number) => {
      setBusy(true)
      setErr(null)
      try {
        const res = await window.river.storyQa(storyRel, { runs: runCount, seed: runSeed, maxTranscripts: 6 })
        setData(res)
        setTranscriptIdx(0)
      } catch (e) {
        setErr(errorText(e))
      } finally {
        setBusy(false)
      }
    },
    [storyRel],
  )

  useEffect(() => {
    void runQa(runs, seed)
    // Re-run QA when switching stories or story passages change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyRel, story])

  const loadI18nPreview = useCallback(
    async (format: I18nExportFormat, save: boolean) => {
      setI18nBusy(true)
      setI18nNote(null)
      setErr(null)
      try {
        const res = await window.river.storyI18nExtract(storyRel, { format, save })
        setI18nResult(res)
        if (save && res.outFile) {
          setI18nNote(`Exported ${res.count} strings (${format.toUpperCase()}) to ${res.outFile}`)
        } else if (save && res.canceled) {
          setI18nNote("Export canceled.")
        }
      } catch (e) {
        setErr(errorText(e))
      } finally {
        setI18nBusy(false)
      }
    },
    [storyRel],
  )

  useEffect(() => {
    if (tab === "i18n") {
      void loadI18nPreview(i18nFormat, false)
    }
  }, [tab, i18nFormat, storyRel, story, loadI18nPreview])

  const longestPassages = useMemo(() => {
    if (!data) return []
    return Object.entries(data.pacing.wordsByPassage)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
  }, [data])

  const coverage = useMemo(() => (data ? computeVisitCoverage(data.simulation) : null), [data])
  const activeTranscript = data?.transcripts[transcriptIdx]

  return (
    <aside className="qa-panel" aria-label="Narrative QA">
      <header className="qa-head">
        <span className="insp-kicker">Narrative QA</span>
        <div className="seg" role="tablist" aria-label="Narrative QA tabs">
          <button type="button" role="tab" aria-selected={tab === "pacing"} className={cx("seg-btn", tab === "pacing" && "is-on")} onClick={() => setTab("pacing")}>
            Pacing
          </button>
          <button type="button" role="tab" aria-selected={tab === "simulation"} className={cx("seg-btn", tab === "simulation" && "is-on")} onClick={() => setTab("simulation")}>
            Simulation
          </button>
          <button type="button" role="tab" aria-selected={tab === "table-read"} className={cx("seg-btn", tab === "table-read" && "is-on")} onClick={() => setTab("table-read")}>
            Table Read
          </button>
          <button type="button" role="tab" aria-selected={tab === "i18n"} className={cx("seg-btn", tab === "i18n" && "is-on")} onClick={() => setTab("i18n")}>
            i18n
          </button>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="Close Narrative QA" aria-label="Close Narrative QA">
          ×
        </button>
      </header>

      {err && <div className="banner banner-err drawer-banner">{err}</div>}

      <div className="qa-body">
        {busy && !data && <p className="empty-note">Analyzing story…</p>}

        {tab === "pacing" && data && (
          <div className="qa-section">
            <div className="qa-kpis">
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.passages}</span>
                <span className="qa-kpi-k">Passages</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.words}</span>
                <span className="qa-kpi-k">Total words</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.avgWordsPerPassage}</span>
                <span className="qa-kpi-k">Avg words/passage</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.choiceDensity}</span>
                <span className="qa-kpi-k">Choices/scene</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.endings}</span>
                <span className="qa-kpi-k">Endings</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.pacing.routeStats.count}</span>
                <span className="qa-kpi-k">Possible routes</span>
              </div>
            </div>

            {data.pacing.routeStats.count > 0 && (
              <div className="qa-card">
                <h4>Route Length &amp; Decisions</h4>
                <p className="sec-hint">
                  Words per playthrough: <strong>{data.pacing.routeStats.minWords}–{data.pacing.routeStats.maxWords}</strong> (avg {data.pacing.routeStats.avgWords})
                </p>
                <p className="sec-hint">
                  Decisions per playthrough: <strong>{data.pacing.routeStats.minDecisions}–{data.pacing.routeStats.maxDecisions}</strong> (avg {data.pacing.routeStats.avgDecisions})
                </p>
                {data.pacing.truncated && <p className="paths-truncated">Route enumeration hit the safety limit.</p>}
              </div>
            )}

            {longestPassages.length > 0 && (
              <div className="qa-card">
                <h4>Longest Passages</h4>
                <ul className="qa-link-list">
                  {longestPassages.map(([id, count]) => (
                    <li key={id}>
                      <button type="button" className="qa-link-row" onClick={() => onFocusPassage(id)}>
                        <span>{nameOf(id)}</span>
                        <span className="mono sec-hint">{count} words</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === "simulation" && data && coverage && (
          <div className="qa-section">
            <div className="qa-sim-controls">
              <label className="tb-field">
                <span className="tb-label">Runs</span>
                <select value={runs} onChange={(e) => setRuns(Number(e.target.value))}>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                  <option value={500}>500</option>
                  <option value={1000}>1000</option>
                </select>
              </label>
              <label className="tb-field">
                <span className="tb-label">Seed</span>
                <input
                  className="mono qa-seed-input"
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value) || 1)}
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => {
                  const nextSeed = seed + 1
                  setSeed(nextSeed)
                  void runQa(runs, nextSeed)
                }}
              >
                {busy ? "Running…" : "Re-run"}
              </button>
            </div>

            <div className="qa-kpis qa-kpis-3">
              <div className="qa-kpi">
                <span className="qa-kpi-v">{Math.round(coverage.rate * 100)}%</span>
                <span className="qa-kpi-k">
                  Visited ({coverage.visited}/{coverage.total})
                </span>
              </div>
              <div className="qa-kpi">
                <span className={cx("qa-kpi-v", data.simulation.deadEnds > 0 && "is-warn")}>{data.simulation.deadEnds}</span>
                <span className="qa-kpi-k">Dead ends</span>
              </div>
              <div className="qa-kpi">
                <span className="qa-kpi-v">{data.simulation.steps.avg.toFixed(1)}</span>
                <span className="qa-kpi-k">Avg steps (max {data.simulation.maxStepsHit} cap)</span>
              </div>
            </div>

            <div className="qa-card">
              <h4>Ending Distribution ({data.simulation.runs} runs · seed {data.simulation.seed})</h4>
              {data.simulation.endings.length === 0 ? (
                <p className="empty-note">No @end passages were reached in these runs.</p>
              ) : (
                <ul className="qa-bars">
                  {data.simulation.endings.map((e) => (
                    <li key={e.passageId}>
                      <button type="button" className="qa-bar-row" onClick={() => onFocusPassage(e.passageId)}>
                        <div className="qa-bar-head">
                          <span>{e.name}</span>
                          <span className="mono sec-hint">
                            {e.count} ({(e.rate * 100).toFixed(1)}%)
                          </span>
                        </div>
                        <div className="qa-bar-track">
                          <div className="qa-bar-fill" style={{ width: `${Math.max(2, e.rate * 100)}%` }} />
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {data.simulation.neverVisitedPassages.length > 0 && (
              <div className="qa-card">
                <h4>Never Visited ({data.simulation.neverVisitedPassages.length})</h4>
                <div className="chip-wrap">
                  {data.simulation.neverVisitedPassages.map((id) => (
                    <button key={id} type="button" className="chip chip-btn" onClick={() => onFocusPassage(id)}>
                      {nameOf(id)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {data.simulation.neverTakenChoices.length > 0 && (
              <div className="qa-card">
                <h4>Never Taken Choices ({data.simulation.neverTakenChoices.length})</h4>
                <ul className="qa-link-list">
                  {data.simulation.neverTakenChoices.slice(0, 12).map((c, i) => (
                    <li key={i}>
                      <button type="button" className="qa-link-row" onClick={() => onFocusPassage(c.passageId)}>
                        <span>{c.label}</span>
                        <span className="mono sec-hint">{nameOf(c.passageId)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === "table-read" && data && (
          <div className="qa-section">
            {data.transcripts.length === 0 ? (
              <p className="empty-note">No playable routes from the start passage could be sampled.</p>
            ) : (
              <>
                <div className="qa-sim-controls">
                  <label className="tb-field">
                    <span className="tb-label">Route</span>
                    <select value={transcriptIdx} onChange={(e) => setTranscriptIdx(Number(e.target.value))}>
                      {data.transcripts.map((t, i) => (
                        <option key={i} value={i}>
                          #{i + 1} · {t.ending ?? t.end} ({t.route.length} scenes)
                        </option>
                      ))}
                    </select>
                  </label>
                  {activeTranscript && (
                    <span className={cx("chip", !activeTranscript.complete && "is-warn")}>
                      {activeTranscript.complete ? activeTranscript.ending ?? activeTranscript.end : "incomplete"}
                    </span>
                  )}
                </div>
                {activeTranscript?.note && <p className="err-note">{activeTranscript.note}</p>}
                {activeTranscript && (
                  <div className="qa-transcript">
                    {activeTranscript.lines.map((line, i) =>
                      line.kind === "passage" ? (
                        <article key={i} className="qa-scene">
                          <button type="button" className="link-btn qa-scene-title" onClick={() => onFocusPassage(line.passageId)}>
                            {line.name}
                          </button>
                          <p className="qa-scene-text">{line.text}</p>
                        </article>
                      ) : (
                        <div key={i} className="qa-choice-line">
                          ▸ {line.label}
                        </div>
                      ),
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === "i18n" && (
          <div className="qa-section">
            <div className="qa-i18n-bar">
              <div className="seg" role="group" aria-label="i18n preview format">
                {(["csv", "po", "json"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={cx("seg-btn", i18nFormat === fmt && "is-on")}
                    onClick={() => setI18nFormat(fmt)}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
              <span className="tb-spacer" />
              <button type="button" className="btn btn-primary" disabled={i18nBusy} onClick={() => void loadI18nPreview("csv", true)}>
                Export CSV
              </button>
              <button type="button" className="btn" disabled={i18nBusy} onClick={() => void loadI18nPreview("po", true)}>
                Export PO
              </button>
              <button type="button" className="btn" disabled={i18nBusy} onClick={() => void loadI18nPreview("json", true)}>
                Export JSON
              </button>
            </div>
            {i18nNote && <p className="ok-note">{i18nNote}</p>}
            {i18nResult && (
              <div className="qa-card">
                <div className="drawer-card-head">
                  <h4>Preview ({i18nResult.format.toUpperCase()})</h4>
                  <span className="sec-hint mono">{i18nResult.count} localizable strings</span>
                </div>
                <pre className="check-output mono qa-i18n-preview">
                  {i18nResult.content.split("\n").slice(0, 60).join("\n")}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
