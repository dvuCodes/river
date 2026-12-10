import type { SpriteRect } from "@river/core/sprite-slicer"
import { useRef, useState } from "react"
import { cx } from "../util"

export function SpriteStageOverlay(props: {
  imageWidth: number
  imageHeight: number
  sprites: SpriteRect[]
  selectedIds: Set<string>
  drawMode: boolean
  onSelect(id: string, additive: boolean): void
  onClearSelection(): void
  onCreateBox(rect: { x: number; y: number; w: number; h: number }): void
}) {
  const { imageWidth, imageHeight, sprites, selectedIds, drawMode, onSelect, onClearSelection, onCreateBox } = props
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [draft, setDraft] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null)

  const toImageCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = hostRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    const nx = r.width > 0 ? (clientX - r.left) / r.width : 0
    const ny = r.height > 0 ? (clientY - r.top) / r.height : 0
    return {
      x: Math.max(0, Math.min(imageWidth, Math.round(nx * imageWidth))),
      y: Math.max(0, Math.min(imageHeight, Math.round(ny * imageHeight))),
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if (!drawMode) {
      onClearSelection()
      return
    }
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = toImageCoords(e.clientX, e.clientY)
    setDraft({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y })
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return
    const pt = toImageCoords(e.clientX, e.clientY)
    setDraft((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null))
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const x = Math.min(draft.startX, draft.curX)
    const y = Math.min(draft.startY, draft.curY)
    const w = Math.abs(draft.curX - draft.startX)
    const h = Math.abs(draft.curY - draft.startY)
    setDraft(null)
    if (w >= 4 && h >= 4) {
      onCreateBox({ x, y, w, h })
    }
  }

  const draftRect = draft
    ? {
        x: Math.min(draft.startX, draft.curX),
        y: Math.min(draft.startY, draft.curY),
        w: Math.abs(draft.curX - draft.startX),
        h: Math.abs(draft.curY - draft.startY),
      }
    : null

  return (
    <div
      ref={hostRef}
      className={cx("sprite-overlay", drawMode && "is-draw-mode")}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setDraft(null)}
    >
      {sprites.map((sp, idx) => {
        const selected = selectedIds.has(sp.id)
        return (
          <button
            key={sp.id}
            type="button"
            className={cx("sprite-box", selected && "is-selected")}
            style={{
              left: `${(sp.x / imageWidth) * 100}%`,
              top: `${(sp.y / imageHeight) * 100}%`,
              width: `${(sp.w / imageWidth) * 100}%`,
              height: `${(sp.h / imageHeight) * 100}%`,
            }}
            title={`${sp.name} (${sp.w}×${sp.h}) — Click to select, Shift+Click for multi-select`}
            onPointerDown={(e) => {
              if (drawMode) return
              e.stopPropagation()
            }}
            onClick={(e) => {
              if (drawMode) return
              e.stopPropagation()
              onSelect(sp.id, e.shiftKey || e.ctrlKey || e.metaKey)
            }}
          >
            <span className={cx("sprite-box-tag", sp.y < 22 && "is-inside")}>
              <b>{idx + 1}</b>
              <span>{sp.name}</span>
            </span>
          </button>
        )
      })}
      {draftRect && draftRect.w > 0 && draftRect.h > 0 && (
        <div
          className="sprite-box is-draft"
          style={{
            left: `${(draftRect.x / imageWidth) * 100}%`,
            top: `${(draftRect.y / imageHeight) * 100}%`,
            width: `${(draftRect.w / imageWidth) * 100}%`,
            height: `${(draftRect.h / imageHeight) * 100}%`,
          }}
        />
      )}
    </div>
  )
}
