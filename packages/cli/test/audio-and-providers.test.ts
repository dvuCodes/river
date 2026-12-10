import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { run } from "../src/run"

const EXAMPLE = fileURLToPath(new URL("../../../examples/park-walk", import.meta.url))

function sink() {
  let text = ""
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += String(chunk)
      cb()
    },
  })
  return { stream, text: () => text }
}

async function cli(args: string[], cwd?: string) {
  const out = sink()
  const err = sink()
  const code = await run(args, { stdout: out.stream, stderr: err.stream, ...(cwd ? { cwd } : {}) })
  return { code, out: out.text(), err: err.text() }
}

describe("CLI providers and audio commands", () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "river-cli-audio-"))
    cpSync(EXAMPLE, root, { recursive: true })
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it("river providers lists LLM, image, and audio providers in text and JSON", async () => {
    const textRes = await cli(["providers"])
    expect(textRes.code).toBe(0)
    expect(textRes.out).toContain("claude-code")
    expect(textRes.out).toContain("openai-compatible")
    expect(textRes.out).toContain("gemini")
    expect(textRes.out).toContain("procedural-wav")
    expect(textRes.out).toContain("elevenlabs")

    const jsonRes = await cli(["providers", "--json"])
    expect(jsonRes.code).toBe(0)
    const parsed = JSON.parse(jsonRes.out) as {
      llm: { id: string }[]
      image: { id: string }[]
      audio: { id: string }[]
    }
    expect(parsed.llm.map((p) => p.id)).toEqual(expect.arrayContaining(["claude-code", "api-key", "openai-compatible"]))
    expect(parsed.image.map((p) => p.id)).toContain("gemini")
    expect(parsed.audio.map((p) => p.id)).toEqual(expect.arrayContaining(["procedural-wav", "elevenlabs"]))
  })

  it("river audio providers and river audio generate create playable WAV SFX offline", async () => {
    const prov = await cli(["audio", "providers", "--json"])
    expect(prov.code).toBe(0)
    const { providers } = JSON.parse(prov.out) as { providers: { id: string; offline: boolean }[] }
    expect(providers.find((p) => p.id === "procedural-wav")?.offline).toBe(true)

    const gen = await cli([
      "audio",
      "generate",
      "bright coin pickup chime",
      "--kind",
      "sfx",
      "--out",
      "audio/coin.wav",
      "--provider",
      "procedural-wav",
      "--duration",
      "0.4",
      "--seed",
      "1",
      "--root",
      root,
      "--json",
    ])
    expect(gen.code).toBe(0)
    const payload = JSON.parse(gen.out) as { file: string; bytes: number; mimeType: string; preset: string; durationSec: number }
    expect(payload).toMatchObject({
      file: "audio/coin.wav",
      mimeType: "audio/wav",
      preset: "coin",
    })
    expect(payload.durationSec).toBeCloseTo(0.4, 2)

    const wav = readFileSync(path.join(root, "audio/coin.wav"))
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE")
    expect(wav.length).toBe(payload.bytes)

    // Refuses overwrite without --overwrite
    const dup = await cli([
      "audio",
      "generate",
      "laser zap",
      "--kind",
      "sfx",
      "--out",
      "audio/coin.wav",
      "--root",
      root,
    ])
    expect(dup.code).toBe(1)
    expect(dup.err).toContain("already exists")

    // Succeeds with --overwrite
    const ok = await cli([
      "audio",
      "generate",
      "laser zap",
      "--kind",
      "sfx",
      "--out",
      "audio/coin.wav",
      "--overwrite",
      "--root",
      root,
    ])
    expect(ok.code).toBe(0)
    expect(ok.out).toContain("wrote audio/coin.wav")

    // Consistent positional [dir] forms (without --root)
    const dirWithPromptFlag = await cli([
      "audio",
      "generate",
      root,
      "--prompt",
      "metallic chime",
      "--kind",
      "sfx",
      "--out",
      "audio/chime_flag.wav",
    ])
    expect(dirWithPromptFlag.code).toBe(0)
    expect(dirWithPromptFlag.out).toContain("wrote audio/chime_flag.wav")

    const dirThenPrompt = await cli([
      "audio",
      "generate",
      root,
      "metallic chime",
      "--kind",
      "sfx",
      "--out",
      "audio/chime_pos.wav",
    ])
    expect(dirThenPrompt.code).toBe(0)
    expect(dirThenPrompt.out).toContain("wrote audio/chime_pos.wav")

    const slashPrompt = await cli([
      "audio",
      "generate",
      root,
      "sci-fi/laser",
      "--kind",
      "sfx",
      "--out",
      "audio/laser.wav",
    ])
    expect(slashPrompt.code).toBe(0)
    expect(slashPrompt.out).toContain("wrote audio/laser.wav")

    const extraWithFlag = await cli([
      "audio",
      "generate",
      root,
      "unexpected-extra",
      "--prompt",
      "metallic chime",
      "--kind",
      "sfx",
      "--out",
      "audio/extra.wav",
    ])
    expect(extraWithFlag.code).toBe(2)
  })
})
