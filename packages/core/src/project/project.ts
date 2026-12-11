import { existsSync, realpathSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import { z } from "zod"
import {
  ASSET_CATEGORIES,
  ASSET_OUTPUT_FORMATS,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_SIZES,
  SCENE_LIGHTING_MODES,
  SCENE_REFLECTION_MODES,
  SCENE_SHADOW_MODES,
} from "../assets/assets"
import { PIXEL_SNAP_SAMPLE_MODES } from "../assets/pixel-snap"
import type { Project, RiverManifest } from "./types"
import { safePath } from "./safe-path"
import type { Diagnostic, StateSchema, Story } from "../story/types"
import { parseTwee3, writeTwee3 } from "../formats/twee3"

export { safePath } from "./safe-path"

export const DEFAULT_EDITABLE = ["data/**", "tools/shots/**"]

const ShotSchema = z.object({
  id: z.string().min(1),
  scene: z.string(),
  setup: z.string().optional(),
  count: z.number().int().min(1),
  ticks: z.number().int().min(0).optional(),
  note: z.string().optional(),
  timeoutS: z.number().positive().optional(),
})

const budget = z.number().int().positive().optional()
const CopyBudgetSchema = z.object({
  titleChars: budget,
  bodyChars: budget,
  bodyLines: budget,
  choiceLabelChars: budget,
  hintChars: budget,
})

const IMAGE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const SceneEffectsSchema = z.object({
  lighting: z.enum(SCENE_LIGHTING_MODES).optional(),
  shadows: z.enum(SCENE_SHADOW_MODES).optional(),
  reflections: z.enum(SCENE_REFLECTION_MODES).optional(),
  surfaceConformance: z.boolean().optional(),
  atmosphere: z.string().max(200).optional(),
})
const PixelSnapSchema = z.object({
  cellSize: z.number().positive().max(128).optional(),
  targetWidth: z.number().int().positive().max(8192).optional(),
  targetHeight: z.number().int().positive().max(8192).optional(),
  sampleMode: z.enum(PIXEL_SNAP_SAMPLE_MODES).optional(),
  palette: z.array(z.string().regex(HEX_COLOR_RE)).max(64).optional(),
  alphaThreshold: z.number().int().min(0).max(255).optional(),
  upscaleToSource: z.boolean().optional(),
})
const ImageGenSchema = z.object({
  provider: z.string().min(1).max(40).optional(),
  model: z.string().regex(IMAGE_MODEL_ID).optional(),
  assetsDir: z.string().min(1).optional(),
  aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).optional(),
  size: z.enum(IMAGE_SIZES).optional(),
  background: z.enum(IMAGE_BACKGROUNDS).optional(),
  format: z.enum(ASSET_OUTPUT_FORMATS).optional(),
  category: z.enum(ASSET_CATEGORIES).optional(),
  count: z.number().int().min(1).max(5).optional(),
  stylePrompt: z.string().max(4000).optional(),
  styleKey: z.string().min(1).max(300).optional(),
  palette: z.array(z.string().regex(HEX_COLOR_RE)).max(64).optional(),
  outlineColor: z.string().regex(HEX_COLOR_RE).optional(),
  fontFamily: z.string().max(100).optional(),
  typographyStyle: z.string().max(200).optional(),
  sceneEffects: SceneEffectsSchema.optional(),
  pixelSnap: PixelSnapSchema.optional(),
})

const ManifestSchema = z.object({
  name: z.string(),
  engine: z.string(),
  stories: z.string(),
  state: z.string(),
  export: z.string(),
  adapter: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  shots: z.array(ShotSchema).default([]),
  editable: z.array(z.string()).default(DEFAULT_EDITABLE),
  checkData: z.string().min(1).optional(),
  copyBudgets: z.record(z.string(), CopyBudgetSchema).optional(),
  imageGen: ImageGenSchema.optional(),
})

const engine = z.boolean().optional()
const VarDeclSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("number"), min: z.number().optional(), max: z.number().optional(), initial: z.number().optional(), engine }),
  z.object({ type: z.literal("int"), min: z.number().int().optional(), max: z.number().int().optional(), initial: z.number().int().optional(), engine }),
  z.object({ type: z.literal("bool"), initial: z.boolean().optional(), engine }),
  z.object({ type: z.literal("enum"), values: z.array(z.string()).min(1), initial: z.string().optional(), engine }),
  z.object({ type: z.literal("string"), initial: z.string().optional(), engine }),
  z.object({ type: z.literal("set"), initial: z.array(z.string()).optional(), engine }),
])

const StateSchemaSchema = z.record(z.string(), VarDeclSchema)

async function readJson(path: string, what: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (e) {
    throw new Error(`cannot read ${what} at ${path}: ${(e as Error).message}`)
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ""))
  } catch (e) {
    throw new Error(`${what} at ${path} is not valid JSON: ${(e as Error).message}`)
  }
}

const WANT = "River wants the game's root folder, the one that holds river.json"

/** Read and validate <root>/river.json. Applies defaults (editable globs). */
export async function loadProject(root: string): Promise<Project> {
  const want = resolve(root)
  if (!existsSync(want)) throw new Error(`no folder at ${want}. ${WANT}`)
  const abs = realpathSync(want)
  const path = join(abs, "river.json")
  if (!existsSync(path)) {
    let up = dirname(abs)
    while (up !== dirname(up) && !existsSync(join(up, "river.json"))) up = dirname(up)
    const near = existsSync(join(up, "river.json")) ? ` (${up} has one)` : ""
    throw new Error(`no river.json in ${abs}${near}. ${WANT}`)
  }
  const parsed = ManifestSchema.safeParse(await readJson(path, "river.json"))
  if (!parsed.success) throw new Error(`river.json at ${path} is invalid:\n${z.prettifyError(parsed.error)}`)
  const manifest: RiverManifest = parsed.data
  return { root: abs, manifest }
}

export async function loadSchema(project: Project): Promise<StateSchema> {
  const path = safePath(project, project.manifest.state)
  const parsed = StateSchemaSchema.safeParse(await readJson(path, "state schema"))
  if (!parsed.success) throw new Error(`state schema at ${path} is invalid:\n${z.prettifyError(parsed.error)}`)
  return parsed.data as StateSchema
}

/** Story files (.twee, .tw) under manifest.stories, relative to the root with forward slashes, sorted. */
export async function listStories(project: Project): Promise<string[]> {
  const dir = safePath(project, project.manifest.stories)
  const root = realpathSync(project.root)
  const out: string[] = []
  const walk = async (d: string) => {
    let entries
    try {
      entries = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (/\.(twee|tw)$/i.test(e.name)) out.push(relative(root, p).split(sep).join("/"))
    }
  }
  await walk(dir)
  return out.sort()
}

function toRel(project: Project, rel: string): string {
  const full = safePath(project, rel)
  return relative(realpathSync(project.root), full).split(sep).join("/")
}

export async function loadStory(project: Project, rel: string): Promise<{ story: Story; diagnostics: Diagnostic[] }> {
  const full = safePath(project, rel)
  const text = await readFile(full, "utf8")
  return parseTwee3(text, toRel(project, rel))
}

/** Write the story file. Throws if rel is outside the root. */
export async function saveStory(project: Project, rel: string, story: Story): Promise<void> {
  const full = safePath(project, rel)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, writeTwee3(story), "utf8")
}
