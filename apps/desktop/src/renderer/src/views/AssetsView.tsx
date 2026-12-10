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
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [inspectorTab, setInspectorTab] = useState<"controls" | "sprites" | "svg" | "audio">("controls")
  const [loadingList, setLoadingList] = useState(true)

  // Generation controls
  const [prompt, setPrompt] = useState("")
  const [followUp, setFollowUp] = useState("")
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

  // Color & font controls
  const [palette, setPalette] = useState<string[]>([])
  const [newSwatch, setNewSwatch] = useState("#00f5d4")
  const [outlineColor, setOutlineColor] = useState("")
  const [fontFamily, setFontFamily] = useState("")
  const [typographyStyle, setTypographyStyle] = useState("")

  // Adaptive scene effects
  const [lighting, setLighting] = useState<SceneLightingMode>("neutral")
  const [shadows, setShadows] = useState<SceneShadowMode>("none")
  const [reflections, setReflections] = useState<SceneReflectionMode>("none")
  const [surfaceConformance, setSurfaceConformance] = useState(false)
  const [atmosphere, setAtmosphere] = useState("")

  // Stage preview & export state
  const [backdrop, setBackdrop] = useState<PreviewBackdrop>("check-dark")
  const [zoom, setZoom] = useState<ZoomMode>("fit")
  const [pixelCrisp, setPixelCrisp] = useState(true)
  const [exportPath, setExportPath] = useState("")
  const [overwriteExport, setOverwriteExport] = useState(false)

  // Live SVG editor draft
  const [svgDraft, setSvgDraft] = useState<string | null>(null)

  // Sprite slicer & individual sprite selection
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

  // Status & errors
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
      setActiveSessionId((cur) => {
        if (cur && list.some((s) => s.id === cur)) return cur
        if (cur === null && !isInitial) return null
        return list[0]?.id ?? null
      })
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
            setActiveSessionId(newest.id)
            setActiveTurnId(newest.turns[newest.turns.length - 1]?.id ?? null)
          }
        })
        .catch(() => {})
    }
  }, [focus])

  useSmokeReady("assets", active && !loadingList)

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  )

  const activeTurn: AssetStudioTurnDTO | null = useMemo(() => {
    if (!activeSession || activeSession.turns.length === 0) return null
    return activeSession.turns.find((t) => t.id === activeTurnId) ?? activeSession.turns[activeSession.turns.length - 1] ?? null
  }, [activeSession, activeTurnId])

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
      // Follow outside SVG changes unless the user has unsaved edits in the live editor.
      return cur === prev.svg ? nextSvg : cur
    })
    const dir = imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR
    const ext = activeTurn.mimeType === "image/svg+xml" ? ".svg" : activeTurn.mimeType === "image/webp" ? ".webp" : activeTurn.mimeType === "image/jpeg" ? ".jpg" : ".png"
    const slug = (activeSession?.title ?? "asset").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "asset"
    setExportPath((cur) => (turnChanged || !cur ? (activeTurn.exportedPaths?.at(-1) ?? `${dir}/${slug}_t${activeTurn.index}${ext}`) : cur))
  }, [activeTurn, activeSession?.title, imageStatus?.defaults.targetDir])

  const isSvgTurn = activeTurn?.mimeType === "image/svg+xml"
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

  // Load raster RGBA pixels and auto-detect individual sprites whenever the active raster turn changes.
  useEffect(() => {
    if (!activeTurn || activeTurn.mimeType === "image/svg+xml") {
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
      (activeSession?.title ?? "sprites")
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

    void loadRasterImage(activeTurn.url)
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
        // Auto-reveal interactive boxes when a sheet contains 2+ individual sprites.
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
  }, [activeTurn?.id, activeTurn?.url, activeTurn?.mimeType, activeSession?.title, imageStatus?.defaults.targetDir])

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
        const atlasText = buildSpriteAtlasJson(activeTurn?.file ?? "sheet.png", raster.width, raster.height, namedChosen)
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
      const slug = sanitizeSpriteName(activeSession?.title ?? "strip", "strip")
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
    if (!raster || !activeSession || !activeTurn || slicingBusy) return
    const chosen = sprites.filter((s) => selectedSpriteIds.has(s.id))
    if (chosen.length === 0) return
    setErr(null)
    setNote(null)
    setSlicingBusy(true)
    try {
      let textureRelPath = activeTurn.exportedPaths?.at(-1)
      if (!textureRelPath) {
        const dir = spriteExportDir.trim().replace(/\\/g, "/").replace(/\/+$/, "") || (imageStatus?.defaults.targetDir ?? DEFAULT_ASSETS_DIR)
        const slug = sanitizeSpriteName(activeSession.title || "spritesheet", "spritesheet")
        const exported = await window.river.assetStudioExport(activeSession.id, activeTurn.id, {
          outFile: `${dir}/${slug}_sheet.png`,
          overwrite: true,
        })
        textureRelPath = exported.file
        setSessions((prev) => prev.map((s) => (s.id === exported.session.id ? exported.session : s)))
      }
      const res = await window.river.exportSpriteFrames({
        textureRelPath,
        sprites: chosen,
        animationName: sanitizeSpriteName(activeSession.title || "default", "default"),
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
      await window.river.assetStudioPinFile(board, relPath, `${activeSession?.title ?? "Sprite"} — ${target.name}`)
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
    setActiveSessionId(s.id)
    const latest = s.turns[s.turns.length - 1] ?? null
    setActiveTurnId(latest?.id ?? null)
    if (latest) syncControlsFromTurn(latest)
    setInspectorTab(latest?.mimeType === "image/svg+xml" ? "svg" : "controls")
    setErr(null)
    setNote(null)
  }

  const startFresh = () => {
    setActiveSessionId(null)
    setActiveTurnId(null)
    setSvgDraft(null)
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
    setActiveSessionId(updated.id)
    const latest = updated.turns[updated.turns.length - 1] ?? null
    setActiveTurnId(latest?.id ?? null)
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

  const deleteSession = async (id: string) => {
    try {
      await window.river.assetStudioDelete(id)
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id)
        if (activeSessionId === id) {
          setActiveSessionId(next[0]?.id ?? null)
          setActiveTurnId(next[0]?.turns.at(-1)?.id ?? null)
        }
        return next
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

  const fittedStageBox = useMemo(() => {
    const imgW = isolatedSprite ? isolatedSprite.rect.w : (raster?.width ?? activeTurn?.width ?? 0)
    const imgH = isolatedSprite ? isolatedSprite.rect.h : (raster?.height ?? activeTurn?.height ?? 0)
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
  }, [isolatedSprite, raster?.width, raster?.height, activeTurn?.width, activeTurn?.height, zoomScale, stageSize.w, stageSize.h])

  return (
    <div className="view assets-view">
      {/* Left rail: sessions & saved project assets */}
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
            <span className="rail-label">Project Assets ({projectFiles.length})</span>
            {projectFiles.length === 0 ? (
              <p className="studio-hint">Saved assets in <span className="mono">assets/</span> appear here so you can reuse them as style references.</p>
            ) : (
              <ul className="project-asset-list">
                {projectFiles.slice(0, 40).map((f) => (
                  <li key={f.relPath} className="project-asset-row">
                    <span className="project-asset-thumb asset-checkerboard">
                      <img src={f.url} alt={f.relPath} />
                    </span>
                    <span className="project-asset-path mono" title={f.relPath}>
                      {f.relPath}
                    </span>
                    {f.mimeType !== "image/svg+xml" && (
                      <button
                        type="button"
                        className="btn-tiny"
                        title="Attach as style reference"
                        onClick={() => attachProjectRef(f.relPath)}
                      >
                        + Ref
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </aside>

      {/* Center stage: preview, turn history, multi-turn edit bar, export */}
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
            {activeTurn && !isSvgTurn && (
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
          {activeTurn && (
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
          )}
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
          {!activeTurn ? (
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
              style={zoomScale ? { width: activeTurn.width * zoomScale, height: activeTurn.height * zoomScale } : undefined}
              dangerouslySetInnerHTML={{ __html: svgDraft }}
            />
          ) : isolatedSprite ? (
            <div className="stage-img-wrap" style={fittedStageBox}>
              <img className="stage-img is-fill" src={isolatedSprite.url} alt={isolatedSprite.rect.name} />
            </div>
          ) : (
            <div className="stage-img-wrap" style={fittedStageBox}>
              <img className="stage-img is-fill" src={activeTurn.url} alt={activeTurn.prompt} />
              {showSpriteOverlay && raster && (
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

        {/* Multi-turn filmstrip + follow-up consistency edit bar + export */}
        {activeSession && activeTurn && (
          <div className="stage-footer">
            <div className="turn-strip">
              {activeSession.turns.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={cx("turn-pill", t.id === activeTurn.id && "is-on")}
                  onClick={() => {
                    setActiveTurnId(t.id)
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
        )}
      </main>

      {/* Right inspector: Nano Banana 3 Controls, Sprite Slicer, Live SVG & Audio Studio */}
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
              if (!isSvgTurn && raster) setShowSpriteOverlay(true)
            }}
          >
            Sprites{!isSvgTurn && sprites.length > 0 ? ` (${sprites.length})` : ""}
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
              raster={isSvgTurn ? null : raster}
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
