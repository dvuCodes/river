import { existsSync, realpathSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import type { Project } from "./types"

const caseInsensitive = process.platform === "win32" || process.platform === "darwin"
const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p)

function isInside(root: string, p: string): boolean {
  const r = norm(root)
  const q = norm(p)
  return q === r || q.startsWith(r.endsWith(sep) ? r : r + sep)
}

/** Resolve rel inside the root. Throws if the result is outside the root (after resolving .. and symlinks). */
export function safePath(project: Pick<Project, "root">, rel: string): string {
  const root = realpathSync(project.root)
  const target = resolve(root, rel)
  // Resolve symlinks on the deepest part of the path that exists.
  let existing = target
  const rest: string[] = []
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) break
    rest.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ""))
    existing = parent
  }
  const real = existsSync(existing) ? realpathSync(existing) : existing
  const full = rest.length > 0 ? join(real, ...rest) : real
  if (!isInside(root, full)) throw new Error(`path "${rel}" is outside the project root`)
  return full
}
