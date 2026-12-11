import type {
  AssetCategory,
  AssetColorFontControl,
  AssetOutputFormat,
  AssetSceneEffects,
  AssetVariant,
  ImageBackground,
} from "@river/core"

export interface AssetPromptReference {
  index: number
  description: string
}

export interface AssetPromptContext {
  projectName?: string
  brief?: string
  stylePrompt?: string
  threadMessages: readonly { by: string; text: string }[]
  anchoredContext: readonly string[]
  references: readonly AssetPromptReference[]
  /** 1-based index into `references` when Image 1 (or another slot) is the canonical project style key. */
  styleKeyRefIndex?: number
  background: ImageBackground
  category?: AssetCategory
  format?: AssetOutputFormat
  svgLayers?: boolean
  colorFont?: AssetColorFontControl
  sceneEffects?: AssetSceneEffects
  isFollowUpTurn?: boolean
  revisionReplies?: readonly string[]
  variant?: AssetVariant
  totalVariants?: number
}

const BRIEF_CAP = 4000

const VARIANT_DIRECTIONS: Record<AssetVariant, string> = {
  a: "Option A: canonical silhouette, balanced proportions, and clearest baseline read.",
  b: "Option B: bolder shape language and stronger focal contrast while keeping the subject recognizable.",
  c: "Option C: distinct alternative silhouette or accent detail for design comparison.",
  d: "Option D: simplified iconic composition focused on strong read at smaller sizes.",
  e: "Option E: expressive stylized interpretation with lively surface detail.",
}

export const ASSET_CATEGORY_DIRECTIVES: Record<AssetCategory, string> = {
  sprite:
    "Create a single game-ready character or unit sprite with crisp silhouette readability, consistent outline weight, and clean framing.",
  "sprite-sheet":
    "Create a structured game sprite sheet (evenly spaced poses, frames, or categorized rows) with consistent character scale, palette, outline weight, and lighting across every cell.",
  tileset:
    "Create a modular game tileset (platforms, walls, corners, pipes, doors, and trim) aligned to an even tile grid with snap-friendly edges and cohesive surface texture.",
  prop:
    "Create a clean interactive game prop or pickup (terminal, crate, barrel, weapon, gate, or collectible) readable at game scale.",
  backdrop:
    "Create an atmospheric game backdrop or parallax environment layer with strong depth separation and readable silhouettes.",
  fx:
    "Create crisp game visual effects (projectiles, explosions, sparks, shields, or lightning) with clean alpha glow falloff and clear motion read.",
  ui:
    "Create crisp game UI / HUD elements (icons, health bars, badges, panels, or frames) with high contrast and legible lettering.",
}

export function variantAngleDirective(variant: AssetVariant, totalVariants: number): string | undefined {
  if (totalVariants <= 1) return undefined
  return VARIANT_DIRECTIONS[variant]
}

export function assetSystemInstruction(
  background: ImageBackground,
  opts?: { svgLayers?: boolean; category?: AssetCategory },
): string {
  const parts: string[] = [
    "You are a senior game art director creating production-ready game assets. Follow the project style brief and structured controls closely.",
  ]
  if (background === "transparent") {
    parts.push(
      opts?.svgLayers
        ? "Render on a fully transparent SVG canvas with no opaque backdrop rectangle, border, or grid behind the subject."
        : "Render a single isolated game asset with true RGBA alpha transparency. Include no backdrop, ground plane, border, drop frame, or grid behind the subject.",
    )
  } else if (background === "opaque") {
    parts.push("Render a complete, cohesive composition filling the canvas.")
  } else {
    parts.push("Choose an isolated subject or full scene based on what the request asks for.")
  }
  if (opts?.svgLayers) {
    parts.push(
      'Output clean, editable layered SVG markup organized into semantic top-level <g id="..."> layers (such as shadows, base, details, fx, labels) and preserve any lettering as live <text> elements rather than outlined paths.',
    )
  }
  return parts.join(" ")
}

export function buildAssetPrompt(ctx: AssetPromptContext): string {
  const sections: string[] = []

  if (ctx.projectName) {
    sections.push(`Project: ${ctx.projectName}`)
  }
  if (ctx.category) {
    sections.push(`Asset category (${ctx.category}):\n${ASSET_CATEGORY_DIRECTIVES[ctx.category]}`)
  }
  if (ctx.stylePrompt?.trim()) {
    sections.push(`Project art direction:\n${ctx.stylePrompt.trim()}`)
  }
  if (ctx.brief?.trim()) {
    const trimmed = ctx.brief.trim()
    const clipped = trimmed.length > BRIEF_CAP ? `${trimmed.slice(0, BRIEF_CAP - 1)}…` : trimmed
    sections.push(`Project brief (.river/brief.md):\n${clipped}`)
  }
  if (ctx.anchoredContext.length > 0) {
    sections.push(`Board context:\n${ctx.anchoredContext.map((line) => `- ${line}`).join("\n")}`)
  }
  if (ctx.references.length > 0) {
    sections.push(
      `Attached reference images:\n${ctx.references.map((r) => `- Image ${r.index}: ${r.description}`).join("\n")}`,
    )
  }
  if (ctx.styleKeyRefIndex !== undefined) {
    sections.push(
      `Style key lock:\nMatch the exact visual identity, color mood, brushwork, line weight, and rendering texture of Image ${ctx.styleKeyRefIndex} (the project style key) without copying its subject composition.`,
    )
  }

  const requestLines = ctx.threadMessages
    .map((m) => `${m.by}: ${m.text.trim()}`)
    .filter((line) => line.length > 0)
  if (requestLines.length > 0) {
    sections.push(`Request:\n${requestLines.join("\n")}`)
  }

  if (ctx.isFollowUpTurn) {
    sections.push(
      "Multi-turn edit consistency:\nPreserve the established subject identity, proportions, pose framing, outline weight, palette, and all unchanged details from the previous turn. Apply ONLY the requested modification cleanly without layout drift.",
    )
  }

  if (ctx.revisionReplies && ctx.revisionReplies.length > 0) {
    sections.push(`Requested changes:\n${ctx.revisionReplies.map((r) => `- ${r.trim()}`).join("\n")}`)
  }

  const colorFontLines: string[] = []
  if (ctx.colorFont?.palette && ctx.colorFont.palette.length > 0) {
    colorFontLines.push(`- Exact HEX palette: ${ctx.colorFont.palette.join(", ")}`)
  }
  if (ctx.colorFont?.outlineColor?.trim()) {
    colorFontLines.push(`- Outline / ink HEX color: ${ctx.colorFont.outlineColor.trim()}`)
  }
  if (ctx.colorFont?.fontFamily?.trim()) {
    colorFontLines.push(`- Target font family: ${ctx.colorFont.fontFamily.trim()}`)
  }
  if (ctx.colorFont?.typographyStyle?.trim()) {
    colorFontLines.push(`- Typography treatment: ${ctx.colorFont.typographyStyle.trim()}`)
  }
  if (colorFontLines.length > 0) {
    sections.push(`Color & font control:\n${colorFontLines.join("\n")}`)
  }

  const fxLines: string[] = []
  if (ctx.sceneEffects?.lighting && ctx.sceneEffects.lighting !== "neutral") {
    fxLines.push(`- Lighting: ${ctx.sceneEffects.lighting}`)
  }
  if (ctx.sceneEffects?.shadows && ctx.sceneEffects.shadows !== "none") {
    fxLines.push(`- Adaptive dynamic shadows: ${ctx.sceneEffects.shadows} (recast shadows naturally with the light direction)`)
  }
  if (ctx.sceneEffects?.reflections && ctx.sceneEffects.reflections !== "none") {
    fxLines.push(`- Adaptive reflections: ${ctx.sceneEffects.reflections} surface reflections reacting to the surrounding scene`)
  }
  if (ctx.sceneEffects?.surfaceConformance) {
    fxLines.push("- Surface conformance: conform decals, emblems, markings, and surface graphics naturally to curved or textured 3D geometry")
  }
  if (ctx.sceneEffects?.atmosphere?.trim()) {
    fxLines.push(`- Atmospheric effect: ${ctx.sceneEffects.atmosphere.trim()}`)
  }
  if (fxLines.length > 0) {
    sections.push(`Adaptive scene effects:\n${fxLines.join("\n")}`)
  }

  if (ctx.svgLayers || ctx.format === "svg") {
    sections.push(
      'Editable SVG layer structure:\nReturn structured SVG with semantically named top-level <g id="..."> groups (e.g. shadows, body, gear, fx, labels) and live editable <text> nodes for any labels or UI copy.',
    )
  }

  if (ctx.background === "transparent") {
    sections.push(
      ctx.svgLayers || ctx.format === "svg"
        ? "Output requirement: keep the SVG root transparent with no filled backdrop rectangle behind the subject."
        : "Output requirement: render one clean isolated subject on a fully transparent RGBA alpha channel with crisp edges and no environment behind it.",
    )
  }

  if (ctx.variant && ctx.totalVariants && ctx.totalVariants > 1) {
    const cue = variantAngleDirective(ctx.variant, ctx.totalVariants)
    if (cue) sections.push(`Variation direction:\n${cue}`)
  }

  return sections.join("\n\n")
}

export function captionFromPrompt(prompt: string, max = 96): string {
  const flat = prompt.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
