import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ActiveContext, AgentBackend, AgentEvent, AgentModel, PermissionRequest, ThinkingLevel } from "@river/agent"
import type { ChatThread, ChatThreadMeta } from "@river/core"
import type { AgentStatus } from "../../../shared/api"
import { WorktreeDiffPanel } from "../components/WorktreeDiffPanel"
import { modelLabel, modelOptions } from "../models"
import { cx, errorText, useSmokeReady } from "../util"
import {
  type ChatItem,
  type ChatMode,
  type ToolItem,
  decidePermission,
  endStreaming,
  pendingApprovalCount,
  withDelta,
  withPermission,
  withText,
  withToolCall,
  withToolResult,
} from "./agentChat"
import { type InlineNode, parseMarkdown } from "./markdown"

export type { ChatItem }

export interface AgentContext {
  mode: ChatMode
  threadId?: string | undefined
  planId?: string | undefined
}

const VALID_MODES = new Set<ChatMode>(["build", "plan", "story", "implement"])

function newChatId(): string {
  return `c_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`
}

function deriveThreadTitle(items: readonly ChatItem[]): string {
  const firstUser = items.find((i): i is Extract<ChatItem, { kind: "user" }> => i.kind === "user")
  if (!firstUser) return "New chat"
  const clean = firstUser.text.replace(/\s+/g, " ").trim()
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean || "New chat"
}

function isChatItemArray(raw: unknown[]): raw is ChatItem[] {
  return raw.every((x) => Boolean(x && typeof x === "object" && "kind" in x && typeof (x as { kind?: unknown }).kind === "string"))
}

/** Conversation state lives in App so it survives switching views and toggling the Agent Rail. */
export function useAgentSession(opts?: { onEvent?(event: AgentEvent): void }) {
  const onEventRef = useRef(opts?.onEvent)
  onEventRef.current = opts?.onEvent
  const [items, setItems] = useState<ChatItem[]>([])
  const [turnId, setTurnId] = useState<string | null>(null)
  const [chatId, setChatId] = useState<string>(() => newChatId())
  const [threads, setThreads] = useState<ChatThreadMeta[]>([])
  /**
   * One agent session per mode: a story chat, a plan and an implementation are unrelated work, so switching the mode
   * starts (or goes back to) that mode's own conversation instead of carrying another mode's context into it.
   */
  const [sessionByMode, setSessionByMode] = useState<Partial<Record<ChatMode, string>>>({})
  const turnRef = useRef<string | null>(null)
  turnRef.current = turnId
  /** The mode of the turn running now: its session id is kept under that mode, whatever tab is showing when it arrives. */
  const turnModeRef = useRef<ChatMode>("build")
  const itemsRef = useRef<ChatItem[]>(items)
  itemsRef.current = items
  const chatIdRef = useRef<string>(chatId)
  chatIdRef.current = chatId
  const sessionByModeRef = useRef<Partial<Record<ChatMode, string>>>(sessionByMode)
  sessionByModeRef.current = sessionByMode
  const lastModelRef = useRef<AgentModel | undefined>(undefined)
  const lastBackendRef = useRef<AgentBackend | undefined>(undefined)

  const refreshThreads = useCallback(async () => {
    try {
      const list = await window.river.chatsList()
      setThreads(list)
    } catch {
      // ignore when no project is open
    }
  }, [])

  const persistThread = useCallback(
    (finalItems: ChatItem[], mode: ChatMode) => {
      if (finalItems.length === 0) return
      const settled = endStreaming(finalItems)
      const sessionId = sessionByModeRef.current[mode]
      const thread: ChatThread = {
        id: chatIdRef.current,
        title: deriveThreadTitle(settled),
        mode,
        ...(lastBackendRef.current ? { backend: lastBackendRef.current } : {}),
        ...(lastModelRef.current ? { model: lastModelRef.current } : {}),
        ...(sessionId ? { sessionId } : {}),
        updatedAt: new Date().toISOString(),
        messageCount: settled.filter((i) => i.kind === "user" || i.kind === "assistant").length,
        items: settled,
      }
      void window.river
        .chatsSave(thread)
        .then(() => refreshThreads())
        .catch(() => {})
    },
    [refreshThreads],
  )

  useEffect(() => {
    const push = (item: ChatItem) =>
      setItems((xs) => {
        const next = [...endStreaming(xs), item]
        itemsRef.current = next
        return next
      })
    const offEvent = window.river.onAgentEvent(({ turnId: t, event }) => {
      if (t !== turnRef.current) return
      const e = event as AgentEvent
      onEventRef.current?.(e)
      switch (e.type) {
        case "session": {
          const mode = turnModeRef.current
          setSessionByMode((m) => {
            const next = { ...m, [mode]: e.sessionId }
            sessionByModeRef.current = next
            return next
          })
          if (e.checkpointRef) push({ kind: "checkpoint", ref: e.checkpointRef, state: "idle" })
          break
        }
        case "text-delta":
          setItems((xs) => {
            const next = withDelta(xs, e.text)
            itemsRef.current = next
            return next
          })
          break
        case "text":
          setItems((xs) => {
            const next = withText(xs, e.text)
            itemsRef.current = next
            return next
          })
          break
        case "tool":
          setItems((xs) => {
            const next = withToolCall(xs, e.tool, e.summary)
            itemsRef.current = next
            return next
          })
          break
        case "tool-result":
          setItems((xs) => {
            const next = withToolResult(xs, e.tool, e.summary, e.ok)
            itemsRef.current = next
            return next
          })
          break
        case "plan-saved":
          push({ kind: "note", text: `Plan saved as draft: ${e.planId}. Review it in Game → Frames.` })
          break
        case "capture":
          push({ kind: "note", text: `Captured ${e.shotId}: ${e.files.length} frame(s).` })
          break
        case "done": {
          const noteItem: ChatItem = {
            kind: "note",
            text: `Turn finished${e.turns !== undefined ? ` · ${e.turns} turns` : ""}${e.costUsd !== undefined ? ` · $${e.costUsd.toFixed(4)}` : ""}.`,
          }
          setItems((xs) => {
            const next = [...endStreaming(xs), noteItem]
            itemsRef.current = next
            persistThread(next, turnModeRef.current)
            return next
          })
          setTurnId(null)
          break
        }
        case "error": {
          const errItem: ChatItem = { kind: "error", text: e.message }
          setItems((xs) => {
            const next = [...endStreaming(xs), errItem]
            itemsRef.current = next
            persistThread(next, turnModeRef.current)
            return next
          })
          setTurnId(null)
          break
        }
      }
    })
    const offPerm = window.river.onAgentPermission(({ turnId: t, request }) => {
      if (t === turnRef.current) {
        setItems((xs) => {
          const next = withPermission(xs, request)
          itemsRef.current = next
          return next
        })
      }
    })
    return () => {
      offEvent()
      offPerm()
    }
  }, [persistThread])

  const start = useCallback(
    async (
      prompt: string,
      model: AgentModel,
      ctx: AgentContext,
      storyFile: string | undefined,
      opts?: { activeContext?: ActiveContext; thinkingLevel?: ThinkingLevel; backend?: AgentBackend },
    ) => {
      setItems((xs) => {
        const next: ChatItem[] = [...xs, { kind: "user", text: prompt, mode: ctx.mode }]
        itemsRef.current = next
        return next
      })
      const id = crypto.randomUUID()
      turnRef.current = id
      turnModeRef.current = ctx.mode
      lastModelRef.current = model
      const backendChanged = Boolean(opts?.backend && lastBackendRef.current && lastBackendRef.current !== opts.backend)
      if (backendChanged) {
        setSessionByMode({})
        sessionByModeRef.current = {}
      }
      if (opts?.backend) lastBackendRef.current = opts.backend
      setTurnId(id)
      const sessionId = backendChanged ? undefined : sessionByModeRef.current[ctx.mode]
      try {
        await window.river.agentStart({
          turnId: id,
          mode: ctx.mode,
          model,
          prompt,
          ...(storyFile ? { storyFile } : {}),
          ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
          ...(ctx.planId ? { planId: ctx.planId } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(opts?.activeContext ? { activeContext: opts.activeContext } : {}),
          ...(opts?.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
        })
      } catch (err) {
        turnRef.current = null
        setTurnId(null)
        setItems((xs) => {
          const next: ChatItem[] = [...xs, { kind: "error", text: errorText(err) }]
          itemsRef.current = next
          return next
        })
      }
    },
    [],
  )

  const decide = useCallback(async (index: number, request: PermissionRequest, allow: boolean) => {
    setItems((xs) => {
      const next = decidePermission(xs, index, allow)
      itemsRef.current = next
      return next
    })
    await window.river.agentRespond(request.id, allow ? { behavior: "allow" } : { behavior: "deny", message: "The user rejected this change." })
  }, [])

  const setCheckpoint = useCallback((index: number, patch: Partial<Extract<ChatItem, { kind: "checkpoint" }>>) => {
    setItems((xs) => {
      const next = xs.map((x, i) => (i === index && x.kind === "checkpoint" ? { ...x, ...patch } : x))
      itemsRef.current = next
      return next
    })
  }, [])

  const restore = useCallback(
    async (index: number, ref: string) => {
      setCheckpoint(index, { state: "restoring" })
      try {
        await window.river.restoreCheckpoint(ref)
        setCheckpoint(index, { state: "restored" })
      } catch (err) {
        setCheckpoint(index, { state: "idle", error: errorText(err) })
      }
    },
    [setCheckpoint],
  )

  const stop = useCallback(() => {
    if (turnId) void window.river.agentAbort(turnId)
    turnRef.current = null
    // The turn's own done/error is ignored once it is no longer the running turn, so stop the streaming here.
    setItems((xs) => {
      const next = endStreaming(xs)
      itemsRef.current = next
      return next
    })
    setTurnId(null)
  }, [turnId])

  const reset = useCallback(() => {
    if (turnRef.current) void window.river.agentAbort(turnRef.current)
    turnRef.current = null
    setTurnId(null)
    setItems([])
    itemsRef.current = []
    setSessionByMode({})
    sessionByModeRef.current = {}
    const fresh = newChatId()
    setChatId(fresh)
    chatIdRef.current = fresh
  }, [])

  const loadThread = useCallback(async (id: string): Promise<ChatMode | null> => {
    if (turnRef.current) void window.river.agentAbort(turnRef.current)
    turnRef.current = null
    setTurnId(null)
    const thread = await window.river.chatsLoad(id)
    if (!thread) return null
    const loadedItems = Array.isArray(thread.items) && isChatItemArray(thread.items) ? endStreaming(thread.items) : []
    setChatId(thread.id)
    chatIdRef.current = thread.id
    setItems(loadedItems)
    itemsRef.current = loadedItems
    const mode: ChatMode = VALID_MODES.has(thread.mode as ChatMode) ? (thread.mode as ChatMode) : "build"
    const nextSessions: Partial<Record<ChatMode, string>> = thread.sessionId ? { [mode]: thread.sessionId } : {}
    setSessionByMode(nextSessions)
    sessionByModeRef.current = nextSessions
    return mode
  }, [])

  const pendingApprovals = pendingApprovalCount(items)

  return {
    items,
    running: turnId !== null,
    pendingApprovals,
    sessionByMode,
    chatId,
    threads,
    refreshThreads,
    loadThread,
    start,
    decide,
    setCheckpoint,
    restore,
    stop,
    reset,
  }
}

export type AgentSession = ReturnType<typeof useAgentSession>

const MODE_INFO: Record<ChatMode, { label: string; blurb: string }> = {
  build: { label: "Build", blurb: "Creates and edits game files, stories, state schema, scenes, and assets with a git checkpoint." },
  plan: { label: "Plan", blurb: "Read-only on game files. Answers a review thread or question with a draft change plan to approve." },
  story: { label: "Story", blurb: "Drafts and edits passages. Every write asks you first, and the turn starts with a git checkpoint." },
  implement: { label: "Implement", blurb: "Runs an approved plan. It may edit only the files the plan names, then recaptures its shots." },
}

const PRIMARY_MODES: readonly ChatMode[] = ["build", "plan"]
const SECONDARY_MODES: readonly ChatMode[] = ["story", "implement"]

const STARTER_CHIPS: readonly { label: string; prompt: string; mode: ChatMode }[] = [
  { label: "Build a new scene", prompt: "Build a new playable scene and wire it into the project.", mode: "build" },
  { label: "Fix lint errors", prompt: "Inspect the current story's lint diagnostics and fix all lint errors.", mode: "build" },
  { label: "Generate a hero sprite", prompt: "Generate a crisp hero sprite asset for this game and save it in assets/generated.", mode: "build" },
  { label: "Check Godot scripts", prompt: "Run a Godot script and data check, and report or fix any issues found.", mode: "build" },
]

const QUICK_BACKENDS: readonly { id: AgentBackend; short: string }[] = [
  { id: "antigravity-cli", short: "Antigravity CLI" },
  { id: "claude-code", short: "Claude Code" },
  { id: "api-key", short: "Anthropic API" },
  { id: "gemini-cli", short: "Gemini CLI" },
  { id: "gemini-api", short: "Gemini API" },
]

const THINKING_LEVELS: readonly { id: ThinkingLevel; label: string }[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
]

function Diff({ text }: { text: string }) {
  return (
    <pre className="diff mono">
      {text.split("\n").map((l, i) => (
        <span key={i} className={cx(l.startsWith("+") && !l.startsWith("+++") && "d-add", l.startsWith("-") && !l.startsWith("---") && "d-del", l.startsWith("@@") && "d-hunk")}>
          {l + "\n"}
        </span>
      ))}
    </pre>
  )
}

function renderInline(nodes: readonly InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`
    switch (node.kind) {
      case "text":
        return node.text
      case "code":
        return (
          <code key={key} className="md-inline-code mono">
            {node.text}
          </code>
        )
      case "strong":
        return <strong key={key}>{renderInline(node.children, key)}</strong>
      case "em":
        return <em key={key}>{renderInline(node.children, key)}</em>
    }
  })
}

function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  return (
    <div className="md">
      {blocks.map((block, i) => {
        const key = `b-${i}`
        switch (block.kind) {
          case "heading": {
            const inner = renderInline(block.children, key)
            if (block.level === 1) return <h1 key={key}>{inner}</h1>
            if (block.level === 2) return <h2 key={key}>{inner}</h2>
            if (block.level === 3) return <h3 key={key}>{inner}</h3>
            if (block.level === 4) return <h4 key={key}>{inner}</h4>
            if (block.level === 5) return <h5 key={key}>{inner}</h5>
            return <h6 key={key}>{inner}</h6>
          }
          case "code":
            return (
              <pre key={key} className="md-code mono" data-lang={block.lang || undefined}>
                <code>{block.text}</code>
              </pre>
            )
          case "list": {
            const items = block.items.map((item, j) => <li key={`${key}-li-${j}`}>{renderInline(item, `${key}-li-${j}`)}</li>)
            return block.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>
          }
          case "paragraph":
            return <p key={key}>{renderInline(block.children, key)}</p>
        }
      })}
    </div>
  )
}

function ToolRow({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false)
  const preview = item.summary || item.output || ""
  const hasInputObj = Boolean(item.input && Object.keys(item.input).length > 0)
  return (
    <div className={cx("tool-card", item.ok === false && "is-fail", open && "is-open")}>
      <button
        type="button"
        className={cx("tool-line mono", item.ok === false && "is-fail")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-caret" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="tool-name">{item.tool}</span>
        {preview && <span className="tool-preview">{preview}</span>}
        {item.ok !== undefined ? <span className="tool-ok">{item.ok ? "ok" : "failed"}</span> : <span className="tool-pending">running…</span>}
      </button>
      {open && (
        <div className="tool-details">
          {item.summary && (
            <div className="tool-detail-sec">
              <span className="tool-detail-k">Input</span>
              <pre className="tool-detail-v mono">{item.summary}</pre>
            </div>
          )}
          {hasInputObj && (
            <div className="tool-detail-sec">
              <span className="tool-detail-k">Arguments</span>
              <pre className="tool-detail-v mono">{JSON.stringify(item.input, null, 2)}</pre>
            </div>
          )}
          {item.output !== undefined && (
            <div className="tool-detail-sec">
              <span className="tool-detail-k">Output</span>
              <pre className="tool-detail-v mono">{item.output || "(empty output)"}</pre>
            </div>
          )}
          {item.ok === undefined && item.output === undefined && <div className="tool-detail-note">Waiting for tool result…</div>}
        </div>
      )}
    </div>
  )
}

/** Plain-text backend names (no logos). */
export const BACKEND_LABEL: Record<AgentBackend, string> = {
  "claude-code": "Claude Code (your Claude sign-in)",
  "api-key": "Anthropic API key",
  "antigravity-cli": "Antigravity CLI (agy · Gemini 4 Neon & Claude)",
  "gemini-cli": "Gemini CLI (Google AI Pro / Ultra)",
  "gemini-api": "Gemini API (GEMINI_API_KEY)",
}

const PLAN_NAME: Record<string, string> = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise", free: "Free" }

/** One line about the Claude Code sign-in, e.g. "Signed in · Max plan". */
export function claudeCodeLine(s: AgentStatus["claudeCode"]): string {
  if (!s) return "Checking Claude Code…"
  if (!s.installed) return "Claude Code not found"
  if (!s.loggedIn) return "Not signed in"
  const plan = s.subscriptionType ? `${PLAN_NAME[s.subscriptionType] ?? s.subscriptionType} plan` : s.authMethod === "claude.ai" ? "Claude account" : (s.authMethod ?? "")
  return plan ? `Signed in · ${plan}` : "Signed in"
}

export function AgentView(props: {
  session: AgentSession
  status: AgentStatus | null
  onStatus(s: AgentStatus): void
  ctx: AgentContext
  setCtx(c: AgentContext): void
  storyRel: string | undefined
  activeContext?: ActiveContext
  activeContextLabel?: string
  prefill?: { prompt: string; nonce: number } | undefined
  onSettings(): void
  onToggleExpand?(): void
  onCloseRail?(): void
  onWorktreeApplied?(): void
  followAgent?: boolean
  onToggleFollowAgent?(): void
  compact?: boolean
  hideTileChrome?: boolean
  active?: boolean
}) {
  const {
    session,
    status,
    onStatus,
    ctx,
    setCtx,
    storyRel,
    activeContext,
    activeContextLabel,
    prefill,
    onSettings,
    onToggleExpand,
    onCloseRail,
    onWorktreeApplied,
    followAgent = true,
    onToggleFollowAgent,
    compact = false,
    hideTileChrome = false,
    active = true,
  } = props
  const [model, setModel] = useState<AgentModel>(status?.model ?? "claude-opus-5-5")
  const [prompt, setPrompt] = useState("")
  const [worktreeOpen, setWorktreeOpen] = useState(false)
  const [moreModesOpen, setMoreModesOpen] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const statusModel = status?.model
  useEffect(() => {
    if (statusModel) setModel(statusModel)
  }, [statusModel])

  // Load saved threads when AgentView mounts or becomes active.
  useEffect(() => {
    if (active) void session.refreshThreads()
  }, [active, session.refreshThreads])

  useSmokeReady("agent", !compact && active && status !== null)

  useEffect(() => {
    if (!prefill) return
    setPrompt(prefill.prompt)
    window.setTimeout(() => {
      const el = composerRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    }, 30)
  }, [prefill])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [session.items])

  const backend: AgentBackend = status?.backend ?? "api-key"
  const thinkingLevel: ThinkingLevel = status?.thinkingLevel ?? "high"
  const cc = status?.claudeCode
  const gc = status?.geminiCli
  const agy = status?.antigravityCli

  const pickBackend = (nextBackend: AgentBackend) => {
    const candidates =
      nextBackend === "antigravity-cli"
        ? status?.antigravityModels
        : nextBackend === "gemini-api" || nextBackend === "gemini-cli"
          ? status?.geminiModels
          : status?.claudeModels
    const nextModel = candidates && candidates.length > 0 && !candidates.includes(model) ? candidates[0] : undefined
    void window.river
      .setAgentPrefs({ backend: nextBackend, ...(nextModel ? { model: nextModel } : {}) })
      .then((updated) => {
        onStatus(updated)
        if (updated.model) setModel(updated.model)
      }, () => {})
  }

  const pickModel = (m: AgentModel) => {
    setModel(m)
    void window.river.setAgentPrefs({ model: m }).then(onStatus, () => {})
  }

  const pickThinking = (level: ThinkingLevel) => {
    void window.river.setThinkingLevel(level).then(onStatus, () => {})
  }

  const blocked = !status?.available
    ? "unavailable"
    : backend === "api-key" && !status.hasKey
      ? "nokey"
      : backend === "claude-code" && !(cc?.installed && cc.loggedIn)
        ? "nosignin"
        : backend === "gemini-api" && !status.hasGeminiKey
          ? "nogeminikey"
          : backend === "gemini-cli" && !(gc?.installed && gc.loggedIn)
            ? "nogeminisignin"
            : backend === "antigravity-cli" && !(agy?.installed && agy.loggedIn)
              ? "noantigravitysignin"
              : ctx.mode === "implement" && !ctx.planId
                ? "noplan"
                : null

  const sendText = (rawText: string, overrideMode?: ChatMode) => {
    const targetMode = overrideMode ?? ctx.mode
    const nextCtx: AgentContext =
      overrideMode && overrideMode !== ctx.mode
        ? { mode: overrideMode, threadId: overrideMode === "plan" ? ctx.threadId : undefined, planId: overrideMode === "implement" ? ctx.planId : undefined }
        : ctx
    if (overrideMode && overrideMode !== ctx.mode) setCtx(nextCtx)
    const text =
      rawText.trim() ||
      (targetMode === "plan" ? "Answer this review thread with a change plan." : targetMode === "implement" ? "Run the approved plan." : "")
    if (!text || blocked || session.running) return
    setPrompt("")
    void session.start(text, model, nextCtx, storyRel, {
      ...(activeContext ? { activeContext } : {}),
      ...(backend === "gemini-api" ? { thinkingLevel } : {}),
      backend,
    })
  }

  const send = () => sendText(prompt)

  const selectMode = (m: ChatMode) => {
    setCtx({ mode: m, threadId: m === "plan" ? ctx.threadId : undefined, planId: m === "implement" ? ctx.planId : undefined })
  }

  const showSecondaryModes = moreModesOpen || ctx.mode === "story" || ctx.mode === "implement" || Boolean(ctx.planId)

  const activeThreadInList = session.threads.some((t) => t.id === session.chatId)

  const providerControls = (
    <>
      <select
        className="agent-select"
        aria-label="Agent provider"
        value={backend}
        onChange={(e) => pickBackend(e.target.value as AgentBackend)}
        title="Switch AI provider"
      >
        {QUICK_BACKENDS.map((b) => (
          <option key={b.id} value={b.id}>
            {b.short}
          </option>
        ))}
      </select>
      <select
        className="agent-select agent-model-select"
        aria-label="Agent model"
        value={model}
        onChange={(e) => pickModel(e.target.value as AgentModel)}
        title="Switch model"
      >
        {modelOptions(status?.knownModels, model).map((m) => (
          <option key={m} value={m}>
            {modelLabel(m)}
          </option>
        ))}
      </select>
      {backend === "gemini-api" && (
        <select
          className="agent-select agent-think-select"
          aria-label="Thinking level"
          value={thinkingLevel}
          onChange={(e) => pickThinking(e.target.value as ThinkingLevel)}
          title="Gemini thinking depth"
        >
          {THINKING_LEVELS.map((t) => (
            <option key={t.id} value={t.id}>
              Think: {t.label}
            </option>
          ))}
        </select>
      )}
    </>
  )

  const threadControls = (
    <>
      <select
        className="agent-select agent-thread-select"
        aria-label="Chat thread"
        value={activeThreadInList ? session.chatId : "__current__"}
        onChange={(e) => {
          const id = e.target.value
          if (id === "__current__") return
          void session.loadThread(id).then((loadedMode) => {
            if (loadedMode) setCtx({ mode: loadedMode })
          })
        }}
      >
        {!activeThreadInList && <option value="__current__">Current thread</option>}
        {session.threads.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title} ({t.messageCount})
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn-tiny"
        data-action="new-chat-thread"
        disabled={session.running}
        onClick={session.reset}
        title="Start a new chat thread"
      >
        + New
      </button>
      <button type="button" className="btn-tiny" onClick={onSettings} title="Agent keys & settings">
        Keys
      </button>
    </>
  )

  return (
    <div className={cx("view agent-root", compact && "is-compact", hideTileChrome && "is-tile-hosted")}>
      <div className="agent-header">
        <div className="agent-header-row">
          {!hideTileChrome && <span className="tb-label">Agent</span>}
          <div className="seg agent-mode-seg" role="tablist" aria-label="Agent mode">
            {PRIMARY_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={ctx.mode === m}
                className={cx("seg-btn", ctx.mode === m && "is-on")}
                onClick={() => selectMode(m)}
              >
                {MODE_INFO[m].label}
              </button>
            ))}
            {showSecondaryModes ? (
              SECONDARY_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={ctx.mode === m}
                  className={cx("seg-btn seg-btn-sub", ctx.mode === m && "is-on")}
                  onClick={() => selectMode(m)}
                >
                  {MODE_INFO[m].label}
                </button>
              ))
            ) : (
              <button
                type="button"
                className="seg-btn seg-btn-more"
                onClick={() => setMoreModesOpen(true)}
                title="Show Story and Implement modes"
              >
                +
              </button>
            )}
          </div>
          <div className="tb-spacer" />
          {onToggleFollowAgent && (
            <button
              type="button"
              className={cx("btn-tiny", followAgent && "is-on")}
              data-action="toggle-follow-agent"
              onClick={onToggleFollowAgent}
              title={followAgent ? "Following agent actions across stages (click to pause)" : "Paused following agent navigation (click to follow)"}
            >
              Follow
            </button>
          )}
          <button
            type="button"
            className={cx("btn-tiny", worktreeOpen && "is-on")}
            data-action="toggle-worktree-diff"
            onClick={() => setWorktreeOpen((v) => !v)}
            title="Inspect and apply git worktree branch changes"
          >
            Worktree
          </button>
          {!hideTileChrome && onToggleExpand && (
            <button
              type="button"
              className="icon-btn agent-head-icon"
              data-action="toggle-agent-expand"
              onClick={onToggleExpand}
              title={compact ? "Expand Agent to full screen" : "Dock Agent to side rail"}
              aria-label={compact ? "Expand Agent" : "Dock Agent"}
            >
              {compact ? "⤢" : "⤡"}
            </button>
          )}
          {!hideTileChrome && compact && onCloseRail && (
            <button
              type="button"
              className="icon-btn agent-head-icon"
              data-action="close-agent-rail"
              onClick={onCloseRail}
              title="Collapse Agent Rail"
              aria-label="Collapse Agent Rail"
            >
              ×
            </button>
          )}
        </div>

        {hideTileChrome ? (
          <div className="agent-header-row agent-controls-row agent-unified-row">
            {providerControls}
            {threadControls}
          </div>
        ) : (
          <>
            <div className="agent-header-row agent-controls-row">{providerControls}</div>
            <div className="agent-header-row agent-threads-row">{threadControls}</div>
          </>
        )}
      </div>

      {worktreeOpen && (
        <WorktreeDiffPanel
          onApplied={() => onWorktreeApplied?.()}
          onClose={() => setWorktreeOpen(false)}
        />
      )}

      <div className="agentview">
        <div className="chat">
          <div className="chat-log" ref={log}>
            {status && !status.available && (
              <div className="banner banner-warn">
                <b>Agent unavailable.</b> {status.reason} The rest of River works without it.
              </div>
            )}
            {blocked === "nokey" && (
              <div className="banner">
                Add an Anthropic API key to talk to the agent. It is encrypted with the system keychain and never leaves the main process.{" "}
                <button className="link-btn" onClick={onSettings}>
                  Add key
                </button>
              </div>
            )}
            {blocked === "nosignin" && (
              <div className="banner">
                {claudeCodeLine(cc ?? null)}. River runs your own Claude Code; sign in to it, or switch provider above.{" "}
                <button className="link-btn" onClick={onSettings}>
                  Open settings
                </button>
              </div>
            )}
            {blocked === "nogeminikey" && (
              <div className="banner">
                Add a Gemini API key to use Gemini API (Interactions).{" "}
                <button className="link-btn" onClick={onSettings}>
                  Add Gemini key
                </button>
              </div>
            )}
            {blocked === "nogeminisignin" && (
              <div className="banner">
                {!gc?.installed ? "Gemini CLI not found on PATH." : "Gemini CLI is not signed in."} Sign in or switch provider above.{" "}
                <button className="link-btn" onClick={() => void window.river.openGeminiSignIn()}>
                  Sign in
                </button>{" "}
                ·{" "}
                <button className="link-btn" onClick={onSettings}>
                  Settings
                </button>
              </div>
            )}
            {blocked === "noantigravitysignin" && (
              <div className="banner">
                {!agy?.installed ? "Antigravity CLI (agy) not found on PATH." : "Antigravity CLI is not signed in."} Sign in or switch provider above.{" "}
                <button className="link-btn" onClick={() => void window.river.openAntigravitySignIn()}>
                  Sign in
                </button>{" "}
                ·{" "}
                <button className="link-btn" onClick={onSettings}>
                  Settings
                </button>
              </div>
            )}
            {session.items.length === 0 && (
              <div className="chat-empty">
                <h2>{MODE_INFO[ctx.mode].label} mode</h2>
                <p>{MODE_INFO[ctx.mode].blurb}</p>
                <div className="starter-chips" aria-label="Starter actions">
                  {STARTER_CHIPS.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      className="starter-chip"
                      onClick={() => {
                        if (blocked) {
                          setPrompt(chip.prompt)
                          composerRef.current?.focus()
                        } else {
                          sendText(chip.prompt, chip.mode)
                        }
                      }}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                {!compact && (
                  <ul className="mode-cards">
                    {(["build", "plan", "story", "implement"] as ChatMode[]).map((m) => (
                      <li key={m} className={cx(ctx.mode === m && "is-on")}>
                        <b>{MODE_INFO[m].label}</b>
                        <span>{MODE_INFO[m].blurb}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {session.items.map((it, i) => {
              switch (it.kind) {
                case "user":
                  return (
                    <div key={i} className="msg msg-user">
                      <span className="msg-mode">{it.mode}</span>
                      {it.text}
                    </div>
                  )
                case "assistant":
                  return (
                    <div key={i} className={cx("msg msg-agent", it.streaming && "is-streaming")} aria-busy={it.streaming || undefined}>
                      <Markdown text={it.text} />
                    </div>
                  )
                case "tool":
                  return <ToolRow key={i} item={it} />
                case "permission":
                  return (
                    <div key={i} className={cx("approval", it.decided && `is-${it.decided}`)}>
                      <header>
                        <span className="approval-k">Approval needed</span>
                        <span className="mono approval-tool">{it.request.tool}</span>
                      </header>
                      <p className="approval-sum">{it.request.summary}</p>
                      {it.request.diff && <Diff text={it.request.diff} />}
                      <footer>
                        {it.decided ? (
                          <span className="approval-done">{it.decided === "allow" ? "Approved" : "Rejected"}</span>
                        ) : (
                          <>
                            <button className="btn" onClick={() => void session.decide(i, it.request, false)}>
                              Reject
                            </button>
                            <button className="btn btn-primary" onClick={() => void session.decide(i, it.request, true)}>
                              Approve
                            </button>
                          </>
                        )}
                      </footer>
                    </div>
                  )
                case "checkpoint":
                  return (
                    <div key={i} className="checkpoint">
                      <span className="cp-k">Checkpoint</span>
                      <span className="mono cp-ref">{it.ref}</span>
                      <span className="tb-spacer" />
                      {it.state === "idle" && (
                        <button className="btn" disabled={session.running} onClick={() => session.setCheckpoint(i, { state: "confirm" })}>
                          Undo turn
                        </button>
                      )}
                      {it.state === "confirm" && (
                        <span className="cp-confirm">
                          Restore the game files to before this turn? River's own review threads, plans and boards (.river/) are kept.
                          <button className="btn" onClick={() => session.setCheckpoint(i, { state: "idle" })}>
                            Cancel
                          </button>
                          <button className="btn btn-danger" onClick={() => void session.restore(i, it.ref)}>
                            Restore
                          </button>
                        </span>
                      )}
                      {it.state === "restoring" && <span className="sec-hint">Restoring…</span>}
                      {it.state === "restored" && <span className="cp-done">Files restored</span>}
                      {it.error && <span className="err-note">{it.error}</span>}
                    </div>
                  )
                case "note":
                  return (
                    <div key={i} className="note-line">
                      {it.text}
                    </div>
                  )
                case "error":
                  return (
                    <div key={i} className="banner banner-err">
                      {it.text}
                    </div>
                  )
              }
            })}
            {session.running && !(session.items.at(-1)?.kind === "assistant" && (session.items.at(-1) as { streaming?: boolean }).streaming) && <div className="typing">working…</div>}
          </div>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            <div className="composer-ctx">
              <span className={cx("ctx-pill", `mode-${ctx.mode}`)}>{MODE_INFO[ctx.mode].label}</span>
              {activeContextLabel && (
                <span className="ctx-pill ctx-live mono" data-active-context={activeContextLabel} title="Current workspace context sent to the agent">
                  {activeContextLabel}
                </span>
              )}
              {storyRel && ctx.mode === "story" && <span className="ctx-pill mono">{storyRel}</span>}
              {ctx.threadId && <span className="ctx-pill mono">thread {ctx.threadId}</span>}
              {ctx.planId && <span className="ctx-pill mono">plan {ctx.planId}</span>}
              {blocked === "noplan" && <span className="sec-hint">Pick an approved plan in Game → Frames → “Run approved plan”.</span>}
              {session.sessionByMode[ctx.mode] && <span className="sec-hint">continuing session</span>}
            </div>
            <textarea
              ref={composerRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  send()
                }
              }}
              placeholder={
                ctx.mode === "build"
                  ? "Ask to build scenes, edit stories, generate sprites, or run checks…"
                  : ctx.mode === "story"
                    ? "Ask for a new branch, a rewrite, a fix for a lint problem…"
                    : ctx.mode === "plan"
                      ? "Ask for a read-only plan or analysis…"
                      : "Notes for the implementer (optional)…"
              }
              rows={compact ? 2 : 3}
              disabled={Boolean(blocked)}
            />
            <div className="composer-foot">
              <span className="sec-hint">Ctrl+Enter to send</span>
              {session.running ? (
                <button type="button" className="btn btn-danger" onClick={session.stop}>
                  Stop
                </button>
              ) : (
                <button className="btn btn-primary" disabled={Boolean(blocked)}>
                  Send
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}
