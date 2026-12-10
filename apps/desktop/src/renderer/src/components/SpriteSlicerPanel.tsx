import type { SpriteRect } from "@river/core/sprite-slicer"
import { useEffect, useMemo, useRef, useState } from "react"
import { cx } from "../util"
import { renderSpriteThumbDataUrl, type LoadedRaster } from "./spriteCanvas"

export interface SpriteAutoParams {
  mergeGap: number
  minSize: number
  padding: number
  keyCornerBg: boolean
}

export interface SpriteGridParams {
  cols: number
  rows: number
  skipEmpty: boolean
  trimCells: boolean
}

export function SpriteSlicerPanel(props: {
  raster: LoadedRaster | null
  sprites: SpriteRect[]
  selectedIds: Set<string>
  showOverlay: boolean
  drawMode: boolean
  isolateSelected: boolean
  sliceMode: "auto" | "grid"
  autoParams: SpriteAutoParams
  gridParams: SpriteGridParams
  exportDir: string
  overwrite: boolean
  includeAtlas: boolean
  busy: boolean
  onToggleOverlay(v: boolean): void
  onToggleDrawMode(v: boolean): void
  onToggleIsolate(v: boolean): void
  onChangeSliceMode(mode: "auto" | "grid"): void
  onChangeAutoParams(next: SpriteAutoParams): void
  onChangeGridParams(next: SpriteGridParams): void
  onRedetect(): void
  onSelect(id: string, additive: boolean): void
  onSelectAll(): void
  onSelectNone(): void
  onRename(id: string, name: string): void
  onUpdateRect(id: string, patch: Partial<Pick<SpriteRect, "x" | "y" | "w" | "h">>): void
  onDelete(id: string): void
  onMergeSelected(): void
  onChangeExportDir(dir: string): void
  onChangeOverwrite(v: boolean): void
  onChangeIncludeAtlas(v: boolean): void
  onExportSelected(): void
  onExportUniformStrip(): void
  onExportSpriteFrames(fps: number): void
  onUseSelectedAsReference(): void
  onPinSelectedToCanvas(): void
}) {
  const {
    raster,
    sprites,
    selectedIds,
    showOverlay,
    drawMode,
    isolateSelected,
    sliceMode,
    autoParams,
    gridParams,
    exportDir,
    overwrite,
    includeAtlas,
    busy,
    onToggleOverlay,
    onToggleDrawMode,
    onToggleIsolate,
    onChangeSliceMode,
    onChangeAutoParams,
    onChangeGridParams,
    onRedetect,
    onSelect,
    onSelectAll,
    onSelectNone,
    onRename,
    onUpdateRect,
    onDelete,
    onMergeSelected,
    onChangeExportDir,
    onChangeOverwrite,
    onChangeIncludeAtlas,
    onExportSelected,
    onExportUniformStrip,
    onExportSpriteFrames,
    onUseSelectedAsReference,
    onPinSelectedToCanvas,
  } = props

  const [playing, setPlaying] = useState(false)
  const [fps, setFps] = useState(8)
  const [frameIdx, setFrameIdx] = useState(0)
  const animCanvasRef = useRef<HTMLCanvasElement | null>(null)

  const selectedSprites = useMemo(
    () => sprites.filter((s) => selectedIds.has(s.id)),
    [sprites, selectedIds],
  )
  const animFrames = selectedSprites.length >= 2 ? selectedSprites : sprites

  const thumbCacheRef = useRef<{ raster: LoadedRaster | null; urls: Map<string, string> }>({
    raster: null,
    urls: new Map(),
  })

  const thumbs = useMemo(() => {
    const map = new Map<string, string>()
    if (!raster) return map
    if (thumbCacheRef.current.raster !== raster) {
      thumbCacheRef.current = { raster, urls: new Map() }
    }
    const cache = thumbCacheRef.current.urls
    for (const s of sprites) {
      const geomKey = `${s.x},${s.y},${s.w},${s.h}`
      let url = cache.get(geomKey)
      if (!url) {
        url = renderSpriteThumbDataUrl(raster.img, s, 72)
        cache.set(geomKey, url)
      }
      map.set(s.id, url)
    }
    return map
  }, [raster, sprites])

  useEffect(() => {
    setFrameIdx((cur) => (animFrames.length > 0 ? cur % animFrames.length : 0))
  }, [animFrames.length])

  useEffect(() => {
    if (!playing || animFrames.length < 2) return
    const ms = Math.max(30, Math.round(1000 / Math.max(1, fps)))
    const timer = window.setInterval(() => {
      setFrameIdx((cur) => (cur + 1) % animFrames.length)
    }, ms)
    return () => window.clearInterval(timer)
  }, [playing, fps, animFrames.length])

  useEffect(() => {
    const canvas = animCanvasRef.current
    if (!canvas || !raster || animFrames.length === 0) return
    const frame = animFrames[frameIdx % animFrames.length]
    if (!frame) return
    const maxW = Math.max(...animFrames.map((f) => f.w))
    const maxH = Math.max(...animFrames.map((f) => f.h))
    const cw = 136
    const ch = 104
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ctx.clearRect(0, 0, cw, ch)
    ctx.imageSmoothingEnabled = false
    const scale = Math.min((cw - 12) / Math.max(1, maxW), (ch - 12) / Math.max(1, maxH))
    const dw = Math.max(1, Math.round(frame.w * scale))
    const dh = Math.max(1, Math.round(frame.h * scale))
    const dx = Math.floor((cw - dw) / 2)
    const dy = ch - 6 - dh
    ctx.drawImage(raster.img, frame.x, frame.y, frame.w, frame.h, dx, dy, dw, dh)
  }, [raster, animFrames, frameIdx])

  if (!raster) {
    return (
      <div className="studio-section">
        <h4>Sprite Slicer</h4>
        <p className="studio-hint">
          Generate or select a raster sprite sheet (PNG, WebP, or JPEG) to auto-detect and extract individual sprites, preview animations, and export cropped PNGs.
        </p>
      </div>
    )
  }

  const singleSelected = selectedSprites.length === 1 ? selectedSprites[0]! : null

  return (
    <div className="slicer-stack">
      <section className="studio-section">
        <div className="section-row">
          <h4>Detect Sprites ({sprites.length})</h4>
          <div className="mini-presets">
            <button
              type="button"
              className={cx("btn-tiny", showOverlay && "is-active")}
              onClick={() => onToggleOverlay(!showOverlay)}
            >
              {showOverlay ? "Boxes On" : "Boxes Off"}
            </button>
            <button
              type="button"
              className={cx("btn-tiny", drawMode && "is-active")}
              title="Drag directly on the image to draw a custom sprite box"
              onClick={() => onToggleDrawMode(!drawMode)}
            >
              {drawMode ? "Drawing…" : "+ Draw Box"}
            </button>
          </div>
        </div>

        <div className="seg slicer-mode-seg" role="group" aria-label="Slice mode">
          <button
            type="button"
            className={cx("seg-btn", sliceMode === "auto" && "is-on")}
            onClick={() => onChangeSliceMode("auto")}
          >
            Auto (Alpha)
          </button>
          <button
            type="button"
            className={cx("seg-btn", sliceMode === "grid" && "is-on")}
            onClick={() => onChangeSliceMode("grid")}
          >
            Grid
          </button>
        </div>

        {sliceMode === "auto" ? (
          <div className="slicer-controls">
            <label className="range-field">
              <span>Merge gap</span>
              <input
                type="range"
                min={0}
                max={80}
                value={autoParams.mergeGap}
                onChange={(e) => onChangeAutoParams({ ...autoParams, mergeGap: Number(e.target.value) })}
              />
              <span className="mono">{autoParams.mergeGap}px</span>
            </label>
            <label className="range-field">
              <span>Min size</span>
              <input
                type="range"
                min={4}
                max={64}
                value={autoParams.minSize}
                onChange={(e) => onChangeAutoParams({ ...autoParams, minSize: Number(e.target.value) })}
              />
              <span className="mono">{autoParams.minSize}px</span>
            </label>
            <label className="range-field">
              <span>Padding</span>
              <input
                type="range"
                min={0}
                max={16}
                value={autoParams.padding}
                onChange={(e) => onChangeAutoParams({ ...autoParams, padding: Number(e.target.value) })}
              />
              <span className="mono">{autoParams.padding}px</span>
            </label>
            <label className="radio-row">
              <input
                type="checkbox"
                checked={autoParams.keyCornerBg}
                onChange={(e) => onChangeAutoParams({ ...autoParams, keyCornerBg: e.target.checked })}
              />
              <span>Key solid corner background (for opaque sheets)</span>
            </label>
          </div>
        ) : (
          <div className="slicer-controls">
            <div className="two-col">
              <label className="field">
                <span>Columns</span>
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={gridParams.cols}
                  onChange={(e) => onChangeGridParams({ ...gridParams, cols: Math.max(1, Number(e.target.value) || 1) })}
                />
              </label>
              <label className="field">
                <span>Rows</span>
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={gridParams.rows}
                  onChange={(e) => onChangeGridParams({ ...gridParams, rows: Math.max(1, Number(e.target.value) || 1) })}
                />
              </label>
            </div>
            <label className="radio-row">
              <input
                type="checkbox"
                checked={gridParams.skipEmpty}
                onChange={(e) => onChangeGridParams({ ...gridParams, skipEmpty: e.target.checked })}
              />
              <span>Skip empty transparent cells</span>
            </label>
            <label className="radio-row">
              <input
                type="checkbox"
                checked={gridParams.trimCells}
                onChange={(e) => onChangeGridParams({ ...gridParams, trimCells: e.target.checked })}
              />
              <span>Tight-trim each cell</span>
            </label>
          </div>
        )}

        <button type="button" className="btn" onClick={onRedetect}>
          Re-detect Sprites
        </button>
      </section>

      {animFrames.length >= 2 && (
        <section className="studio-section">
          <div className="section-row">
            <h4>Animation Preview ({animFrames.length}f)</h4>
            <button type="button" className="btn-tiny" onClick={() => setPlaying((p) => !p)}>
              {playing ? "Pause" : "▶ Play"}
            </button>
          </div>
          <div className="flipbook-row">
            <canvas ref={animCanvasRef} className="flipbook-canvas asset-checkerboard" />
            <div className="flipbook-meta">
              <span className="mono">
                Frame {(frameIdx % animFrames.length) + 1}/{animFrames.length}
              </span>
              <span className="studio-hint">{animFrames[frameIdx % animFrames.length]?.name}</span>
              <label className="range-field">
                <span>FPS</span>
                <input type="range" min={2} max={24} value={fps} onChange={(e) => setFps(Number(e.target.value))} />
                <span className="mono">{fps}</span>
              </label>
            </div>
          </div>
        </section>
      )}

      <section className="studio-section">
        <div className="section-row">
          <h4>Selected ({selectedSprites.length}/{sprites.length})</h4>
          <div className="mini-presets">
            <button type="button" className="btn-tiny" onClick={onSelectAll} disabled={sprites.length === 0}>
              All
            </button>
            <button type="button" className="btn-tiny" onClick={onSelectNone} disabled={selectedSprites.length === 0}>
              None
            </button>
            {selectedSprites.length >= 2 && (
              <button type="button" className="btn-tiny" onClick={onMergeSelected} title="Combine selected boxes into one sprite">
                Merge
              </button>
            )}
            {singleSelected && (
              <button
                type="button"
                className={cx("btn-tiny", isolateSelected && "is-active")}
                onClick={() => onToggleIsolate(!isolateSelected)}
              >
                {isolateSelected ? "Show Sheet" : "Isolate"}
              </button>
            )}
          </div>
        </div>

        {sprites.length === 0 ? (
          <p className="studio-hint">
            No individual sprites detected yet. Lower <strong>Min size</strong>, toggle <strong>Key solid corner background</strong>, or click <strong>+ Draw Box</strong> to drag a selection directly on the image.
          </p>
        ) : (
          <ul className="sprite-list">
            {sprites.map((s, idx) => {
              const selected = selectedIds.has(s.id)
              const thumb = thumbs.get(s.id)
              return (
                <li
                  key={s.id}
                  className={cx("sprite-row", selected && "is-on")}
                  onClick={(e) => onSelect(s.id, e.shiftKey || e.ctrlKey || e.metaKey)}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onSelect(s.id, true)}
                  />
                  <span className="sprite-thumb asset-checkerboard">
                    {thumb && <img src={thumb} alt={s.name} />}
                  </span>
                  <div className="sprite-row-info">
                    <input
                      type="text"
                      className="sprite-name-input mono"
                      value={s.name}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onRename(s.id, e.target.value)}
                    />
                    <span className="sprite-row-dims mono">
                      #{idx + 1} · {s.w}×{s.h} @ ({s.x},{s.y})
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Remove sprite box"
                    onClick={(e) => {
                      e.stopPropagation()
                      onDelete(s.id)
                    }}
                  >
                    ×
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {singleSelected && (
          <div className="sprite-bounds-grid">
            <label className="field">
              <span>X</span>
              <input
                type="number"
                min={0}
                max={Math.max(0, raster.width - 1)}
                value={singleSelected.x}
                onChange={(e) => onUpdateRect(singleSelected.id, { x: Number(e.target.value) || 0 })}
              />
            </label>
            <label className="field">
              <span>Y</span>
              <input
                type="number"
                min={0}
                max={Math.max(0, raster.height - 1)}
                value={singleSelected.y}
                onChange={(e) => onUpdateRect(singleSelected.id, { y: Number(e.target.value) || 0 })}
              />
            </label>
            <label className="field">
              <span>W</span>
              <input
                type="number"
                min={1}
                max={raster.width}
                value={singleSelected.w}
                onChange={(e) => onUpdateRect(singleSelected.id, { w: Math.max(1, Number(e.target.value) || 1) })}
              />
            </label>
            <label className="field">
              <span>H</span>
              <input
                type="number"
                min={1}
                max={raster.height}
                value={singleSelected.h}
                onChange={(e) => onUpdateRect(singleSelected.id, { h: Math.max(1, Number(e.target.value) || 1) })}
              />
            </label>
          </div>
        )}
      </section>

      <section className="studio-section">
        <h4>Export &amp; Reuse Selected</h4>
        <label className="field">
          <span>Export folder</span>
          <input
            type="text"
            className="mono"
            value={exportDir}
            disabled={busy}
            onChange={(e) => onChangeExportDir(e.target.value)}
            placeholder="assets/generated/hero-fighter"
          />
        </label>
        <div className="slicer-checks">
          <label className="radio-row">
            <input type="checkbox" checked={includeAtlas} onChange={(e) => onChangeIncludeAtlas(e.target.checked)} />
            <span>Write atlas.json</span>
          </label>
          <label className="radio-row">
            <input type="checkbox" checked={overwrite} onChange={(e) => onChangeOverwrite(e.target.checked)} />
            <span>Overwrite</span>
          </label>
        </div>
        <div className="slicer-actions">
          <button
            type="button"
            className="btn btn-primary full-btn"
            disabled={busy || selectedSprites.length === 0 || !exportDir.trim()}
            onClick={onExportSelected}
          >
            {busy
              ? "Exporting…"
              : `Save ${selectedSprites.length || ""} Individual Sprite${selectedSprites.length === 1 ? "" : "s"} (PNG)`}
          </button>
          {selectedSprites.length >= 2 && (
            <button
              type="button"
              className="btn full-btn"
              disabled={busy || !exportDir.trim()}
              onClick={onExportUniformStrip}
              title="Pack selected sprites into an evenly spaced horizontal strip for Godot Sprite2D hframes"
            >
              Export Uniform Godot Strip ({selectedSprites.length}f)
            </button>
          )}
          <button
            type="button"
            className="btn full-btn"
            data-action="export-sprite-frames"
            disabled={busy || selectedSprites.length === 0}
            onClick={() => onExportSpriteFrames(fps)}
            title="Write a Godot 4 SpriteFrames (.tres) resource with AtlasTexture regions for the selected sprites"
          >
            Export Godot SpriteFrames (.tres)
          </button>
          <div className="two-col">
            <button
              type="button"
              className="btn"
              disabled={busy || !singleSelected}
              onClick={onUseSelectedAsReference}
              title="Crop this single sprite and attach it as a style/character reference for new poses"
            >
              + Use as Ref
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !singleSelected}
              onClick={onPinSelectedToCanvas}
              title="Save this individual sprite and pin it to the Canvas storyboard"
            >
              Pin Sprite
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
