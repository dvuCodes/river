import type { AudioKind, AudioProviderInfo } from "@river/agent"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { AudioGenerateResultDTO, ProjectAudioFileDTO } from "../../../shared/api"
import { cx, errorText } from "../util"

interface SfxPreset {
  id: string
  label: string
  prompt: string
  kind: AudioKind
  durationS: number
  slug: string
}

const SFX_PRESETS: readonly SfxPreset[] = [
  {
    id: "coin-chime",
    label: "Coin chime",
    prompt: "Bright retro coin pickup chime with crisp harmonic sparkle",
    kind: "sfx",
    durationS: 0.4,
    slug: "coin-chime",
  },
  {
    id: "jump-whoosh",
    label: "Jump whoosh",
    prompt: "Snappy upward jump whoosh sweep for a 2D platformer",
    kind: "sfx",
    durationS: 0.35,
    slug: "jump-whoosh",
  },
  {
    id: "hit-thud",
    label: "Hit thud",
    prompt: "Punchy low impact hit thud with brief crunch transient",
    kind: "sfx",
    durationS: 0.3,
    slug: "hit-thud",
  },
  {
    id: "laser-zap",
    label: "Laser zap",
    prompt: "Sharp sci-fi laser zap downward frequency sweep",
    kind: "sfx",
    durationS: 0.45,
    slug: "laser-zap",
  },
  {
    id: "ui-click",
    label: "UI click",
    prompt: "Clean tactile UI menu button click tick",
    kind: "sfx",
    durationS: 0.15,
    slug: "ui-click",
  },
  {
    id: "footsteps",
    label: "Footsteps",
    prompt: "Rhythmic light footsteps on stone floor",
    kind: "sfx",
    durationS: 0.9,
    slug: "footsteps",
  },
  {
    id: "ambient-hum",
    label: "Ambient hum",
    prompt: "Subtle warm ambient room hum drone bed",
    kind: "sfx",
    durationS: 3.0,
    slug: "ambient-hum",
  },
]

const AUDIO_KIND_OPTIONS: readonly { value: AudioKind; label: string }[] = [
  { value: "sfx", label: "SFX" },
  { value: "vo", label: "VO" },
  { value: "music", label: "Music" },
]

const DEFAULT_PROVIDER_ID = "procedural-wav"

function slugifyPrompt(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  return slug || "clip"
}

function defaultAudioPath(kind: AudioKind, prompt: string, providerId: string, explicitSlug?: string): string {
  const slug = explicitSlug || slugifyPrompt(prompt)
  const ext = providerId === "elevenlabs" ? "mp3" : "wav"
  return `audio/${kind}/${slug}.${ext}`
}

function inferKindFromPath(relPath: string): AudioKind {
  const normalized = relPath.replace(/\\/g, "/").toLowerCase()
  const segments = normalized.split("/")
  if (segments.includes("vo")) return "vo"
  if (segments.includes("music") || segments.includes("bgm")) return "music"
  return "sfx"
}

function fileStem(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/")
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot > 0 ? base.slice(0, dot) : base
}

function cueSnippetForFile(relPath: string, kindOverride?: AudioKind): string {
  const kind = kindOverride ?? inferKindFromPath(relPath)
  const stem = fileStem(relPath)
  if (kind === "music") return `@meta music="${stem}"`
  if (kind === "vo") return `@cue vo ${stem}`
  return `@cue sfx ${stem}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function AudioStudioPanel(props: { tick?: number }) {
  const { tick = 0 } = props

  const [providers, setProviders] = useState<AudioProviderInfo[]>([])
  const [files, setFiles] = useState<ProjectAudioFileDTO[]>([])
  const [loading, setLoading] = useState(true)

  const [prompt, setPrompt] = useState(SFX_PRESETS[0]!.prompt)
  const [kind, setKind] = useState<AudioKind>("sfx")
  const [provider, setProvider] = useState<string>(DEFAULT_PROVIDER_ID)
  const [durationS, setDurationS] = useState<number>(SFX_PRESETS[0]!.durationS)
  const [seed, setSeed] = useState<number>(42)
  const [outRelPath, setOutRelPath] = useState<string>(
    defaultAudioPath("sfx", SFX_PRESETS[0]!.prompt, DEFAULT_PROVIDER_ID, SFX_PRESETS[0]!.slug),
  )
  const [customPath, setCustomPath] = useState(false)
  const [overwrite, setOverwrite] = useState(true)

  const [generating, setGenerating] = useState(false)
  const [latestGenerated, setLatestGenerated] = useState<(AudioGenerateResultDTO & { kind: AudioKind }) | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const copiedTimerRef = useRef<number | null>(null)

  const refreshAudio = useCallback(async () => {
    try {
      const [provList, audioFiles] = await Promise.all([
        window.river.audioProviders(),
        window.river.audioList(),
      ])
      setProviders(provList)
      setFiles(audioFiles)
      setProvider((cur) => {
        if (provList.some((p) => p.id === cur)) return cur
        const offlineDefault = provList.find((p) => p.id === DEFAULT_PROVIDER_ID)
        return offlineDefault?.id ?? provList[0]?.id ?? DEFAULT_PROVIDER_ID
      })
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshAudio()
  }, [refreshAudio, tick])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === provider) ?? null,
    [providers, provider],
  )

  const providerSupportsKind = useMemo(() => {
    if (!selectedProvider) return true
    return selectedProvider.supportedKinds.includes(kind)
  }, [selectedProvider, kind])

  const applyPreset = (preset: SfxPreset) => {
    setPrompt(preset.prompt)
    setKind(preset.kind)
    setDurationS(preset.durationS)
    setCustomPath(false)
    setOutRelPath(defaultAudioPath(preset.kind, preset.prompt, provider, preset.slug))
    setErr(null)
    setNote(`Loaded "${preset.label}" preset.`)
  }

  const handlePromptChange = (next: string) => {
    setPrompt(next)
    if (!customPath) {
      setOutRelPath(defaultAudioPath(kind, next, provider))
    }
  }

  const handleKindChange = (nextKind: AudioKind) => {
    setKind(nextKind)
    if (!customPath) {
      setOutRelPath(defaultAudioPath(nextKind, prompt, provider))
    }
  }

  const handleProviderChange = (nextProvider: string) => {
    setProvider(nextProvider)
    if (!customPath) {
      setOutRelPath(defaultAudioPath(kind, prompt, nextProvider))
    }
  }

  const handleDurationChange = (raw: string) => {
    const parsed = Number.parseFloat(raw)
    if (Number.isNaN(parsed)) return
    setDurationS(Math.max(0.1, Math.min(10, Math.round(parsed * 100) / 100)))
  }

  const handleSeedChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed)) {
      setSeed(0)
      return
    }
    setSeed(parsed)
  }

  const randomizeSeed = () => {
    setSeed(Math.floor(Math.random() * 100000))
  }

  const copyCue = async (key: string, snippet: string) => {
    try {
      await navigator.clipboard.writeText(snippet)
      setCopiedKey(key)
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur))
      }, 1800)
    } catch (e) {
      setErr(`Failed to copy cue: ${errorText(e)}`)
    }
  }

  const handleGenerate = async () => {
    const trimmedPrompt = prompt.trim()
    const trimmedPath = outRelPath.trim()
    if (!trimmedPrompt || !trimmedPath || generating || !providerSupportsKind) return
    setErr(null)
    setNote(null)
    setGenerating(true)
    try {
      const clampedDuration = Math.max(0.1, Math.min(10, durationS))
      const res = await window.river.audioGenerate({
        prompt: trimmedPrompt,
        kind,
        outRelPath: trimmedPath,
        provider,
        durationS: clampedDuration,
        seed,
        overwrite,
      })
      setLatestGenerated({ ...res, kind })
      const updatedFiles = await window.river.audioList()
      setFiles(updatedFiles)
      setNote(`Generated ${res.outFile} (${res.durationS.toFixed(2)}s · ${res.provider}).`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="controls-stack audio-studio">
      {err && <p className="err-note">{err}</p>}
      {note && <p className="ok-note">{note}</p>}

      <section className="studio-section">
        <div className="section-row">
          <h4>Quick SFX Presets</h4>
          <span className="audio-offline-badge">
            {selectedProvider?.offline === false ? "Cloud" : "Offline ready"}
          </span>
        </div>
        <div className="audio-preset-chips">
          {SFX_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={cx("cat-chip audio-preset-chip", prompt === preset.prompt && "is-on")}
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </section>

      <section className="studio-section">
        <label className="field">
          <span>Prompt</span>
          <textarea
            rows={3}
            value={prompt}
            disabled={generating}
            onChange={(e) => handlePromptChange(e.target.value)}
            placeholder="Describe the sound effect, voice line, or music cue…"
          />
        </label>

        <div className="field">
          <span>Kind</span>
          <div className="cat-grid">
            {AUDIO_KIND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={cx("cat-chip", kind === opt.value && "is-on")}
                disabled={generating}
                onClick={() => handleKindChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="field">
          <span>Provider</span>
          <select
            value={provider}
            disabled={generating || providers.length === 0}
            onChange={(e) => handleProviderChange(e.target.value)}
          >
            {providers.length === 0 ? (
              <option value={DEFAULT_PROVIDER_ID}>Procedural WAV (Offline)</option>
            ) : (
              providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} {p.offline ? "(Offline)" : `(${p.envKeys.join(", ")})`}
                </option>
              ))
            )}
          </select>
        </label>

        {!providerSupportsKind && selectedProvider && (
          <p className="studio-hint audio-warn-hint">
            {selectedProvider.label} supports {selectedProvider.supportedKinds.join(", ")} only. Switch to{" "}
            <button
              type="button"
              className="btn-tiny"
              onClick={() => handleProviderChange(DEFAULT_PROVIDER_ID)}
            >
              procedural-wav
            </button>{" "}
            for offline {kind}.
          </p>
        )}

        <div className="two-col">
          <label className="field">
            <span>Duration (s)</span>
            <input
              type="number"
              min={0.1}
              max={10}
              step={0.1}
              value={durationS}
              disabled={generating}
              onChange={(e) => handleDurationChange(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="audio-seed-label">
              <span>Seed</span>
              <button
                type="button"
                className="btn-tiny"
                disabled={generating}
                title="Randomize seed"
                onClick={randomizeSeed}
              >
                Random
              </button>
            </span>
            <input
              type="number"
              step={1}
              value={seed}
              disabled={generating}
              onChange={(e) => handleSeedChange(e.target.value)}
            />
          </label>
        </div>

        <label className="field">
          <span className="audio-seed-label">
            <span>Output path</span>
            {customPath && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => {
                  setCustomPath(false)
                  setOutRelPath(defaultAudioPath(kind, prompt, provider))
                }}
              >
                Auto
              </button>
            )}
          </span>
          <input
            type="text"
            className="mono"
            value={outRelPath}
            disabled={generating}
            onChange={(e) => {
              setCustomPath(true)
              setOutRelPath(e.target.value)
            }}
            placeholder="audio/sfx/coin-chime.wav"
          />
        </label>

        <label className="radio-row">
          <input
            type="checkbox"
            checked={overwrite}
            disabled={generating}
            onChange={(e) => setOverwrite(e.target.checked)}
          />
          <span>Overwrite existing file</span>
        </label>

        <button
          type="button"
          className="btn btn-primary full-btn"
          disabled={generating || !prompt.trim() || !outRelPath.trim() || !providerSupportsKind}
          onClick={() => void handleGenerate()}
        >
          {generating ? "Generating Audio…" : "Generate Audio"}
        </button>
      </section>

      {latestGenerated && (
        <section className="studio-section">
          <div className="section-row">
            <h4>Latest Generated</h4>
            <span className="chip mono">{latestGenerated.durationS.toFixed(2)}s</span>
          </div>
          <div className="audio-file-card is-latest">
            <div className="audio-file-head">
              <span className="audio-file-path mono" title={latestGenerated.outFile}>
                {latestGenerated.outFile}
              </span>
              {(() => {
                const snippet = cueSnippetForFile(latestGenerated.outFile, latestGenerated.kind)
                const copyId = `latest:${latestGenerated.outFile}`
                const isCopied = copiedKey === copyId
                return (
                  <button
                    type="button"
                    className={cx("btn-tiny audio-cue-btn", isCopied && "is-copied")}
                    title={`Copy ${snippet}`}
                    onClick={() => void copyCue(copyId, snippet)}
                  >
                    {isCopied ? "Copied!" : "Copy @cue"}
                  </button>
                )
              })()}
            </div>
            <audio key={latestGenerated.url} className="audio-player" controls src={latestGenerated.url} />
            <code className="audio-cue-preview mono">
              {cueSnippetForFile(latestGenerated.outFile, latestGenerated.kind)}
            </code>
          </div>
        </section>
      )}

      <section className="studio-section">
        <div className="section-row">
          <h4>Project Audio ({files.length})</h4>
          <button type="button" className="btn-tiny" disabled={loading} onClick={() => void refreshAudio()}>
            Refresh
          </button>
        </div>

        {loading ? (
          <p className="studio-hint">Loading project audio…</p>
        ) : files.length === 0 ? (
          <p className="studio-hint">
            No audio files in <span className="mono">audio/</span> yet. Pick a preset and click{" "}
            <strong>Generate Audio</strong> to synthesize an offline WAV clip.
          </p>
        ) : (
          <ul className="audio-file-list">
            {files.map((file) => {
              const snippet = cueSnippetForFile(file.relPath)
              const copyId = `file:${file.relPath}`
              const isCopied = copiedKey === copyId
              return (
                <li key={file.relPath} className="audio-file-card">
                  <div className="audio-file-head">
                    <div className="audio-file-meta">
                      <span className="audio-file-path mono" title={file.relPath}>
                        {file.relPath}
                      </span>
                      <span className="audio-file-sub">
                        {file.ext.toUpperCase()} · {formatBytes(file.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={cx("btn-tiny audio-cue-btn", isCopied && "is-copied")}
                      title={`Copy ${snippet}`}
                      onClick={() => void copyCue(copyId, snippet)}
                    >
                      {isCopied ? "Copied!" : "Copy @cue"}
                    </button>
                  </div>
                  <audio key={file.url} className="audio-player" controls src={file.url} />
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
