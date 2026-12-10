import type { Diagnostic, SimulationReport } from "@river/core"
import type { PassageDTO } from "../../../shared/api"

/** Build a focused Agent prompt for editing or expanding a specific passage. */
export function buildPassageAgentPrompt(
  storyRel: string,
  passage: Pick<PassageDTO, "id" | "name" | "tags" | "line">,
): string {
  const tagNote = passage.tags.length > 0 ? ` [${passage.tags.join(", ")}]` : ""
  return `Review and help improve passage "${passage.name}" (@id ${passage.id}${tagNote}, line ${passage.line}) in ${storyRel}. `
}

/** Build a focused Agent prompt for fixing a specific lint diagnostic. */
export function buildLintAgentPrompt(
  storyRel: string,
  diagnostic: Diagnostic,
  passageName?: string,
): string {
  const locParts = [
    passageName ? `passage "${passageName}"` : diagnostic.passageId ? `passage @id ${diagnostic.passageId}` : undefined,
    diagnostic.span ? `line ${diagnostic.span.line}` : undefined,
  ].filter(Boolean)
  const where = locParts.length > 0 ? ` (${locParts.join(", ")})` : ""
  return `Fix lint ${diagnostic.severity} [${diagnostic.code}] in ${storyRel}${where}: ${diagnostic.message}`
}

/** Compute passage visit coverage across Monte Carlo simulation runs. */
export function computeVisitCoverage(report: SimulationReport): {
  visited: number
  total: number
  rate: number
} {
  const entries = Object.values(report.passageVisits)
  const total = entries.length
  const visited = entries.filter((e) => e.runs > 0).length
  return { visited, total, rate: total === 0 ? 0 : visited / total }
}

/** Parse a comma-separated list into trimmed, unique, non-empty items. */
export function parseCommaList(raw: string): string[] {
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))]
}
