import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildAssetPrompt,
  assetSystemInstruction,
  generateImage,
  getImageProvider,
  listImageProviders,
  parseGeminiGenerateContentResponse,
  parseGeminiInteractionsResponse,
  resolveImageApiKey,
} from "../src/image/index"

function makePngBytes(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write("IHDR", 12, "ascii")
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

interface CapturedRequest {
  method: string
  url: string
  headers: IncomingMessage["headers"]
  body: Record<string, unknown>
}

const servers: ReturnType<typeof createServer>[] = []

async function startStubServer(
  handler: (req: CapturedRequest, res: ServerResponse) => void,
): Promise<{ baseUrl: string; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = []
  const server = createServer(async (req, res) => {
    const raw = await readBody(req)
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    const captured: CapturedRequest = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body: parsed,
    }
    requests.push(captured)
    handler(captured, res)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port}`, requests }
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

describe("image provider registry and Gemini Nano Banana 3", () => {
  it("lists gemini with gemini-nano-banana-3 as baseline default", () => {
    const providers = listImageProviders()
    expect(providers.map((p) => p.id)).toContain("gemini")
    const gemini = getImageProvider("gemini")
    expect(gemini.defaultModel).toBe("gemini-nano-banana-3")
    expect(gemini.knownModels).toContain("gemini-nano-banana-3")
    expect(gemini.capabilities.transparentBackground).toBe(true)
    expect(resolveImageApiKey("gemini", undefined, { GEMINI_API_KEY: "env-k" })).toEqual({
      apiKey: "env-k",
      source: "env",
      envKey: "GEMINI_API_KEY",
    })
  })

  it("calls v1beta/interactions for gemini-nano-banana-3 and decodes returned PNG", async () => {
    const png = makePngBytes(512, 512)
    const { baseUrl, requests } = await startStubServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          id: "int_nb3_01",
          status: "completed",
          output_image: {
            mime_type: "image/png",
            data: png.toString("base64"),
          },
        }),
      )
    })

    const refPng = makePngBytes(64, 64)
    const result = await generateImage(
      {
        provider: "gemini",
        model: "gemini-nano-banana-3",
        prompt: "A pixel-art red fire hydrant with 1px dark brown outline",
        aspectRatio: "3:4",
        size: "2K",
        background: "transparent",
        previousInteractionId: "int_prev_99",
        references: [{ bytes: refPng, mimeType: "image/png" }],
      },
      { apiKey: "secret-gemini-key", baseUrl },
    )

    expect(result.provider).toBe("gemini")
    expect(result.model).toBe("gemini-nano-banana-3")
    expect(result.width).toBe(512)
    expect(result.height).toBe(512)
    expect(result.mimeType).toBe("image/png")
    expect(result.interactionId).toBe("int_nb3_01")
    expect(Buffer.from(result.bytes)).toEqual(png)

    expect(requests).toHaveLength(1)
    const sent = requests[0]!
    expect(sent.method).toBe("POST")
    expect(sent.url).toBe("/v1beta/interactions")
    expect(sent.headers["x-goog-api-key"]).toBe("secret-gemini-key")
    expect(sent.headers["api-revision"]).toBe("2026-05-20")
    expect(sent.body.model).toBe("gemini-nano-banana-3")
    expect(sent.body.previous_interaction_id).toBe("int_prev_99")
    expect(sent.body.response_format).toEqual({
      type: "image",
      mime_type: "image/png",
      aspect_ratio: "3:4",
      image_size: "2K",
      background: "transparent",
    })
    expect(sent.body.input).toEqual([
      { type: "image", mime_type: "image/png", data: refPng.toString("base64") },
      { type: "text", text: "A pixel-art red fire hydrant with 1px dark brown outline" },
    ])
  })

  it("parses outputs[] and steps[].content[] response shapes from Interactions API", () => {
    const pngA = makePngBytes(128, 256)
    const fromOutputs = parseGeminiInteractionsResponse(
      {
        interaction: {
          id: "int_out_2",
          status: "completed",
          outputs: [
            { type: "text", text: "Clean sprite ready" },
            { type: "image", mime_type: "image/png", data: pngA.toString("base64") },
          ],
        },
      },
      "gemini-nano-banana-3",
    )
    expect(fromOutputs.width).toBe(128)
    expect(fromOutputs.height).toBe(256)
    expect(fromOutputs.interactionId).toBe("int_out_2")
    expect(fromOutputs.text).toBe("Clean sprite ready")

    const pngB = makePngBytes(320, 180)
    const fromSteps = parseGeminiInteractionsResponse(
      {
        id: "int_steps_3",
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "image", mime_type: "image/png", data: `data:image/png;base64,${pngB.toString("base64")}` }],
          },
        ],
      },
      "gemini-nano-banana-3",
    )
    expect(fromSteps.width).toBe(320)
    expect(fromSteps.height).toBe(180)
    expect(Buffer.from(fromSteps.bytes)).toEqual(pngB)
  })

  it("supports generateContent endpoint for legacy Gemini image models", async () => {
    const png = makePngBytes(1024, 576)
    const { baseUrl, requests } = await startStubServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  { text: "Generated banner" },
                  { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
                ],
              },
            },
          ],
        }),
      )
    })

    const result = await generateImage(
      {
        provider: "gemini",
        model: "gemini-2.5-flash-image",
        prompt: "Evening park backdrop",
        aspectRatio: "16:9",
        size: "2K",
        systemInstruction: "Warm sunset lighting",
      },
      { apiKey: "secret-key", baseUrl },
    )

    expect(requests[0]!.url).toBe("/v1beta/models/gemini-2.5-flash-image:generateContent")
    expect(requests[0]!.body.generationConfig).toEqual({
      responseModalities: ["IMAGE", "TEXT"],
      imageConfig: { aspectRatio: "16:9", imageSize: "2K" },
    })
    expect(result.width).toBe(1024)
    expect(result.height).toBe(576)
    expect(result.text).toBe("Generated banner")
    expect(() => parseGeminiGenerateContentResponse({ candidates: [{ finishReason: "SAFETY" }] }, "m")).toThrow(/SAFETY/)
  })

  it("maps HTTP errors cleanly and never leaks the API key", async () => {
    const secret = "AIzaSySecretDoNotLeak123"
    const { baseUrl } = await startStubServer((req, res) => {
      if (req.headers["x-fail"] === "401") {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: `Invalid key ${secret}` } }))
        return
      }
      if (req.headers["x-fail"] === "429") {
        res.writeHead(429, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Quota exceeded" } }))
        return
      }
      res.writeHead(400, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: { message: `Bad request with ${secret}` } }))
    })

    await expect(
      generateImage({ prompt: "x" }, { apiKey: "", baseUrl }),
    ).rejects.toThrow(/No Google Gemini API key/)

    await expect(
      generateImage({ prompt: "x", model: "-bad-flag" }, { apiKey: secret, baseUrl }),
    ).rejects.toThrow(/Invalid image model id/)

    await expect(
      generateImage({ prompt: "x" }, { apiKey: secret, baseUrl }, {
        fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-fail": "401" } }),
      }),
    ).rejects.toThrow(/rejected the API key \(HTTP 401\).*\[redacted\]/)

    await expect(
      generateImage({ prompt: "x" }, { apiKey: secret, baseUrl }, {
        fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-fail": "429" } }),
      }),
    ).rejects.toThrow(/rate limit exceeded \(HTTP 429\).*Quota exceeded/)

    let leaked = false
    try {
      await generateImage({ prompt: "x" }, { apiKey: secret, baseUrl })
    } catch (err) {
      const msg = (err as Error).message
      leaked = msg.includes(secret)
      expect(msg).toContain("[redacted]")
    }
    expect(leaked).toBe(false)

    const { baseUrl: badImageUrl } = await startStubServer((req, res) => {
      if (req.headers["x-fail"] === "400-key-array") {
        res.writeHead(400, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify([
            {
              error: {
                code: 400,
                message: `${"x".repeat(385)} API key not valid. (${secret})`,
                status: "INVALID_ARGUMENT",
                details: [{ reason: "OTHER_DETAIL" }, { reason: "API_KEY_INVALID" }],
              },
            },
          ]),
        )
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ id: "int_bad", status: "completed", output_image: { mime_type: "image/png", data: Buffer.from("not-png").toString("base64") } }))
    })
    let boundaryErr = ""
    try {
      await generateImage({ prompt: "x" }, { apiKey: secret, baseUrl: badImageUrl }, {
        fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-fail": "400-key-array" } }),
      })
    } catch (err) {
      boundaryErr = (err as Error).message
    }
    expect(boundaryErr).toMatch(/rejected the API key \(HTTP 400\)/)
    expect(boundaryErr).not.toContain(secret.slice(0, 8))
    await expect(generateImage({ prompt: "x" }, { apiKey: secret, baseUrl: badImageUrl })).rejects.toThrow(/invalid or unsupported image bytes/)

    const ac = new AbortController()
    ac.abort()
    await expect(generateImage({ prompt: "x" }, { apiKey: secret, baseUrl: badImageUrl }, { signal: ac.signal })).rejects.toThrow(/cancelled/)
  })

  it("builds asset prompts without checkerboard/white-background tells when transparent", () => {
    const prompt = buildAssetPrompt({
      projectName: "Zoro's Day Out",
      stylePrompt: "Pixel art 48px/m, #33241f outline",
      brief: "Warm low evening sun on Maple Street.",
      threadMessages: [{ by: "you", text: "Draw a red fire hydrant for the street edge" }],
      anchoredContext: ["passage \"Hydrant\" (stories/walk.twee#hydrant): Zoro spots the bright red hydrant."],
      references: [{ index: 1, description: "Existing street frame" }],
      background: "transparent",
      variant: "b",
      totalVariants: 3,
    })
    const sys = assetSystemInstruction("transparent")
    expect(prompt).toContain("Zoro's Day Out")
    expect(prompt).toContain("Pixel art 48px/m")
    expect(prompt).toContain("Option B")
    expect(prompt.toLowerCase()).not.toContain("checkerboard")
    expect(prompt.toLowerCase()).not.toContain("white background")
    expect(sys.toLowerCase()).not.toContain("checkerboard")
    expect(sys.toLowerCase()).not.toContain("white background")
  })

  it("forwards custom mimeType and rejects transparent+JPEG requests", async () => {
    // Minimal SOI + SOF0 JPEG bytes so imageSizeFromBytes reads dimensions (320x240)
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0xf0, 0x01, 0x40, 0x01, 0x01, 0x11, 0x00])
    const { baseUrl, requests } = await startStubServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          id: "int_jpg_1",
          status: "completed",
          output_image: { mime_type: "image/jpeg", data: jpeg.toString("base64") },
        }),
      )
    })

    await expect(
      generateImage(
        { prompt: "Transparent sprite", background: "transparent", mimeType: "image/jpeg" },
        { apiKey: "test-key", baseUrl },
      ),
    ).rejects.toThrow(/Transparent background requires image\/png/)
    expect(requests).toHaveLength(0)

    const out = await generateImage(
      { prompt: "Opaque backdrop", background: "opaque", mimeType: "image/jpeg" },
      { apiKey: "test-key", baseUrl },
    )
    expect(out.mimeType).toBe("image/jpeg")
    expect(out.width).toBe(320)
    expect(out.height).toBe(240)
    expect(requests[0]?.body.response_format).toEqual({
      type: "image",
      mime_type: "image/jpeg",
      aspect_ratio: "1:1",
      image_size: "1K",
      background: "opaque",
    })
  })

  it("requests SVG layering via generation_config.image_config.task without invalid response_format.mime_type and prefers SVG over companion PNG", async () => {
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 256"><script>alert(1)</script><g id="fighter"><rect width="64" height="64" fill="#00f5d4" onclick="x()"/></g><g id="label"><text font-family="Orbitron" fill="#ffffff">HERO</text></g></svg>`
    const previewPng = makePngBytes(512, 256)
    const { baseUrl, requests } = await startStubServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          interaction: {
            id: "int_svg_1",
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [
                  { type: "image", mime_type: "image/png", data: previewPng.toString("base64") },
                  { type: "image", mime_type: "image/svg+xml", data: Buffer.from(rawSvg, "utf8").toString("base64") },
                ],
              },
            ],
          },
        }),
      )
    })

    const out = await generateImage(
      {
        prompt: "Cyber fighter badge with live text",
        mimeType: "image/svg+xml",
        svgLayers: true,
        background: "transparent",
        aspectRatio: "16:9",
      },
      { apiKey: "test-key", baseUrl },
    )

    expect(out.mimeType).toBe("image/svg+xml")
    expect(out.width).toBe(512)
    expect(out.height).toBe(256)
    expect(out.interactionId).toBe("int_svg_1")
    const decoded = Buffer.from(out.bytes).toString("utf8")
    expect(decoded).not.toContain("<script>")
    expect(decoded).not.toContain("onclick=")
    expect(decoded).toContain('<g id="fighter">')
    expect(decoded).toContain("HERO")

    expect(requests[0]?.body.response_modalities).toEqual(["text", "image"])
    expect(requests[0]?.body.generation_config).toEqual({
      image_config: { task: "svg_layering" },
    })
    expect(requests[0]?.body.response_format).toEqual({
      type: "image",
      aspect_ratio: "16:9",
      image_size: "1K",
      background: "transparent",
    })
    expect((requests[0]?.body.response_format as Record<string, unknown>).mime_type).toBeUndefined()

    // Base64 SVG without mime_type is still preferred over companion PNG when preferSvg is true
    const parsedNoMime = parseGeminiInteractionsResponse(
      {
        id: "int_svg_2",
        status: "completed",
        outputs: [
          { type: "image", mime_type: "image/png", data: previewPng.toString("base64") },
          { type: "image", data: Buffer.from(rawSvg, "utf8").toString("base64") },
        ],
      },
      "gemini-nano-banana-3",
      true,
    )
    expect(parsedNoMime.mimeType).toBe("image/svg+xml")
  })

  it("omits unsupported image/webp from response_format.mime_type", async () => {
    const png = makePngBytes(64, 64)
    const { baseUrl, requests } = await startStubServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          id: "int_webp_1",
          status: "completed",
          output_image: { mime_type: "image/png", data: png.toString("base64") },
        }),
      )
    })
    await generateImage({ prompt: "WebP test", mimeType: "image/webp" }, { apiKey: "test-key", baseUrl })
    expect((requests[0]?.body.response_format as Record<string, unknown>).mime_type).toBeUndefined()
  })

  it("includes category, color/font controls, adaptive scene effects, and multi-turn lock in prompts", () => {
    const prompt = buildAssetPrompt({
      projectName: "Cyber-Steel",
      category: "sprite-sheet",
      format: "svg",
      svgLayers: true,
      background: "transparent",
      isFollowUpTurn: true,
      colorFont: {
        palette: ["#00f5d4", "#ff3b5c"],
        outlineColor: "#121622",
        fontFamily: "Orbitron",
        typographyStyle: "bold arcade caps",
      },
      sceneEffects: {
        lighting: "neon-cyber",
        shadows: "crisp",
        reflections: "metallic",
        surfaceConformance: true,
        atmosphere: "subtle electric sparks",
      },
      threadMessages: [{ by: "you", text: "Add glowing plasma sword to pose 3" }],
      anchoredContext: [],
      references: [],
    })
    expect(prompt).toContain("Asset category (sprite-sheet)")
    expect(prompt).toContain("#00f5d4, #ff3b5c")
    expect(prompt).toContain("#121622")
    expect(prompt).toContain("Orbitron")
    expect(prompt).toContain("neon-cyber")
    expect(prompt).toContain("Adaptive dynamic shadows: crisp")
    expect(prompt).toContain("Adaptive reflections: metallic")
    expect(prompt).toContain("Surface conformance")
    expect(prompt).toContain("Multi-turn edit consistency")
    expect(prompt).toContain("Editable SVG layer structure")
  })
})
