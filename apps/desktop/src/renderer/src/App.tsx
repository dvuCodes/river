import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ActiveContext } from "@river/agent"
import type { AgentStatus, CanvasTheme, ImageGenStatus, PlaySnapshot, ProjectInfo, StoryDTO, ViewId } from "../../shared/api"
import { NewProjectDialog } from "./components/NewProjectDialog"
import { ProjectDrawer } from "./components/ProjectDrawer"
import { SettingsDialog } from "./components/SettingsDialog"
import { cx, errorText, isSmoke } from "./util"
import { type AgentContext, type AgentSession, AgentView, useAgentSession } from "./views/AgentView"
import { type AssetsTabId, resolveAgentNavigation } from "./views/agentNav"
import { AssetsView } from "./views/AssetsView"
import { CanvasView } from "./views/CanvasView"
import type { AgentIntent } from "./views/FramesView"
import { GameView } from "./views/GameView"
import { PathsView } from "./views/PathsView"
import { PlaytestView } from "./views/PlaytestView"
import { StoryMapView } from "./views/StoryMapView"

const NAV: { id: ViewId; label: string; icon: ReactNode }[] = [
  {
    id: "story-map",
    label: "Story",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden>
        <rect x="1.5" y="2" width="5" height="4" rx="1" />
        <rect x="9.5" y="2" width="5" height="4" rx="1" />
        <rect x="9.5" y="10" width="5" height="4" rx="1" />
        <path d="M6.5 4h3M8 4v8h1.5" />
      </svg>
    ),
  },
  {
    id: "frames",
    label: "Game",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden>
        <rect x="1.5" y="3" width="13" height="10" rx="1.2" />
        <path d="M6.5 5.8v4.4L10.5 8z" />
      </svg>
    ),
  },
  {
    id: "assets",
    label: "Assets",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden>
        <rect x="2" y="2" width="5" height="5" rx="0.8" />
        <rect x="9" y="2" width="5" height="5" rx="0.8" />
        <rect x="2" y="9" width="5" height="5" rx="0.8" />
        <path d="M11.5 9.2v4.6M9.2 11.5h4.6" />
      </svg>
    ),
  },
  {
    id: "canvas",
    label: "Board",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden>
        <rect x="1.5" y="2.5" width="6" height="5" rx="0.8" />
        <rect x="9" y="6" width="5.5" height="6.5" rx="0.8" />
        <path d="M2.5 11.5c1.5-1.8 3-1.8 4.2 0s2 .8 2-.2" />
      </svg>
    ),
  },
]

const RAIL_MIN_W = 300
const RAIL_MAX_W = 680
const RAIL_DEFAULT_W = 390

function RiverMark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden>
      <path d="M2 8c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
      <path d="M2 13c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
      <path d="M2 18c3-3 5 3 8 0s5 3 8 0 3-1 4-1" />
    </svg>
  )
}

function Welcome(props: { project: ProjectInfo | null; onOpen(): void; onNewProject(): void }) {
  return (
    <div className="welcome">
      <RiverMark />
      <h1>River</h1>
      <p>Open a game folder that has a river.json, or scaffold a new game project with starter story, state, and runtime.</p>
      {props.project?.error && (
        <div className="banner banner-err">
          <b className="mono">{props.project.root}</b>
          <br />
          {props.project.error}
        </div>
      )}
      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={props.onOpen}>
          Open project…
        </button>
        <button className="btn" data-action="new-project" onClick={props.onNewProject}>
          New game project
        </button>
      </div>
    </div>
  )
}

function ProjectViewHost(props: {
  project: ProjectInfo
  view: ViewId
  storyRel: string
  setStoryRel(rel: string): void
  story: StoryDTO | null
  setStory(s: StoryDTO | null): void
  storyError: string | null
  selectedId: string | undefined
  setSelectedId(id: string | undefined): void
  playReq: { from?: string | undefined; nonce: number }
  playSnap: PlaySnapshot | null
  setPlaySnap(s: PlaySnapshot | null): void
  playStartedNonce: number | null
  setPlayStartedNonce(n: number): void
  storyStale: boolean
  setStoryStale(stale: boolean): void
  previewReloadNonce: number
  onAutoExported(): void
  onPlayFrom(name: string): void
  onEditPassage(passageId: string): void
  onOpenPassage(story: string, passageId: string): void
  onOpenFrame(shotId: string, frame?: number): void
  onOpenAssets(): void
  onProjectUpdated(project: ProjectInfo, nextStoryRel?: string): void
  onAskAgentPrompt(prompt: string): void
  storyFocus?: { storyRel?: string | undefined; id: string; nonce: number } | undefined
  frameFocus?: { shotId: string; frame?: number | undefined; nonce: number } | undefined
  assetsFocus?: { tab?: AssetsTabId | undefined; selectLatest?: boolean | undefined; nonce: number } | undefined
  agentPrefill?: { prompt: string; nonce: number } | undefined
  openBoard: string
  setBoard(b: string): void
  storyTick: { rel: string; n: number } | null
  canvasTheme: CanvasTheme
  onCanvasTheme(t: CanvasTheme): void
  framesTick: number
  assetsTick: number
  onAgentIntent(i: AgentIntent): void
  onOpenBoard(): void
  imageStatus: ImageGenStatus | null
  onOpenSettings(): void
  agent: AgentSession
  agentStatus: AgentStatus | null
  setAgentStatus(s: AgentStatus): void
  agentCtx: AgentContext
  setAgentCtx(c: AgentContext): void
  activeContext: ActiveContext
  activeContextLabel: string
  onToggleExpandAgent(): void
  onWorktreeApplied(): void
  followAgent: boolean
  onToggleFollowAgent(): void
}) {
  const {
    project,
    view,
    storyRel,
    setStoryRel,
    story,
    setStory,
    storyError,
    selectedId,
    setSelectedId,
    playReq,
    playSnap,
    setPlaySnap,
    playStartedNonce,
    setPlayStartedNonce,
    storyStale,
    setStoryStale,
    previewReloadNonce,
    onAutoExported,
    onPlayFrom,
    onEditPassage,
    onOpenPassage,
    onOpenFrame,
    onOpenAssets,
    onProjectUpdated,
    onAskAgentPrompt,
    storyFocus,
    frameFocus,
    assetsFocus,
    agentPrefill,
    openBoard,
    setBoard,
    storyTick,
    canvasTheme,
    onCanvasTheme,
    framesTick,
    assetsTick,
    onAgentIntent,
    onOpenBoard,
    imageStatus,
    onOpenSettings,
    agent,
    agentStatus,
    setAgentStatus,
    agentCtx,
    setAgentCtx,
    activeContext,
    activeContextLabel,
    onToggleExpandAgent,
    onWorktreeApplied,
    followAgent,
    onToggleFollowAgent,
  } = props
  const [visited, setVisited] = useState<ReadonlySet<ViewId>>(() => new Set([view]))
  const [emptyStoryErr, setEmptyStoryErr] = useState<string | null>(null)
  useEffect(() => {
    setVisited((cur) => (cur.has(view) ? cur : new Set(cur).add(view)))
  }, [view])

  const hasStories = project.stories.length > 0
  const showNoStories = !hasStories && (view === "story-map" || view === "paths" || view === "playtest")
  const isMounted = (id: ViewId) => view === id || visited.has(id)

  const handleSetPlaySnap = useCallback(
    (s: PlaySnapshot | null) => {
      setPlaySnap(s)
      setStoryStale(false)
    },
    [setPlaySnap, setStoryStale],
  )

  return (
    <div className="view-stack">
      {showNoStories && (
        <div className="empty-state">
          <h2>No stories</h2>
          <p>Create a new .twee story or import a Twine HTML story to get started.</p>
          {emptyStoryErr && <p className="err-note">{emptyStoryErr}</p>}
          <div className="welcome-actions">
            <button
              className="btn btn-primary"
              onClick={() => {
                setEmptyStoryErr(null)
                void window.river
                  .createStory("main.twee", project.name)
                  .then((res) => onProjectUpdated(res.project, res.rel))
                  .catch((err) => setEmptyStoryErr(errorText(err)))
              }}
            >
              + New story
            </button>
            <button
              className="btn"
              onClick={() => {
                setEmptyStoryErr(null)
                void window.river
                  .importTwine()
                  .then((res) => {
                    if (res && res.imported[0]) onProjectUpdated(res.project, res.imported[0])
                  })
                  .catch((err) => setEmptyStoryErr(errorText(err)))
              }}
            >
              Import Twine
            </button>
          </div>
        </div>
      )}
      {hasStories && isMounted("story-map") && (
        <div className={cx("view-slot", view !== "story-map" && "is-hidden")} hidden={view !== "story-map"}>
          <StoryMapView
            active={view === "story-map"}
            board={openBoard}
            hasCheckData={Boolean(project.hasCheckData)}
            stories={project.stories}
            storyRel={storyRel}
            onStory={setStoryRel}
            story={story}
            storyError={storyError}
            selectedId={selectedId}
            onSelect={setSelectedId}
            externalFocus={storyFocus}
            onStoryChanged={(s) => {
              // River's own writes are not echoed by the watcher, so mark an open playtest stale here.
              setStory(s)
              setStoryStale(true)
            }}
            onAutoExported={onAutoExported}
            onProjectUpdated={onProjectUpdated}
            onAskAgent={onAskAgentPrompt}
            onPlayFrom={onPlayFrom}
            playSnap={playSnap}
            setPlaySnap={handleSetPlaySnap}
            playReq={playReq}
            playStartedNonce={playStartedNonce}
            setPlayStartedNonce={setPlayStartedNonce}
            storyStale={storyStale}
          />
        </div>
      )}
      {hasStories && isMounted("paths") && (
        <div className={cx("view-slot", view !== "paths" && "is-hidden")} hidden={view !== "paths"}>
          <PathsView
            active={view === "paths"}
            stories={project.stories}
            storyRel={storyRel}
            onStory={setStoryRel}
            story={story}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </div>
      )}
      {hasStories && isMounted("playtest") && (
        <div className={cx("view-slot", view !== "playtest" && "is-hidden")} hidden={view !== "playtest"}>
          <PlaytestView
            active={view === "playtest"}
            stories={project.stories}
            storyRel={storyRel}
            onStory={setStoryRel}
            story={story}
            snap={playSnap}
            setSnap={handleSetPlaySnap}
            startReq={playReq}
            startedNonce={playStartedNonce}
            setStartedNonce={setPlayStartedNonce}
            storyStale={storyStale && playSnap !== null}
            onEditPassage={onEditPassage}
          />
        </div>
      )}
      {isMounted("canvas") && (
        <div className={cx("view-slot", view !== "canvas" && "is-hidden")} hidden={view !== "canvas"}>
          <CanvasView
            active={view === "canvas"}
            board={openBoard}
            onBoard={setBoard}
            storyTick={storyTick}
            theme={canvasTheme}
            onTheme={onCanvasTheme}
            imageStatus={imageStatus}
            onOpenSettings={onOpenSettings}
            onOpenPassage={onOpenPassage}
            onOpenFrame={onOpenFrame}
            onOpenAssets={onOpenAssets}
          />
        </div>
      )}
      {isMounted("frames") && (
        <div className={cx("view-slot", view !== "frames" && "is-hidden")} hidden={view !== "frames"}>
          <GameView
            active={view === "frames"}
            project={project}
            tick={framesTick}
            previewReloadNonce={previewReloadNonce}
            board={openBoard}
            focusShot={frameFocus}
            onAgent={onAgentIntent}
            onOpenBoard={onOpenBoard}
            onAskAgent={onAskAgentPrompt}
          />
        </div>
      )}
      {isMounted("assets") && (
        <div className={cx("view-slot", view !== "assets" && "is-hidden")} hidden={view !== "assets"}>
          <AssetsView
            active={view === "assets"}
            tick={assetsTick}
            focus={assetsFocus}
            board={openBoard}
            imageStatus={imageStatus}
            onOpenSettings={onOpenSettings}
            onOpenBoard={onOpenBoard}
          />
        </div>
      )}
      {isMounted("agent") && (
        <div className={cx("view-slot", view !== "agent" && "is-hidden")} hidden={view !== "agent"}>
          <AgentView
            active={view === "agent"}
            session={agent}
            status={agentStatus}
            onStatus={setAgentStatus}
            ctx={agentCtx}
            setCtx={setAgentCtx}
            storyRel={storyRel || undefined}
            activeContext={activeContext}
            followAgent={followAgent}
            onToggleFollowAgent={onToggleFollowAgent}
            activeContextLabel={activeContextLabel}
            prefill={agentPrefill}
            onSettings={onOpenSettings}
            onToggleExpand={onToggleExpandAgent}
            onWorktreeApplied={onWorktreeApplied}
          />
        </div>
      )}
    </div>
  )
}

export function App() {
  const [project, setProject] = useState<ProjectInfo | null | undefined>(undefined)
  const [view, setView] = useState<ViewId>("story-map")
  const [lastStageView, setLastStageView] = useState<ViewId>("story-map")
  const [agentRailOpen, setAgentRailOpen] = useState(!isSmoke)
  const [railWidth, setRailWidth] = useState(RAIL_DEFAULT_W)
  const [resizingRail, setResizingRail] = useState(false)
  const [storyRel, setStoryRel] = useState<string>("")
  const [story, setStory] = useState<StoryDTO | null>(null)
  const [storyError, setStoryError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [playReq, setPlayReq] = useState<{ from?: string | undefined; nonce: number }>({ nonce: 0 })
  const [playSnap, setPlaySnap] = useState<PlaySnapshot | null>(null)
  const [playStartedNonce, setPlayStartedNonce] = useState<number | null>(null)
  const [storyStale, setStoryStale] = useState(false)
  const [framesTick, setFramesTick] = useState(0)
  const [assetsTick, setAssetsTick] = useState(0)
  const [previewReloadNonce, setPreviewReloadNonce] = useState(0)
  const [storyTick, setStoryTick] = useState<{ rel: string; n: number } | null>(null)
  const [agentCtx, setAgentCtx] = useState<AgentContext>({ mode: "build" })
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null)
  const [imageStatus, setImageStatus] = useState<ImageGenStatus | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [projectDrawerOpen, setProjectDrawerOpen] = useState(false)
  const [storyFocus, setStoryFocus] = useState<{ storyRel?: string | undefined; id: string; nonce: number } | undefined>()
  const [frameFocus, setFrameFocus] = useState<{ shotId: string; frame?: number | undefined; nonce: number } | undefined>()
  const [assetsFocus, setAssetsFocus] = useState<{ tab?: AssetsTabId | undefined; selectLatest?: boolean | undefined; nonce: number } | undefined>()
  const [agentPrefill, setAgentPrefill] = useState<{ prompt: string; nonce: number } | undefined>()
  const [followAgent, setFollowAgent] = useState(true)
  const onToggleFollowAgent = useCallback(() => setFollowAgent((v) => !v), [])
  const followAgentRef = useRef(followAgent)
  followAgentRef.current = followAgent
  const [board, setBoard] = useState<string | null>(null)
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>("paper")

  const navigateView = useCallback((next: ViewId) => {
    setView(next)
    if (next !== "agent") setLastStageView(next)
  }, [])

  const agent = useAgentSession({
    onEvent: (event) => {
      if (!followAgentRef.current) return
      const target = resolveAgentNavigation(event)
      if (!target) return
      navigateView(target.view)
      if (target.view === "assets") {
        setAssetsFocus({ tab: target.assetsTab, selectLatest: target.selectLatestAsset, nonce: Date.now() })
        if (target.refreshAssets) setAssetsTick((t) => t + 1)
      }
      if (target.view === "frames") {
        if (target.shotId) setFrameFocus({ shotId: target.shotId, nonce: Date.now() })
        if (target.refreshFrames) setFramesTick((t) => t + 1)
      }
    },
  })
  const agentReset = agent.reset
  const storyRelRef = useRef(storyRel)
  storyRelRef.current = storyRel
  const rootRef = useRef<string | null>(null)

  const applyProject = useCallback(
    (p: ProjectInfo | null) => {
      setProject(p)
      if (!p || p.error) {
        if (rootRef.current !== null) {
          rootRef.current = null
          setStoryRel("")
          setStory(null)
          setStoryError(null)
          setPlaySnap(null)
          setPlayReq((r) => ({ nonce: r.nonce + 1 }))
          setPlayStartedNonce(null)
          setStoryStale(false)
          setSelectedId(undefined)
          setStoryFocus(undefined)
          setFrameFocus(undefined)
          setAgentPrefill(undefined)
          setAgentCtx({ mode: "build" })
          setBoard(null)
          agentReset()
        }
        return
      }
      const rootChanged = rootRef.current !== p.root
      rootRef.current = p.root
      if (rootChanged) {
        setBoard(p.board)
        setStoryRel(p.stories[0] ?? "")
        setStory(null)
        setStoryError(null)
        setPlaySnap(null)
        setPlayReq((r) => ({ nonce: r.nonce + 1 }))
        setPlayStartedNonce(null)
        setStoryStale(false)
        setSelectedId(undefined)
        setStoryFocus(undefined)
        setFrameFocus(undefined)
        setAgentPrefill(undefined)
        setAgentCtx({ mode: "build" })
        if (!isSmoke) setAgentRailOpen(true)
        agentReset()
      } else {
        setStoryRel((cur) => (cur && p.stories.includes(cur) ? cur : (p.stories[0] ?? "")))
      }
      void window.river.imageGenStatus().then(setImageStatus, () => undefined)
    },
    [agentReset],
  )

  const chooseCanvasTheme = (t: CanvasTheme) => {
    setCanvasTheme(t)
    void window.river.setCanvasTheme(t)
  }

  useEffect(() => {
    // The first render waits for the theme too, so the canvas never flashes the wrong one.
    void Promise.all([window.river.getProject(), window.river.canvasTheme().catch((): CanvasTheme => "paper")]).then(([p, t]) => {
      setCanvasTheme(t)
      applyProject(p)
    })
    void window.river.imageGenStatus().then(setImageStatus, () => undefined)
    void window.river.agentStatus().then(setAgentStatus, () =>
      setAgentStatus({
        available: false,
        reason: "Status check failed.",
        hasKey: false,
        encryptionAvailable: false,
        backend: "api-key",
        backendChosen: false,
        knownModels: [],
        model: "claude-opus-5-5",
        claudeCode: null,
        selfCheck: true,
      }),
    )
    return window.river.onNavigate((v) => navigateView(v))
  }, [applyProject, navigateView])

  // Coming back to the window (e.g. from the Claude/Gemini sign-in terminal): check the sign-in again, but only while it
  // matters (Settings is open, or CLI backend is not signed in).
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  const agentStatusRef = useRef(agentStatus)
  agentStatusRef.current = agentStatus
  useEffect(() => {
    const onFocus = () => {
      const s = agentStatusRef.current
      const claudeReady = s?.claudeCode?.loggedIn
      const geminiReady = s?.geminiCli?.loggedIn
      const antigravityReady = s?.antigravityCli?.loggedIn
      if (!settingsOpenRef.current && claudeReady && geminiReady && antigravityReady) return
      void window.river.refreshAgentStatus().then(setAgentStatus, () => {})
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [])

  const loadStory = useCallback(async (rel: string, expectedRoot?: string | null) => {
    if (!rel) return
    const targetRoot = expectedRoot ?? rootRef.current
    try {
      const s = await window.river.loadStory(rel)
      if (rel !== storyRelRef.current || targetRoot !== rootRef.current) return
      setStory(s)
      setStoryError(null)
      setSelectedId((id) => {
        if (id && s.passages.some((p) => p.id === id)) return id
        if (isSmoke) return [...s.passages].sort((a, b) => b.choices.length - a.choices.length)[0]?.id
        return undefined
      })
    } catch (err) {
      if (rel !== storyRelRef.current || targetRoot !== rootRef.current) return
      setStoryError(errorText(err))
    }
  }, [])

  const projectRoot = project && !project.error ? project.root : null
  const prevStoryRelRef = useRef(storyRel)
  useEffect(() => {
    setStory(null)
    setPlaySnap(null)
    setStoryStale(false)
    if (prevStoryRelRef.current !== storyRel) {
      prevStoryRelRef.current = storyRel
      setPlayReq((r) => (r.from !== undefined ? { nonce: r.nonce + 1 } : r))
    }
    if (projectRoot && storyRel) void loadStory(storyRel, projectRoot)
  }, [projectRoot, storyRel, loadStory])

  // Live reload: main batches file changes; reload only what they touch, keeping selection.
  useEffect(
    () =>
      window.river.onFsChange((changes) => {
        const rel = storyRelRef.current
        if (changes.some((c) => (c.kind === "story" && c.rel === rel) || c.kind === "state")) {
          void loadStory(rel)
          setStoryStale(true)
        }
        if (changes.some((c) => c.kind === "manifest" || (c.kind === "story" && c.rel !== rel))) {
          void window.river.getProject().then(applyProject)
        }
        for (const c of changes) if (c.kind === "story") setStoryTick((t) => ({ rel: c.rel, n: (t?.n ?? 0) + 1 }))
        if (changes.some((c) => c.kind === "review" || c.kind === "plans" || c.kind === "manifest" || c.kind === "captures")) {
          setFramesTick((t) => t + 1)
        }
        if (changes.some((c) => c.kind === "assets" || c.kind === "manifest")) {
          setAssetsTick((t) => t + 1)
        }
      }),
    [loadStory, applyProject],
  )

  const focusAgent = useCallback(() => {
    if (isSmoke) {
      setView("agent")
      return
    }
    if (view !== "agent") setAgentRailOpen(true)
  }, [view])

  const onAgentIntent = (i: AgentIntent) => {
    setAgentCtx(i.mode === "plan" ? { mode: "plan", threadId: i.threadId } : { mode: "implement", planId: i.planId })
    focusAgent()
  }

  const onAskAgentPrompt = (prompt: string) => {
    setAgentCtx({ mode: "build" })
    setAgentPrefill({ prompt, nonce: Date.now() })
    focusAgent()
  }

  const openPassageInStoryMap = useCallback(
    (targetStory: string, passageId: string) => {
      const resolvedStory = targetStory || storyRelRef.current
      if (targetStory && targetStory !== storyRelRef.current) {
        setStoryRel(targetStory)
      }
      setSelectedId(passageId)
      setStoryFocus({ storyRel: resolvedStory || undefined, id: passageId, nonce: Date.now() })
      navigateView("story-map")
    },
    [navigateView],
  )

  const openFrameInFramesView = useCallback(
    (shotId: string, frame?: number) => {
      setFrameFocus({ shotId, frame, nonce: Date.now() })
      navigateView("frames")
    },
    [navigateView],
  )

  const handleProjectUpdated = useCallback(
    (next: ProjectInfo, nextStoryRel?: string) => {
      applyProject(next)
      if (nextStoryRel) setStoryRel(nextStoryRel)
    },
    [applyProject],
  )

  const handleWorktreeApplied = useCallback(() => {
    void window.river.getProject().then(applyProject)
    if (storyRelRef.current) void loadStory(storyRelRef.current)
    setFramesTick((t) => t + 1)
    setAssetsTick((t) => t + 1)
    setPreviewReloadNonce((n) => n + 1)
    setStoryStale(true)
  }, [applyProject, loadStory])

  const startRailResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = railWidth
    setResizingRail(true)
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(RAIL_MIN_W, Math.min(RAIL_MAX_W, startW + (startX - ev.clientX)))
      setRailWidth(next)
    }
    const onUp = () => {
      setResizingRail(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  const openBoard = board ?? project?.board ?? "main"

  const { activeContext, activeContextLabel } = useMemo(() => {
    const lintErrors = story ? story.diagnostics.filter((d) => d.severity === "error").length : 0
    const lintSummary = lintErrors > 0 ? `${lintErrors} lint error${lintErrors === 1 ? "" : "s"}` : undefined
    const selectedPassage = story?.passages.find((p) => p.id === selectedId)
    if (view === "story-map" || view === "paths" || view === "playtest") {
      const ctx: ActiveContext = {
        stage: "story",
        ...(selectedId ? { selectedPassageId: selectedId } : {}),
        ...(lintSummary ? { lintSummary } : {}),
      }
      const label = selectedPassage ? `Story · ${selectedPassage.name}` : story ? `Story · ${story.title}` : "Story"
      return { activeContext: ctx, activeContextLabel: label }
    }
    if (view === "frames") {
      const ctx: ActiveContext = {
        stage: "game",
        ...(frameFocus?.shotId ? { activeShotId: frameFocus.shotId } : {}),
        ...(lintSummary ? { lintSummary } : {}),
      }
      const label = project?.hasWebPreview ? "Game · web-canvas" : `Game · ${project?.engine ?? "frames"}`
      return { activeContext: ctx, activeContextLabel: label }
    }
    if (view === "assets") {
      return { activeContext: { stage: "assets" } as ActiveContext, activeContextLabel: "Assets" }
    }
    if (view === "canvas") {
      return { activeContext: { stage: "board" } as ActiveContext, activeContextLabel: `Board · ${openBoard}` }
    }
    return { activeContext: { stage: "agent" } as ActiveContext, activeContextLabel: "Agent" }
  }, [view, story, selectedId, frameFocus, project, openBoard])

  if (project === undefined || (project && !project.error && board === null)) return <div className="boot" />
  if (project === null || project.error) {
    return (
      <>
        <Welcome
          project={project}
          onOpen={() => {
            void window.river.pickProject().then(applyProject)
          }}
          onNewProject={() => setNewProjectOpen(true)}
        />
        {newProjectOpen && (
          <NewProjectDialog
            onCreated={applyProject}
            onClose={() => setNewProjectOpen(false)}
          />
        )}
      </>
    )
  }

  const showRail = agentRailOpen && view !== "agent"
  const agentVisible = showRail || view === "agent"

  const toggleAgentRail = () => {
    if (view === "agent") {
      navigateView(lastStageView === "agent" ? "story-map" : lastStageView)
      setAgentRailOpen(true)
    } else {
      setAgentRailOpen((open) => !open)
    }
  }

  const toggleExpandAgent = () => {
    if (view === "agent") {
      navigateView(lastStageView === "agent" ? "story-map" : lastStageView)
      setAgentRailOpen(true)
    } else {
      setView("agent")
    }
  }

  const isStageActive = (id: ViewId) => {
    if (id === "story-map") return view === "story-map" || view === "paths" || view === "playtest"
    return view === id
  }

  return (
    <div className={cx("app", showRail && "has-agent-rail", resizingRail && "is-resizing-rail")}>
      <nav className="sidebar">
        <div className="brand">
          <RiverMark />
          <span>River</span>
        </div>
        <button className="project-btn" title={project.root} onClick={() => void window.river.pickProject().then(applyProject)}>
          <span className="project-name">{project.name}</span>
          <span className="project-root mono">{project.root.split(/[\\/]/).slice(-2).join("/")}</span>
        </button>
        <div className="project-quick-actions">
          <button
            type="button"
            className="btn"
            data-action="open-project-drawer"
            onClick={() => setProjectDrawerOpen(true)}
            title="Brief & Voice, State Schema, Godot Engine, and Checkpoints"
          >
            Project
          </button>
          <button
            type="button"
            className="btn"
            data-action="new-project"
            onClick={() => setNewProjectOpen(true)}
            title="Create a new game project"
          >
            + New
          </button>
        </div>

        <button
          type="button"
          className={cx("nav-item nav-agent-toggle", agentVisible && "is-on")}
          data-action="toggle-agent-rail"
          onClick={toggleAgentRail}
          title={agentVisible ? "Collapse Agent Rail" : "Open Agent Rail"}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
            <path d="M5.5 7h5" />
          </svg>
          <span>Agent</span>
          {agent.pendingApprovals > 0 && !agentVisible ? (
            <span
              className="nav-badge"
              data-pending-approvals={agent.pendingApprovals}
              title={`${agent.pendingApprovals} pending approval${agent.pendingApprovals === 1 ? "" : "s"}`}
            >
              {agent.pendingApprovals}
            </span>
          ) : (
            agent.running && <span className="nav-pulse" title="Agent working" />
          )}
        </button>

        <div className="nav-group">
          <span className="nav-group-label">Studio</span>
          {NAV.map((n) => (
            <button key={n.id} className={cx("nav-item", isStageActive(n.id) && "is-on")} onClick={() => navigateView(n.id)}>
              {n.icon}
              <span>{n.label}</span>
              {n.id === "story-map" && story && story.diagnostics.some((d) => d.severity === "error") && <span className="nav-dot" title="Lint errors" />}
            </button>
          ))}
        </div>

        <div className="sidebar-foot">
          <button className="nav-item" onClick={() => setSettingsOpen(true)}>
            <svg viewBox="0 0 16 16" aria-hidden>
              <circle cx="8" cy="8" r="2.2" />
              <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
            </svg>
            <span>Settings</span>
          </button>
          <span className="engine-tag mono">engine · {project.engine}</span>
        </div>
      </nav>
      <div className="main">
        <ProjectViewHost
          key={project.root}
          project={project}
          view={view}
          storyRel={storyRel}
          setStoryRel={setStoryRel}
          story={story}
          setStory={setStory}
          storyError={storyError}
          selectedId={selectedId}
          setSelectedId={setSelectedId}
          playReq={playReq}
          playSnap={playSnap}
          setPlaySnap={setPlaySnap}
          playStartedNonce={playStartedNonce}
          setPlayStartedNonce={setPlayStartedNonce}
          storyStale={storyStale}
          setStoryStale={setStoryStale}
          previewReloadNonce={previewReloadNonce}
          onAutoExported={() => setPreviewReloadNonce((n) => n + 1)}
          onPlayFrom={(name) => {
            setPlayReq((r) => ({ from: name, nonce: r.nonce + 1 }))
            setStoryStale(false)
            navigateView("playtest")
          }}
          onEditPassage={(passageId) => openPassageInStoryMap(storyRel, passageId)}
          onOpenPassage={openPassageInStoryMap}
          onOpenFrame={openFrameInFramesView}
          onOpenAssets={() => navigateView("assets")}
          onProjectUpdated={handleProjectUpdated}
          onAskAgentPrompt={onAskAgentPrompt}
          storyFocus={storyFocus}
          frameFocus={frameFocus}
          assetsFocus={assetsFocus}
          agentPrefill={agentPrefill}
          openBoard={openBoard}
          setBoard={setBoard}
          storyTick={storyTick}
          canvasTheme={canvasTheme}
          onCanvasTheme={chooseCanvasTheme}
          framesTick={framesTick}
          assetsTick={assetsTick}
          onAgentIntent={onAgentIntent}
          onOpenBoard={() => navigateView("canvas")}
          imageStatus={imageStatus}
          onOpenSettings={() => setSettingsOpen(true)}
          agent={agent}
          agentStatus={agentStatus}
          setAgentStatus={setAgentStatus}
          agentCtx={agentCtx}
          setAgentCtx={setAgentCtx}
          activeContext={activeContext}
          activeContextLabel={activeContextLabel}
          onToggleExpandAgent={toggleExpandAgent}
          onWorktreeApplied={handleWorktreeApplied}
          followAgent={followAgent}
          onToggleFollowAgent={() => setFollowAgent((v) => !v)}
        />
      </div>
      {showRail && (
        <aside className="agent-rail" style={{ width: railWidth }} aria-label="Agent rail">
          <div
            className="agent-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Agent Rail"
            onPointerDown={startRailResize}
          />
          <AgentView
            compact
            active
            session={agent}
            status={agentStatus}
            onStatus={setAgentStatus}
            ctx={agentCtx}
            setCtx={setAgentCtx}
            storyRel={storyRel || undefined}
            activeContext={activeContext}
            followAgent={followAgent}
            onToggleFollowAgent={onToggleFollowAgent}
            activeContextLabel={activeContextLabel}
            prefill={agentPrefill}
            onSettings={() => setSettingsOpen(true)}
            onToggleExpand={toggleExpandAgent}
            onCloseRail={() => setAgentRailOpen(false)}
            onWorktreeApplied={handleWorktreeApplied}
          />
        </aside>
      )}
      {settingsOpen && (
        <SettingsDialog
          status={agentStatus}
          onStatus={setAgentStatus}
          imageStatus={imageStatus}
          onImageStatus={setImageStatus}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {newProjectOpen && (
        <NewProjectDialog
          onCreated={applyProject}
          onClose={() => setNewProjectOpen(false)}
        />
      )}
      {projectDrawerOpen && (
        <ProjectDrawer
          project={project}
          onSchemaSaved={() => {
            if (storyRelRef.current) void loadStory(storyRelRef.current)
            setStoryStale(true)
          }}
          onRestored={() => {
            void window.river.getProject().then(applyProject)
            if (storyRelRef.current) void loadStory(storyRelRef.current)
            setFramesTick((t) => t + 1)
            setAssetsTick((t) => t + 1)
            setPreviewReloadNonce((n) => n + 1)
            setStoryStale(true)
          }}
          onClose={() => setProjectDrawerOpen(false)}
        />
      )}
    </div>
  )
}
