import { type KeyboardEvent, useRef } from "react"
import { cx } from "../util"

export interface SegmentedOption<T extends string> {
  id: T
  label: string
  badge?: string | number
  title?: string
  dataAction?: string
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  size?: "sm" | "md"
  ariaLabel: string
  className?: string
}

export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const { options, value, onChange, size = "md", ariaLabel, className } = props
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])

  function focusAndSelect(index: number) {
    const option = options[index]
    if (!option) return
    buttonRefs.current[index]?.focus()
    if (option.id !== value) onChange(option.id)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (options.length === 0) return
    const currentIndex = Math.max(
      0,
      options.findIndex((opt) => opt.id === value),
    )
    if (e.key === "ArrowRight") {
      e.preventDefault()
      focusAndSelect((currentIndex + 1) % options.length)
    } else if (e.key === "ArrowLeft") {
      e.preventDefault()
      focusAndSelect((currentIndex - 1 + options.length) % options.length)
    } else if (e.key === "Home") {
      e.preventDefault()
      focusAndSelect(0)
    } else if (e.key === "End") {
      e.preventDefault()
      focusAndSelect(options.length - 1)
    }
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cx("seg", size === "sm" && "is-sm", className)}
      onKeyDown={handleKeyDown}
    >
      {options.map((opt, index) => {
        const active = opt.id === value
        return (
          <button
            key={opt.id}
            ref={(el) => {
              buttonRefs.current[index] = el
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            title={opt.title}
            data-action={opt.dataAction}
            className={cx("seg-btn", active && "is-active")}
            onClick={() => {
              if (!active) onChange(opt.id)
            }}
          >
            <span className="seg-label">{opt.label}</span>
            {opt.badge !== undefined ? <span className="seg-badge">{opt.badge}</span> : null}
          </button>
        )
      })}
    </div>
  )
}
