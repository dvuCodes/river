import type { AssetVariant, ImageBackground } from "@river/core"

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
  background: ImageBackground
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

export function variantAngleDirective(variant: AssetVariant, totalVariants: number): string | undefined {
  if (totalVariants <= 1) return undefined
  return VARIANT_DIRECTIONS[variant]
}

export function assetSystemInstruction(background: ImageBackground): string {
  const bg =
    background === "transparent"
      ? "Render a single isolated game asset with true RGBA alpha transparency. Include no backdrop, ground plane, border, drop frame, or grid behind the subject."
      : background === "opaque"
        ? "Render a complete, cohesive composition filling the canvas."
        : "Choose an isolated subject or full scene based on what the request asks for."
  return `You are a senior game art director creating production-ready game assets. Follow the project style brief closely. ${bg}`
}

export function buildAssetPrompt(ctx: AssetPromptContext): string {
  const sections: string[] = []

  if (ctx.projectName) {
    sections.push(`Project: ${ctx.projectName}`)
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

  const requestLines = ctx.threadMessages
    .map((m) => `${m.by}: ${m.text.trim()}`)
    .filter((line) => line.length > 0)
  if (requestLines.length > 0) {
    sections.push(`Request:\n${requestLines.join("\n")}`)
  }

  if (ctx.revisionReplies && ctx.revisionReplies.length > 0) {
    sections.push(`Requested changes:\n${ctx.revisionReplies.map((r) => `- ${r.trim()}`).join("\n")}`)
  }

  if (ctx.background === "transparent") {
    sections.push(
      "Output requirement: render one clean isolated subject on a fully transparent RGBA alpha channel with crisp edges and no environment behind it.",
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
