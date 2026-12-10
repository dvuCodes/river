/**
 * The in-app agent contract. The desktop app depends only on this file and on `startAgentTurn`.
 *
 * Modes:
 * - "story":     drafts and edits passages. Each story write asks the user first.
 * - "plan":      READ-ONLY on game files. Answers a review thread with a ChangePlan (draft).
 * - "implement": runs an APPROVED ChangePlan. It can edit only the files the plan names
 *                (core `assertEditAllowed`), then capture the plan's shots again.
 * - "build":     full game authoring mode. Can edit stories, files inside manifest.editable,
 *                state schema, river.json safe keys, brief, export stories, capture frames,
 *                and use Asset Studio. Every mutating call asks the user first with a diff.
 * - "concept":   a concept job's turn, run in the job's worktree. It can write only in
 *                concepts/<conceptId>/ (draw.gd, or options draw_a.gd..draw_e.gd). Nothing runs them here.
 * - "writer":    a writing job's turn, run in the job's worktree. It writes takes (A/B/C versions of passages) only
 *                as .river/writing/<writingId>/take_<v>.json; nothing touches the story until the user accepts a take.
 *
 * Every "story", "implement", and "build" turn starts with a git checkpoint of the game repo.
 */

export type AgentMode = "story" | "plan" | "implement" | "build" | "concept" | "writer"

/** Models River knows by name. Any other id that passes isValidModel is accepted too (a newer model, a custom one). */
export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"] as const
export const GEMINI_MODELS = ["gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen", "gemini-3.8-flash"] as const
export const ANTIGRAVITY_MODELS = [
  "gemini-4-neon-high",
  "gemini-4-neon-xhigh",
  "gemini-4-neon-medium",
  "gemini-4-neon-low",
  "gemini-4-carbon-high",
  "gemini-4-hydrogen-high",
  "claude-opus-5-5-high",
  "claude-sonnet-5-5-high",
] as const
export const KNOWN_MODELS = CLAUDE_MODELS

export const DEFAULT_MODEL = "claude-opus-5-5"
export const DEFAULT_GEMINI_MODEL = "gemini-4-neon"
export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-neon-high"

export type ThinkingLevel = "low" | "medium" | "high" | "xhigh"

/**
 * A model id as the backends take it: starts with a letter or digit (never "-", which the claude CLI would read as a
 * flag), then letters, digits and . _ : - only. No whitespace or shell characters. At most 100 characters.
 */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/

export function isValidModel(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID.test(value)
}

/** A model id (see KNOWN_MODELS, isValidModel). */
export type AgentModel = string

/**
 * Who runs the model:
 * - "api-key":     the Agent SDK with an Anthropic API key the app passes in.
 * - "claude-code": the user's own installed `claude` CLI, signed in with their own account.
 *                  River never sees or stores that sign-in; it only starts the CLI.
 * - "gemini-api":  Google Gemini Interactions API with a Gemini API key and River MCP tools.
 * - "gemini-cli":      the user's own installed `gemini` CLI, signed in with their Google AI Pro/Ultra account.
 *                      River never reads or stores OAuth tokens; it only starts the CLI.
 * - "antigravity-cli": the user's own installed `agy` (Antigravity) CLI, signed in with their own account.
 *                      River never reads or stores credentials; it only starts the CLI.
 */
export type AgentBackend = "api-key" | "claude-code" | "gemini-api" | "gemini-cli" | "antigravity-cli"

export interface ActiveContext {
  stage?: string
  selectedPassageId?: string
  activeShotId?: string
  selectedAsset?: string
  lintSummary?: string
}

export interface AgentTurnRequest {
  /** Absolute path of the game repo (the folder with river.json). */
  root: string
  mode: AgentMode
  model: AgentModel
  prompt: string
  /** Story file the user has open, relative to root. */
  storyFile?: string
  /** Review thread to answer (mode "plan"). */
  threadId?: string
  /** Approved plan to run (mode "implement"). Required in that mode. */
  planId?: string
  /** The concept folder the turn writes in, concepts/<conceptId>/ (mode "concept"). Required in that mode. */
  conceptId?: string
  /** Continue an earlier conversation. */
  sessionId?: string
  /** The writing job the turn writes takes for (mode "writer"). Required in that mode; matches WRITING_ID. */
  writingId?: string
  /** The project brief (.river/brief.md), added to the system prompt. */
  brief?: string
  /** The narrative voice bible (.river/voice.md), added to the system prompt beside the brief. */
  voice?: string
  backend: AgentBackend
  /** ANTHROPIC_API_KEY for the "api-key" backend. The app passes it in; the agent never reads it from disk. */
  apiKey?: string
  /** The `claude` executable for the "claude-code" backend. Default: `claude` found on PATH. */
  claudePath?: string
  /** GEMINI_API_KEY for the "gemini-api" backend. The app passes it in; the agent never reads it from disk. */
  geminiApiKey?: string
  /** The `gemini` executable for the "gemini-cli" backend. Default: `gemini` found on PATH. */
  geminiPath?: string
  /** Optional Google Cloud project ID forwarded to the "gemini-cli" backend. */
  googleCloudProject?: string
  /** The `agy` executable for the "antigravity-cli" backend. Default: `agy` found on PATH. */
  agyPath?: string
  /** Optional base URL override for the "gemini-api" backend. Default: https://generativelanguage.googleapis.com. */
  geminiBaseUrl?: string
  /** Thinking depth for reasoning-capable backends (e.g. "gemini-api"). Default: "high". */
  thinkingLevel?: ThinkingLevel
  /** Live UI context attached to the prompt so the agent knows what the user is looking at. */
  activeContext?: ActiveContext
}

/** What River shows about the user's Gemini CLI install. Never reads or stores OAuth tokens. */
export interface GeminiCliStatus {
  installed: boolean
  version?: string
  loggedIn: boolean
  models?: string[]
  error?: string
}

/** What River shows about the user's Antigravity CLI (`agy`) install. Never reads or stores credentials. */
export interface AntigravityCliStatus {
  installed: boolean
  loggedIn: boolean
  models?: { id: string; label: string }[]
  error?: string
}

/** What River shows about the user's Claude Code install. Never email, org or token fields. */
export interface ClaudeCodeStatus {
  installed: boolean
  version?: string
  loggedIn: boolean
  /** e.g. "claude.ai", "api_key", "none". */
  authMethod?: string
  /** e.g. "max", "pro". */
  subscriptionType?: string
  error?: string
}

/** A request for the user to approve one tool call. */
export interface PermissionRequest {
  id: string
  /** MCP tool name without the server prefix, e.g. "story_write_passage". */
  tool: string
  /** One line for the approval card. */
  summary: string
  /** Unified diff of the change, when the tool writes a file. */
  diff?: string
  input: Record<string, unknown>
}

export type PermissionDecision =
  | { behavior: "allow" }
  | { behavior: "deny"; message: string }

export type AgentEvent =
  | { type: "session"; sessionId: string; checkpointRef?: string }
  | { type: "text"; text: string }
  /** A piece of assistant text as the model streams it. The whole block still arrives as one "text" event after. */
  | { type: "text-delta"; text: string }
  | { type: "tool"; tool: string; summary: string }
  | { type: "tool-result"; tool: string; ok: boolean; summary: string }
  | { type: "plan-saved"; planId: string }
  | { type: "capture"; shotId: string; files: string[] }
  | { type: "done"; costUsd?: number; turns?: number }
  | { type: "error"; message: string }

export interface AgentTurnHandlers {
  onEvent(event: AgentEvent): void
  /** Called for every mutating tool. The turn waits for the answer. */
  onPermission(request: PermissionRequest): Promise<PermissionDecision>
  /** Abort the turn. */
  signal?: AbortSignal
}

/**
 * The River MCP tools. Server name "river"; full names are "mcp__river__<name>".
 * Read-only tools never ask. Mutating tools always ask through onPermission.
 */
export const READ_TOOLS = [
  "project_info",
  "story_list",
  "story_read",
  "story_lint",
  "story_paths",
  "playtest_run",
  "frames_list",
  "review_list",
  "plan_list",
  "plan_read",
  "board_read",
  "marks_open",
  "brief_read",
  "card_read",
  "mark_read",
  "card_view",
  "voice_read",
  "story_outline",
  "story_read_passage",
  "story_search",
  "story_sample_transcripts",
  "story_pacing",
  "story_simulate",
  "asset_studio_list",
  "audio_providers",
  "scene_inspect",
  "game_check",
] as const

export const WRITE_TOOLS = [
  "story_write_passage",
  "story_add_passage",
  "review_reply",
  "plan_save",
  "implement_edit",
  "plan_mark_implemented",
  "frames_capture",
  "game_export",
  "concept_write",
  "mark_claim",
  "mark_reply",
  "board_add_note",
  "board_add_card",
  "board_connect",
  "board_place_row",
  "board_update_note",
  "board_remove_card",
  "concept_request",
  "story_rename_passage",
  "story_delete_passage",
  "story_batch_edit",
  "voice_note",
  "writing_request",
  "writing_write",
  "asset_request",
  "asset_studio_generate",
  "asset_studio_edit_svg",
  "asset_studio_save",
  "file_create",
  "file_edit",
  "file_delete",
  "state_schema_edit",
  "manifest_edit",
  "story_create",
  "brief_edit",
  "audio_generate",
  "runtime_probe",
] as const

export type RiverToolName = (typeof READ_TOOLS)[number] | (typeof WRITE_TOOLS)[number]

/**
 * Which tools each mode can see. Built-in SDK tools allowed in every mode: Read, Glob, Grep (inside root).
 * The board write tools, concept_request and writing_request are for agents working the board from outside (Claude
 * Code with river-mcp); no mode has them, a job's runner lays its own answer out, and no job starts another.
 */
export const MODE_TOOLS: Record<AgentMode, readonly RiverToolName[]> = {
  story: [...READ_TOOLS, "story_write_passage", "story_add_passage", "story_rename_passage", "story_delete_passage", "story_batch_edit", "voice_note", "game_export"],
  plan: [...READ_TOOLS, "review_reply", "plan_save"],
  implement: [...READ_TOOLS, "implement_edit", "frames_capture", "runtime_probe", "plan_mark_implemented", "review_reply", "game_export"],
  build: [
    ...READ_TOOLS,
    "story_write_passage",
    "story_add_passage",
    "story_rename_passage",
    "story_delete_passage",
    "story_batch_edit",
    "voice_note",
    "file_create",
    "file_edit",
    "file_delete",
    "state_schema_edit",
    "manifest_edit",
    "story_create",
    "brief_edit",
    "game_export",
    "frames_capture",
    "runtime_probe",
    "asset_studio_generate",
    "asset_studio_edit_svg",
    "asset_studio_save",
    "audio_generate",
  ],
  concept: [...READ_TOOLS, "concept_write"],
  writer: [...READ_TOOLS, "writing_write"],
}

/**
 * Tools that never ask, even though they write: plan_save writes only a draft plan file under .river/plans;
 * concept_write writes only in the job's own folder in its worktree, and nothing runs what it writes
 * until the user approves the exact bytes; writing_write writes only a take file in the writing job's worktree,
 * and nothing changes the story until the user accepts a take.
 */
export const AUTO_ALLOWED_WRITES: readonly RiverToolName[] = ["plan_save", "concept_write", "writing_write"]

/** A writing job id, as the writer turn and river-mcp's --writing take it. */
export const WRITING_ID = /^[A-Za-z0-9_-]{1,64}$/
