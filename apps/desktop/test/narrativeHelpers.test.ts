import { describe, expect, it } from "vitest"
import type { SimulationReport } from "@river/core"
import {
  buildLintAgentPrompt,
  buildPassageAgentPrompt,
  computeVisitCoverage,
  parseCommaList,
} from "../src/renderer/src/views/narrativeHelpers"

describe("narrativeHelpers", () => {
  it("builds passage prompt with passage name, id, tags, line, and story path", () => {
    const prompt = buildPassageAgentPrompt("stories/main.twee", {
      id: "courtyard",
      name: "Courtyard",
      tags: ["night", "hub"],
      line: 42,
    })
    expect(prompt).toContain('"Courtyard"')
    expect(prompt).toContain("@id courtyard")
    expect(prompt).toContain("[night, hub]")
    expect(prompt).toContain("line 42")
    expect(prompt).toContain("stories/main.twee")
  })

  it("builds lint prompt with severity, code, location, and message", () => {
    const prompt = buildLintAgentPrompt(
      "stories/main.twee",
      {
        severity: "error",
        code: "broken-link",
        message: 'Target "Secret Room" does not exist',
        passageId: "courtyard",
        span: { file: "stories/main.twee", line: 55, column: 1 },
      },
      "Courtyard",
    )
    expect(prompt).toContain("lint error [broken-link]")
    expect(prompt).toContain('passage "Courtyard"')
    expect(prompt).toContain("line 55")
    expect(prompt).toContain('Target "Secret Room" does not exist')
  })

  it("computes Monte Carlo passage visit coverage accurately", () => {
    const report: SimulationReport = {
      runs: 100,
      seed: 1,
      endings: [],
      deadEnds: 0,
      maxStepsHit: 0,
      steps: { min: 1, max: 3, avg: 2 },
      passageVisits: {
        start: { runs: 100, rate: 1 },
        lantern: { runs: 45, rate: 0.45 },
        courtyard: { runs: 100, rate: 1 },
        secret: { runs: 0, rate: 0 },
      },
      neverVisitedPassages: ["secret"],
      neverTakenChoices: [],
      finalState: {},
    }
    expect(computeVisitCoverage(report)).toEqual({ visited: 3, total: 4, rate: 0.75 })
    expect(computeVisitCoverage({ ...report, passageVisits: {} })).toEqual({ visited: 0, total: 0, rate: 0 })
  })

  it("parses comma-separated lists into unique trimmed strings", () => {
    expect(parseCommaList(" key, lantern, , key , torch ")).toEqual(["key", "lantern", "torch"])
    expect(parseCommaList("   ")).toEqual([])
  })
})
