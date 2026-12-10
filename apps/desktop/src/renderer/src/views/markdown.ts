/**
 * Lightweight, safe Markdown AST parser for assistant chat messages.
 * Produces plain data structures rendered purely as React elements (never HTML strings).
 */

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: InlineNode[] }
  | { kind: "em"; children: InlineNode[] }

export type BlockNode =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { kind: "code"; lang?: string; text: string }
  | { kind: "list"; ordered: boolean; items: InlineNode[][] }
  | { kind: "paragraph"; children: InlineNode[] }

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const FENCE_RE = /^```([A-Za-z0-9_+-]*)\s*$/
const UL_RE = /^\s*[-*+]\s+(.*)$/
const OL_RE = /^\s*\d+\.\s+(.*)$/

function pushText(out: InlineNode[], text: string): void {
  if (!text) return
  const prev = out[out.length - 1]
  if (prev?.kind === "text") prev.text += text
  else out.push({ kind: "text", text })
}

/** Find matching closing delimiter for ** / __ / * / _, respecting inline code spans. */
function findClosing(src: string, start: number, delim: string, wordBoundary: boolean): number {
  let i = start
  while (i < src.length) {
    if (src[i] === "`") {
      const endCode = src.indexOf("`", i + 1)
      if (endCode >= 0) {
        i = endCode + 1
        continue
      }
    }
    if (src.startsWith(delim, i)) {
      const prevChar = i > 0 ? src[i - 1]! : " "
      const nextChar = i + delim.length < src.length ? src[i + delim.length]! : " "
      const okPrev = !/\s/.test(prevChar)
      const okNext = !wordBoundary || !/[A-Za-z0-9]/.test(nextChar)
      if (okPrev && okNext && i > start) return i
    }
    i++
  }
  return -1
}

/** Parse inline code, bold (** / __), and italic (* / _) without interpreting raw HTML. */
export function parseInline(src: string): InlineNode[] {
  const out: InlineNode[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]!

    if (ch === "`") {
      const end = src.indexOf("`", i + 1)
      if (end > i + 1) {
        out.push({ kind: "code", text: src.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }

    if (src.startsWith("**", i) || src.startsWith("__", i)) {
      const delim = src.slice(i, i + 2)
      const prevChar = i > 0 ? src[i - 1]! : " "
      const nextChar = i + 2 < src.length ? src[i + 2]! : " "
      const wordBound = delim === "__"
      const okStart = !/\s/.test(nextChar) && (!wordBound || !/[A-Za-z0-9]/.test(prevChar))
      if (okStart) {
        const end = findClosing(src, i + 2, delim, wordBound)
        if (end >= 0) {
          out.push({ kind: "strong", children: parseInline(src.slice(i + 2, end)) })
          i = end + 2
          continue
        }
      }
    }

    if (ch === "*" || ch === "_") {
      const prevChar = i > 0 ? src[i - 1]! : " "
      const nextChar = i + 1 < src.length ? src[i + 1]! : " "
      const wordBound = ch === "_"
      const okStart = nextChar !== ch && !/\s/.test(nextChar) && (!wordBound || !/[A-Za-z0-9]/.test(prevChar))
      if (okStart) {
        const end = findClosing(src, i + 1, ch, wordBound)
        if (end >= 0) {
          out.push({ kind: "em", children: parseInline(src.slice(i + 1, end)) })
          i = end + 1
          continue
        }
      }
    }

    pushText(out, ch)
    i++
  }
  return out
}

function isBlockStart(line: string): boolean {
  return FENCE_RE.test(line) || HEADING_RE.test(line) || UL_RE.test(line) || OL_RE.test(line)
}

/** Parse Markdown text into headings, fenced code blocks, lists, and paragraphs. */
export function parseMarkdown(src: string): BlockNode[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n")
  const blocks: BlockNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === "") {
      i++
      continue
    }

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const lang = fence[1] || undefined
      const codeLines: string[] = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      blocks.push({ kind: "code", ...(lang ? { lang } : {}), text: codeLines.join("\n") })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6
      blocks.push({ kind: "heading", level, children: parseInline(heading[2]!.trim()) })
      i++
      continue
    }

    const ul = UL_RE.exec(line)
    if (ul) {
      const items: InlineNode[][] = []
      while (i < lines.length) {
        const m = UL_RE.exec(lines[i]!)
        if (!m) break
        items.push(parseInline(m[1]!.trim()))
        i++
      }
      blocks.push({ kind: "list", ordered: false, items })
      continue
    }

    const ol = OL_RE.exec(line)
    if (ol) {
      const items: InlineNode[][] = []
      while (i < lines.length) {
        const m = OL_RE.exec(lines[i]!)
        if (!m) break
        items.push(parseInline(m[1]!.trim()))
        i++
      }
      blocks.push({ kind: "list", ordered: true, items })
      continue
    }

    const paraLines: string[] = []
    while (i < lines.length && lines[i]!.trim() !== "" && !isBlockStart(lines[i]!)) {
      paraLines.push(lines[i]!)
      i++
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", children: parseInline(paraLines.join("\n")) })
    }
  }

  return blocks
}
