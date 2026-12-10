import type { GeminiApiMode } from "@river/agent"
import type { ImageAspectRatio, ImageBackground, ImageSizePreset } from "@river/core"
import { type KeyboardEvent, useEffect, useState } from "react"
import {
  DEFAULT_ASSETS_DIR,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_SIZES,
  type ImageGenPrefsInput,
  type ImageGenStatus,
} from "../../../shared/api"
import { modelLabel } from "../models"
import { errorText } from "../util"

const CUSTOM = "__custom__"
const COUNTS = [1, 2, 3, 4, 5] as const

const blurOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") {
    e.preventDefault()
    e.currentTarget.blur()
  }
}

export function ImageGenSettingsSection(props: {
  status: ImageGenStatus | null
  onStatus(s: ImageGenStatus): void
}) {
  const { status, onStatus } = props
  const [apiKey, setApiKey] = useState("")
  const [customModel, setCustomModel] = useState("")
  const [customMode, setCustomMode] = useState(false)
  const [targetDir, setTargetDir] = useState(status?.defaults.targetDir ?? DEFAULT_ASSETS_DIR)
  const [baseUrl, setBaseUrl] = useState(status?.baseUrl ?? "")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void window.river.imageGenStatus().then(
      (s) => {
        if (live) onStatus(s)
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [onStatus])

  const activeProvider = status?.providers.find((p) => p.id === status.provider) ?? status?.providers[0]
  const knownModels = activeProvider?.knownModels ?? []
  const savedModel = status?.model ?? activeProvider?.defaultModel ?? ""
  const modelKnown = knownModels.includes(savedModel)

  useEffect(() => {
    setTargetDir(status?.defaults.targetDir ?? DEFAULT_ASSETS_DIR)
    setBaseUrl(status?.baseUrl ?? "")
    setCustomMode(Boolean(savedModel) && !modelKnown)
    setCustomModel(modelKnown ? "" : savedModel)
  }, [status?.defaults.targetDir, status?.baseUrl, savedModel, modelKnown])

  const runAction = async (fn: () => Promise<ImageGenStatus>, msg?: string) => {
    setErr(null)
    setNote(null)
    setBusy(true)
    try {
      const next = await fn()
      onStatus(next)
      if (msg) setNote(msg)
      return true
    } catch (e) {
      setErr(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const updatePrefs = (patch: ImageGenPrefsInput, msg?: string) =>
    runAction(() => window.river.setImageGenPrefs(patch), msg)

  const saveKey = async () => {
    const trimmed = apiKey.trim()
    if (!trimmed) return
    const ok = await runAction(
      () => window.river.setImageApiKey(status?.provider ?? "gemini", trimmed),
      "Image API key encrypted and saved.",
    )
    if (ok) setApiKey("")
  }

  const clearKey = () =>
    runAction(
      () => window.river.clearImageApiKey(status?.provider ?? "gemini"),
      "Saved image API key removed.",
    )

  const saveCustomModel = () => {
    const trimmed = customModel.trim()
    if (trimmed && trimmed !== savedModel) void updatePrefs({ model: trimmed }, `Image model set to ${trimmed}.`)
  }

  const saveTargetDir = () => {
    const trimmed = targetDir.trim()
    const current = status?.defaults.targetDir ?? DEFAULT_ASSETS_DIR
    if (trimmed !== current && (trimmed || current !== DEFAULT_ASSETS_DIR)) {
      void updatePrefs({ targetDir: trimmed }, trimmed ? `Assets folder set to ${trimmed}.` : "Assets folder reset to default.")
    }
  }

  const saveBaseUrl = () => {
    const trimmed = baseUrl.trim()
    if (trimmed !== (status?.baseUrl ?? "")) {
      void updatePrefs({ baseUrl: trimmed }, trimmed ? "Custom image endpoint saved." : "Image endpoint reset to default.")
    }
  }

  const envList = activeProvider?.envKeys.join(" / ") ?? "GEMINI_API_KEY"
  const keySummary =
    status?.keySource === "stored"
      ? "Saved key in OS keychain (overrides environment variable)."
      : status?.keySource === "env"
        ? `Using ${status.envKey ?? envList} from environment.`
        : `No key configured. Set ${envList} or save one below.`

  const modelValue = customMode || (!modelKnown && Boolean(savedModel)) ? CUSTOM : savedModel

  return (
    <fieldset className="field settings-image-gen">
      <legend>Image generation (Assets)</legend>
      <div className="image-gen-grid">
        <label className="field">
          <span>Provider</span>
          <select
            value={status?.provider ?? ""}
            disabled={busy || !status}
            onChange={(e) => void updatePrefs({ provider: e.target.value })}
          >
            {(status?.providers ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Model</span>
          <select
            value={modelValue}
            disabled={busy || !status}
            onChange={(e) => {
              const v = e.target.value
              if (v === CUSTOM) {
                setCustomMode(true)
                setCustomModel(modelKnown ? "" : savedModel)
                return
              }
              setCustomMode(false)
              void updatePrefs({ model: v })
            }}
          >
            {knownModels.map((m) => (
              <option key={m} value={m}>
                {modelLabel(m)}
              </option>
            ))}
            <option value={CUSTOM}>Other…</option>
          </select>
        </label>
      </div>

      {(customMode || !modelKnown) && (
        <label className="field">
          <span>Custom model id</span>
          <input
            type="text"
            value={customModel}
            disabled={busy}
            onChange={(e) => setCustomModel(e.target.value)}
            onBlur={saveCustomModel}
            onKeyDown={blurOnEnter}
            placeholder="e.g. gemini-nano-banana-3"
          />
        </label>
      )}

      <div className="field">
        <span>API key</span>
        <div className="image-key-row">
          <input
            type="password"
            value={apiKey}
            disabled={busy || !(status?.encryptionAvailable ?? true)}
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void saveKey()
              }
            }}
            placeholder={
              status?.keySource === "stored"
                ? "•••••• (replace saved key)"
                : status?.keySource === "env"
                  ? `Using ${status.envKey ?? envList}`
                  : `Paste ${envList} key`
            }
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="btn btn-primary" disabled={busy || !apiKey.trim()} onClick={() => void saveKey()}>
            Save
          </button>
          {status?.keySource === "stored" && (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void clearKey()}>
              Remove
            </button>
          )}
        </div>
        <p className="dialog-note">
          {keySummary}
          {status && !status.encryptionAvailable ? " OS secure keychain is unavailable; use environment variables." : ""}
        </p>
      </div>

      <div className="image-gen-grid image-gen-defaults">
        <label className="field">
          <span>Aspect</span>
          <select
            value={status?.defaults.aspectRatio ?? "1:1"}
            disabled={busy || !status}
            onChange={(e) => void updatePrefs({ aspectRatio: e.target.value as ImageAspectRatio })}
          >
            {IMAGE_ASPECT_RATIOS.map((ar) => (
              <option key={ar} value={ar}>
                {ar}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Size</span>
          <select
            value={status?.defaults.size ?? "1K"}
            disabled={busy || !status}
            onChange={(e) => void updatePrefs({ size: e.target.value as ImageSizePreset })}
          >
            {IMAGE_SIZES.map((sz) => (
              <option key={sz} value={sz}>
                {sz}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Background</span>
          <select
            value={status?.defaults.background ?? "transparent"}
            disabled={busy || !status}
            onChange={(e) => void updatePrefs({ background: e.target.value as ImageBackground })}
          >
            {IMAGE_BACKGROUNDS.map((bg) => (
              <option key={bg} value={bg}>
                {bg}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Options</span>
          <select
            value={String(status?.defaults.count ?? 3)}
            disabled={busy || !status}
            onChange={(e) => void updatePrefs({ count: Number(e.target.value) })}
          >
            {COUNTS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="field">
        <span>Assets folder</span>
        <input
          type="text"
          value={targetDir}
          disabled={busy}
          onChange={(e) => setTargetDir(e.target.value)}
          onBlur={saveTargetDir}
          onKeyDown={blurOnEnter}
          placeholder={DEFAULT_ASSETS_DIR}
        />
      </label>

      <details className="image-gen-advanced">
        <summary>Endpoint &amp; API mode</summary>
        <div className="image-gen-grid">
          <label className="field">
            <span>API base URL</span>
            <input
              type="text"
              value={baseUrl}
              disabled={busy}
              onChange={(e) => setBaseUrl(e.target.value)}
              onBlur={saveBaseUrl}
              onKeyDown={blurOnEnter}
              placeholder="https://generativelanguage.googleapis.com"
            />
          </label>
          <label className="field">
            <span>Gemini API mode</span>
            <select
              value={status?.apiMode ?? ""}
              disabled={busy || !status}
              onChange={(e) => void updatePrefs({ apiMode: e.target.value as GeminiApiMode | "" })}
            >
              <option value="">Auto (Interactions for NB3)</option>
              <option value="interactions">Interactions API</option>
              <option value="generateContent">generateContent</option>
            </select>
          </label>
        </div>
      </details>

      {err && <p className="err-note">{err}</p>}
      {note && <p className="ok-note">{note}</p>}
    </fieldset>
  )
}
