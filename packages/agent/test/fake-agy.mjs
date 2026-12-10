#!/usr/bin/env node
// A stand-in for the `agy` (Antigravity) CLI in tests.
// - `models`    -> prints "Fetching available models..." + "<id>\t<label>" lines (or auth error if FAKE_AGY_AUTH_ERROR=1)
// - `-p ...`    -> records argv/cwd/envKeys to FAKE_AGY_RECORD, then prints real `agy` stream-json NDJSON events.
import { writeFileSync } from "node:fs"

const argv = process.argv.slice(2)

if (argv[0] === "models") {
  if (process.env.FAKE_AGY_AUTH_ERROR) {
    process.stderr.write("Authentication required. Run `agy` to sign in.\n")
    process.exit(1)
  }
  process.stdout.write(
    [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

if (process.env.FAKE_AGY_RECORD) {
  const envKeys = Object.keys(process.env).map((k) => k.toUpperCase())
  writeFileSync(
    process.env.FAKE_AGY_RECORD,
    JSON.stringify({
      argv,
      cwd: process.cwd(),
      envKeys,
    }),
  )
}

const cid = "11111111-2222-3333-4444-555555555555"

if (process.env.FAKE_AGY_HANG) {
  process.stdout.write(
    JSON.stringify({
      event: "init",
      conversation_id: cid,
      init: { model: "gemini-4-neon-high", cwd: process.cwd(), tools: [] },
    }) + "\n",
  )
  setInterval(() => {}, 1000)
} else if (process.env.FAKE_AGY_NO_DELTA) {
  const lines = [
    { event: "init", conversation_id: cid, init: { model: "gemini-4-neon-high", cwd: process.cwd(), tools: [] } },
    {
      event: "result",
      result: {
        conversation_id: cid,
        status: "SUCCESS",
        response: "Final response without deltas.",
        num_turns: 1,
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  ]
  process.stdout.write(lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
} else if (process.env.FAKE_AGY_ERROR) {
  const lines = [
    { event: "init", conversation_id: cid, init: { model: "gemini-4-neon-high", cwd: process.cwd(), tools: [] } },
    {
      event: "result",
      result: {
        conversation_id: cid,
        status: "ERROR",
        error: "Rate limit exceeded",
        num_turns: 1,
      },
    },
  ]
  process.stdout.write(lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
} else {
  const lines = [
    {
      event: "init",
      conversation_id: cid,
      init: { model: "gemini-4-neon-high", cwd: process.cwd(), tools: ["read_file", "edit_file"] },
    },
    {
      event: "step_update",
      step_update: {
        conversation_id: cid,
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "Checking ",
      },
    },
    {
      event: "step_update",
      step_update: {
        conversation_id: cid,
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "the pond.",
      },
    },
    {
      event: "step_update",
      step_update: {
        conversation_id: cid,
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        usage: { input_tokens: 40, output_tokens: 12 },
      },
    },
    {
      event: "step_update",
      step_update: {
        conversation_id: cid,
        step_index: 2,
        state: "ACTIVE",
        step_type: "tool_call",
        tool_name: "read_file",
        summary: "Read stories/park_walk.twee",
      },
    },
    {
      event: "step_update",
      step_update: {
        conversation_id: cid,
        step_index: 2,
        state: "DONE",
        step_type: "tool_call",
        tool_name: "read_file",
        output: "Read 42 lines",
      },
    },
    {
      event: "result",
      result: {
        conversation_id: cid,
        status: "SUCCESS",
        response: "Checking the pond.",
        num_turns: 2,
        usage: { input_tokens: 80, output_tokens: 20 },
      },
    },
  ]
  const out = lines.map((l) => JSON.stringify(l)).join("\r\n") + "\r\n"
  process.stdout.write(out.slice(0, 48))
  setTimeout(() => process.stdout.write(out.slice(48)), 20)
}
