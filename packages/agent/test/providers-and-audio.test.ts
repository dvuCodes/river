import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AUDIO_KINDS,
  detectProceduralPreset,
  encodeWavPcm16,
  generateAudio,
  generateProjectAudio,
  getAudioProvider,
  getLlmProvider,
  listAudioProviders,
  listLlmProviders,
  registerAudioProvider,
  registerLlmProvider,
  type AgentEvent,
} from "../src/index"
import { removeDir, tempGame } from "./helpers"

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const ev of iter) out.push(ev)
  return out
}

function sseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c))
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

describe("LLM provider registry and openai-compatible SSE streaming", () => {
  it("lists built-in providers and supports custom registration", () => {
    const ids = listLlmProviders().map((p) => p.id)
    expect(ids).toEqual(expect.arrayContaining(["claude-code", "api-key", "openai-compatible"]))
    expect(() => getLlmProvider("nonexistent")).toThrow(/Unknown LLM provider/)

    registerLlmProvider({
      id: "test-echo",
      label: "Test Echo",
      defaultModel: "echo-1",
      models: ["echo-1"],
      envKeys: [],
      supportsTools: false,
      supportsStreaming: true,
      async *run(req) {
        yield { type: "text", text: `echo:${req.prompt}` }
        yield { type: "done", turns: 1 }
      },
    })
    expect(getLlmProvider("test-echo").label).toBe("Test Echo")
  })

  it("streams SSE deltas across arbitrary chunk boundaries from openai-compatible endpoints", async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} })
      return sseResponse([
        'data: {"id":"chatcmpl-99","choices":[{"delta":{"content":"Hel',
        'lo "}}]}\n\ndata: {"id":"chatcmpl-99","choices":[{"delta":{"content":"River!"}}]}\n\n',
        "data: [DONE]\n\n",
      ])
    }

    const provider = getLlmProvider("openai-compatible")
    const events = await collect(
      provider.run({
        prompt: "say hi",
        systemPrompt: "Be concise.",
        baseUrl: "http://localhost:11434/v1/",
        apiKey: "test-key",
        model: "llama3.2",
        fetch: mockFetch,
      }),
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("http://localhost:11434/v1/chat/completions")
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe("Bearer test-key")
    const body = JSON.parse(String(calls[0]!.init.body)) as { model: string; stream: boolean; messages: { role: string; content: string }[] }
    expect(body).toMatchObject({
      model: "llama3.2",
      stream: true,
      messages: [
        { role: "system", content: "Be concise." },
        { role: "user", content: "say hi" },
      ],
    })

    expect(events).toEqual([
      { type: "session", sessionId: "chatcmpl-99" },
      { type: "text-delta", text: "Hello " },
      { type: "text-delta", text: "River!" },
      { type: "text", text: "Hello River!" },
      { type: "done", turns: 1 },
    ])
  })

  it("reports HTTP errors from openai-compatible provider cleanly", async () => {
    const mockFetch: typeof fetch = async () => new Response('{"error":{"message":"bad key"}}', { status: 401 })
    const events = await collect(
      getLlmProvider("openai-compatible").run({ prompt: "hi", apiKey: "bad", fetch: mockFetch }),
    )
    expect(events).toEqual([
      { type: "error", message: expect.stringContaining("HTTP 401") },
      { type: "done" },
    ])
  })
})

describe("audio provider registry, procedural-wav synthesizer, and elevenlabs adapter", () => {
  let root: string
  beforeEach(() => {
    root = tempGame()
  })
  afterEach(() => removeDir(root))

  it("lists built-in audio providers and supports custom registration", () => {
    const list = listAudioProviders()
    expect(list.map((p) => p.id)).toEqual(expect.arrayContaining(["procedural-wav", "elevenlabs"]))
    expect(getAudioProvider("procedural-wav").offline).toBe(true)
    expect(AUDIO_KINDS).toEqual(["sfx", "vo", "music"])
    expect(() => getAudioProvider("unknown-audio")).toThrow(/Unknown audio provider/)

    registerAudioProvider({
      id: "custom-beep",
      label: "Custom Beep",
      supportedKinds: ["sfx"],
      envKeys: [],
      offline: true,
      async generate() {
        return {
          bytes: encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 0]), 44100),
          mimeType: "audio/wav",
          ext: "wav",
          durationSec: 4 / 44100,
          sampleRate: 44100,
          channels: 1,
          provider: "custom-beep",
        }
      },
    })
    expect(getAudioProvider("custom-beep").label).toBe("Custom Beep")
  })

  it("generates valid RIFF/WAVE 16-bit 44.1 kHz deterministic PCM samples across SFX and ambient presets", async () => {
    const cases: [string, "sfx" | "music", string][] = [
      ["bright coin pickup chime", "sfx", "coin"],
      ["bouncy jump whoosh", "sfx", "jump"],
      ["heavy impact thud", "sfx", "hit"],
      ["retro laser zap", "sfx", "laser"],
      ["crisp ui button click", "sfx", "ui-click"],
      ["gravel footstep", "sfx", "footstep"],
      ["warm ambient drone", "music", "ambient"],
      ["mysterious crystal shimmer", "sfx", "tone"],
    ]

    for (const [prompt, kind, expectedPreset] of cases) {
      expect(detectProceduralPreset(prompt, kind)).toBe(expectedPreset)
      const res = await generateAudio({ prompt, kind, durationSec: 0.2, seed: 42, provider: "procedural-wav" })
      expect(res.mimeType).toBe("audio/wav")
      expect(res.ext).toBe("wav")
      expect(res.sampleRate).toBe(44100)
      expect(res.channels).toBe(1)
      expect(res.preset).toBe(expectedPreset)

      const buf = Buffer.from(res.bytes)
      const view = new DataView(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength)
      expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF")
      expect(view.getUint32(4, true)).toBe(res.bytes.byteLength - 8)
      expect(buf.subarray(8, 12).toString("ascii")).toBe("WAVE")
      expect(buf.subarray(12, 16).toString("ascii")).toBe("fmt ")
      expect(view.getUint32(16, true)).toBe(16)
      expect(view.getUint16(20, true)).toBe(1) // PCM
      expect(view.getUint16(22, true)).toBe(1) // mono
      expect(view.getUint32(24, true)).toBe(44100)
      expect(view.getUint16(34, true)).toBe(16) // 16-bit
      expect(buf.subarray(36, 40).toString("ascii")).toBe("data")
      const dataBytes = view.getUint32(40, true)
      expect(dataBytes).toBe(res.bytes.byteLength - 44)
      expect(dataBytes).toBe(Math.round(0.2 * 44100) * 2)

      // Verify audio is genuinely audible (non-zero peak amplitude)
      let peak = 0
      for (let off = 44; off < res.bytes.byteLength; off += 2) {
        const s = Math.abs(view.getInt16(off, true))
        if (s > peak) peak = s
      }
      expect(peak, `${prompt} should be audible`).toBeGreaterThan(500)
    }

    // Determinism check: identical inputs -> identical bytes; different seed -> different bytes
    const a1 = await generateAudio({ prompt: "coin chime", kind: "sfx", durationSec: 0.2, seed: 7 })
    const a2 = await generateAudio({ prompt: "coin chime", kind: "sfx", durationSec: 0.2, seed: 7 })
    const b = await generateAudio({ prompt: "coin chime", kind: "sfx", durationSec: 0.2, seed: 99 })
    expect(Buffer.from(a1.bytes).equals(Buffer.from(a2.bytes))).toBe(true)
    expect(Buffer.from(a1.bytes).equals(Buffer.from(b.bytes))).toBe(false)
  })

  it("calls ElevenLabs sound-generation for sfx and text-to-speech for vo with mocked fetch", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x01])
    const mockFetch = vi.fn(async () => new Response(fakeMp3, { status: 200, headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch

    const sfx = await generateAudio(
      { prompt: "door creak", kind: "sfx", provider: "elevenlabs", durationSec: 0.8 },
      { apiKey: "el-test-key", baseUrl: "https://api.elevenlabs.test/v1" },
      { fetch: mockFetch },
    )
    expect(sfx.provider).toBe("elevenlabs")
    expect(sfx.ext).toBe("mp3")
    expect(sfx.bytes).toEqual(fakeMp3)
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.elevenlabs.test/v1/sound-generation",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "xi-api-key": "el-test-key" }),
      }),
    )

    const vo = await generateAudio(
      { prompt: "Easy, boy.", kind: "vo", provider: "elevenlabs", voice: "voice_abc" },
      { apiKey: "el-test-key", baseUrl: "https://api.elevenlabs.test/v1" },
      { fetch: mockFetch },
    )
    expect(vo.provider).toBe("elevenlabs")
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.elevenlabs.test/v1/text-to-speech/voice_abc",
      expect.objectContaining({ method: "POST" }),
    )

    // Missing API key and unsupported kind fail cleanly
    const prevKey = process.env.ELEVENLABS_API_KEY
    delete process.env.ELEVENLABS_API_KEY
    try {
      await expect(generateAudio({ prompt: "bark", kind: "sfx", provider: "elevenlabs" }, {}, { fetch: mockFetch })).rejects.toThrow(
        /ELEVENLABS_API_KEY/,
      )
    } finally {
      if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey
    }
    await expect(
      generateAudio({ prompt: "symphony", kind: "music", provider: "elevenlabs" }, { apiKey: "k" }, { fetch: mockFetch }),
    ).rejects.toThrow(/does not support kind "music"/)
  })

  it("generateProjectAudio writes WAV atomically and enforces overwrite protection", async () => {
    const res = await generateProjectAudio({
      workspaceRoot: root,
      prompt: "ui click",
      kind: "sfx",
      outFile: "audio/ui/click.wav",
      durationSec: 0.12,
      seed: 1,
    })
    expect(res.file).toBe("audio/ui/click.wav")
    expect(res.bytes).toBeGreaterThan(44)
    const disk = readFileSync(path.join(root, "audio/ui/click.wav"))
    expect(disk.subarray(0, 4).toString("ascii")).toBe("RIFF")

    await expect(
      generateProjectAudio({ workspaceRoot: root, prompt: "ui click", kind: "sfx", outFile: "audio/ui/click.wav" }),
    ).rejects.toThrow(/already exists/)

    const overwritten = await generateProjectAudio({
      workspaceRoot: root,
      prompt: "laser zap",
      kind: "sfx",
      outFile: "audio/ui/click.wav",
      overwrite: true,
    })
    expect(overwritten.preset).toBe("laser")
  })
})
