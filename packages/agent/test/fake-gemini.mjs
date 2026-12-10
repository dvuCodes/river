#!/usr/bin/env node
// A stand-in for the `gemini` CLI in tests. It never talks to a model or reads OAuth tokens.
// - `--version` -> "1.4.2 (Gemini CLI)"
// - `-p ...`    -> records argv/cwd/env/temp-configs to FAKE_GEMINI_RECORD, then prints
//                  stream-json JSONL events (init, message deltas, tool_use, tool_result, result).
import { existsSync, readFileSync, writeFileSync } from "node:fs"

const argv = process.argv.slice(2)

if (argv[0] === "--version") {
  process.stdout.write("1.4.2 (Gemini CLI)\n")
  process.exit(0)
}

if (process.env.FAKE_GEMINI_RECORD) {
  const envKeys = Object.keys(process.env).map((k) => k.toUpperCase())
  const settingsPath = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
  const systemMdPath = process.env.GEMINI_SYSTEM_MD
  writeFileSync(
    process.env.FAKE_GEMINI_RECORD,
    JSON.stringify({
      argv,
      cwd: process.cwd(),
      envKeys,
      googleCloudProject: process.env.GOOGLE_CLOUD_PROJECT,
      googleCloudProjectId: process.env.GOOGLE_CLOUD_PROJECT_ID,
      settingsPath,
      settingsContent: settingsPath && existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : undefined,
      systemMdPath,
      systemMdContent: systemMdPath && existsSync(systemMdPath) ? readFileSync(systemMdPath, "utf8") : undefined,
    }),
  )
}

if (process.env.FAKE_GEMINI_HANG) {
  process.stdout.write(JSON.stringify({ type: "init", session_id: "gem-hang-1", model: "gemini-4-neon" }) + "\n")
  setInterval(() => {}, 1000)
} else {
  const sid = "gem-session-1"
  const lines = [
    { type: "init", session_id: sid, model: "gemini-4-neon" },
    { type: "message", role: "assistant", content: "Inspecting ", delta: true },
    { type: "message", role: "assistant", content: "the story.", delta: true },
    {
      type: "tool_use",
      tool_id: "call_lint_1",
      tool_name: "mcp__river__story_lint",
      parameters: { file: "stories/park_walk.twee" },
    },
    {
      type: "tool_result",
      tool_id: "call_lint_1",
      status: "success",
      output: "0 errors, 1 warning in 8 passages\ndetails",
    },
    { type: "message", role: "assistant", content: "All clean except one warning." },
    { type: "result", status: "success", stats: { turns: 2 }, session_id: sid },
  ]
  const out = lines.map((l) => JSON.stringify(l)).join("\r\n") + "\r\n"
  process.stdout.write(out.slice(0, 42))
  setTimeout(() => process.stdout.write(out.slice(42)), 20)
}
