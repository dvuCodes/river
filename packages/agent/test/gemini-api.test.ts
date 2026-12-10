import { execFileSync } from "node:child_process"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_API_VERSION,
  GEMINI_MODELS,
  composeUserPrompt,
  getLlmProvider,
  listLlmProviders,
  startAgentTurn,
  type AgentEvent,
  type AgentTurnRequest,
  type GeminiToolBridge,
  type PermissionRequest,
} from "../src/index"
import { removeDir, tempGame } from "./helpers"

function sseResponse(events: (string | Record<string, unknown>)[], status = 200): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const item of events) {
        const chunk = typeof item === "string" ? item : `data: ${JSON.stringify(item)}\n\n`
        controller.enqueue(enc.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

let root: string
beforeEach(() => {
  root = tempGame()
})
afterEach(() => removeDir(root))

const req = (over: Partial<AgentTurnRequest> = {}): AgentTurnRequest => ({
  root,
  mode: "story",
  model: DEFAULT_GEMINI_MODEL,
  prompt: "Make the pond entrance livelier.",
  backend: "gemini-api",
  geminiApiKey: "gm-test-key-not-real",
  ...over,
})

describe("gemini-api backend", () => {
  it("streams text deltas, sends thinking_level, activeContext, headers, and previous_interaction_id", async () => {
    const requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      })
      return sseResponse([
        { event_type: "interaction.created", interaction: { id: "int_turn_1", status: "in_progress" } },
        'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"Spl',
        'ash! "}}\n\n',
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Ducks scatter." } },
        { event_type: "interaction.complete", interaction: { id: "int_turn_1", status: "completed" } },
      ])
    }

    const toolBridge: GeminiToolBridge = {
      listTools: vi.fn(async () => [{ name: "story_lint", description: "Lint story" }]),
      callTool: vi.fn(),
      close: vi.fn(async () => {}),
    }

    const events: AgentEvent[] = []
    await startAgentTurn(
      req({
        mode: "plan",
        sessionId: "int_prev_0",
        thinkingLevel: "xhigh",
        geminiBaseUrl: "https://gemini.example.test/",
        activeContext: {
          stage: "story",
          selectedPassageId: "pond",
          activeShotId: "pond_wide",
          selectedAsset: "assets/duck.png",
          lintSummary: "0 errors, 1 warning",
        },
      }),
      { onEvent: (e) => events.push(e), onPermission: vi.fn() },
      { fetchImpl, geminiToolBridge: toolBridge },
    )

    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe("https://gemini.example.test/v1beta/interactions?alt=sse")
    expect(requests[0]!.headers["x-goog-api-key"]).toBe("gm-test-key-not-real")
    expect(requests[0]!.headers["x-goog-api-version"]).toBe(GEMINI_API_VERSION)
    expect(requests[0]!.body).toMatchObject({
      model: "gemini-4-neon",
      stream: true,
      previous_interaction_id: "int_prev_0",
      generation_config: { thinking_level: "xhigh" },
    })
    expect(String(requests[0]!.body.input)).toContain("Active stage: story")
    expect(String(requests[0]!.body.input)).toContain("Selected passage: pond")
    expect(String(requests[0]!.body.input)).toContain("Active shot: pond_wide")
    expect(String(requests[0]!.body.input)).toContain("Selected asset: assets/duck.png")
    expect(String(requests[0]!.body.input)).toContain("Lint summary: 0 errors, 1 warning")
    expect(composeUserPrompt(req({ activeContext: { stage: "build" } }))).toContain("Active stage: build")

    expect(events).toEqual([
      { type: "session", sessionId: "int_turn_1" },
      { type: "text-delta", text: "Splash! " },
      { type: "text-delta", text: "Ducks scatter." },
      { type: "text", text: "Splash! Ducks scatter." },
      { type: "done", turns: 1 },
    ])
  })

  it("executes multi-turn function calls through decideToolCall (auto-allow read, approve & deny writes with diffs) and forwards multimodal image blocks", async () => {
    const requests: Record<string, unknown>[] = []
    let turnIndex = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      turnIndex++
      if (turnIndex === 1) {
        // Turn 1: streamed function_call arguments_delta for read tool + mutating tool + capture tool
        return sseResponse([
          { event_type: "interaction.created", interaction: { id: "int_1", status: "in_progress" } },
          { event_type: "step.start", index: 0, step: { type: "function_call", id: "call_read", name: "story_lint" } },
          { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments_delta: '{"file":"stories/' } },
          { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments_delta: 'park_walk.twee"}' } },
          {
            event_type: "step.start",
            index: 1,
            step: {
              type: "function_call",
              id: "call_write_allow",
              name: "story_write_passage",
              arguments: { file: "stories/park_walk.twee", passageId: "pond", rawText: "--\nSplash! Big ducks." },
            },
          },
          {
            event_type: "step.start",
            index: 2,
            step: {
              type: "function_call",
              id: "call_write_deny",
              name: "story_delete_passage",
              arguments: { file: "stories/park_walk.twee", passageId: "pond" },
            },
          },
          {
            event_type: "step.start",
            index: 3,
            step: {
              type: "function_call",
              id: "call_capture",
              name: "frames_capture",
              arguments: { shotId: "pond_wide" },
            },
          },
          { event_type: "interaction.complete", interaction: { id: "int_1", status: "requires_action" } },
        ])
      }
      // Turn 2: model sees tool results and responds with final text
      return sseResponse([
        { event_type: "interaction.created", interaction: { id: "int_2", status: "in_progress" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Updated the pond and checked the frame." } },
        { event_type: "interaction.complete", interaction: { id: "int_2", status: "completed" } },
      ])
    }

    const fakePngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    const callTool = vi.fn(async (name: string) => {
      if (name === "story_lint") return { content: [{ type: "text", text: "0 errors, 0 warnings" }] }
      if (name === "story_write_passage") return { content: [{ type: "text", text: "Wrote passage pond" }] }
      if (name === "frames_capture") {
        return {
          content: [
            { type: "text", text: "Captured pond_wide at rev 1 (1 frame):\n/tmp/pond_wide.png" },
            { type: "image", data: fakePngBase64, mimeType: "image/png" },
          ],
        }
      }
      throw new Error(`Unexpected tool ${name}`)
    })
    const toolBridge: GeminiToolBridge = {
      listTools: vi.fn(async () => [
        { name: "story_lint", description: "Lint story" },
        { name: "story_write_passage", description: "Rewrite passage" },
        { name: "story_delete_passage", description: "Delete passage" },
        { name: "frames_capture", description: "Capture frame" },
      ]),
      callTool,
      close: vi.fn(async () => {}),
    }

    const permRequests: PermissionRequest[] = []
    const onPermission = vi.fn(async (r: PermissionRequest) => {
      permRequests.push(r)
      if (r.tool === "story_delete_passage") {
        return { behavior: "deny" as const, message: "Keep the pond passage." }
      }
      return { behavior: "allow" as const }
    })

    const events: AgentEvent[] = []
    await startAgentTurn(
      req({ mode: "build" }),
      { onEvent: (e) => events.push(e), onPermission },
      { fetchImpl, geminiToolBridge: toolBridge },
    )

    // Git checkpoint created for build mode and attached to first session event
    expect(events[0]).toMatchObject({ type: "session", sessionId: "int_1", checkpointRef: "refs/river/checkpoints/1" })
    expect(execFileSync("git", ["for-each-ref", "refs/river/"], { cwd: root, encoding: "utf8" }).trim()).toContain(
      "refs/river/checkpoints/1",
    )

    // Read tool auto-allowed without permission prompt; mutating tools asked with diffs
    expect(permRequests.map((p) => p.tool)).toEqual(["story_write_passage", "story_delete_passage", "frames_capture"])
    expect(permRequests[0]!.diff).toContain("-Ducks. Many ducks.")
    expect(permRequests[0]!.diff).toContain("+Splash! Big ducks.")

    // Denied tool never executed on bridge
    expect(callTool.mock.calls.map((c) => c[0])).toEqual(["story_lint", "story_write_passage", "frames_capture"])

    // Turn 2 sent previous_interaction_id + function_result blocks including native image block
    expect(requests).toHaveLength(2)
    expect(requests[1]!.previous_interaction_id).toBe("int_1")
    const turn2Input = requests[1]!.input as Record<string, unknown>[]
    expect(turn2Input).toHaveLength(4)
    expect(turn2Input[0]).toMatchObject({
      type: "function_result",
      name: "story_lint",
      call_id: "call_read",
      result: { content: [{ type: "text", text: "0 errors, 0 warnings" }] },
    })
    expect(turn2Input[2]).toMatchObject({
      type: "function_result",
      name: "story_delete_passage",
      call_id: "call_write_deny",
      is_error: true,
      result: { content: [{ type: "text", text: "Denied: Keep the pond passage." }] },
    })
    expect(turn2Input[3]).toMatchObject({
      type: "function_result",
      name: "frames_capture",
      call_id: "call_capture",
      result: {
        content: [
          { type: "text", text: "Captured pond_wide at rev 1 (1 frame):\n/tmp/pond_wide.png" },
          { type: "image", data: fakePngBase64, mime_type: "image/png" },
        ],
      },
    })

    // Capture event and final done emitted
    expect(events).toContainEqual({ type: "capture", shotId: "pond_wide", files: ["/tmp/pond_wide.png"] })
    expect(events.at(-2)).toEqual({ type: "text", text: "Updated the pond and checked the frame." })
    expect(events.at(-1)).toEqual({ type: "done", turns: 2 })
  })

  it("handles missing API key and AbortSignal cleanly", async () => {
    const missingEvents: AgentEvent[] = []
    await startAgentTurn(
      req({ mode: "plan", geminiApiKey: undefined, apiKey: undefined }),
      { onEvent: (e) => missingEvents.push(e), onPermission: vi.fn() },
    )
    expect(missingEvents).toEqual([{ type: "error", message: "No Gemini API key." }])

    const ac = new AbortController()
    const fetchImpl: typeof fetch = async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted")
          err.name = "AbortError"
          reject(err)
        })
        ac.abort()
      })
    }
    const toolBridge: GeminiToolBridge = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(),
      close: vi.fn(async () => {}),
    }

    const abortEvents: AgentEvent[] = []
    await startAgentTurn(
      req({ mode: "plan" }),
      { onEvent: (e) => abortEvents.push(e), onPermission: vi.fn(), signal: ac.signal },
      { fetchImpl, geminiToolBridge: toolBridge },
    )
    expect(abortEvents).toEqual([
      { type: "error", message: "Turn aborted." },
      { type: "done" },
    ])
  })

  it("registers gemini-api in the LLM provider registry", () => {
    const ids = listLlmProviders().map((p) => p.id)
    expect(ids).toContain("gemini-api")
    const provider = getLlmProvider("gemini-api")
    expect(provider.defaultModel).toBe(DEFAULT_GEMINI_MODEL)
    expect(provider.models).toEqual([...GEMINI_MODELS])
    expect(provider.supportsTools).toBe(true)
    expect(provider.supportsStreaming).toBe(true)
  })
})
