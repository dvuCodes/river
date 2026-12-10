export interface DiffLine {
  kind: "ctx" | "add" | "del" | "hunk"
  text: string
}

function splitLines(text: string): string[] {
  const norm = text.replace(/\r\n?/g, "\n")
  if (norm === "") return []
  return norm.endsWith("\n") ? norm.slice(0, -1).split("\n") : norm.split("\n")
}

/**
 * Compute line-level diff entries between optional oldText and newText snippets (used for ChangePlan step previews).
 * Uses LCS for typical plan edits and falls back to a clean block replacement when snippets are very large.
 */
export function diffTextLines(oldText?: string, newText?: string): DiffLine[] {
  if (oldText === undefined && newText === undefined) return []
  const a = oldText !== undefined ? splitLines(oldText) : []
  const b = newText !== undefined ? splitLines(newText) : []
  if (oldText === undefined) return b.map((l) => ({ kind: "add", text: `+ ${l}` }))
  if (newText === undefined) return a.map((l) => ({ kind: "del", text: `- ${l}` }))

  if (a.length * b.length > 40_000) {
    return [
      ...a.map((l): DiffLine => ({ kind: "del", text: `- ${l}` })),
      ...b.map((l): DiffLine => ({ kind: "add", text: `+ ${l}` })),
    ]
  }

  const m = a.length
  const n = b.length
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!
    const nextRow = dp[i + 1]!
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) row[j] = nextRow[j + 1]! + 1
      else row[j] = Math.max(nextRow[j]!, row[j + 1]!)
    }
  }

  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "ctx", text: `  ${a[i]}` })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: `- ${a[i]}` })
      i++
    } else {
      out.push({ kind: "add", text: `+ ${b[j]}` })
      j++
    }
  }
  while (i < m) out.push({ kind: "del", text: `- ${a[i++]}` })
  while (j < n) out.push({ kind: "add", text: `+ ${b[j++]}` })
  return out
}

/** Classify each line of an existing unified diff string for syntax highlighting. */
export function parseUnifiedDiff(diffText: string): DiffLine[] {
  if (!diffText) return []
  return diffText.replace(/\r\n?/g, "\n").split("\n").map((line): DiffLine => {
    if (line.startsWith("+") && !line.startsWith("+++")) return { kind: "add", text: line }
    if (line.startsWith("-") && !line.startsWith("---")) return { kind: "del", text: line }
    if (line.startsWith("@@")) return { kind: "hunk", text: line }
    return { kind: "ctx", text: line }
  })
}
