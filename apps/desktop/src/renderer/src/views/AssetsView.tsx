import type {
  AssetCategory,
  AssetOutputFormat,
  ImageAspectRatio,
  ImageBackground,
  ImageSizePreset,
  SceneLightingMode,
  SceneReflectionMode,
  SceneShadowMode,
} from "@river/core"
import {
  buildSpriteAtlasJson,
  defaultMergeGap,
  detectSpritesFromRgba,
  mergeSpriteRects,
  sanitizeSpriteName,
  sliceGridSprites,
  type SpriteRect,
} from "@river/core/sprite-slicer"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ASSET_CATEGORIES,
  ASSET_OUTPUT_FORMATS,
  DEFAULT_ASSETS_DIR,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SIZES,
  SCENE_LIGHTING_MODES,
  SCENE_REFLECTION_MODES,
  SCENE_SHADOW_MODES,
  type AssetStudioSessionDTO,
  type AssetStudioTurnDTO,
  type ImageGenStatus,
  type ProjectAssetFileDTO,
  type StudioGenerateInput,
} from "../../../shared/api"
import {
  cropSpriteToPngBytes,
  loadRasterImage,
  packUniformStripToPngBytes,
  renderSpriteThumbDataUrl,
  type LoadedRaster,
} from "../components/spriteCanvas"
import { AudioStudioPanel } from "../components/AudioStudioPanel"
import { SpriteSlicerPanel, type SpriteAutoParams, type SpriteGridParams } from "../components/SpriteSlicerPanel"
import { SpriteStageOverlay } from "../components/SpriteStageOverlay"
import { SvgLayerEditor } from "../components/SvgLayerEditor"
import { modelLabel } from "../models"
import { cx, errorText, shortTime, useSmokeReady } from "../util"
import {
  extFromMime,
  findBundleForFile,
  formatAssetBytes,
  formatBundleCountLabel,
  formatFromMime,
  groupProjectAssets,
  inferCategoryFromBucket,
  projectAssetFileName,
  reconcileAssetStageSelection,
  resolveStageAsset,
  suggestBundleExportPath,
  type AssetStageSelection,
  type ProjectAssetBundle,
} from "./assetStage"
import "./assets.css"

type PreviewBackdrop = "check-light" | "check-dark" | "game-slate" | "white"
type ZoomMode = "fit" | "1" | "2" | "4"

interface StarterPreset {
  id: string
  label: string
  category: AssetCategory
  format: AssetOutputFormat
  aspectRatio: ImageAspectRatio
  background: ImageBackground
  lighting: SceneLightingMode
  shadows: SceneShadowMode
  reflections: SceneReflectionMode
  palette: string[]
  outlineColor: string
  fontFamily?: string
  prompt: string
}

const STARTER_PRESETS: StarterPreset[] = [
  {
    id: "hero-strip",
    label: "Hero Fighter Strip",
    category: "sprite-sheet",
    format: "png",
    aspectRatio: "16:9",
    background: "transparent",
    lighting: "neon-cyber",
    shadows: "crisp",
    reflections: "metallic",
    palette: ["#00f5d4", "#3b82f6", "#334155", "#f8fafc"],
    outlineColor: "#121622",
    prompt: "16-bit crisp pixel art cyber fighter sprite strip: 3 evenly spaced animation poses (idle, sprint, glowing cyan plasma slash), uniform proportions and dark outlines",
  },
  {
    id: "boss-mech",
    label: "Killer Robot / Mech",
    category: "sprite",
    format: "png",
    aspectRatio: "1:1",
    background: "transparent",
    lighting: "rim-lit",
    shadows: "crisp",
    reflections: "metallic",
    palette: ["#94a3b8", "#475569", "#ef4444", "#f97316"],
    outlineColor: "#121622",
    prompt: "Heavy armored sci-fi combat mech sprite with shoulder missile pods, red sensor visor, brushed steel plating, 16-bit pixel art side-scroller readability",
  },
  {
    id: "scifi-tileset",
    label: "Sci-Fi Tileset",
    category: "tileset",
    format: "png",
    aspectRatio: "16:9",
    background: "transparent",
    lighting: "top-down-2d",
    shadows: "soft",
    reflections: "subtle",
    palette: ["#64748b", "#334155", "#eab308", "#06b6d4"],
    outlineColor: "#0f172a",
    prompt: "Modular industrial sci-fi platformer tileset: grated walkways, rusted metal walls, yellow-black hazard strips, pipes, vents, and blast door aligned to a clean grid",
  },
  {
    id: "props-sheet",
    label: "Interactables & Props",
    category: "prop",
    format: "png",
    aspectRatio: "16:9",
    background: "transparent",
    lighting: "neutral",
    shadows: "crisp",
    reflections: "glass",
    palette: ["#ef4444", "#22c55e", "#38bdf8", "#a16207"],
    outlineColor: "#121622",
    prompt: "Game prop set on clean grid: hazard red fuel barrel, bio-canister, wooden supply crate, glowing hologram terminal, medkit pickup, and locked energy gate",
  },
  {
    id: "fx-projectiles",
    label: "FX & Projectiles",
    category: "fx",
    format: "png",
    aspectRatio: "16:9",
    background: "transparent",
    lighting: "neon-cyber",
    shadows: "none",
    reflections: "subtle",
    palette: ["#fb923c", "#facc15", "#38bdf8", "#ef4444"],
    outlineColor: "#1e1b4b",
    prompt: "2D pixel art VFX sheet: 4-frame fiery explosion sequence, red laser beam, cyan plasma bolt, homing missile, electric lightning arc, and energy shield dome",
  },
  {
    id: "layered-hud-svg",
    label: "Layered HUD / Badge (SVG)",
    category: "ui",
    format: "svg",
    aspectRatio: "16:9",
    background: "transparent",
    lighting: "neon-cyber",
    shadows: "soft",
    reflections: "glass",
    palette: ["#00f5d4", "#ff3b5c", "#1e293b", "#f8fafc"],
    outlineColor: "#0f172a",
    fontFamily: "Orbitron",
    prompt: "Clean layered sci-fi game HUD panel with health hearts, shield bar, ammo counter, and bold live title text 'CYBER-STEEL' organized into editable SVG groups",
  },
]

const PALETTE_PRESETS: { name: string; colors: string[]; outline: string }[] = [
  { name: "Cyber-Steel", colors: ["#00f5d4", "#38bdf8", "#64748b", "#ef4444", "#facc15"], outline: "#121622" },
  { name: "Warm Evening", colors: ["#f59e0b", "#ea580c", "#78350f", "#fef3c7", "#4d7c0f"], outline: "#33241f" },
  { name: "Arcade Neon", colors: ["#f43f5e", "#a855f7", "#22d3ee", "#facc15", "#0f172a"], outline: "#090d16" },
]

const CATEGORY_LABEL: Record<AssetCategory, string> = {
  sprite: "Sprite",
  "sprite-sheet": "Sprite Sheet",
  tileset: "Tileset",
  prop: "Prop",
  backdrop: "Backdrop",
  fx: "FX",
  ui: "UI / HUD",
}

const FORMAT_LABEL: Record<AssetOutputFormat, string> = {
  png: "PNG (RGBA)",
  svg: "SVG (Layers)",
  webp: "WebP",
  jpeg: "JPEG",
}

const QUICK_FONTS = ["Orbitron", "Press Start 2P", "Silkscreen", "Rajdhani", "Space Grotesk", "VT323"]

export function AssetsView(props: {
  board: string
  imageStatus: ImageGenStatus | null
  onOpenSettings(): void
  onOpenBoard(): void
  focus?: { tab?: "controls" | "sprites" | "svg" | "audio" | undefined; selectLatest?: boolean | undefined; nonce: number } | undefined
  tick?: number
  active?: boolean
}) {
  const { board, imageStatus, onOpenSettings, onOpenBoard, focus, tick = 0, active = true } = props
  const [sessions, setSessions] = useState<AssetStudioSessionDTO[]>([])
  const [projectFiles, setProjectFiles] = useState<ProjectAssetFileDTO[]>([])
  const [stageSelection, setStageSelection] = useState<AssetStageSelection>({ kind: "empty" })
  const [stageImgDims, setStageImgDims] = useState<{ url: string; w: number; h: number } | null>(null)
  const [stageImgErrUrl, setStageImgErrUrl] = useState<string | null>(null)
  const [inspectorTab, setInspectorTab] = useState<"controls" | "sprites" | "svg" | "audio">("controls")
  const [loadingList, setLoadingList] = useState(true)

  const [prompt, setPrompt] = useState("")
  const [followUp, setFollowUp] = useState("")
  const [bundleFollowUp, setBundleFollowUp] = useState("")
  const [sessionExportTargets, setSessionExportTargets] = useState<
    Record<string, { bundle: ProjectAssetBundle; basePrompt: string }>
  >({})
  const [category, setCategory] = useState<AssetCategory>("sprite")
  const [format, setFormat] = useState<AssetOutputFormat>("png")
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>(imageStatus?.defaults.aspectRatio ?? "1:1")
  const [size, setSize] = useState<ImageSizePreset>(imageStatus?.defaults.size ?? "1K")
  const [background, setBackground] = useState<ImageBackground>(imageStatus?.defaults.background ?? "transparent")
  const userTouchedDefaultsRef = useRef({ aspectRatio: false, size: false, background: false })
  const pickAspectRatio = useCallback((next: ImageAspectRatio) => {
    userTouchedDefaultsRef.current.aspectRatio = true
    setAspectRatio(next)
  }, [])
  const pickSize = useCallback((next: ImageSizePreset) => {
    userTouchedDefaultsRef.current.size = true
    setSize(next)
  }, [])
  const pickBackground = useCallback((next: ImageBackground) => {
    userTouchedDefaultsRef.current.background = true
    setBackground(next)
  }, [])
  useEffect(() => {
    const d = imageStatus?.defaults
    if (!d) return
    if (!userTouchedDefaultsRef.current.aspectRatio) setAspectRatio(d.aspectRatio)
    if (!userTouchedDefaultsRef.current.size) setSize(d.size)
    if (!userTouchedDefaultsRef.current.background) setBackground(d.background)
  }, [imageStatus?.defaults.aspectRatio, imageStatus?.defaults.size, imageStatus?.defaults.background])
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [references, setReferences] = useState<string[]>([])
  const [useBrief, setUseBrief] = useState(true)

  const [palette, setPalette] = useState<string[]>([])
  const [newSwatch, setNewSwatch] = useState("#00f5d4")
  const [outlineColor, setOutlineColor] = useState("")
  const [fontFamily, setFontFamily] = useState("")
  const [typographyStyle, setTypographyStyle] = useState("")

  const [lighting, setLighting] = useState<SceneLightingMode>("neutral")
  const [shadows, setShadows] = useState<SceneShadowMode>("none")
  const [reflections, setReflections] = useState<SceneReflectionMode>("none")
  const [surfaceConformance, setSurfaceConformance] = useState(false)
  const [atmosphere, setAtmosphere] = useState("")

  const [backdrop, setBackdrop] = useState<PreviewBackdrop>("check-dark")
  const [zoom, setZoom] = useState<ZoomMode>("fit")
  const [pixelCrisp, setPixelCrisp] = useState(true)
  const [exportPath, setExportPath] = useState("")
  const [overwriteExport, setOverwriteExport] = useState(false)

  const [svgDraft, setSvgDraft] = useState<string | null>(null)

  const stageCanvasRef = useRef<HTMLDivElement | null>(null)
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [raster, setRaster] = useState<LoadedRaster | null>(null)
  const [sprites, setSprites] = useState<SpriteRect[]>([])
  const [selectedSpriteIds, setSelectedSpriteIds] = useState<Set<string>>(() => new Set())
  const [showSpriteOverlay, setShowSpriteOverlay] = useState(false)
  const [drawSpriteMode, setDrawSpriteMode] = useState(false)
  const [isolateSelected, setIsolateSelected] = useState(false)
  const [sliceMode, setSliceMode] = useState<"auto" | "grid">("auto")
  const [autoSliceParams, setAutoSliceParams] = useState<SpriteAutoParams>({
    mergeGap: 16,
    minSize: 16,
    padding: 0,
    keyCornerBg: false,
  })
  const [gridSliceParams, setGridSliceParams] = useState<SpriteGridParams>({
    cols: 3,
    rows: 1,
    skipEmpty: true,
    trimCells: false,
  })
  const [spriteExportDir, setSpriteExportDir] = useState("")
  const [spriteIncludeAtlas, setSpriteIncludeAtlas] = useState(true)
  const [slicingBusy, setSlicingBusy] = useState(false)

  const [generating, setGenerating] = useState(false)
  const [savingSvg, setSavingSvg] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const initializedListRef = useRef(false)
  const refreshData = useCallback(async () => {
    try {
      const [list, files] = await Promise.all([
        window.river.assetStudioList(),
        window.river.assetStudioProjectFiles(),
      ])
      setSessions(list)
      setProjectFiles(files)
      const isInitial = !initializedListRef.current
      initializedListRef.current = true
      setStageSelection((cur) => reconcileAssetStageSelection(cur, list, files, isInitial))
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setLoadingList(false)
    }
  }, [])

  useEffect(() => {
    void refreshData()
  }, [refreshData, tick])

  const lastFocusNonceRef = useRef<number | null>(null)
  useEffect(() => {
    if (!focus || lastFocusNonceRef.current === focus.nonce) return
    lastFocusNonceRef.current = focus.nonce
    if (focus.tab) setInspectorTab(focus.tab)
    if (focus.selectLatest) {
      void window.river
        .assetStudioList()
        .then((list) => {
          setSessions(list)
          const newest = list[0]
          if (newest) {
            setStageSelection({
              kind: "session",
              sessionId: newest.id,
              turnId: newest.turns[newest.turns.length - 1]?.id ?? null,
            })
          }
        })
        .catch(() => {})
    }
  }, [focus])

  useSmokeReady("assets", active && !loadingList)

  const stageAsset = useMemo(
    () => resolveStageAsset(stageSelection, sessions, projectFiles),
    [stageSelection, sessions, projectFiles],
  )
  const activeSession = stageAsset?.kind === "turn" ? stageAsset.session : null
  const activeTurn: AssetStudioTurnDTO | null = stageAsset?.kind === "turn" ? stageAsset.turn : null
  const activeProjectFile: ProjectAssetFileDTO | null = stageAsset?.kind === "project" ? stageAsset.file : null

  const projectAssetGroups = useMemo(() => groupProjectAssets(projectFiles), [projectFiles])
  const totalBundleCount = useMemo(
    () => projectAssetGroups.reduce((sum, g) => sum + g.bundles.length, 0),
    [projectAssetGroups],
  )
  const activeBundleMatch = useMemo(
    () => (activeProjectFile ? findBundleForFile(projectAssetGroups, activeProjectFile.relPath) : null),
    [projectAssetGroups, activeProjectFile],
  )
  const activeBundle = activeBundleMatch?.bundle ?? null
  const activeVariant = activeBundleMatch?.variant ?? null

  const prevTurnSvgRef = useRef<{ id: string | null; svg: string | null }>({ id: null, svg: null })
  useEffect(() => {
    if (!activeTurn) {
      prevTurnSvgRef.current = { id: null, svg: null }
      setSvgDraft(null)
      setExportPath("")
      return
    }
    const nextSvg = activeTurn.svg ?? null
    const prev = prevTurnSvgRef.current
    const turnChanged = prev.id !== activeTurn.id
    prevTurnSvgRef.current = { id: activeTurn.id, svg: nextSvg }
    setSvgDraft((cur) => {
      if (turnChanged) return nextSvg
      const hasUnsavedSvgEdits = cur !== prev.svg
      return hasUnsavedSvgEdits ? cur : nextSvg
    })
    const dir = imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR
    const ext = extFromMime(activeTurn.mimeType)
    const slug = (activeSession?.title ?? "asset").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "asset"
    const bundleTarget = activeSession ? sessionExportTargets[activeSession.id] : undefined
    const suggestedPath = bundleTarget
      ? suggestBundleExportPath(
          bundleTarget.bundle,
          activeTurn.index === 1 ? bundleTarget.basePrompt : activeTurn.prompt,
          ext,
        )
      : `${dir}/${slug}_t${activeTurn.index}${ext}`
    setExportPath((cur) =>
      turnChanged || !cur ? (activeTurn.exportedPaths?.at(-1) ?? suggestedPath) : cur,
    )
  }, [activeTurn, activeSession?.id, activeSession?.title, imageStatus?.defaults.targetDir, sessionExportTargets])

  const isSvgTurn = activeTurn?.mimeType === "image/svg+xml"
  const isSvgStage = stageAsset?.isSvg ?? false
  const svgDirty = Boolean(isSvgTurn && svgDraft !== null && activeTurn?.svg !== undefined && svgDraft !== activeTurn.svg)

  useEffect(() => {
    const el = stageCanvasRef.current
    if (!el) return
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!stageAsset || stageAsset.isSvg) {
      setRaster(null)
      setSprites([])
      setSelectedSpriteIds(new Set())
      setShowSpriteOverlay(false)
      setDrawSpriteMode(false)
      setIsolateSelected(false)
      return
    }
    let cancelled = false
    const dir = imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR
    const slug =
      stageAsset.stem
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 36) || "sprites"
    setSpriteExportDir(`${dir}/${slug}`)
    setRaster(null)
    setSprites([])
    setSelectedSpriteIds(new Set())
    setShowSpriteOverlay(false)
    setIsolateSelected(false)
    setDrawSpriteMode(false)

    void loadRasterImage(stageAsset.url)
      .then((loaded) => {
        if (cancelled) return
        setRaster(loaded)
        const suggestedGap = defaultMergeGap(loaded.width, loaded.height)
        const suggestedMin = Math.max(10, Math.min(24, Math.round(Math.min(loaded.width, loaded.height) * 0.02)))
        const nextAuto: SpriteAutoParams = {
          mergeGap: suggestedGap,
          minSize: suggestedMin,
          padding: 0,
          keyCornerBg: false,
        }
        setAutoSliceParams(nextAuto)
        setSliceMode("auto")
        const detected = detectSpritesFromRgba(loaded.rgba, loaded.width, loaded.height, nextAuto)
        setSprites(detected)
        setSelectedSpriteIds(new Set(detected.map((s) => s.id)))
        setShowSpriteOverlay(detected.length >= 2)
      })
      .catch(() => {
        if (cancelled) return
        setRaster(null)
        setSprites([])
        setSelectedSpriteIds(new Set())
        setShowSpriteOverlay(false)
      })

    return () => {
      cancelled = true
    }
  }, [stageAsset?.key, stageAsset?.url, stageAsset?.isSvg, stageAsset?.stem, imageStatus?.defaults.targetDir])

  const runSpriteDetection = useCallback(
    (
      mode: "auto" | "grid",
      autoP: SpriteAutoParams,
      gridP: SpriteGridParams,
    ) => {
      if (!raster) return
      const next =
        mode === "auto"
          ? detectSpritesFromRgba(raster.rgba, raster.width, raster.height, autoP)
          : sliceGridSprites(raster.width, raster.height, gridP.cols, gridP.rows, {
              rgba: raster.rgba,
              skipEmpty: gridP.skipEmpty,
              trimCells: gridP.trimCells,
            })
      setSprites(next)
      setSelectedSpriteIds(new Set(next.map((s) => s.id)))
      setIsolateSelected(false)
      setShowSpriteOverlay(true)
    },
    [raster],
  )

  const handleSelectSprite = useCallback((id: string, additive: boolean) => {
    setSelectedSpriteIds((prev) => {
      const next = new Set(additive ? prev : [])
      if (additive && next.has(id)) next.delete(id)
      else next.add(id)
      if (next.size !== 1) setIsolateSelected(false)
      return next
    })
  }, [])

  const handleCreateSpriteBox = useCallback(
    (rect: { x: number; y: number; w: number; h: number }) => {
      const idx = sprites.length + 1
      const id = `sprite_${Date.now()}_${idx}`
      const created: SpriteRect = {
        id,
        name: `sprite_${String(idx).padStart(2, "0")}`,
        ...rect,
      }
      setSprites((prev) => [...prev, created])
      setSelectedSpriteIds(new Set([id]))
      setDrawSpriteMode(false)
      setShowSpriteOverlay(true)
      setInspectorTab("sprites")
    },
    [sprites.length],
  )

  const handleUpdateSpriteRect = useCallback(
    (id: string, patch: Partial<Pick<SpriteRect, "x" | "y" | "w" | "h">>) => {
      if (!raster) return
      setSprites((prev) =>
        prev.map((s) => {
          if (s.id !== id) return s
          const x = Math.max(0, Math.min(raster.width - 1, Math.round(patch.x ?? s.x)))
          const y = Math.max(0, Math.min(raster.height - 1, Math.round(patch.y ?? s.y)))
          const w = Math.max(1, Math.min(raster.width - x, Math.round(patch.w ?? s.w)))
          const h = Math.max(1, Math.min(raster.height - y, Math.round(patch.h ?? s.h)))
          return { ...s, x, y, w, h }
        }),
      )
    },
    [raster],
  )

  const handleMergeSelectedSprites = useCallback(() => {
    const res = mergeSpriteRects(sprites, selectedSpriteIds)
    if (!res.mergedId) return
    setSprites(res.rects)
    setSelectedSpriteIds(new Set([res.mergedId]))
    setNote("Merged selected boxes into one sprite.")
  }, [sprites, selectedSpriteIds])

  const exportSelectedSprites = async () => {
    if (!raster || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    if (chosen.length === 0) return
    const dir = spriteExportDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
    if (!dir) return
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      const files: { relPath: string; bytes: Uint8Array }[] = []
      const usedNames = new Set<string>()
      const namedChosen: SpriteRect[] = []
      for (let i = 0; i < chosen.length; i++) {
        const sp = chosen[i]!
        const base = sanitizeSpriteName(sp.name, `sprite_${i + 1}`)
        let name = base
        let n = 2
        while (usedNames.has(name)) name = `${base}_${n++}`
        usedNames.add(name)
        const bytes = await cropSpriteToPngBytes(raster.img, sp)
        files.push({ relPath: `${dir}/${name}.png`, bytes })
        namedChosen.push({ ...sp, name })
      }
      if (spriteIncludeAtlas) {
        const sourceImage = activeTurn?.file ?? (activeProjectFile ? projectAssetFileName(activeProjectFile.relPath) : "sheet.png")
        const atlasText = buildSpriteAtlasJson(sourceImage, raster.width, raster.height, namedChosen)
        files.push({ relPath: `${dir}/atlas.json`, bytes: new TextEncoder().encode(atlasText) })
      }
      const res = await window.river.assetStudioSaveFiles(files, { overwrite: overwriteExport })
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Saved ${chosen.length} individual sprite PNG${chosen.length === 1 ? "" : "s"}${spriteIncludeAtlas ? " + atlas.json" : ""} to ${dir}/ (${res.files.length} files).`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSlicingBusy(false)
    }
  }

  const exportUniformStrip = async () => {
    if (!raster || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    if (chosen.length < 2) return
    const dir = spriteExportDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
    if (!dir) return
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      const packed = await packUniformStripToPngBytes(raster.img, chosen, 2)
      const slug = sanitizeSpriteName(stageAsset?.stem ?? "strip", "strip")
      const relPath = `${dir}/${slug}_strip_${chosen.length}f.png`
      await window.river.assetStudioSaveFiles([{ relPath, bytes: packed.bytes }], { overwrite: overwriteExport })
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Saved uniform Godot strip (${chosen.length} frames @ ${packed.cellW}×${packed.cellH} per cell) to ${relPath}`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSlicingBusy(false)
    }
  }

  const exportGodotSpriteFrames = async (fps: number) => {
    if (!raster || !stageAsset || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    if (chosen.length === 0) return
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      let textureRelPath = activeProjectFile?.relPath ?? activeTurn?.exportedPaths?.at(-1)
      const title = stageAsset.stem || "default"
      if (!textureRelPath && activeSession && activeTurn) {
        const dir = spriteExportDir.trim().replace(/\\/g, "/").replace(/\/+$/, "") || (imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR)
        const slug = sanitizeSpriteName(title, "spritesheet")
        const exported = await window.river.assetStudioExport(activeSession.id, activeTurn.id, {
          outFile: `${dir}/${slug}_sheet.png`,
          overwrite: true,
        })
        textureRelPath = exported.file
        setSessions((prev) => prev.map((s) => (s.id === exported.session.id ? exported.session : s)))
      }
      if (!textureRelPath) return
      const res = await window.river.exportSpriteFrames({
        textureRelPath,
        sprites: chosen,
        animationName: sanitizeSpriteName(title, "default"),
        fps,
        loop: true,
        overwrite: overwriteExport,
      })
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Exported Godot SpriteFrames (${res.frameCount} frame${res.frameCount === 1 ? "" : "s"} @ ${fps} fps) to ${res.outFile}`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSlicingBusy(false)
    }
  }

  const useSelectedSpriteAsReference = async () => {
    if (!raster || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    const target = chosen.length === 1 ? chosen[0]! : null
    if (!target) return
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      const bytes = await cropSpriteToPngBytes(raster.img, target)
      const rel = await window.river.assetStudioStageReference(bytes, `${target.name}.png`)
      setReferences((prev) => (prev.includes(rel) ? prev : [...prev, rel].slice(0, 4)))
      setInspectorTab("controls")
      setNote(`Attached "${target.name}" (${target.w}×${target.h}) as a Reference Image for consistent follow-up sprites.`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSlicingBusy(false)
    }
  }

  const pinSelectedSpriteToCanvas = async () => {
    if (!raster || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    const target = chosen.length === 1 ? chosen[0]! : null
    if (!target) return
    const dir = spriteExportDir.trim().replace(/\\/g, "/").replace(/\/+$/, "") || (imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR)
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      const name = sanitizeSpriteName(target.name, "sprite")
      const relPath = `${dir}/${name}.png`
      const bytes = await cropSpriteToPngBytes(raster.img, target)
      await window.river.assetStudioSaveFiles([{ relPath, bytes }], { overwrite: true })
      await window.river.assetStudioPinFile(board, relPath, `${stageAsset?.stem ?? "Sprite"} — ${target.name}`)
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Pinned individual sprite "${target.name}" to "${board}" storyboard.`)
      onOpenBoard()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSlicingBusy(false)
    }
  }

  const isolatedSprite = useMemo(() => {
    if (!isolateSelected || !raster || selectedSpriteIds.size !== 1) return null
    const id = Array.from(selectedSpriteIds)[0]!
    const rect = sprites.find((s) => s.id === id)
    if (!rect) return null
    const url = renderSpriteThumbDataUrl(raster.img, rect, Math.max(rect.w, rect.h))
    return { rect, url }
  }, [isolateSelected, raster, selectedSpriteIds, sprites])

  const syncControlsFromTurn = (t: AssetStudioTurnDTO) => {
    if (t.category) setCategory(t.category)
    setFormat(t.format)
    pickAspectRatio(t.aspectRatio)
    pickSize(t.size)
    pickBackground(t.background)
    setPalette(t.colorFont?.palette ?? [])
    setOutlineColor(t.colorFont?.outlineColor ?? "")
    setFontFamily(t.colorFont?.fontFamily ?? "")
    setTypographyStyle(t.colorFont?.typographyStyle ?? "")
    setLighting(t.sceneEffects?.lighting ?? "neutral")
    setShadows(t.sceneEffects?.shadows ?? "none")
    setReflections(t.sceneEffects?.reflections ?? "none")
    setSurfaceConformance(Boolean(t.sceneEffects?.surfaceConformance))
    setAtmosphere(t.sceneEffects?.atmosphere ?? "")
  }

  const selectSession = (s: AssetStudioSessionDTO) => {
    const latest = s.turns[s.turns.length - 1] ?? null
    setStageSelection({ kind: "session", sessionId: s.id, turnId: latest?.id ?? null })
    setStageImgErrUrl(null)
    if (latest) syncControlsFromTurn(latest)
    setInspectorTab(latest?.mimeType === "image/svg+xml" ? "svg" : "controls")
    setErr(null)
    setNote(null)
  }

  const selectProjectAsset = (f: ProjectAssetFileDTO) => {
    const nextMatch = findBundleForFile(projectAssetGroups, f.relPath)
    if (nextMatch?.bundle.id !== activeBundle?.id) {
      setBundleFollowUp("")
    }
    setStageSelection({
      kind: "project",
      relPath: f.relPath,
      ...(nextMatch ? { bundleId: nextMatch.bundle.id } : {}),
    })
    setSvgDraft(null)
    setStageImgErrUrl(null)
    if (inspectorTab === "svg") {
      setInspectorTab("controls")
    }
    setErr(null)
    setNote(null)
  }

  const startFresh = () => {
    setStageSelection({ kind: "empty" })
    setSvgDraft(null)
    setStageImgErrUrl(null)
    setInspectorTab("controls")
    setErr(null)
    setNote(null)
  }

  const applyPreset = (p: StarterPreset) => {
    setCategory(p.category)
    setFormat(p.format)
    pickAspectRatio(p.aspectRatio)
    pickBackground(p.background)
    setLighting(p.lighting)
    setShadows(p.shadows)
    setReflections(p.reflections)
    setPalette(p.palette)
    setOutlineColor(p.outlineColor)
    setFontFamily(p.fontFamily ?? "")
    setPrompt(p.prompt)
    setErr(null)
    setNote(`Loaded "${p.label}" preset.`)
  }

  const buildInput = (text: string, opts?: { sessionId?: string; fromTurnId?: string }): StudioGenerateInput => {
    const colorFont =
      palette.length > 0 || outlineColor.trim() || fontFamily.trim() || typographyStyle.trim()
        ? {
            ...(palette.length > 0 ? { palette } : {}),
            ...(outlineColor.trim() ? { outlineColor: outlineColor.trim() } : {}),
            ...(fontFamily.trim() ? { fontFamily: fontFamily.trim() } : {}),
            ...(typographyStyle.trim() ? { typographyStyle: typographyStyle.trim() } : {}),
          }
        : undefined
    const sceneEffects =
      lighting !== "neutral" || shadows !== "none" || reflections !== "none" || surfaceConformance || atmosphere.trim()
        ? {
            lighting,
            shadows,
            reflections,
            surfaceConformance,
            ...(atmosphere.trim() ? { atmosphere: atmosphere.trim() } : {}),
          }
        : undefined
    const effectiveBg: ImageBackground = format === "jpeg" && background === "transparent" ? "opaque" : background
    return {
      prompt: text.trim(),
      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts?.fromTurnId ? { fromTurnId: opts.fromTurnId } : {}),
      category,
      format,
      svgLayers: format === "svg",
      aspectRatio,
      size,
      background: effectiveBg,
      ...(colorFont ? { colorFont } : {}),
      ...(sceneEffects ? { sceneEffects } : {}),
      ...(references.length > 0 ? { references } : {}),
      useBrief,
    }
  }

  const upsertSession = (updated: AssetStudioSessionDTO) => {
    setSessions((prev) => [updated, ...prev.filter((s) => s.id !== updated.id)])
    const latest = updated.turns[updated.turns.length - 1] ?? null
    setStageSelection({ kind: "session", sessionId: updated.id, turnId: latest?.id ?? null })
    setStageImgErrUrl(null)
    if (latest?.mimeType === "image/svg+xml") setInspectorTab("svg")
  }

  const generateNew = async () => {
    if (!prompt.trim() || generating) return
    setErr(null)
    setNote(null)
    setGenerating(true)
    try {
      const updated = await window.river.assetStudioGenerate(buildInput(prompt))
      upsertSession(updated)
      setNote(`Generated Turn 1 with ${modelLabel(updated.turns[0]?.model ?? "gemini-nano-banana-3")}.`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  const applyFollowUpEdit = async () => {
    if (!activeSession || !activeTurn || !followUp.trim() || generating) return
    setErr(null)
    setNote(null)
    setGenerating(true)
    try {
      const updated = await window.river.assetStudioGenerate(
        buildInput(followUp, { sessionId: activeSession.id, fromTurnId: activeTurn.id }),
      )
      upsertSession(updated)
      setFollowUp("")
      const latest = updated.turns[updated.turns.length - 1]
      setNote(`Applied consistent follow-up edit (Turn ${latest?.index ?? updated.turns.length}).`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  const iterateOnProjectAsset = async () => {
    const trimmed = bundleFollowUp.trim()
    if (!activeProjectFile || !activeBundle || !trimmed || generating) return
    setErr(null)
    setNote(null)
    setGenerating(true)
    try {
      const inferredCategory = inferCategoryFromBucket(activeBundle.categoryKey)
      const targetFormat = formatFromMime(activeProjectFile.mimeType)
      const isSvgProject = targetFormat === "svg"
      const targetBackground: ImageBackground =
        targetFormat === "jpeg" || inferredCategory === "backdrop" ? "opaque" : "transparent"
      const mergedRefs = isSvgProject
        ? references
        : [activeProjectFile.relPath, ...references.filter((r) => r !== activeProjectFile.relPath)].slice(0, 4)
      const promptText = isSvgProject ? `${activeBundle.name}: ${trimmed}` : trimmed
      const base = buildInput(promptText)
      const input: StudioGenerateInput = {
        ...base,
        format: targetFormat,
        svgLayers: isSvgProject,
        background: targetBackground,
        title: `${activeBundle.name} — ${trimmed.slice(0, 32)}`,
        ...(inferredCategory ? { category: inferredCategory } : {}),
        ...(mergedRefs.length > 0 ? { references: mergedRefs } : {}),
      }
      const updated = await window.river.assetStudioGenerate(input)
      const latest = updated.turns[updated.turns.length - 1]
      setSessionExportTargets((prev) => ({
        ...prev,
        [updated.id]: { bundle: activeBundle, basePrompt: trimmed },
      }))
      upsertSession(updated)
      setBundleFollowUp("")
      setNote(
        `Generated "${activeBundle.name}" iteration with ${modelLabel(latest?.model ?? "gemini-nano-banana-3")}. Export path targets this bundle.`,
      )
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  const saveSvgEdits = async () => {
    if (!activeSession || !activeTurn || svgDraft === null || savingSvg) return
    setErr(null)
    setNote(null)
    setSavingSvg(true)
    try {
      const res = await window.river.assetStudioSaveSvg(activeSession.id, activeTurn.id, svgDraft)
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)))
      setSvgDraft(res.turn.svg ?? svgDraft)
      setNote("Saved live SVG layer and typography edits (0 API calls).")
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSavingSvg(false)
    }
  }

  const exportToProject = async () => {
    if (!activeSession || !activeTurn || exporting) return
    setErr(null)
    setNote(null)
    setExporting(true)
    try {
      if (svgDirty && svgDraft !== null) {
        await window.river.assetStudioSaveSvg(activeSession.id, activeTurn.id, svgDraft)
      }
      const res = await window.river.assetStudioExport(activeSession.id, activeTurn.id, {
        outFile: exportPath.trim() || undefined,
        overwrite: overwriteExport,
      })
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)))
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Saved to ${res.file}`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setExporting(false)
    }
  }

  const pinToCanvas = async () => {
    if (!activeSession || !activeTurn || exporting) return
    setErr(null)
    setNote(null)
    setExporting(true)
    try {
      if (svgDirty && svgDraft !== null) {
        await window.river.assetStudioSaveSvg(activeSession.id, activeTurn.id, svgDraft)
      }
      await window.river.assetStudioPinToBoard(board, activeSession.id, activeTurn.id)
      setProjectFiles(await window.river.assetStudioProjectFiles())
      setNote(`Pinned to "${board}" storyboard.`)
      onOpenBoard()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setExporting(false)
    }
  }

  const pinProjectAssetToCanvas = async () => {
    if (!activeProjectFile || exporting) return
    setErr(null)
    setNote(null)
    setExporting(true)
    try {
      await window.river.assetStudioPinFile(board, activeProjectFile.relPath, stageAsset?.stem)
      setNote(`Pinned ${activeProjectFile.relPath} to "${board}" storyboard.`)
      onOpenBoard()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setExporting(false)
    }
  }

  const deleteSession = async (id: string) => {
    try {
      await window.river.assetStudioDelete(id)
      const next = sessions.filter((s) => s.id !== id)
      setSessions(next)
      setSessionExportTargets((prev) => {
        if (!(id in prev)) return prev
        const copy = { ...prev }
        delete copy[id]
        return copy
      })
      setStageSelection((cur) => {
        if (cur.kind !== "session" || cur.sessionId !== id) return cur
        const fallback = next[0]
        return fallback
          ? { kind: "session", sessionId: fallback.id, turnId: fallback.turns.at(-1)?.id ?? null }
          : { kind: "empty" }
      })
    } catch (e) {
      setErr(errorText(e))
    }
  }

  const pickRef = async () => {
    try {
      const rel = await window.river.assetStudioPickReference()
      if (rel) setReferences((prev) => (prev.includes(rel) ? prev : [...prev, rel].slice(0, 4)))
    } catch (e) {
      setErr(errorText(e))
    }
  }

  const attachProjectRef = (relPath: string) => {
    if (relPath.toLowerCase().endsWith(".svg")) {
      setNote("SVG files cannot be sent as raster reference inputs; attach PNG, JPEG, or WebP.")
      return
    }
    if (references.includes(relPath)) {
      setNote(`Already attached ${relPath} as reference image.`)
      return
    }
    if (references.length >= 4) {
      setNote("Maximum of 4 reference images reached. Remove one to attach another.")
      return
    }
    setReferences((prev) => (prev.includes(relPath) ? prev : [...prev, relPath].slice(0, 4)))
    setNote(`Attached ${relPath} as reference image.`)
  }

  const addPaletteSwatch = () => {
    const c = newSwatch.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(c)) return
    setPalette((prev) => (prev.includes(c) ? prev : [...prev, c].slice(0, 12)))
  }

  const missingKey = imageStatus !== null && !imageStatus.hasKey
  const zoomScale = zoom === "fit" ? undefined : Number(zoom)

  const matchedImgDims = stageImgDims && stageImgDims.url === stageAsset?.url ? stageImgDims : null
  const stageWidth = raster?.width ?? activeTurn?.width ?? matchedImgDims?.w ?? 0
  const stageHeight = raster?.height ?? activeTurn?.height ?? matchedImgDims?.h ?? 0

  const fittedStageBox = useMemo(() => {
    const imgW = isolatedSprite ? isolatedSprite.rect.w : stageWidth
    const imgH = isolatedSprite ? isolatedSprite.rect.h : stageHeight
    if (imgW <= 0 || imgH <= 0) return undefined
    if (zoomScale) {
      return { width: Math.round(imgW * zoomScale), height: Math.round(imgH * zoomScale) }
    }
    if (stageSize.w <= 0 || stageSize.h <= 0) return undefined
    const availW = Math.max(64, stageSize.w - 40)
    const availH = Math.max(64, stageSize.h - 40)
    const scale = Math.min(availW / imgW, availH / imgH, isolatedSprite ? 6 : 1)
    return {
      width: Math.max(1, Math.floor(imgW * scale)),
      height: Math.max(1, Math.floor(imgH * scale)),
    }
  }, [isolatedSprite, stageWidth, stageHeight, zoomScale, stageSize.w, stageSize.h])

  return (
    <div className="view assets-view">
      <aside className="assets-rail">
        <div className="assets-rail-head">
          <h2>Asset Studio</h2>
          <button type="button" className="btn btn-primary" onClick={startFresh}>
            + New
          </button>
        </div>

        <div className="assets-rail-scroll">
          <div className="assets-rail-group">
            <span className="rail-label">Sessions ({sessions.length})</span>
            {sessions.length === 0 ? (
              <p className="studio-hint">No studio sessions yet. Pick a preset or write a prompt to generate sprites, sheets, or editable SVG layers.</p>
            ) : (
              <ul className="session-list">
                {sessions.map((s) => {
                  const latest = s.turns[s.turns.length - 1]
                  const active = s.id === activeSession?.id
                  const confirming = confirmDeleteId === s.id
                  return (
                    <li key={s.id} className={cx("session-item", active && "is-on")}>
                      <button type="button" className="session-btn" onClick={() => selectSession(s)}>
                        <span className="session-thumb asset-checkerboard">
                          {latest && <img src={latest.url} alt={s.title} />}
                        </span>
                        <span className="session-info">
                          <span className="session-title">{s.title}</span>
                          <span className="session-meta">
                            {s.turns.length} {s.turns.length === 1 ? "turn" : "turns"} · {latest?.format.toUpperCase() ?? "PNG"} · {shortTime(s.updatedAt)}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className={cx(confirming ? "btn btn-danger session-del-confirm" : "icon-btn session-del")}
                        data-delete-session={s.id}
                        title={confirming ? "Click again to delete this studio session" : "Delete studio session"}
                        onClick={() => {
                          if (confirming) {
                            setConfirmDeleteId(null)
                            void deleteSession(s.id)
                          } else {
                            setConfirmDeleteId(s.id)
                          }
                        }}
                        onBlur={() => setConfirmDeleteId((cur) => (cur === s.id ? null : cur))}
                      >
                        {confirming ? "Confirm" : "×"}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="assets-rail-group">
            <span className="rail-label">
              Project Assets ({totalBundleCount}
              {totalBundleCount !== projectFiles.length ? ` · ${projectFiles.length} files` : ""})
            </span>
            {projectFiles.length === 0 ? (
              <p className="studio-hint">Saved assets in <span className="mono">assets/</span> appear here so you can inspect, slice, or reuse them as style references.</p>
            ) : (
              <div className="project-cat-stack">
                {projectAssetGroups.map((group) => (
                  <div key={group.key} className="project-cat-group">
                    {projectAssetGroups.length > 1 && (
                      <div className="project-cat-head">
                        <span>{group.label} ({group.bundles.length})</span>
                      </div>
                    )}
                    <ul className="project-asset-list">
                      {group.bundles.map((bundle) => {
                        const isSelected = activeBundle?.id === bundle.id
                        const refTarget = isSelected && activeProjectFile ? activeProjectFile : bundle.cover.file
                        const subtitle =
                          bundle.items.length > 1
                            ? formatBundleCountLabel(bundle)
                            : bundle.cover.label !== "Base"
                              ? `${bundle.cover.label} · ${bundle.categoryLabel}`
                              : bundle.dir || bundle.categoryLabel
                        return (
                          <li key={bundle.id} className={cx("project-asset-row", isSelected && "is-on")}>
                            <button
                              type="button"
                              className="project-asset-btn"
                              title={`${bundle.name} (${bundle.items.map((item) => item.file.relPath).join(", ")})`}
                              aria-pressed={isSelected}
                              onClick={() => {
                                if (isSelected) return
                                selectProjectAsset(bundle.cover.file)
                              }}
                            >
                              <span className="project-asset-thumb asset-checkerboard">
                                <img src={bundle.cover.file.url} alt={bundle.name} />
                              </span>
                              <span className="project-asset-info">
                                <span className="project-asset-name">{bundle.name}</span>
                                <span className="project-asset-sub">{subtitle}</span>
                              </span>
                              {bundle.items.length > 1 && (
                                <span className="project-bundle-count">{bundle.items.length}</span>
                              )}
                            </button>
                            {refTarget.mimeType !== "image/svg+xml" && (
                              <button
                                type="button"
                                className="btn-tiny"
                                disabled={references.includes(refTarget.relPath) || references.length >= 4}
                                title={`Attach ${refTarget.relPath} as style reference`}
                                onClick={() => attachProjectRef(refTarget.relPath)}
                              >
                                + Ref
                              </button>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      <main className="assets-stage">
        <header className="stage-bar">
          <div className="stage-controls">
            <div className="seg" role="group" aria-label="Preview background">
              {(
                [
                  ["check-dark", "Dark Check"],
                  ["check-light", "Light Check"],
                  ["game-slate", "Game BG"],
                  ["white", "White"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={cx("seg-btn", backdrop === id && "is-on")}
                  onClick={() => setBackdrop(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="seg" role="group" aria-label="Zoom">
              {(["fit", "1", "2", "4"] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  className={cx("seg-btn", zoom === z && "is-on")}
                  onClick={() => setZoom(z)}
                >
                  {z === "fit" ? "Fit" : `${z}×`}
                </button>
              ))}
            </div>
            <label className="stage-toggle">
              <input type="checkbox" checked={pixelCrisp} onChange={(e) => setPixelCrisp(e.target.checked)} />
              <span>Pixel crisp</span>
            </label>
            {stageAsset && !isSvgStage && (
              <button
                type="button"
                className={cx("btn-tiny stage-slice-btn", (showSpriteOverlay || inspectorTab === "sprites") && "is-active")}
                onClick={() => {
                  const next = !showSpriteOverlay
                  setShowSpriteOverlay(next)
                  if (next) setInspectorTab("sprites")
                  if (!next) {
                    setDrawSpriteMode(false)
                    setIsolateSelected(false)
                  }
                }}
              >
                {sprites.length > 0 ? `Sprites (${sprites.length})` : "Slice Sprites"}
              </button>
            )}
            {isolatedSprite && (
              <button type="button" className="btn-tiny" onClick={() => setIsolateSelected(false)}>
                ← Full Sheet
              </button>
            )}
          </div>
          {activeTurn ? (
            <div className="stage-badges">
              <span className="chip">{activeTurn.format.toUpperCase()}{activeTurn.hasAlpha ? " · Alpha" : ""}</span>
              <span className="chip mono">{activeTurn.width}×{activeTurn.height}</span>
              <span className="chip">{modelLabel(activeTurn.model)}</span>
              {activeTurn.interactionId && (
                <span className="chip chip-ok" title={`Multi-turn interaction id: ${activeTurn.interactionId}`}>
                  Multi-turn locked
                </span>
              )}
            </div>
          ) : activeProjectFile && stageAsset ? (
            <div className="stage-badges">
              {activeBundle && (
                <span className="chip">
                  {activeBundle.name}
                  {activeBundle.items.length > 1 && activeVariant ? ` · ${activeVariant.label}` : ""}
                </span>
              )}
              <span className="chip">{stageAsset.formatLabel}</span>
              {stageWidth > 0 && stageHeight > 0 && (
                <span className="chip mono">{stageWidth}×{stageHeight}</span>
              )}
              <span className="chip mono">{formatAssetBytes(activeProjectFile.sizeBytes)}</span>
            </div>
          ) : null}
        </header>

        <div ref={stageCanvasRef} className={cx("stage-canvas", `bg-${backdrop}`, pixelCrisp && "is-pixelated")}>
          {generating && (
            <div className="stage-busy">
              <div className="stage-busy-card">
                <strong>✦ Generating with {modelLabel(imageStatus?.model ?? "gemini-nano-banana-3")}…</strong>
                <span>{format === "svg" ? "Building grouped SVG layers & live text" : "Rendering RGBA asset"}</span>
              </div>
            </div>
          )}
          {!stageAsset ? (
            <div className="studio-welcome">
              <h3>Generate game sprites, sheets, tilesets &amp; editable SVG layers</h3>
              <p>
                Powered by <strong>Nano Banana 3</strong> with native alpha transparency, grouped SVG layers, exact HEX color &amp; font control, adaptive scene effects, and multi-turn edit consistency.
              </p>
              <div className="preset-grid">
                {STARTER_PRESETS.map((p) => (
                  <button key={p.id} type="button" className="preset-card" onClick={() => applyPreset(p)}>
                    <div className="preset-top">
                      <strong>{p.label}</strong>
                      <span className="chip">{p.format.toUpperCase()}</span>
                    </div>
                    <span className="preset-desc">{p.prompt.slice(0, 88)}…</span>
                    <div className="preset-swatches">
                      {p.palette.map((c) => (
                        <span key={c} className="swatch-dot" style={{ background: c }} />
                      ))}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : isSvgTurn && svgDraft ? (
            <div
              className="stage-svg-host"
              style={zoomScale && activeTurn ? { width: activeTurn.width * zoomScale, height: activeTurn.height * zoomScale } : undefined}
              dangerouslySetInnerHTML={{ __html: svgDraft }}
            />
          ) : isolatedSprite ? (
            <div className="stage-img-wrap" style={fittedStageBox}>
              <img className="stage-img is-fill" src={isolatedSprite.url} alt={isolatedSprite.rect.name} />
            </div>
          ) : stageImgErrUrl === stageAsset.url ? (
            <div className="stage-busy-card">
              <strong>Unable to load asset preview</strong>
              <span className="mono">{stageAsset.label}</span>
            </div>
          ) : (
            <div className="stage-img-wrap" style={fittedStageBox}>
              <img
                className={cx("stage-img", fittedStageBox && "is-fill")}
                src={stageAsset.url}
                alt={stageAsset.label}
                onLoad={(e) => {
                  const w = e.currentTarget.naturalWidth || Math.round(e.currentTarget.clientWidth)
                  const h = e.currentTarget.naturalHeight || Math.round(e.currentTarget.clientHeight)
                  if (w > 0 && h > 0) setStageImgDims({ url: stageAsset.url, w, h })
                }}
                onError={() => setStageImgErrUrl(stageAsset.url)}
              />
              {showSpriteOverlay && raster && !isSvgStage && (
                <SpriteStageOverlay
                  imageWidth={raster.width}
                  imageHeight={raster.height}
                  sprites={sprites}
                  selectedIds={selectedSpriteIds}
                  drawMode={drawSpriteMode}
                  onSelect={(id, additive) => {
                    handleSelectSprite(id, additive)
                    if (inspectorTab !== "sprites") setInspectorTab("sprites")
                  }}
                  onClearSelection={() => setSelectedSpriteIds(new Set())}
                  onCreateBox={handleCreateSpriteBox}
                />
              )}
            </div>
          )}
        </div>

        {activeSession && activeTurn ? (
          <div className="stage-footer">
            <div className="turn-strip">
              {activeSession.turns.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={cx("turn-pill", t.id === activeTurn.id && "is-on")}
                  onClick={() => {
                    setStageSelection({ kind: "session", sessionId: activeSession.id, turnId: t.id })
                    setStageImgErrUrl(null)
                    syncControlsFromTurn(t)
                    if (t.mimeType === "image/svg+xml") setInspectorTab("svg")
                  }}
                >
                  <span className="turn-thumb asset-checkerboard">
                    <img src={t.url} alt={`Turn ${t.index}`} />
                  </span>
                  <span className="turn-meta">
                    <b>Turn {t.index}</b>
                    <span>{t.prompt.slice(0, 32)}</span>
                  </span>
                </button>
              ))}
            </div>

            <form
              className="followup-bar"
              onSubmit={(e) => {
                e.preventDefault()
                void applyFollowUpEdit()
              }}
            >
              <input
                type="text"
                value={followUp}
                disabled={generating || missingKey}
                onChange={(e) => setFollowUp(e.target.value)}
                placeholder={`Multi-turn edit from Turn ${activeTurn.index} (e.g. "change armor trim to #ff3b5c", "create run-cycle pose 2 keeping character locked")…`}
              />
              <button type="submit" className="btn btn-primary" disabled={generating || missingKey || !followUp.trim()}>
                {generating ? "Applying…" : "✦ Apply Follow-Up Edit"}
              </button>
            </form>

            <div className="export-bar">
              <input
                type="text"
                className="mono"
                value={exportPath}
                disabled={exporting}
                onChange={(e) => setExportPath(e.target.value)}
                placeholder={`${imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR}/asset.png`}
              />
              <label className="stage-toggle">
                <input type="checkbox" checked={overwriteExport} onChange={(e) => setOverwriteExport(e.target.checked)} />
                <span>Overwrite</span>
              </label>
              <button type="button" className="btn btn-primary" disabled={exporting || !exportPath.trim()} onClick={() => void exportToProject()}>
                {exporting ? "Saving…" : "Save to Project"}
              </button>
              <button type="button" className="btn" disabled={exporting} onClick={() => void pinToCanvas()}>
                Pin to Canvas
              </button>
            </div>
          </div>
        ) : activeProjectFile && activeBundle && activeVariant ? (
          <div className="stage-footer">
            <div className="project-asset-bar">
              <div className="project-bundle-head">
                <strong>{activeBundle.name}</strong>
                <span className="project-bundle-meta">· {formatBundleCountLabel(activeBundle)}</span>
                <span className="project-asset-bar-path mono" title={activeProjectFile.relPath}>
                  {activeProjectFile.relPath}
                </span>
              </div>
              <div className="project-asset-bar-actions">
                {activeProjectFile.mimeType !== "image/svg+xml" && (
                  <button
                    type="button"
                    className="btn"
                    disabled={references.includes(activeProjectFile.relPath) || references.length >= 4}
                    onClick={() => attachProjectRef(activeProjectFile.relPath)}
                  >
                    {references.includes(activeProjectFile.relPath) ? "Attached as Ref" : "+ Use as Reference"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={exporting}
                  onClick={() => void pinProjectAssetToCanvas()}
                >
                  {exporting ? "Pinning…" : "Pin to Canvas"}
                </button>
              </div>
            </div>

            <div className="turn-strip">
              {activeBundle.items.map((v) => {
                const isCurrent = v.file.relPath === activeProjectFile.relPath
                return (
                  <button
                    key={v.file.relPath}
                    type="button"
                    className={cx("turn-pill", isCurrent && "is-on")}
                    title={v.file.relPath}
                    aria-pressed={isCurrent}
                    onClick={() => selectProjectAsset(v.file)}
                  >
                    <span className="turn-thumb asset-checkerboard">
                      <img src={v.file.url} alt={`${activeBundle.name} ${v.label}`} />
                    </span>
                    <span className="turn-meta">
                      <b>{v.label}</b>
                      <span className="mono">{projectAssetFileName(v.file.relPath)}</span>
                    </span>
                  </button>
                )
              })}
            </div>

            <form
              className="followup-bar"
              onSubmit={(e) => {
                e.preventDefault()
                void iterateOnProjectAsset()
              }}
            >
              <input
                type="text"
                value={bundleFollowUp}
                disabled={generating || missingKey}
                onChange={(e) => setBundleFollowUp(e.target.value)}
                placeholder={`Iterate on ${activeBundle.name} from "${activeVariant.label}" (e.g. "create jump animation", "add glowing trim")…`}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={generating || missingKey || !bundleFollowUp.trim()}
              >
                {generating ? "Iterating…" : "✦ Iterate"}
              </button>
            </form>
          </div>
        ) : null}
      </main>

      <aside className="assets-inspector">
        <div className="inspector-tabs">
          <button
            type="button"
            className={cx("tab-btn", inspectorTab === "controls" && "is-on")}
            onClick={() => setInspectorTab("controls")}
          >
            Generate
          </button>
          <button
            type="button"
            className={cx("tab-btn", inspectorTab === "sprites" && "is-on")}
            onClick={() => {
              setInspectorTab("sprites")
              if (!isSvgStage && raster) setShowSpriteOverlay(true)
            }}
          >
            Sprites{!isSvgStage && sprites.length > 0 ? ` (${sprites.length})` : ""}
          </button>
          <button
            type="button"
            className={cx("tab-btn", inspectorTab === "svg" && "is-on")}
            onClick={() => setInspectorTab("svg")}
          >
            SVG{isSvgTurn && svgDirty ? " •" : ""}
          </button>
          <button
            type="button"
            className={cx("tab-btn", inspectorTab === "audio" && "is-on")}
            onClick={() => setInspectorTab("audio")}
          >
            Audio
          </button>
        </div>

        <div className="inspector-scroll">
          {missingKey && inspectorTab !== "audio" && (
            <div className="banner banner-warn">
              <div>
                <strong>No Gemini API key configured.</strong> Add a key in Settings (or set <span className="mono">GEMINI_API_KEY</span>) to generate with Nano Banana 3.
              </div>
              <button type="button" className="btn btn-primary" onClick={onOpenSettings}>
                Open Settings
              </button>
            </div>
          )}

          {inspectorTab !== "audio" && err && <p className="err-note">{err}</p>}
          {inspectorTab !== "audio" && note && <p className="ok-note">{note}</p>}

          {inspectorTab === "audio" ? (
            <AudioStudioPanel tick={tick} />
          ) : inspectorTab === "sprites" ? (
            <SpriteSlicerPanel
              raster={isSvgStage ? null : raster}
              sprites={sprites}
              selectedIds={selectedSpriteIds}
              showOverlay={showSpriteOverlay}
              drawMode={drawSpriteMode}
              isolateSelected={isolateSelected}
              sliceMode={sliceMode}
              autoParams={autoSliceParams}
              gridParams={gridSliceParams}
              exportDir={spriteExportDir}
              overwrite={overwriteExport}
              includeAtlas={spriteIncludeAtlas}
              busy={slicingBusy}
              onToggleOverlay={(v) => {
                setShowSpriteOverlay(v)
                if (!v) setDrawSpriteMode(false)
              }}
              onToggleDrawMode={(v) => {
                setDrawSpriteMode(v)
                if (v) {
                  setShowSpriteOverlay(true)
                  setIsolateSelected(false)
                }
              }}
              onToggleIsolate={setIsolateSelected}
              onChangeSliceMode={(mode) => {
                setSliceMode(mode)
                runSpriteDetection(mode, autoSliceParams, gridSliceParams)
              }}
              onChangeAutoParams={(next) => {
                setAutoSliceParams(next)
                runSpriteDetection("auto", next, gridSliceParams)
              }}
              onChangeGridParams={(next) => {
                setGridSliceParams(next)
                runSpriteDetection("grid", autoSliceParams, next)
              }}
              onRedetect={() => runSpriteDetection(sliceMode, autoSliceParams, gridSliceParams)}
              onSelect={handleSelectSprite}
              onSelectAll={() => setSelectedSpriteIds(new Set(sprites.map((s) => s.id)))}
              onSelectNone={() => {
                setSelectedSpriteIds(new Set())
                setIsolateSelected(false)
              }}
              onRename={(id, name) => setSprites((prev) => prev.map((s) => (s.id === id ? { ...s, name } : s)))}
              onUpdateRect={handleUpdateSpriteRect}
              onDelete={(id) => {
                setSprites((prev) => prev.filter((s) => s.id !== id))
                setSelectedSpriteIds((prev) => {
                  const next = new Set(prev)
                  next.delete(id)
                  return next
                })
                setIsolateSelected(false)
              }}
              onMergeSelected={handleMergeSelectedSprites}
              onChangeExportDir={setSpriteExportDir}
              onChangeOverwrite={setOverwriteExport}
              onChangeIncludeAtlas={setSpriteIncludeAtlas}
              onExportSelected={() => void exportSelectedSprites()}
              onExportUniformStrip={() => void exportUniformStrip()}
              onExportSpriteFrames={(fps) => void exportGodotSpriteFrames(fps)}
              onUseSelectedAsReference={() => void useSelectedSpriteAsReference()}
              onPinSelectedToCanvas={() => void pinSelectedSpriteToCanvas()}
            />
          ) : inspectorTab === "svg" ? (
            isSvgTurn && svgDraft ? (
              <SvgLayerEditor
                svg={svgDraft}
                dirty={svgDirty}
                saving={savingSvg}
                onChange={setSvgDraft}
                onSave={() => void saveSvgEdits()}
                onReset={() => setSvgDraft(activeTurn?.svg ?? null)}
              />
            ) : (
              <div className="studio-section">
                <h4>Editable SVG Layers</h4>
                <p className="studio-hint">
                  Switch <strong>Output format</strong> to <strong>SVG (Layers)</strong> in the Generate tab to request grouped <code>&lt;g&gt;</code> layers and live <code>&lt;text&gt;</code> elements from Nano Banana 3. Once generated, toggle layer visibility, reorder layers, swap HEX colors, and edit fonts/copy here with zero extra API calls.
                </p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setFormat("svg")
                    setInspectorTab("controls")
                  }}
                >
                  Switch format to SVG (Layers)
                </button>
              </div>
            )
          ) : (
            <div className="controls-stack">
              <section className="studio-section">
                <label className="field">
                  <span>Prompt</span>
                  <textarea
                    rows={4}
                    value={prompt}
                    disabled={generating}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Describe the sprite, sprite sheet, tileset, prop, FX, or layered SVG graphic…"
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-primary full-btn"
                  disabled={generating || missingKey || !prompt.trim()}
                  onClick={() => void generateNew()}
                >
                  {generating ? "Generating…" : activeSession ? "✦ Generate as New Asset" : "✦ Generate Asset"}
                </button>
              </section>

              <section className="studio-section">
                <h4>Category</h4>
                <div className="cat-grid">
                  {ASSET_CATEGORIES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={cx("cat-chip", category === c && "is-on")}
                      onClick={() => setCategory(c)}
                    >
                      {CATEGORY_LABEL[c]}
                    </button>
                  ))}
                </div>
              </section>

              <section className="studio-section">
                <h4>Format &amp; Transparency</h4>
                <div className="cat-grid format-grid">
                  {ASSET_OUTPUT_FORMATS.map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={cx("cat-chip", format === f && "is-on")}
                      onClick={() => {
                        setFormat(f)
                        if (f === "jpeg" && background === "transparent") pickBackground("opaque")
                      }}
                    >
                      {FORMAT_LABEL[f]}
                    </button>
                  ))}
                </div>
                <div className="two-col">
                  <label className="field">
                    <span>Aspect</span>
                    <select value={aspectRatio} onChange={(e) => pickAspectRatio(e.target.value as ImageAspectRatio)}>
                      {IMAGE_ASPECT_RATIOS.map((ar) => (
                        <option key={ar} value={ar}>
                          {ar}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Resolution</span>
                    <select value={size} onChange={(e) => pickSize(e.target.value as ImageSizePreset)}>
                      {IMAGE_SIZES.map((sz) => (
                        <option key={sz} value={sz}>
                          {sz}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="radio-row">
                  <input
                    type="checkbox"
                    disabled={format === "jpeg"}
                    checked={background === "transparent"}
                    onChange={(e) => pickBackground(e.target.checked ? "transparent" : "opaque")}
                  />
                  <span>Transparent background (RGBA alpha / transparent SVG)</span>
                </label>
              </section>

              <section className="studio-section">
                <div className="section-row">
                  <h4>Reference Images ({references.length}/4)</h4>
                  <button type="button" className="btn-tiny" disabled={references.length >= 4} onClick={() => void pickRef()}>
                    + Attach image…
                  </button>
                </div>
                {references.length === 0 ? (
                  <p className="studio-hint">Attach a reference sheet or existing sprite to lock art style and palette.</p>
                ) : (
                  <ul className="ref-chip-list">
                    {references.map((r) => (
                      <li key={r} className="ref-chip">
                        <span className="mono">{r}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setReferences((prev) => prev.filter((x) => x !== r))}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="studio-section">
                <div className="section-row">
                  <h4>Color &amp; Font Control</h4>
                  <div className="mini-presets">
                    {PALETTE_PRESETS.map((pp) => (
                      <button
                        key={pp.name}
                        type="button"
                        className="btn-tiny"
                        onClick={() => {
                          setPalette(pp.colors)
                          setOutlineColor(pp.outline)
                        }}
                      >
                        {pp.name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="palette-row">
                  <input type="color" value={newSwatch} onChange={(e) => setNewSwatch(e.target.value)} />
                  <input
                    type="text"
                    className="mono"
                    value={newSwatch}
                    onChange={(e) => setNewSwatch(e.target.value)}
                    placeholder="#00f5d4"
                  />
                  <button type="button" className="btn" onClick={addPaletteSwatch}>
                    Add HEX
                  </button>
                </div>
                {palette.length > 0 && (
                  <div className="swatch-chips">
                    {palette.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className="swatch-pill mono"
                        title="Click to remove"
                        onClick={() => setPalette((prev) => prev.filter((x) => x !== c))}
                      >
                        <span className="swatch-dot" style={{ background: c }} />
                        {c} ×
                      </button>
                    ))}
                  </div>
                )}
                <div className="two-col">
                  <label className="field">
                    <span>Outline HEX</span>
                    <div className="outline-pick">
                      <input
                        type="color"
                        value={/^#[0-9a-f]{6}$/i.test(outlineColor) ? outlineColor : "#121622"}
                        onChange={(e) => setOutlineColor(e.target.value)}
                      />
                      <input
                        type="text"
                        className="mono"
                        value={outlineColor}
                        placeholder="#121622"
                        onChange={(e) => setOutlineColor(e.target.value)}
                      />
                    </div>
                  </label>
                  <label className="field">
                    <span>Font family</span>
                    <input
                      type="text"
                      list="river-studio-fonts"
                      value={fontFamily}
                      placeholder="Orbitron, Press Start 2P…"
                      onChange={(e) => setFontFamily(e.target.value)}
                    />
                    <datalist id="river-studio-fonts">
                      {QUICK_FONTS.map((f) => (
                        <option key={f} value={f} />
                      ))}
                    </datalist>
                  </label>
                </div>
                <label className="field">
                  <span>Typography style</span>
                  <input
                    type="text"
                    value={typographyStyle}
                    placeholder="e.g. crisp pixel arcade caps with 1px shadow"
                    onChange={(e) => setTypographyStyle(e.target.value)}
                  />
                </label>
              </section>

              <section className="studio-section">
                <h4>Adaptive Scene Effects</h4>
                <div className="three-col">
                  <label className="field">
                    <span>Lighting</span>
                    <select value={lighting} onChange={(e) => setLighting(e.target.value as SceneLightingMode)}>
                      {SCENE_LIGHTING_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Shadows</span>
                    <select value={shadows} onChange={(e) => setShadows(e.target.value as SceneShadowMode)}>
                      {SCENE_SHADOW_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Reflections</span>
                    <select value={reflections} onChange={(e) => setReflections(e.target.value as SceneReflectionMode)}>
                      {SCENE_REFLECTION_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="radio-row">
                  <input
                    type="checkbox"
                    checked={surfaceConformance}
                    onChange={(e) => setSurfaceConformance(e.target.checked)}
                  />
                  <span>Surface conformance (wrap decals &amp; markings to 3D form)</span>
                </label>
                <label className="field">
                  <span>Atmosphere</span>
                  <input
                    type="text"
                    value={atmosphere}
                    placeholder="e.g. subtle neon glow, industrial mist"
                    onChange={(e) => setAtmosphere(e.target.value)}
                  />
                </label>
              </section>

              <section className="studio-section">
                <label className="radio-row">
                  <input type="checkbox" checked={useBrief} onChange={(e) => setUseBrief(e.target.checked)} />
                  <span>Include project brief (<span className="mono">.river/brief.md</span>)</span>
                </label>
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
