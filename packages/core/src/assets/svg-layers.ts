/**
 * Pure SVG sanitization, layer/text inspection, and zero-roundtrip editing for Nano Banana 3 layered SVG assets.
 * No Node built-in imports so both Node backends and browser/renderer tooling can share the same logic.
 */

export interface SvgLayerInfo {
  id: string
  label: string
  visible: boolean
  elementCount: number
  colors: string[]
}

export interface SvgTextNodeInfo {
  index: number
  id?: string
  text: string
  fontFamily?: string
  fill?: string
  fontSize?: string
}

export interface SvgDocumentInfo {
  width: number
  height: number
  viewBox: string
  layers: SvgLayerInfo[]
  texts: SvgTextNodeInfo[]
  colors: string[]
}

export interface SvgTextPatch {
  text?: string
  fontFamily?: string
  fill?: string
  fontSize?: string
}

export interface SvgLayerEdits {
  /** Map of layer id -> visible boolean (false hides via display="none"). */
  layerVisibility?: Record<string, boolean>
  /** Explicit top-level layer id ordering (bottom-to-top in SVG paint order). */
  layerOrder?: string[]
  /** Exact HEX color replacements across the SVG, e.g. { "#00f5d4": "#ff3b5c" }. */
  colorMap?: Record<string, string>
  /** Live <text> edits keyed by SvgTextNodeInfo.index. */
  textEdits?: Record<number, SvgTextPatch>
}

const DANGEROUS_PAIRED = /<\s*(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi
const DANGEROUS_SELF_CLOSING = /<\s*(script|foreignObject|iframe|object|embed)\b[^>]*\/?>/gi
const DANGEROUS_ANIM_HREF = /<\s*(?:animate|set)\b[^>]*attributeName\s*=\s*(?:"(?:xlink:href|href|on[a-z]+)"|'(?:xlink:href|href|on[a-z]+)'|(?:xlink:href|href|on[a-z]+))[^>]*\/?>/gi
const EVENT_ATTR = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const UNSAFE_URI = /\b(xlink:href|href|src)\s*=\s*(?:(["'])\s*(?:javascript:|vbscript:|data\s*:\s*(?:text\/html|image\/svg\+xml))[^"']*\2|(?:javascript:|vbscript:|data\s*:\s*(?:text\/html|image\/svg\+xml))[^\s>]*)/gi
const UNSAFE_STYLE_EXPR = /(?:@import\b[^;]*;?|url\(\s*['"]?\s*(?:javascript:|vbscript:|data\s*:\s*text\/html)[^)]*\)|expression\s*\([^)]*\))/gi
const HEX_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi

function normHex(hex: string): string {
  const t = hex.trim().toLowerCase()
  if (t.length === 4 && t.startsWith("#")) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`
  }
  return t
}

function escapeXmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function escapeXmlAttr(s: string): string {
  return escapeXmlText(s).replace(/"/g, "&quot;")
}

function unescapeXml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

/** True when a text string looks like an SVG document. */
export function isSvgMarkup(raw: string): boolean {
  const stripped = raw
    .replace(/^\uFEFF/, "")
    .replace(/^\s*(?:<\?xml[\s\S]*?\?>\s*|<!DOCTYPE[\s\S]*?>\s*|<!--[\s\S]*?-->\s*)*/i, "")
  return /^<svg(?:\s|>)/i.test(stripped)
}

/** Strip script tags, foreignObject, inline event handlers, and unsafe URIs from untrusted SVG markup. */
export function sanitizeSvg(raw: string): string {
  let out = raw.replace(/^\uFEFF/, "").trim()
  out = out.replace(DANGEROUS_PAIRED, "")
  out = out.replace(DANGEROUS_SELF_CLOSING, "")
  out = out.replace(DANGEROUS_ANIM_HREF, "")
  out = out.replace(EVENT_ATTR, "")
  out = out.replace(UNSAFE_URI, "")
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) => {
    return `${open}${css.replace(UNSAFE_STYLE_EXPR, "")}${close}`
  })
  return out
}

function getAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  const m = re.exec(tag)
  if (!m) return undefined
  return m[1] ?? m[2]
}

function getStyleProp(style: string | undefined, prop: string): string | undefined {
  if (!style) return undefined
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i")
  const m = re.exec(style)
  return m?.[1]?.trim()
}

function setAttr(openTag: string, name: string, value: string | undefined): string {
  const re = new RegExp(`(\\s)${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, "i")
  if (value === undefined) {
    return openTag.replace(re, "")
  }
  const encoded = `${name}="${escapeXmlAttr(value)}"`
  if (re.test(openTag)) {
    return openTag.replace(re, `$1${encoded}`)
  }
  return openTag.replace(/(\s*\/?>$)/, ` ${encoded}$1`)
}

function removeStyleProp(style: string, prop: string): string {
  return style
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s && !new RegExp(`^${prop}\\s*:`, "i").test(s))
    .join("; ")
}

function extractHexColors(fragment: string): string[] {
  const seen = new Set<string>()
  const matches = fragment.match(HEX_RE) ?? []
  for (const m of matches) {
    seen.add(normHex(m))
  }
  return [...seen]
}

interface TopLevelGroupSpan {
  id: string
  label: string
  start: number
  end: number
  openTagEnd: number
  raw: string
  openTag: string
}

/** Find top-level <g> ... </g> blocks directly under the root <svg> element (ignoring <defs>). */
function findTopLevelGroups(svg: string): TopLevelGroupSpan[] {
  const rootMatch = /<svg\b[^>]*>/i.exec(svg)
  if (!rootMatch) return []
  const bodyStart = rootMatch.index + rootMatch[0].length
  const tokenRe = /<\/?(?:g|defs|svg)\b[^>]*>/gi
  tokenRe.lastIndex = bodyStart

  const groups: TopLevelGroupSpan[] = []
  const seenIds = new Set<string>()
  const uniqueId = (rawId: string | undefined, index: number): string => {
    const base = rawId || `layer-${index}`
    let candidate = base
    let n = 2
    while (seenIds.has(candidate)) {
      candidate = `${base}-${n++}`
    }
    seenIds.add(candidate)
    return candidate
  }
  let defsDepth = 0
  let gDepth = 0
  let activeStart = -1
  let activeOpenTagEnd = -1
  let activeOpenTag = ""
  let idx = 0

  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(svg)) !== null) {
    const tag = m[0]
    const lower = tag.toLowerCase()
    const isClose = lower.startsWith("</")
    const isSelfClose = !isClose && /\/>\s*$/.test(tag)

    if (lower.startsWith("<defs") && !isSelfClose) {
      defsDepth += 1
      continue
    }
    if (lower.startsWith("</defs")) {
      defsDepth = Math.max(0, defsDepth - 1)
      continue
    }
    if (defsDepth > 0) continue

    if (lower.startsWith("</svg")) break

    if (lower.startsWith("<g")) {
      if (isSelfClose) {
        if (gDepth === 0) {
          idx += 1
          const id = uniqueId(getAttr(tag, "id"), idx)
          const label = getAttr(tag, "data-label") || getAttr(tag, "inkscape:label") || id
          groups.push({ id, label, start: m.index, end: tokenRe.lastIndex, openTagEnd: tokenRe.lastIndex, raw: tag, openTag: tag })
        }
      } else {
        if (gDepth === 0) {
          activeStart = m.index
          activeOpenTagEnd = tokenRe.lastIndex
          activeOpenTag = tag
        }
        gDepth += 1
      }
    } else if (lower.startsWith("</g")) {
      if (gDepth > 0) {
        gDepth -= 1
        if (gDepth === 0 && activeStart >= 0) {
          idx += 1
          const end = tokenRe.lastIndex
          const id = uniqueId(getAttr(activeOpenTag, "id"), idx)
          const label = getAttr(activeOpenTag, "data-label") || getAttr(activeOpenTag, "inkscape:label") || id
          groups.push({
            id,
            label,
            start: activeStart,
            end,
            openTagEnd: activeOpenTagEnd,
            raw: svg.slice(activeStart, end),
            openTag: activeOpenTag,
          })
          activeStart = -1
        }
      }
    }
  }
  return groups
}

function parseSvgDimensions(svg: string): { width: number; height: number; viewBox: string } {
  const rootMatch = /<svg\b[^>]*>/i.exec(svg)
  if (!rootMatch) return { width: 1024, height: 1024, viewBox: "0 0 1024 1024" }
  const tag = rootMatch[0]
  const vb = getAttr(tag, "viewBox")
  let width = 0
  let height = 0
  if (vb) {
    const nums = vb.trim().split(/[\s,]+/).map(Number)
    if (nums.length === 4 && nums.every((n) => Number.isFinite(n)) && nums[2]! > 0 && nums[3]! > 0) {
      width = Math.round(nums[2]!)
      height = Math.round(nums[3]!)
    }
  }
  const attrW = getAttr(tag, "width")
  const attrH = getAttr(tag, "height")
  const parsedW = attrW ? Number.parseFloat(attrW) : NaN
  const parsedH = attrH ? Number.parseFloat(attrH) : NaN
  if (width <= 0 && Number.isFinite(parsedW) && parsedW > 0) width = Math.round(parsedW)
  if (height <= 0 && Number.isFinite(parsedH) && parsedH > 0) height = Math.round(parsedH)
  if (width <= 0) width = 1024
  if (height <= 0) height = 1024
  return { width, height, viewBox: vb?.trim() || `0 0 ${width} ${height}` }
}

/** Inspect a Nano Banana 3 layered SVG: dimensions, top-level <g> layers, live <text> elements, and HEX palette. */
export function parseSvgDocument(rawSvg: string): SvgDocumentInfo {
  const svg = sanitizeSvg(rawSvg)
  const dims = parseSvgDimensions(svg)
  const groups = findTopLevelGroups(svg)
  const layers: SvgLayerInfo[] = groups.map((g) => {
    const dispAttr = getAttr(g.openTag, "display")?.toLowerCase()
    const styleAttr = getAttr(g.openTag, "style")
    const dispStyle = getStyleProp(styleAttr, "display")?.toLowerCase()
    const visible = dispAttr !== "none" && dispStyle !== "none"
    const inner = g.raw.slice(g.openTag.length)
    const shapeMatches = inner.match(/<(?:path|rect|circle|ellipse|polygon|polyline|line|text|image|use)\b/gi) ?? []
    return {
      id: g.id,
      label: g.label,
      visible,
      elementCount: shapeMatches.length,
      colors: extractHexColors(g.raw),
    }
  })

  const texts: SvgTextNodeInfo[] = []
  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi
  let tm: RegExpExecArray | null
  let index = 0
  while ((tm = textRe.exec(svg)) !== null) {
    const openTag = `<text${tm[1]!}>`
    const innerRaw = tm[2]!
    const plain = unescapeXml(innerRaw.replace(/<[^>]+>/g, "")).trim()
    const styleAttr = getAttr(openTag, "style")
    const id = getAttr(openTag, "id")
    const fontFamily = getAttr(openTag, "font-family") ?? getStyleProp(styleAttr, "font-family")
    const fill = getAttr(openTag, "fill") ?? getStyleProp(styleAttr, "fill")
    const fontSize = getAttr(openTag, "font-size") ?? getStyleProp(styleAttr, "font-size")
    texts.push({
      index,
      ...(id ? { id } : {}),
      text: plain,
      ...(fontFamily ? { fontFamily } : {}),
      ...(fill ? { fill } : {}),
      ...(fontSize ? { fontSize } : {}),
    })
    index += 1
  }

  return {
    ...dims,
    layers,
    texts,
    colors: extractHexColors(svg),
  }
}

/** Apply live visibility, layer order, HEX palette replacements, and text/font edits to an SVG without an API call. */
export function applySvgEdits(rawSvg: string, edits: SvgLayerEdits): string {
  let svg = sanitizeSvg(rawSvg)

  // 1. Apply HEX color replacements first (case-insensitive exact HEX match).
  if (edits.colorMap) {
    const normalizedMap = new Map<string, string>()
    for (const [from, to] of Object.entries(edits.colorMap)) {
      const f = normHex(from)
      const t = normHex(to)
      if (/^#[0-9a-f]{6}$/.test(f) && /^#[0-9a-f]{6}$/.test(t) && f !== t) {
        normalizedMap.set(f, t)
      }
    }
    if (normalizedMap.size > 0) {
      svg = svg.replace(HEX_RE, (match) => normalizedMap.get(normHex(match)) ?? match)
    }
  }

  // 2. Apply live <text> edits (text content, font-family, fill, font-size).
  if (edits.textEdits && Object.keys(edits.textEdits).length > 0) {
    let idx = 0
    svg = svg.replace(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi, (full, attrs: string, inner: string) => {
      const patch = edits.textEdits?.[idx]
      idx += 1
      if (!patch) return full
      let openTag = `<text${attrs}>`
      let style = getAttr(openTag, "style")
      if (patch.fontFamily !== undefined) {
        openTag = setAttr(openTag, "font-family", patch.fontFamily.trim() || undefined)
        if (style) style = removeStyleProp(style, "font-family")
      }
      if (patch.fill !== undefined) {
        openTag = setAttr(openTag, "fill", patch.fill.trim() || undefined)
        if (style) style = removeStyleProp(style, "fill")
      }
      if (patch.fontSize !== undefined) {
        openTag = setAttr(openTag, "font-size", patch.fontSize.trim() || undefined)
        if (style) style = removeStyleProp(style, "font-size")
      }
      if (style !== undefined) {
        openTag = setAttr(openTag, "style", style || undefined)
      }
      const nextInner = patch.text !== undefined ? escapeXmlText(patch.text) : inner
      return `${openTag}${nextInner}</text>`
    })
  }

  // 3. Apply top-level <g> layer visibility toggles and/or reordering.
  if (edits.layerVisibility || edits.layerOrder) {
    const groups = findTopLevelGroups(svg)
    if (groups.length > 0) {
      const updatedRaw = groups.map((g) => {
        const vis = edits.layerVisibility?.[g.id]
        if (vis === undefined) return g.raw
        let openTag = g.openTag
        let style = getAttr(openTag, "style")
        if (style) {
          style = removeStyleProp(style, "display")
          openTag = setAttr(openTag, "style", style || undefined)
        }
        openTag = setAttr(openTag, "display", vis ? undefined : "none")
        return openTag + g.raw.slice(g.openTag.length)
      })

      let ordered = updatedRaw
      if (edits.layerOrder && edits.layerOrder.length > 0) {
        const byId = new Map(groups.map((g, i) => [g.id, updatedRaw[i]!]))
        const used = new Set<string>()
        const nextOrder: string[] = []
        for (const id of edits.layerOrder) {
          const item = byId.get(id)
          if (item !== undefined && !used.has(id)) {
            used.add(id)
            nextOrder.push(item)
          }
        }
        for (let i = 0; i < groups.length; i++) {
          const id = groups[i]!.id
          if (!used.has(id)) nextOrder.push(updatedRaw[i]!)
        }
        ordered = nextOrder
      }

      // Splice updated/reordered blocks back into their exact slot spans in reverse order.
      let result = svg
      for (let i = groups.length - 1; i >= 0; i--) {
        const span = groups[i]!
        result = result.slice(0, span.start) + ordered[i]! + result.slice(span.end)
      }
      svg = result
    }
  }

  return svg
}
