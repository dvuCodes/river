import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import type { ActiveContext } from "@river/agent"
import type { AgentStatus, CanvasTheme, ImageGenStatus, PlaySnapshot, ProjectInfo, StoryDTO, ViewId } from "../../shared/api"
import { NewProjectDialog } from "./components/NewProjectDialog"
import { ProjectDrawer } from "./components/ProjectDrawer"
import { SettingsDialog } from "./components/SettingsDialog"
import { IconRail } from "./layout/IconRail"
import { RiverMark, StudioTopBar } from "./layout/StudioTopBar"
import {
  PRESET_SPECS,
  type WorkspacePreset,
  createInitialWorkspaceState,
  resolveViewportBand,
  resolveVisibleTiles,
  workspaceReducer,
} from "./layout/workspaceModel"
import { CommandPalette, type CommandItem } from "./ui/CommandPalette"
import { SegmentedControl, type SegmentedOption } from "./ui/SegmentedControl"
import { Tile } from "./ui/Tile"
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

type CompanionMode = "preview" | "playtest"

const COMPANION_MODE_OPTIONS: readonly SegmentedOption<CompanionMode>[] = [
  { id: "preview", label: "Preview", dataAction: "companion-mode-preview" },
  { id: "playtest", label: "Playtest", dataAction: "companion-mode-playtest" },
]

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false
  const tag = el.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable
}

function Welcome(props: { project: ProjectInfo | null; onOpen(): void; onNewProject(): void }) {
  return (
    <div className="welcome">
      <div className="welcome-card">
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
  const [ws, dispatch] = useReducer(workspaceReducer, isSmoke, createInitialWorkspaceState)
  const [bentoHostEl, setBentoHostEl] = useState<HTMLDivElement | null>(null)
  const [bentoWidth, setBentoWidth] = useState<number>(() =>
    typeof window !== "undefined" ? Math.max(window.innerWidth - 52, 960) : 1440,
  )
  const [resizingAgent, setResizingAgent] = useState(false)
  const [companionMode, setCompanionMode] = useState<CompanionMode>("playtest")
  const [companionPreviewReload, setCompanionPreviewReload] = useState(0)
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

  const view = ws.stage

  const navigateView = useCallback((next: ViewId) => {
    dispatch({ type: "NAVIGATE_STAGE", stage: next })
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

  useEffect(() => {
    if (!bentoHostEl) return
    const updateWidth = (w: number) => {
      if (w > 0) setBentoWidth(Math.round(w))
    }
    updateWidth(bentoHostEl.getBoundingClientRect().width)
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) updateWidth(entry.contentRect.width)
    })
    observer.observe(bentoHostEl)
    return () => observer.disconnect()
  }, [bentoHostEl])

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
        setCompanionMode(p.hasWebPreview ? "preview" : "playtest")
        if (!isSmoke) dispatch({ type: "SET_AGENT_OPEN", open: true })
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
      dispatch({ type: "NAVIGATE_STAGE", stage: "agent" })
      return
    }
    if (ws.stage !== "agent") {
      dispatch({ type: "SET_AGENT_OPEN", open: true })
      if (ws.maximizedTile === "stage" || ws.maximizedTile === "companion") {
        dispatch({ type: "CLEAR_MAXIMIZE" })
      }
    }
  }, [ws.stage, ws.maximizedTile])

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

  const handleSetPlaySnap = useCallback((s: PlaySnapshot | null) => {
    setPlaySnap(s)
    setStoryStale(false)
  }, [])

  const toggleAgentCockpit = useCallback(() => {
    if (ws.stage === "agent") {
      dispatch({ type: "NAVIGATE_STAGE", stage: ws.lastStage === "agent" ? "story-map" : ws.lastStage })
      dispatch({ type: "SET_AGENT_OPEN", open: true })
      return
    }
    if (ws.maximizedTile === "stage" || ws.maximizedTile === "companion") {
      dispatch({ type: "CLEAR_MAXIMIZE" })
      dispatch({ type: "SET_AGENT_OPEN", open: true })
      return
    }
    dispatch({ type: "TOGGLE_AGENT" })
  }, [ws.stage, ws.lastStage, ws.maximizedTile])

  const toggleExpandAgent = useCallback(() => {
    if (ws.stage === "agent") {
      dispatch({ type: "NAVIGATE_STAGE", stage: ws.lastStage === "agent" ? "story-map" : ws.lastStage })
      dispatch({ type: "SET_AGENT_OPEN", open: true })
    } else {
      dispatch({ type: "TOGGLE_MAXIMIZE", tile: "agent" })
    }
  }, [ws.stage, ws.lastStage])

  const handleSelectPreset = useCallback(
    (preset: WorkspacePreset) => {
      dispatch({ type: "SET_PRESET", preset })
      if (preset === "playtest") {
        setCompanionMode("playtest")
      } else if (preset === "all-in" && project?.hasWebPreview) {
        setCompanionMode("preview")
      }
    },
    [project?.hasWebPreview],
  )

  const handlePickProject = useCallback(() => {
    void window.river.pickProject().then(applyProject)
  }, [applyProject])

  const startPlaytestFromSelected = useCallback(() => {
    if (!project || project.stories.length === 0) {
      navigateView("frames")
      return
    }
    const selectedPassage = story?.passages.find((p) => p.id === selectedId)
    setPlayReq((r) => ({ from: selectedPassage?.name, nonce: r.nonce + 1 }))
    setStoryStale(false)
    navigateView("playtest")
  }, [project, story, selectedId, navigateView])

  const handleTopbarPlay = useCallback(() => {
    if (project?.hasWebPreview) {
      navigateView("frames")
      return
    }
    startPlaytestFromSelected()
  }, [project?.hasWebPreview, navigateView, startPlaytestFromSelected])

  const resizeCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => resizeCleanupRef.current?.(), [])

  const startAgentResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    resizeCleanupRef.current?.()
    const startX = e.clientX
    const startW = ws.agentWidthPx
    setResizingAgent(true)
    const onMove = (ev: PointerEvent) => {
      dispatch({ type: "SET_AGENT_WIDTH", widthPx: startW + (ev.clientX - startX) })
    }
    const stop = () => {
      setResizingAgent(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current = stop
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
  }

  useEffect(() => {
    if (!projectRoot) return
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault()
        dispatch({ type: "TOGGLE_COMMAND_PALETTE" })
        return
      }
      if (mod && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault()
        toggleAgentCockpit()
        return
      }
      if (mod && !e.altKey && !e.shiftKey && ["1", "2", "3", "4"].includes(e.key)) {
        const preset = PRESET_SPECS[Number(e.key) - 1]
        if (preset) {
          e.preventDefault()
          dispatch({ type: "SET_PRESET", preset: preset.id })
          return
        }
      }
      if (
        e.key === "Escape" &&
        ws.maximizedTile !== null &&
        !ws.commandPaletteOpen &&
        !settingsOpen &&
        !newProjectOpen &&
        !projectDrawerOpen &&
        !isEditableElement(document.activeElement)
      ) {
        e.preventDefault()
        dispatch({ type: "CLEAR_MAXIMIZE" })
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [projectRoot, toggleAgentCockpit, ws.maximizedTile, ws.commandPaletteOpen, settingsOpen, newProjectOpen, projectDrawerOpen])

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

  const commandItems = useMemo<CommandItem[]>(() => {
    const stageItems: CommandItem[] = [
      {
        id: "stage-story",
        group: "Stages",
        label: "Story",
        detail: "Story Map & narrative graph",
        keywords: "story map passages twee graph",
        onSelect: () => navigateView("story-map"),
      },
      {
        id: "stage-game",
        group: "Stages",
        label: "Game",
        detail: project?.hasWebPreview ? "Live web preview & frames" : "Frames & capture diffs",
        keywords: "game preview frames godot diff",
        onSelect: () => navigateView("frames"),
      },
      {
        id: "stage-assets",
        group: "Stages",
        label: "Assets",
        detail: "Asset Studio sprites & audio",
        keywords: "assets sprite sheet svg audio image",
        onSelect: () => navigateView("assets"),
      },
      {
        id: "stage-board",
        group: "Stages",
        label: "Board",
        detail: `Storyboard canvas · ${openBoard}`,
        keywords: "board canvas storyboard notes marks",
        onSelect: () => navigateView("canvas"),
      },
    ]

    const presetItems: CommandItem[] = PRESET_SPECS.map((spec) => ({
      id: `preset-${spec.id}`,
      group: "Workspace Presets",
      label: spec.label,
      detail: spec.description,
      shortcut: spec.shortcut,
      keywords: `preset layout workspace ${spec.id}`,
      onSelect: () => handleSelectPreset(spec.id),
    }))

    const selectedPassage = story?.passages.find((p) => p.id === selectedId)
    const actionItems: CommandItem[] = [
      {
        id: "action-toggle-agent",
        group: "Actions",
        label: "Toggle Agent",
        detail: ws.agentOpen ? "Collapse Agent cockpit" : "Open Agent cockpit",
        shortcut: "Ctrl+B",
        keywords: "agent chat ai rail cockpit",
        onSelect: toggleAgentCockpit,
      },
      {
        id: "action-maximize-stage",
        group: "Actions",
        label: ws.maximizedTile === "stage" ? "Restore Stage" : "Maximize Stage",
        detail: ws.maximizedTile === "stage" ? "Return to multi-tile layout" : "Expand primary stage full width",
        keywords: "maximize restore fullscreen focus tile",
        onSelect: () => dispatch({ type: "TOGGLE_MAXIMIZE", tile: "stage" }),
      },
      {
        id: "action-project-drawer",
        group: "Actions",
        label: "Open Project Drawer",
        detail: "Brief, voice, state schema, engine & checkpoints",
        keywords: "project brief voice schema godot checkpoints",
        onSelect: () => setProjectDrawerOpen(true),
      },
      {
        id: "action-settings",
        group: "Actions",
        label: "Open Settings",
        detail: "Agent backends, models & image generation keys",
        keywords: "settings preferences api key claude gemini",
        onSelect: () => setSettingsOpen(true),
      },
      {
        id: "action-open-folder",
        group: "Actions",
        label: "Open Project Folder",
        detail: "Switch to another River game folder",
        keywords: "open folder switch project directory",
        onSelect: handlePickProject,
      },
      {
        id: "action-new-project",
        group: "Actions",
        label: "New Game Project",
        detail: "Scaffold a new River game project",
        keywords: "new create init scaffold project",
        onSelect: () => setNewProjectOpen(true),
      },
      {
        id: "action-playtest-selected",
        group: "Actions",
        label: selectedPassage ? `Playtest from ${selectedPassage.name}` : "Playtest from Selected",
        detail: selectedPassage ? "Run interactive playtest at current passage" : "Run interactive story playtest",
        keywords: "playtest play run test story",
        onSelect: startPlaytestFromSelected,
      },
    ]

    const passageItems: CommandItem[] = (story?.passages ?? []).map((p) => ({
      id: `passage-${p.id}`,
      group: "Passages",
      label: p.name,
      detail: p.tags.length > 0 ? p.tags.join(", ") : storyRel || undefined,
      keywords: `passage jump node ${p.tags.join(" ")}`,
      onSelect: () => openPassageInStoryMap(storyRel, p.id),
    }))

    return [...stageItems, ...presetItems, ...actionItems, ...passageItems]
  }, [
    project?.hasWebPreview,
    openBoard,
    story,
    storyRel,
    selectedId,
    ws.agentOpen,
    ws.maximizedTile,
    navigateView,
    handleSelectPreset,
    toggleAgentCockpit,
    handlePickProject,
    startPlaytestFromSelected,
    openPassageInStoryMap,
  ])

  if (project === undefined || (project && !project.error && board === null)) return <div className="boot" />
  if (project === null || project.error) {
    return (
      <>
        <Welcome
          project={project}
          onOpen={handlePickProject}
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

  const band = resolveViewportBand(bentoWidth)
  const visible = resolveVisibleTiles(ws, band)
  const agentVisible = visible.showAgent || ws.stage === "agent"
  const hasLintErrors = Boolean(story && story.diagnostics.some((d) => d.severity === "error"))

  const stageMeta: { title: string; subtitle?: string } = (() => {
    switch (view) {
      case "story-map":
        return { title: "Story", subtitle: story?.title || storyRel || undefined }
      case "paths":
        return { title: "Paths", subtitle: story?.title || storyRel || undefined }
      case "playtest":
        return { title: "Playtest", subtitle: story?.title || storyRel || undefined }
      case "frames":
        return { title: "Game", subtitle: project.hasWebPreview ? "web-canvas" : project.engine }
      case "assets":
        return { title: "Assets", subtitle: "Asset Studio" }
      case "canvas":
        return { title: "Board", subtitle: openBoard }
      case "agent":
        return { title: "Agent", subtitle: activeContextLabel }
    }
  })()

  const effectiveCompanionMode: CompanionMode = project.hasWebPreview ? companionMode : "playtest"
  const companionIframeNonce = previewReloadNonce + companionPreviewReload
  const agentSlotStyle: CSSProperties | undefined =
    ws.maximizedTile === "agent"
      ? undefined
      : visible.agentAsDrawer
        ? ({ "--agent-w": `${ws.agentWidthPx}px` } as CSSProperties)
        : { width: ws.agentWidthPx }

  return (
    <div className={cx("app-shell", resizingAgent && "is-resizing-agent")}>
      <StudioTopBar
        project={project}
        preset={ws.preset}
        agentVisible={agentVisible}
        agentRunning={agent.running}
        pendingApprovals={agent.pendingApprovals}
        onPickProject={handlePickProject}
        onOpenCommandPalette={() => dispatch({ type: "SET_COMMAND_PALETTE", open: true })}
        onSelectPreset={handleSelectPreset}
        onToggleAgent={toggleAgentCockpit}
        onPlay={handleTopbarPlay}
      />

      <div className="studio-frame">
        <IconRail
          stage={view}
          agentVisible={agentVisible}
          agentRunning={agent.running}
          pendingApprovals={agent.pendingApprovals}
          hasLintErrors={hasLintErrors}
          onNavigate={navigateView}
          onToggleAgent={toggleAgentCockpit}
          onOpenProjectDrawer={() => setProjectDrawerOpen(true)}
          onNewProject={() => setNewProjectOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div className="bento-host" ref={setBentoHostEl}>
          {visible.agentAsDrawer && (
            <div
              className="bento-drawer-backdrop"
              aria-hidden
              onClick={() => dispatch({ type: "SET_AGENT_OPEN", open: false })}
            />
          )}

          <div className="bento-grid">
            {visible.showAgent && (
              <aside
                className={cx(
                  "bento-slot-agent",
                  visible.agentAsDrawer && "is-drawer",
                  ws.maximizedTile === "agent" && "is-maximized",
                )}
                style={agentSlotStyle}
                aria-label="Agent cockpit"
              >
                <Tile
                  tileId="agent"
                  title="Agent"
                  subtitle={activeContextLabel}
                  maximized={ws.maximizedTile === "agent"}
                  onToggleMaximize={() => dispatch({ type: "TOGGLE_MAXIMIZE", tile: "agent" })}
                  actions={
                    <button
                      type="button"
                      className="tile-max-btn"
                      data-action="close-agent-rail"
                      title="Collapse Agent Cockpit"
                      aria-label="Collapse Agent Cockpit"
                      onClick={() => dispatch({ type: "SET_AGENT_OPEN", open: false })}
                    >
                      ×
                    </button>
                  }
                >
                  <AgentView
                    compact
                    hideTileChrome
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
                    onWorktreeApplied={handleWorktreeApplied}
                  />
                </Tile>
              </aside>
            )}

            {visible.showAgent && !visible.agentAsDrawer && ws.maximizedTile !== "agent" && visible.showStage && (
              <div
                className="bento-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Agent Cockpit"
                onPointerDown={startAgentResize}
              />
            )}

            <main className={cx("bento-slot-stage", !visible.showStage && "is-tile-hidden")}>
              <Tile
                tileId="stage"
                title={stageMeta.title}
                subtitle={stageMeta.subtitle}
                maximized={ws.maximizedTile === "stage"}
                onToggleMaximize={() => dispatch({ type: "TOGGLE_MAXIMIZE", tile: "stage" })}
              >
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
                  onToggleFollowAgent={onToggleFollowAgent}
                />
              </Tile>
            </main>

            {visible.showCompanion && (
              <aside
                className={cx("bento-slot-companion", ws.maximizedTile === "companion" && "is-maximized")}
                aria-label="Live companion"
              >
                <Tile
                  tileId="companion"
                  title={effectiveCompanionMode === "preview" ? "Preview" : "Playtest"}
                  subtitle={effectiveCompanionMode === "preview" ? project.engine : story?.title || undefined}
                  headerCenter={
                    project.hasWebPreview ? (
                      <SegmentedControl
                        options={COMPANION_MODE_OPTIONS}
                        value={effectiveCompanionMode}
                        onChange={setCompanionMode}
                        size="sm"
                        ariaLabel="Companion mode"
                      />
                    ) : undefined
                  }
                  actions={
                    effectiveCompanionMode === "preview" && project.hasWebPreview ? (
                      <button
                        type="button"
                        className="tile-max-btn"
                        data-action="companion-reload-preview"
                        title="Reload live preview"
                        aria-label="Reload live preview"
                        onClick={() => setCompanionPreviewReload((n) => n + 1)}
                      >
                        ↻
                      </button>
                    ) : undefined
                  }
                  maximized={ws.maximizedTile === "companion"}
                  onToggleMaximize={() => dispatch({ type: "TOGGLE_MAXIMIZE", tile: "companion" })}
                >
                  <div className="companion-preview">
                    {effectiveCompanionMode === "preview" && project.hasWebPreview ? (
                      <div className="game-preview-wrap">
                        <iframe
                          key={companionIframeNonce}
                          className="game-preview-frame"
                          title={`${project.name} companion preview`}
                          sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
                          src={`river-file://project/index.html?r=${companionIframeNonce}`}
                        />
                      </div>
                    ) : project.stories.length > 0 ? (
                      <PlaytestView
                        active={visible.showCompanion && !isSmoke}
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
                        onEditPassage={(passageId) => openPassageInStoryMap(storyRel, passageId)}
                      />
                    ) : (
                      <div className="companion-empty">
                        <div className="companion-empty-title">Game Frame Ready</div>
                        <div className="companion-empty-meta mono">
                          engine · {project.engine} · {project.shots.length} shot{project.shots.length === 1 ? "" : "s"}
                        </div>
                        <button type="button" className="btn" onClick={() => navigateView("frames")}>
                          Open Game Stage
                        </button>
                      </div>
                    )}
                  </div>
                </Tile>
              </aside>
            )}
          </div>
        </div>
      </div>

      <CommandPalette
        open={ws.commandPaletteOpen}
        items={commandItems}
        onClose={() => dispatch({ type: "SET_COMMAND_PALETTE", open: false })}
        placeholder="Search passages, views, presets, actions..."
      />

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
