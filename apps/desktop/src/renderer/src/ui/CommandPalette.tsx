import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react"
import { cx } from "../util"

export interface CommandItem {
  id: string
  label: string
  group: string
  detail?: string
  shortcut?: string
  keywords?: string
  onSelect(): void
}

export interface CommandPaletteProps {
  open: boolean
  items: readonly CommandItem[]
  onClose: () => void
  placeholder?: string
}

function scoreToken(haystack: string, token: string): number {
  const directIdx = haystack.indexOf(token)
  if (directIdx === 0) return 100
  if (directIdx > 0) {
    const prev = haystack[directIdx - 1]
    const boundaryBonus = prev === " " || prev === "-" || prev === "/" || prev === ":" ? 20 : 0
    return 60 + boundaryBonus - Math.min(directIdx, 40)
  }
  let pos = 0
  let score = 0
  let streak = 0
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]
    if (ch === undefined) break
    const found = haystack.indexOf(ch, pos)
    if (found === -1) return -1
    streak = found === pos ? streak + 1 : 0
    score += 4 + streak * 3
    pos = found + 1
  }
  return score
}

function scoreCommand(item: CommandItem, query: string): number {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return 1
  const label = item.label.toLowerCase()
  const extra = `${item.group} ${item.detail ?? ""} ${item.keywords ?? ""}`.toLowerCase()
  let total = 0
  for (const token of tokens) {
    const labelScore = scoreToken(label, token)
    const extraScore = scoreToken(extra, token)
    const best = Math.max(labelScore >= 0 ? labelScore + 30 : -1, extraScore)
    if (best < 0) return -1
    total += best
  }
  return total
}

export function CommandPalette(props: CommandPaletteProps) {
  const { open, items, onClose, placeholder = "Type a command or jump to a view..." } = props
  const [query, setQuery] = useState("")
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const optionRefs = useRef(new Map<string, HTMLButtonElement>())

  const { flatItems, groups } = useMemo(() => {
    const scored: { item: CommandItem; score: number; order: number }[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item) continue
      const score = scoreCommand(item, query)
      if (score >= 0) scored.push({ item, score, order: i })
    }
    if (query.trim().length > 0) {
      scored.sort((a, b) => b.score - a.score || a.order - b.order)
    }

    const grouped = new Map<string, CommandItem[]>()
    for (const entry of scored) {
      const bucket = grouped.get(entry.item.group)
      if (bucket) {
        bucket.push(entry.item)
      } else {
        grouped.set(entry.item.group, [entry.item])
      }
    }

    const orderedGroups: { group: string; items: { item: CommandItem; flatIndex: number }[] }[] = []
    const flat: CommandItem[] = []
    for (const [group, groupItems] of grouped) {
      const indexed = groupItems.map((item) => {
        const flatIndex = flat.length
        flat.push(item)
        return { item, flatIndex }
      })
      orderedGroups.push({ group, items: indexed })
    }
    return { flatItems: flat, groups: orderedGroups }
  }, [items, query])

  useEffect(() => {
    if (!open) return
    setQuery("")
    setActiveIndex(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  const clampedIndex = flatItems.length === 0 ? -1 : Math.min(activeIndex, flatItems.length - 1)
  const activeItem = clampedIndex >= 0 ? flatItems[clampedIndex] : undefined

  useEffect(() => {
    if (!open || !activeItem) return
    optionRefs.current.get(activeItem.id)?.scrollIntoView({ block: "nearest" })
  }, [open, activeItem])

  if (!open) return null

  function selectItem(item: CommandItem) {
    onClose()
    item.onSelect()
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault()
      onClose()
      return
    }
    if (flatItems.length === 0) return
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveIndex((prev) => (prev + 1) % flatItems.length)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length)
    } else if (e.key === "Enter" && activeItem) {
      e.preventDefault()
      selectItem(activeItem)
    }
  }

  return (
    <div
      className="cmdk-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="cmdk-dialog"
        onKeyDown={handleKeyDown}
      >
        <div className="cmdk-input-wrap">
          <svg
            className="cmdk-search-icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.4 10.4L13.5 13.5" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-list"
            aria-activedescendant={activeItem ? `cmdk-opt-${activeItem.id}` : undefined}
            className="cmdk-input"
            value={query}
            placeholder={placeholder}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
          />
          <kbd className="cmdk-kbd">Esc</kbd>
        </div>

        <div id="cmdk-list" role="listbox" className="cmdk-list">
          {groups.length === 0 ? (
            <div className="cmdk-empty">No matching commands</div>
          ) : (
            groups.map((section) => (
              <div key={section.group} className="cmdk-group" role="group" aria-label={section.group}>
                <div className="cmdk-group-label">{section.group}</div>
                {section.items.map(({ item, flatIndex }) => {
                  const active = flatIndex === clampedIndex
                  return (
                    <button
                      key={item.id}
                      id={`cmdk-opt-${item.id}`}
                      ref={(el) => {
                        if (el) optionRefs.current.set(item.id, el)
                        else optionRefs.current.delete(item.id)
                      }}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={cx("cmdk-item", active && "is-active")}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => selectItem(item)}
                    >
                      <span className="cmdk-item-main">
                        <span className="cmdk-item-label">{item.label}</span>
                        {item.detail ? <span className="cmdk-item-detail">{item.detail}</span> : null}
                      </span>
                      {item.shortcut ? <kbd className="cmdk-kbd">{item.shortcut}</kbd> : null}
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        <div className="cmdk-foot">
          <span>↑↓ Navigate</span>
          <span>↵ Run</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  )
}
