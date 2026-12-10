import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("registerIpc channel uniqueness", () => {
  it("registers every ipcMain.handle channel at most once", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/main/ipc.ts"), "utf8")
    const seen = new Map<string, number>()
    const duplicates: string[] = []
    for (const match of src.matchAll(/\bhandle\(\s*["']([^"']+)["']/g)) {
      const ch = match[1]!
      const count = (seen.get(ch) ?? 0) + 1
      seen.set(ch, count)
      if (count === 2) duplicates.push(ch)
    }
    expect(seen.size).toBeGreaterThan(20)
    expect(duplicates).toEqual([])
  })
})
