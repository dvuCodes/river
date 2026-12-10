import { parseProseBlocks } from "./blocks"
import { contentPassages } from "./model"
import { proseText } from "./prose"
import { templateRefs } from "./template"
import type { Cond, Cue, Effect, StateSchema, Story } from "./types"

export type BindingCueKind = "sfx" | "vo" | "music" | "other"

export interface PassageBindingCue {
  kind: BindingCueKind
  name: string
  args?: string
}

export interface PassageBindingInfo {
  passageId: string
  shot?: string
  cues: PassageBindingCue[]
  engineVars: string[]
}

const AUDIO_KINDS = new Set<string>(["sfx", "vo", "music"])

function parseAudioCueArgs(args: string | undefined): { name?: string; rest?: string } {
  if (!args) return {}
  const trimmed = args.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"(?:\s+([\s\S]*))?$/.exec(trimmed)
    if (!m) return { name: trimmed }
    const name = m[1]!.replace(/\\(.)/g, "$1")
    const rest = m[2]?.trim()
    return rest ? { name, rest } : { name }
  }
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!m) return {}
  const name = m[1]!
  const rest = m[2]?.trim()
  return rest ? { name, rest } : { name }
}

function classifyCue(cue: Cue): PassageBindingCue {
  if (AUDIO_KINDS.has(cue.name)) {
    const kind = cue.name as "sfx" | "vo" | "music"
    const { name, rest } = parseAudioCueArgs(cue.args)
    if (!name) return { kind, name: cue.name }
    return rest ? { kind, name, args: rest } : { kind, name }
  }
  const args = cue.args?.trim()
  return args ? { kind: "other", name: cue.name, args } : { kind: "other", name: cue.name }
}

function collectCondVars(cond: Cond, schema: StateSchema, out: Set<string>): void {
  switch (cond.kind) {
    case "and":
    case "or":
      for (const term of cond.terms) collectCondVars(term, schema, out)
      return
    case "not":
      collectCondVars(cond.term, schema, out)
      return
    case "visit":
      return
    case "has":
      out.add(cond.variable)
      return
    case "cmp": {
      out.add(cond.variable)
      const decl = schema[cond.variable]
      if (
        typeof cond.value === "string" &&
        (decl?.type === "number" || decl?.type === "int") &&
        Object.hasOwn(schema, cond.value)
      ) {
        out.add(cond.value)
      }
      return
    }
  }
}

function collectEffectVars(effects: readonly Effect[], out: Set<string>): void {
  for (const e of effects) out.add(e.variable)
}

function collectTemplateVars(text: string, schema: StateSchema, out: Set<string>): void {
  const refs = templateRefs(text)
  for (const v of refs.variables) out.add(v)
  for (const c of refs.conds) collectCondVars(c, schema, out)
}

/**
 * Extract engine-facing bindings for every content passage in `story`:
 * - `@shot` binding
 * - `@cue` directives (passage rule block, inline prose cues, choice cues) and `@meta music="..."`
 * - `engine: true` schema variables read or modified in passage/choice `@when`, `@set`, `@cost`, or inline templates.
 */
export function extractPassageBindings(story: Story, schema: StateSchema): Record<string, PassageBindingInfo> {
  const engineVarSet = new Set(
    Object.entries(schema)
      .filter(([, decl]) => decl.engine === true)
      .map(([name]) => name),
  )

  const out: Record<string, PassageBindingInfo> = {}

  for (const p of contentPassages(story)) {
    const cues: PassageBindingCue[] = []
    const seenCues = new Set<string>()
    const addCue = (cue: PassageBindingCue) => {
      const key = `${cue.kind}\0${cue.name}\0${cue.args ?? ""}`
      if (seenCues.has(key)) return
      seenCues.add(key)
      cues.push(cue)
    }

    for (const cue of p.cues ?? []) addCue(classifyCue(cue))
    if (typeof p.meta?.music === "string" && p.meta.music.trim() !== "") {
      addCue({ kind: "music", name: p.meta.music.trim() })
    }
    for (const block of parseProseBlocks(proseText(p.text, { keepCues: true }))) {
      if (block.kind === "cue") addCue(classifyCue(block))
    }

    const referencedVars = new Set<string>()
    if (p.when) collectCondVars(p.when, schema, referencedVars)
    collectEffectVars(p.onEnter, referencedVars)
    collectTemplateVars(proseText(p.text), schema, referencedVars)

    for (const c of p.choices) {
      for (const cue of c.cues ?? []) addCue(classifyCue(cue))
      if (typeof c.meta?.music === "string" && c.meta.music.trim() !== "") {
        addCue({ kind: "music", name: c.meta.music.trim() })
      }
      if (c.when) collectCondVars(c.when, schema, referencedVars)
      collectEffectVars(c.cost, referencedVars)
      collectEffectVars(c.set, referencedVars)
      collectTemplateVars(c.label, schema, referencedVars)
      if (c.hint) collectTemplateVars(c.hint, schema, referencedVars)
    }

    const engineVars = [...referencedVars].filter((v) => engineVarSet.has(v)).sort()

    const info: PassageBindingInfo = {
      passageId: p.id,
      cues,
      engineVars,
    }
    if (p.shot) info.shot = p.shot

    out[p.id] = info
  }

  return out
}
