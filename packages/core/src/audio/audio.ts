import { readFile } from "node:fs/promises"
import { z } from "zod"
import { safePath } from "../project/safe-path"
import type { Project } from "../project/types"
import { parseProseBlocks } from "../story/blocks"
import { contentPassages } from "../story/model"
import { proseText } from "../story/prose"
import type { Cue, SourceSpan, Story } from "../story/types"

export const AUDIO_KINDS = ["sfx", "vo", "music"] as const
export type AudioKind = (typeof AUDIO_KINDS)[number]

export interface AudioCueEntry {
  /** Project-relative path to the audio asset, e.g. "audio/sfx/door_open.ogg". */
  file: string
  /** Audio category: sound effect, voice-over, or music. */
  kind: AudioKind
  /** Optional playback volume (gain or dB, project-defined). */
  volume?: number
  /** Whether playback loops (typically true for music / ambience). */
  loop?: boolean
  /** Optional freeform note. */
  note?: string
}

export interface AudioManifest {
  cues: Record<string, AudioCueEntry>
}

export interface StoryAudioCue {
  kind: AudioKind
  name: string
  passageId: string
  source: "passage-cue" | "choice-cue" | "prose-cue" | "passage-meta" | "choice-meta"
  span: SourceSpan
}

export const AUDIO_MANIFEST_REL = "audio/cues.json"

const AudioCueEntrySchema = z.object({
  file: z.string().min(1),
  kind: z.enum(AUDIO_KINDS),
  volume: z.number().finite().optional(),
  loop: z.boolean().optional(),
  note: z.string().optional(),
})

const AudioManifestSchema = z.object({
  cues: z.record(z.string(), AudioCueEntrySchema),
})

/**
 * Load and validate optional `audio/cues.json` from a project.
 * Returns `undefined` when the file does not exist. Throws on invalid JSON or schema.
 */
export async function loadAudioManifest(project: Project): Promise<AudioManifest | undefined> {
  const full = safePath(project, AUDIO_MANIFEST_REL)
  let text: string
  try {
    text = await readFile(full, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw err
  }
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""))
  } catch (err) {
    throw new Error(`audio manifest at ${full} is not valid JSON: ${(err as Error).message}`)
  }
  const parsed = AudioManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`audio manifest at ${full} is invalid:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data as AudioManifest
}

const AUDIO_KIND_SET = new Set<string>(AUDIO_KINDS)

function parseAudioCueName(args: string | undefined): string | undefined {
  if (!args) return undefined
  const trimmed = args.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(trimmed)
    return m ? m[1]!.replace(/\\(.)/g, "$1") : undefined
  }
  const first = /^(\S+)/.exec(trimmed)?.[1]
  return first || undefined
}

function cueToAudio(cue: Cue): { kind: AudioKind; name: string } | undefined {
  if (!AUDIO_KIND_SET.has(cue.name)) return undefined
  const name = parseAudioCueName(cue.args)
  if (!name) return undefined
  return { kind: cue.name as AudioKind, name }
}

/**
 * Extract all audio cues referenced by a story:
 * - `@cue sfx <name>`, `@cue vo <name>`, `@cue music <name>` in passage rule blocks, prose blocks, and choices
 * - `@meta music="<name>"` on passages and choices
 */
export function extractStoryAudioCues(story: Story): StoryAudioCue[] {
  const out: StoryAudioCue[] = []
  for (const p of contentPassages(story)) {
    for (const cue of p.cues ?? []) {
      const parsed = cueToAudio(cue)
      if (parsed) out.push({ ...parsed, passageId: p.id, source: "passage-cue", span: p.span })
    }
    if (typeof p.meta?.music === "string" && p.meta.music.trim() !== "") {
      out.push({ kind: "music", name: p.meta.music.trim(), passageId: p.id, source: "passage-meta", span: p.span })
    }
    const blocks = parseProseBlocks(proseText(p.text, { keepCues: true }))
    for (const block of blocks) {
      if (block.kind !== "cue") continue
      const parsed = cueToAudio(block)
      if (parsed) out.push({ ...parsed, passageId: p.id, source: "prose-cue", span: p.span })
    }
    for (const c of p.choices) {
      for (const cue of c.cues ?? []) {
        const parsed = cueToAudio(cue)
        if (parsed) out.push({ ...parsed, passageId: p.id, source: "choice-cue", span: c.span })
      }
      if (typeof c.meta?.music === "string" && c.meta.music.trim() !== "") {
        out.push({ kind: "music", name: c.meta.music.trim(), passageId: p.id, source: "choice-meta", span: c.span })
      }
    }
  }
  return out
}

/** True when `cue` is defined in an `AudioManifest` or a set/list of cue names (matching bare `name` or `kind:name`). */
export function hasAudioCue(
  known: AudioManifest | ReadonlySet<string> | readonly string[],
  cue: Pick<StoryAudioCue, "kind" | "name">,
): boolean {
  const qualified = `${cue.kind}:${cue.name}`
  if (known instanceof Set) {
    return known.has(cue.name) || known.has(qualified)
  }
  if (Array.isArray(known)) {
    return known.includes(cue.name) || known.includes(qualified)
  }
  const manifest = known as AudioManifest
  if (Object.hasOwn(manifest.cues, qualified)) {
    return manifest.cues[qualified]!.kind === cue.kind
  }
  if (Object.hasOwn(manifest.cues, cue.name)) {
    return manifest.cues[cue.name]!.kind === cue.kind
  }
  return false
}
