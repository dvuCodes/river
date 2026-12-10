import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import type { AgentBackend, ThinkingLevel } from "@river/agent"
import type { AgentStatus, ImageGenStatus } from "../../../shared/api"
import { modelLabel } from "../models"
import { errorText } from "../util"
import { BACKEND_LABEL, claudeCodeLine } from "../views/AgentView"
import { ImageGenSettingsSection } from "./ImageGenSettingsSection"

const CLAUDE_SETUP_URL = "https://code.claude.com/docs/en/setup"
const GEMINI_SETUP_URL = "https://github.com/google-gemini/gemini-cli"
const CUSTOM = "__custom__"
const BACKENDS: readonly AgentBackend[] = ["claude-code", "api-key", "antigravity-cli", "gemini-cli", "gemini-api"]
const THINKING_LEVELS: readonly { id: ThinkingLevel; label: string }[] = [
  { id: "low", label: "Low (fastest)" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High (default)" },
  { id: "xhigh", label: "Extra High (deepest reasoning)" },
]

const isGeminiBackend = (b: AgentBackend) => b === "gemini-api" || b === "gemini-cli"

function geminiCliLine(s: AgentStatus["geminiCli"]): string {
  if (!s) return "Checking Gemini CLI…"
  if (!s.installed) return s.error ? `Gemini CLI not found (${s.error})` : "Gemini CLI not found"
  if (!s.loggedIn) return "Installed · not signed in"
  return "Ready · Google AI Pro / Ultra OAuth"
}

function antigravityCliLine(s: AgentStatus["antigravityCli"]): string {
  if (!s) return "Checking Antigravity CLI…"
  if (!s.installed) return s.error ? `Antigravity CLI (agy) not found (${s.error})` : "Antigravity CLI (agy) not found"
  if (!s.loggedIn) return s.error ? `Installed · ${s.error}` : "Installed · not signed in"
  const count = s.models?.length ?? 0
  return count > 0 ? `Signed in · ${count} models available` : "Signed in · Antigravity CLI ready"
}

/** Enter in a text field saves it (by blurring) instead of submitting the dialog's API-key form. */
const blurOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") {
    e.preventDefault()
    e.currentTarget.blur()
  }
}

export function SettingsDialog(props: {
  status: AgentStatus | null
  onStatus(s: AgentStatus): void
  imageStatus: ImageGenStatus | null
  onImageStatus(s: ImageGenStatus): void
  onClose(): void
}) {
  const { status, onStatus, imageStatus, onImageStatus, onClose } = props
  const [key, setKey] = useState("")
  const [geminiKey, setGeminiKey] = useState("")
  const [claudePath, setClaudePath] = useState(status?.claudePath ?? "")
  const [geminiPath, setGeminiPath] = useState(status?.geminiPath ?? "")
  const [agyPath, setAgyPath] = useState(status?.agyPath ?? "")
  const [googleCloudProject, setGoogleCloudProject] = useState(status?.googleCloudProject ?? "")
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  const backend = status?.backend ?? "api-key"
  const cc = status?.claudeCode ?? null
  const gc = status?.geminiCli ?? null
  const agy = status?.antigravityCli ?? null
  const claudeModels = status?.claudeModels ?? status?.knownModels ?? []
  const geminiModels = status?.geminiModels ?? []
  const antigravityModels = status?.antigravityModels ?? []
  const backendModels =
    backend === "antigravity-cli"
      ? antigravityModels
      : isGeminiBackend(backend)
        ? geminiModels
        : claudeModels
  const savedModel = status?.model ?? ""
  const [customModel, setCustomModel] = useState(savedModel && !backendModels.includes(savedModel) ? savedModel : "")
  const [customOpen, setCustomOpen] = useState(Boolean(savedModel) && !backendModels.includes(savedModel))
  const [selfCheckModel, setSelfCheckModel] = useState(status?.selfCheckModel ?? "")
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  useEffect(() => {
    if (!savedModel) return
    const isKnown = backendModels.includes(savedModel)
    setCustomOpen(!isKnown)
    if (!isKnown) setCustomModel(savedModel)
  }, [backend, savedModel, backendModels.length])

  const act = async (fn: () => Promise<AgentStatus | void>, ok?: string) => {
    try {
      const s = await fn()
      if (s) onStatus(s)
      setErr(null)
      setNote(ok ?? null)
    } catch (e) {
      setErr(errorText(e))
      setNote(null)
    }
  }
  const syncImageStatus = () => {
    void window.river
      .imageGenStatus()
      .then(onImageStatus)
      .catch(() => {})
  }
  const save = () =>
    act(async () => {
      const s = await window.river.setApiKey(key)
      setKey("")
      return s
    }, "Anthropic key saved.")
  const clear = () => act(() => window.river.clearApiKey(), "Anthropic key removed.")
  const saveGemini = () =>
    act(async () => {
      const s = await window.river.saveGeminiKey(geminiKey)
      setGeminiKey("")
      syncImageStatus()
      return s
    }, "Gemini API key saved (shared with Asset Studio).")
  const clearGemini = () =>
    act(async () => {
      const s = await window.river.clearGeminiKey()
      syncImageStatus()
      return s
    }, "Gemini API key removed.")
  const pickBackend = (b: AgentBackend) => {
    const targetModels =
      b === "antigravity-cli"
        ? antigravityModels
        : isGeminiBackend(b)
          ? geminiModels
          : claudeModels
    const nextModel = targetModels.length > 0 && !targetModels.includes(savedModel) ? targetModels[0] : undefined
    return act(() => window.river.setAgentPrefs({ backend: b, ...(nextModel ? { model: nextModel } : {}) }))
  }
  const refresh = async () => {
    setChecking(true)
    await act(() => window.river.refreshAgentStatus())
    setChecking(false)
  }
  const saveClaudePath = async () => {
    setChecking(true)
    await act(() => window.river.setAgentPrefs({ claudePath }))
    setChecking(false)
  }
  const saveGeminiPath = async () => {
    setChecking(true)
    await act(() => window.river.setGeminiPath(geminiPath))
    setChecking(false)
  }
  const saveAgyPath = async () => {
    setChecking(true)
    await act(() => window.river.setAgyPath(agyPath))
    setChecking(false)
  }
  const saveGoogleCloudProject = () => {
    const trimmed = googleCloudProject.trim()
    if (trimmed !== (status?.googleCloudProject ?? "")) {
      void act(
        () => window.river.setAgentPrefs({ googleCloudProject: trimmed }),
        trimmed ? `Google Cloud Project set to ${trimmed}.` : "Google Cloud Project cleared.",
      )
    }
  }
  const pickThinkingLevel = (level: ThinkingLevel) => act(() => window.river.setThinkingLevel(level))
  const pickModel = (v: string) => {
    if (v === CUSTOM) {
      setCustomOpen(true)
      return
    }
    setCustomOpen(false)
    void act(() => window.river.setAgentPrefs({ model: v }))
  }
  const saveCustomModel = () => {
    const t = customModel.trim()
    if (t && t !== savedModel) void act(() => window.river.setAgentPrefs({ model: t }), `Model set to ${t}.`)
  }
  const saveSelfCheckModel = () => {
    const t = selfCheckModel.trim()
    if (t !== (status?.selfCheckModel ?? "")) void act(() => window.river.setAgentPrefs({ selfCheckModel: t }), t ? `Self-check turns use ${t}.` : "Self-check turns use the main model.")
  }
  const signInClaude = () =>
    act(() => window.river.openClaudeSignIn(), "A terminal window opened with Claude Code's own sign-in. Finish there, then come back here (or press Refresh).")
  const signInGemini = () =>
    act(() => window.river.openGeminiSignIn(), "A terminal window opened with Gemini CLI's Google sign-in. Finish there, then come back here (or press Refresh).")
  const signInAntigravity = () =>
    act(() => window.river.openAntigravitySignIn(), "A terminal window opened with Antigravity CLI's sign-in (`agy login`). Finish there, then come back here (or press Refresh).")

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          if (backend === "api-key" && key.trim()) void save()
          else if (backend === "gemini-api" && geminiKey.trim()) void saveGemini()
        }}
      >
        <header className="dialog-head">
          <h2>Settings</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <fieldset className="field backend-pick">
          <legend>Agent backend</legend>
          {BACKENDS.map((b) => (
            <label key={b} className="radio-row">
              <input type="radio" name="backend" checked={backend === b} onChange={() => void pickBackend(b)} />
              <span>{BACKEND_LABEL[b]}</span>
            </label>
          ))}
        </fieldset>

        {backend === "claude-code" && (
          <>
            <div className="cc-status">
              <span className={cc?.installed && cc.loggedIn ? "ok-note" : "dialog-note"}>
                {claudeCodeLine(cc)}
                {cc?.version ? ` · v${cc.version}` : ""}
              </span>
              <span className="tb-spacer" />
              {cc?.installed && !cc.loggedIn && (
                <button type="button" className="btn btn-primary" onClick={() => void signInClaude()}>
                  Sign in
                </button>
              )}
              <button type="button" className="btn" disabled={checking} onClick={() => void refresh()}>
                {checking ? "Checking…" : "Refresh"}
              </button>
            </div>
            {cc && !cc.installed && (
              <p className="dialog-note">
                Install Claude Code (
                <a
                  href={CLAUDE_SETUP_URL}
                  className="link-btn"
                  onClick={(e) => {
                    e.preventDefault()
                    void window.river.openExternal(CLAUDE_SETUP_URL).catch((err) => setErr(errorText(err)))
                  }}
                >
                  {CLAUDE_SETUP_URL}
                </a>
                ), sign in to it, then press Refresh. Or set its path below.
              </p>
            )}
            <label className="field">
              <span>Claude Code path (optional)</span>
              <input
                type="text"
                spellCheck={false}
                value={claudePath}
                onChange={(e) => setClaudePath(e.target.value)}
                onBlur={() => {
                  if (claudePath.trim() !== (status?.claudePath ?? "")) void saveClaudePath()
                }}
                onKeyDown={blurOnEnter}
                placeholder="claude on PATH"
              />
            </label>
            <p className="dialog-note">
              River runs your own installed Claude Code. You sign in to Claude Code itself, in its own window; River never sees, stores or
              forwards your sign-in, and usage counts against your own Claude plan.
            </p>
          </>
        )}

        {backend === "api-key" && (
          <>
            <label className="field">
              <span>Anthropic API key</span>
              <input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={status?.hasKey ? "•••••••• stored — paste to replace" : "sk-ant-…"}
              />
            </label>
            <p className="dialog-note">
              Stored in the app's data folder, encrypted with the system's secure storage. Only the main process reads it, to pass it to the agent; the
              window never sees it.
            </p>
            {status && !status.encryptionAvailable && <p className="err-note">Secure storage is not available on this system, so a key cannot be saved.</p>}
          </>
        )}

        {backend === "antigravity-cli" && (
          <>
            <div className="cc-status">
              <span className={agy?.installed && agy.loggedIn ? "ok-note" : "dialog-note"}>
                {antigravityCliLine(agy)}
              </span>
              <span className="tb-spacer" />
              {agy?.installed && (
                <button type="button" className="btn btn-primary" onClick={() => void signInAntigravity()}>
                  Sign in
                </button>
              )}
              <button type="button" className="btn" disabled={checking} onClick={() => void refresh()}>
                {checking ? "Checking…" : "Refresh"}
              </button>
            </div>
            {agy && !agy.installed && (
              <p className="dialog-note">
                Install the Antigravity CLI (`agy`) so it is on your PATH, or set its executable path below, then press Refresh.
              </p>
            )}
            <label className="field">
              <span>Antigravity CLI path (optional)</span>
              <input
                type="text"
                spellCheck={false}
                value={agyPath}
                onChange={(e) => setAgyPath(e.target.value)}
                onBlur={() => {
                  if (agyPath.trim() !== (status?.agyPath ?? "")) void saveAgyPath()
                }}
                onKeyDown={blurOnEnter}
                placeholder="agy on PATH"
              />
            </label>
            <p className="dialog-note">
              River runs your own installed Antigravity CLI (`agy`) using your Antigravity sign-in, with live model discovery (`agy models`). River
              never reads or stores credentials.
            </p>
          </>
        )}

        {backend === "gemini-cli" && (
          <>
            <div className="cc-status">
              <span className={gc?.installed && gc.loggedIn ? "ok-note" : "dialog-note"}>
                {geminiCliLine(gc)}
                {gc?.version ? ` · v${gc.version}` : ""}
              </span>
              <span className="tb-spacer" />
              {gc?.installed && (
                <button type="button" className="btn btn-primary" onClick={() => void signInGemini()}>
                  Sign in
                </button>
              )}
              <button type="button" className="btn" disabled={checking} onClick={() => void refresh()}>
                {checking ? "Checking…" : "Refresh"}
              </button>
            </div>
            {gc && !gc.installed && (
              <p className="dialog-note">
                Install Gemini CLI (
                <a
                  href={GEMINI_SETUP_URL}
                  className="link-btn"
                  onClick={(e) => {
                    e.preventDefault()
                    void window.river.openExternal(GEMINI_SETUP_URL).catch((err) => setErr(errorText(err)))
                  }}
                >
                  {GEMINI_SETUP_URL}
                </a>
                ), sign in with Google, then press Refresh. Or set its path below.
              </p>
            )}
            <label className="field">
              <span>Gemini CLI path (optional)</span>
              <input
                type="text"
                spellCheck={false}
                value={geminiPath}
                onChange={(e) => setGeminiPath(e.target.value)}
                onBlur={() => {
                  if (geminiPath.trim() !== (status?.geminiPath ?? "")) void saveGeminiPath()
                }}
                onKeyDown={blurOnEnter}
                placeholder="gemini on PATH"
              />
            </label>
            <label className="field">
              <span>Google Cloud Project ID (optional)</span>
              <input
                type="text"
                data-setting="google-cloud-project"
                spellCheck={false}
                value={googleCloudProject}
                onChange={(e) => setGoogleCloudProject(e.target.value)}
                onBlur={saveGoogleCloudProject}
                onKeyDown={blurOnEnter}
                placeholder="my-gcp-project-id"
              />
            </label>
            <p className="dialog-note">
              Required for Google Workspace / Gemini Code Assist accounts (sets GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_PROJECT_ID). Leave blank for
              personal Gmail accounts.
            </p>
            <p className="dialog-note">
              River runs your own installed Gemini CLI using your Google AI Pro / Ultra sign-in. River never reads or stores OAuth tokens and strips
              API key env vars so turns bill your subscription.
            </p>
          </>
        )}

        {backend === "gemini-api" && (
          <>
            <label className="field">
              <span>Gemini API key (shared with Asset Studio)</span>
              <input
                type="password"
                autoComplete="off"
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                placeholder={status?.hasGeminiKey ? "•••••••• ready (shared with Asset Studio) — paste to replace" : "AIza…"}
              />
            </label>
            <label className="field">
              <span>Thinking level</span>
              <select
                data-setting="thinking-level"
                value={status?.thinkingLevel ?? "high"}
                onChange={(e) => void pickThinkingLevel(e.target.value as ThinkingLevel)}
              >
                {THINKING_LEVELS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="dialog-note">
              Uses the native Gemini Interactions API with River MCP tools. Reuses the encrypted Gemini API key stored for Asset Studio (or
              GEMINI_API_KEY / GOOGLE_API_KEY from the environment).
            </p>
            {status && !status.encryptionAvailable && <p className="err-note">Secure storage is not available on this system, so a key cannot be saved.</p>}
          </>
        )}

        <label className="field">
          <span>Model</span>
          <select data-setting="model" value={customOpen ? CUSTOM : savedModel} onChange={(e) => pickModel(e.target.value)}>
            {backendModels.map((m) => (
              <option key={m} value={m}>
                {modelLabel(m)} ({m})
              </option>
            ))}
            <option value={CUSTOM}>Custom model ID…</option>
          </select>
        </label>
        {customOpen && (
          <label className="field">
            <span>Custom model ID</span>
            <input
              type="text"
              data-setting="custom-model"
              spellCheck={false}
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              onBlur={saveCustomModel}
              onKeyDown={blurOnEnter}
              placeholder={
                backend === "antigravity-cli"
                  ? "e.g. gemini-4-neon-high"
                  : isGeminiBackend(backend)
                    ? "e.g. gemini-4-neon"
                    : "e.g. claude-sonnet-5-5"
              }
            />
          </label>
        )}
        <label className="field">
          <span>Self-check model (optional)</span>
          <input
            type="text"
            data-setting="self-check-model"
            spellCheck={false}
            list="river-known-models"
            value={selfCheckModel}
            onChange={(e) => setSelfCheckModel(e.target.value)}
            onBlur={saveSelfCheckModel}
            onKeyDown={blurOnEnter}
            placeholder={
              backend === "antigravity-cli"
                ? "Same as main model, e.g. gemini-4-neon-low"
                : isGeminiBackend(backend)
                  ? "Same as main model, e.g. gemini-3.8-flash"
                  : "Same as main model, e.g. claude-haiku-4-5"
            }
          />
          <datalist id="river-known-models">
            {backendModels.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <label className="radio-row self-check-row">
          <input type="checkbox" data-setting="self-check" checked={status?.selfCheck ?? true} onChange={(e) => void act(() => window.river.setAgentPrefs({ selfCheck: e.target.checked }))} />
          <span>Look at the renders before answering</span>
        </label>
        <p className="dialog-note">
          After Godot draws a concept, the agent takes one more short turn to look at the pictures and fix its note and captions; a writing job
          reads its takes back the same way (the table read). These turns use the backend above and the self-check model, or the main model when
          none is set. Turn it off to answer as soon as the renders are done.
        </p>
        {err && <p className="err-note">{err}</p>}
        {note && <p className="ok-note">{note}</p>}
        <ImageGenSettingsSection status={imageStatus} onStatus={onImageStatus} />
        <footer className="dialog-foot">
          {backend === "api-key" && status?.hasKey && (
            <button type="button" className="btn btn-danger" onClick={() => void clear()}>
              Remove key
            </button>
          )}
          {backend === "gemini-api" && status?.hasGeminiKey && (
            <button type="button" className="btn btn-danger" onClick={() => void clearGemini()}>
              Remove key
            </button>
          )}
          <span className="tb-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {backend === "api-key" && (
            <button type="submit" className="btn btn-primary" disabled={!key.trim()}>
              Save key
            </button>
          )}
          {backend === "gemini-api" && (
            <button type="submit" className="btn btn-primary" disabled={!geminiKey.trim()}>
              Save key
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
