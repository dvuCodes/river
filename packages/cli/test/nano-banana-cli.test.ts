import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import { createRgba, decodePng, encodePng } from "@river/core"
import { afterAll, describe, expect, it } from "vitest"
import { run } from "../src/run"

const scratch = mkdtempSync(path.join(tmpdir(), "river-nb3-cli-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

function captureIo(cwd: string) {
  let stdout = ""
  let stderr = ""
  const out = new Writable({
    write(chunk, _enc, cb) {
      stdout += String(chunk)
      cb()
    },
  })
  const err = new Writable({
    write(chunk, _enc, cb) {
      stderr += String(chunk)
      cb()
    },
  })
  return {
    io: { cwd, stdout: out, stderr: err },
    get stdout() {
      return stdout
    },
    get stderr() {
      return stderr
    },
  }
}

describe("Nano Banana 3 pipeline CLI commands", () => {
  it("runs `river asset snap`, `river audio providers`, and `river audio spectrogram` cleanly", async () => {
    const root = path.join(scratch, "game")
    mkdirSync(path.join(root, "stories"), { recursive: true })
    mkdirSync(path.join(root, "art"), { recursive: true })
    writeFileSync(
      path.join(root, "river.json"),
      JSON.stringify({
        name: "cli-test",
        engine: "godot",
        stories: "stories",
        state: "stories/state.json",
        export: "stories/export",
        adapter: {},
        shots: [],
      }),
      "utf8",
    )
    writeFileSync(path.join(root, "stories", "state.json"), "{}\n", "utf8")

    // Source PNG for `river asset snap`
    const raw = createRgba(16, 16, [20, 210, 190, 255])
    writeFileSync(path.join(root, "art", "big.png"), encodePng(raw))

    const snapCap = captureIo(root)
    const snapCode = await run(
      ["asset", "snap", "--source", "art/big.png", "--out", "art/snapped.png", "--cell-size", "4", "--palette", "#00ccb8,#10141f", "--json"],
      snapCap.io,
    )
    expect(snapCode, snapCap.stderr).toBe(0)
    const snapJson = JSON.parse(snapCap.stdout)
    expect(snapJson.width).toBe(4)
    expect(snapJson.height).toBe(4)
    expect(snapJson.paletteUsed).toEqual(["#00ccb8"])
    const snappedImg = decodePng(await readFile(path.join(root, "art", "snapped.png")))
    expect(snappedImg.width).toBe(4)

    // `river audio providers --json` lists `gemini-spectrogram`
    const provCap = captureIo(root)
    const provCode = await run(["audio", "providers", "--json"], provCap.io)
    expect(provCode, provCap.stderr).toBe(0)
    const provJson = JSON.parse(provCap.stdout)
    expect(provJson.providers.some((p: { id: string }) => p.id === "gemini-spectrogram")).toBe(true)

    // Source spectrogram PNG for `river audio spectrogram`
    const spec = createRgba(64, 64, [0, 0, 0, 255])
    for (let x = 4; x < 60; x++) {
      spec.data.set([255, 255, 255, 255], (32 * 64 + x) * 4)
    }
    writeFileSync(path.join(root, "art", "zap_spec.png"), encodePng(spec))

    const specCap = captureIo(root)
    const specCode = await run(
      ["audio", "spectrogram", "--source", "art/zap_spec.png", "--out", "audio/zap.wav", "--duration", "0.25", "--json"],
      specCap.io,
    )
    expect(specCode, specCap.stderr).toBe(0)
    const specJson = JSON.parse(specCap.stdout)
    expect(specJson.file).toBe("audio/zap.wav")
    expect(specJson.bytes).toBeGreaterThan(1000)

    // Invalid numeric flags return exit code 2 instead of propagating NaN
    const badDur = captureIo(root)
    expect(await run(["audio", "spectrogram", "--source", "art/zap_spec.png", "--out", "audio/bad.wav", "--duration", "abc"], badDur.io)).toBe(2)
    const badCols = captureIo(root)
    expect(await run(["asset", "animate", "--source", "art/big.png", "--frame", "step 1", "--out", "art/a.png", "--cols", "abc"], badCols.io)).toBe(2)
  })
})
