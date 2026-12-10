import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  applyEffects,
  createPlaytest,
  evalCond,
  formatCond,
  formatEffects,
  formatSimulationReport,
  initialState,
  lint,
  lintNarrative,
  loadProject,
  loadSchema,
  parseCond,
  parseEffects,
  parseTwee3,
  simulateStory,
  type StateSchema,
} from "../../src/index"
import { satisfiable } from "../../src/lint/sat"
import { removeDir, tempDir } from "../project/helpers"

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!)
})

const schema: StateSchema = {
  hp: { type: "int", min: 0, max: 100, initial: 40 },
  max_hp: { type: "int", min: 10, max: 100, initial: 50 },
  coins: { type: "int", min: 0, max: 100, initial: 15 },
  price: { type: "int", min: 0, max: 100, initial: 10 },
  location: { type: "string", initial: "forest" },
  inventory: { type: "set", initial: ["lantern"] },
  mood: { type: "enum", values: ["CALM", "ALERT"], initial: "CALM" },
}

describe("extended state types: string, set, and var-to-var comparisons", () => {
  it("parses, formats, and evaluates has(), string literals, and numeric var-to-var conditions", () => {
    const hasKey = parseCond('has(inventory, "rusty key")')
    expect(hasKey).toEqual({ kind: "has", variable: "inventory", item: "rusty key" })
    expect(parseCond(formatCond(hasKey))).toEqual(hasKey)

    const notHas = parseCond('not has(inventory, "rusty key") and location == "forest"')
    expect(parseCond(formatCond(notHas))).toEqual(notHas)

    const varCmp = parseCond("hp <= max_hp and coins >= price")
    expect(parseCond(formatCond(varCmp))).toEqual(varCmp)

    const st = initialState(schema)
    expect(st).toEqual({
      hp: 40,
      max_hp: 50,
      coins: 15,
      price: 10,
      location: "forest",
      inventory: ["lantern"],
      mood: "CALM",
    })

    expect(evalCond(parseCond('has(inventory, "lantern")'), st)).toBe(true)
    expect(evalCond(parseCond('not has(inventory, "rusty key")'), st)).toBe(true)
    expect(evalCond(parseCond('location == "forest"'), st)).toBe(true)
    expect(evalCond(parseCond('location != "camp"'), st)).toBe(true)
    expect(evalCond(parseCond("hp <= max_hp"), st)).toBe(true)
    expect(evalCond(parseCond("hp == max_hp"), st)).toBe(false)
    expect(evalCond(parseCond("coins >= price"), st)).toBe(true)
    expect(evalCond(parseCond("coins < price"), st)).toBe(false)
  })

  it("parses, formats, and applies string = and set += / -= effects in unique sorted order", () => {
    const effs = parseEffects('location = "camp", inventory += "apple", inventory += "lantern", inventory -= "torch"')
    expect(effs).toEqual([
      { variable: "location", op: "set", amount: "camp" },
      { variable: "inventory", op: "add", amount: "apple" },
      { variable: "inventory", op: "add", amount: "lantern" },
      { variable: "inventory", op: "remove", amount: "torch" },
    ])
    expect(parseEffects(formatEffects(effs))).toEqual(effs)

    const s0 = initialState(schema)
    const s1 = applyEffects(s0, effs, schema)
    expect(s1.location).toBe("camp")
    expect(s1.inventory).toEqual(["apple", "lantern"])
    // Input state is not mutated.
    expect(s0.inventory).toEqual(["lantern"])

    const s2 = applyEffects(s1, parseEffects('inventory -= "lantern"'), schema)
    expect(s2.inventory).toEqual(["apple"])
  })

  it("loads string and set declarations through loadSchema", async () => {
    const dir = tempDir("river-schema-")
    dirs.push(dir)
    mkdirSync(path.join(dir, "stories"), { recursive: true })
    writeFileSync(
      path.join(dir, "river.json"),
      JSON.stringify({ name: "s", engine: "none", stories: "stories", state: "stories/state.json", export: "export" }),
    )
    writeFileSync(path.join(dir, "stories/state.json"), JSON.stringify(schema))
    const project = await loadProject(dir)
    expect(await loadSchema(project)).toEqual(schema)
  })

  it("runs cleanly through lint, sat, playtest, lintNarrative, and simulateStory with zero false positives", () => {
    const src = [
      ":: StoryData",
      '{ "ifid": "11111111-2222-4333-8444-555555555555", "start": "Forest" }',
      "",
      ":: Forest",
      "@id forest",
      "--",
      "At {location}. Pack: {inventory}.",
      '[[Make camp->Camp]] @when location == "forest" and hp <= max_hp @set location = "camp", inventory += "key"',
      "",
      ":: Camp",
      "@id camp",
      "--",
      '[[Buy potion->Shop]] @when coins >= price and has(inventory, "key") @set coins -= 10, hp += 10, inventory -= "key"',
      "[[Rest->Done]] @when not has(inventory, \"key\")",
      "",
      ":: Shop",
      "@id shop",
      "@end",
      "--",
      "Bought potion at {location}.",
      "",
      ":: Done",
      "@id done",
      "@end",
      "--",
      "Rested.",
    ].join("\n")

    const { story, diagnostics: parseDiags } = parseTwee3(src, "ext.twee")
    expect(parseDiags).toEqual([])
    expect(lint(story, schema)).toEqual([])
    expect(satisfiable([parseCond("hp <= max_hp")], schema)).toBe(true)
    expect(satisfiable([parseCond('has(inventory, "key") and location == "camp"')], schema)).toBe(true)

    // Narrative lint sees max_hp, price, inventory, location as read (no false unused-state-var) and Shop as reachable.
    const narrative = lintNarrative(story, schema)
    expect(narrative.filter((d) => d.code === "unreachable-from-initial")).toEqual([])
    const unused = narrative.filter((d) => d.code === "unused-state-var").map((d) => d.message)
    expect(unused.some((m) => m.startsWith("max_hp "))).toBe(false)
    expect(unused.some((m) => m.startsWith("price "))).toBe(false)
    expect(unused.some((m) => m.startsWith("inventory "))).toBe(false)
    expect(unused.some((m) => m.startsWith("location "))).toBe(false)

    // Playtest walks through string, set, and var-to-var choices cleanly.
    const pt = createPlaytest(story, schema)
    expect(pt.renderedText()).toContain("At forest. Pack: lantern.")
    pt.choose(0)
    expect(pt.state().location).toBe("camp")
    expect(pt.state().inventory).toEqual(["key", "lantern"])
    pt.setVar("inventory", ["key", "compass", "key"])
    expect(pt.state().inventory).toEqual(["compass", "key"])
    pt.setVar("location", "ridge")
    expect(pt.state().location).toBe("ridge")
    pt.choose(0)
    expect(pt.current().id).toBe("shop")
    expect(pt.state().inventory).toEqual(["compass"])
    expect(pt.isOver()).toBe(true)

    // Simulation handles string and set variables in finalState and formatted reports.
    const sim = simulateStory(story, schema, { runs: 20, seed: 7 })
    expect(sim.deadEnds).toBe(0)
    expect(sim.finalState.location).toEqual({ type: "string", counts: { camp: 20 } })
    expect(sim.finalState.inventory).toMatchObject({ type: "set", itemCounts: { lantern: 20 } })
    expect(formatSimulationReport(sim).join("\n")).toContain("inventory:")
  })

  it("reports type-mismatch errors for invalid string, set, and var-to-var expressions", () => {
    const bad = [
      ":: StoryData",
      '{ "ifid": "11111111-2222-4333-8444-555555555555", "start": "A" }',
      "",
      ":: A",
      "@end",
      "--",
      '[[B->A]] @when location > "a"',
      '[[C->A]] @when inventory == "key"',
      '[[D->A]] @when has(hp, "key")',
      '[[E->A]] @when hp <= mood',
      '[[F->A]] @set inventory = "key"',
      '[[G->A]] @set hp += "ten"',
    ].join("\n")
    const { story } = parseTwee3(bad, "bad.twee")
    const typeErrors = lint(story, schema).filter((d) => d.severity === "error" && d.code === "type-mismatch")
    expect(typeErrors).toHaveLength(6)
  })
})
