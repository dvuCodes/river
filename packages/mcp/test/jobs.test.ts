import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { assetJobFlags, launchAssetJob, launchConceptJob, launchWritingJob, runAssetStudioCli } from "../src/jobs"
import { tempProject } from "./helpers"

let root: string | undefined
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

describe("launchConceptJob", () => {
  it("starts the runner from the game folder whatever loader this process has, and passes values that start with '-'", { timeout: 60_000 }, async () => {
    // A temp copy outside River's folder, where a bare "tsx" does not resolve. The runner's own refusal shows it started and read the values.
    root = tempProject()
    const launch = launchConceptJob({ root, board: "-x", markId: "-m", jobId: "j_launch01", by: "claude-code", backend: "claude-code", model: "claude-sonnet-5-5" })
    await expect(launch).rejects.toThrow(/did not start \(exit 1\):\nriver job: river: no mark -m on board -x/)
  })
})

describe("launchWritingJob", () => {
  it("runs the writing runner the same way and reports a job that did not start, with its log", { timeout: 60_000 }, async () => {
    root = tempProject()
    const launch = launchWritingJob({ root, board: "-x", markId: "-m", jobId: "j_launch02", by: "claude-code", backend: "claude-code", model: "claude-sonnet-5-5" })
    // Whatever the runner says (no such mark, or a CLI without write-job yet), no job file means the launch failed.
    await expect(launch).rejects.toThrow(/river: the writing job did not start \(exit \d+\):\n\s*\S/)
    expect(existsSync(join(root, ".river", "logs", "j_launch02.log"))).toBe(true)
    expect(existsSync(join(root, ".river", "jobs", "j_launch02.json"))).toBe(false)
  })
})

describe("launchAssetJob", () => {
  it("forwards typography, atmosphere, base-url, and api-mode flags to CLI", () => {
    const { values, boolFlags } = assetJobFlags({
      root: "/game",
      board: "main",
      markId: "m_1",
      jobId: "j_1",
      by: "claude-code",
      typographyStyle: "bold pixel display",
      atmosphere: "warm dusk fog",
      baseUrl: "http://127.0.0.1:4321",
      apiMode: "generateContent",
      surfaceConformance: true,
    })
    expect(values).toMatchObject({
      typography: "bold pixel display",
      atmosphere: "warm dusk fog",
      "base-url": "http://127.0.0.1:4321",
      "api-mode": "generateContent",
    })
    expect(boolFlags).toEqual(["surface-conform"])
  })

  it("runs the asset-job runner and passes values starting with '-'", { timeout: 60_000 }, async () => {
    root = tempProject()
    const launch = launchAssetJob({
      root,
      board: "-x",
      markId: "-m",
      jobId: "j_launch03",
      by: "claude-code",
      provider: "gemini",
      model: "gemini-nano-banana-3",
      count: 2,
      aspectRatio: "16:9",
      size: "1K",
      background: "transparent",
      typographyStyle: "bold geometric",
      atmosphere: "golden hour",
      baseUrl: "http://127.0.0.1:9999",
      apiMode: "interactions",
    })
    await expect(launch).rejects.toThrow(/river: the asset job did not start \(exit 1\):\nriver asset-job: river: no mark -m on board -x/)
    expect(existsSync(join(root, ".river", "logs", "j_launch03.log"))).toBe(true)
  })
})

describe("runAssetStudioCli", () => {
  it("invokes river asset-studio list --json via CLI and parses stdout", { timeout: 60_000 }, async () => {
    root = tempProject()
    const result = await runAssetStudioCli(root, "list", [])
    expect(result).toEqual({ sessions: [] })
  })
})
