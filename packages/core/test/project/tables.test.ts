import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { loadDataTables, loadProject, validateDataTables, type Project } from "../../src/index"
import { removeDir, tempDir } from "./helpers"

const dirs: string[] = []
async function makeProject(): Promise<Project> {
  const dir = tempDir("river-tables-")
  dirs.push(dir)
  writeFileSync(
    path.join(dir, "river.json"),
    JSON.stringify({ name: "tables", engine: "none", stories: "stories", state: "stories/state.json", export: "export" }),
  )
  return loadProject(dir)
}

afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!)
})

describe("typed game-data tables", () => {
  it("returns empty lists when data/tables does not exist", async () => {
    const project = await makeProject()
    expect(await loadDataTables(project)).toEqual([])
    expect(await validateDataTables(project)).toEqual([])
  })

  it("loads and validates well-formed tables with zero diagnostics", async () => {
    const project = await makeProject()
    const tablesDir = path.join(project.root, "data/tables")
    mkdirSync(tablesDir, { recursive: true })
    writeFileSync(
      path.join(tablesDir, "items.json"),
      JSON.stringify({
        schema: {
          name: { type: "string", required: true },
          cost: { type: "int", required: true, min: 0, max: 999 },
          weight: { type: "number", min: 0 },
          consumable: { type: "bool" },
          rarity: { type: "enum", required: true, values: ["common", "rare", "epic"] },
        },
        rows: [
          { id: "apple", name: "Apple", cost: 2, weight: 0.25, consumable: true, rarity: "common" },
          { id: "lantern", name: "Brass Lantern", cost: 25, rarity: "rare" },
        ],
      }),
    )

    const tables = await loadDataTables(project)
    expect(tables).toHaveLength(1)
    expect(tables[0]!.name).toBe("items")
    expect(tables[0]!.file).toBe("data/tables/items.json")
    expect(tables[0]!.rows).toHaveLength(2)
    expect(await validateDataTables(project)).toEqual([])
  })

  it("reports duplicate ids, required fields, types, enum values, numeric bounds, and malformed JSON", async () => {
    const project = await makeProject()
    const tablesDir = path.join(project.root, "data/tables")
    mkdirSync(tablesDir, { recursive: true })

    writeFileSync(
      path.join(tablesDir, "enemies.json"),
      JSON.stringify({
        schema: {
          name: { type: "string", required: true },
          hp: { type: "int", required: true, min: 1, max: 100 },
          boss: { type: "bool" },
          kind: { type: "enum", values: ["slime", "wolf"] },
        },
        rows: [
          { id: "slime_1", name: "Green Slime", hp: 10, boss: false, kind: "slime" },
          { id: "slime_1", hp: 150, boss: "nope", kind: "dragon" },
          { id: "wolf_1", name: "Wolf", hp: 12.5, kind: "wolf" },
          { id: "tiny", name: "Bug", hp: 0 },
        ],
      }),
    )
    writeFileSync(path.join(tablesDir, "broken.json"), "{ not json")

    const diags = await validateDataTables(project)
    expect(diags.every((d) => d.severity === "error")).toBe(true)
    const codes = diags.map((d) => d.code)
    expect(codes).toContain("table-parse")
    expect(codes).toContain("table-duplicate-id")
    expect(codes).toContain("table-required")
    expect(codes).toContain("table-bounds")
    expect(codes).toContain("table-type")
    expect(codes).toContain("table-enum")
    expect(diags.filter((d) => d.code === "table-bounds")).toHaveLength(2) // hp 150 > 100, hp 0 < 1
  })
})
