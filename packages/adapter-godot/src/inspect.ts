import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

export interface GodotAutoload {
  name: string
  path: string
  singleton: boolean
}

export interface GodotProjectConfig {
  configVersion?: number
  applicationName?: string
  mainScene?: string
  viewportWidth?: number
  viewportHeight?: number
  autoloads: GodotAutoload[]
  inputActions: string[]
  enabledPlugins: string[]
}

export interface GodotExtResource {
  id: string
  type: string
  path: string
  uid?: string
}

export interface TscnNode {
  name: string
  type?: string
  instance?: string
  parent?: string
  path: string
  script?: string
  groups?: string[]
  properties: Record<string, string>
}

export interface TscnConnection {
  signal: string
  from: string
  to: string
  method: string
  flags?: number
}

export interface TscnScene {
  format?: number
  uid?: string
  loadSteps?: number
  extResources: GodotExtResource[]
  nodes: TscnNode[]
  connections: TscnConnection[]
}

export interface TresResourceHeader {
  type: string
  scriptClass?: string
  uid?: string
  format?: number
  loadSteps?: number
  extResources: GodotExtResource[]
}

export interface GodotSceneSummary extends TscnScene {
  path: string
}

export interface GodotScriptSummary {
  path: string
  className?: string
  extends?: string
  isTool: boolean
}

export interface GodotResourceSummary extends TresResourceHeader {
  path: string
}

export interface GodotProjectInspection {
  root: string
  applicationName?: string
  mainScene?: string
  viewportWidth?: number
  viewportHeight?: number
  autoloads: GodotAutoload[]
  inputActions: string[]
  enabledPlugins: string[]
  scenes: GodotSceneSummary[]
  scripts: GodotScriptSummary[]
  resources: GodotResourceSummary[]
}

const IGNORED_DIRS = new Set([".godot", ".git", ".import", "node_modules"])

function unquoteGodotString(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\(.)/g, (_m, ch: string) => {
        if (ch === "n") return "\n"
        if (ch === "t") return "\t"
        if (ch === "r") return "\r"
        return ch
      })
  }
  return trimmed
}

function parseGodotStringArray(raw: string): string[] {
  const trimmed = raw.trim()
  let inner = trimmed
  const packed = /^PackedStringArray\(([\s\S]*)\)$/.exec(trimmed)
  if (packed) {
    inner = packed[1]!
  } else if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    inner = trimmed.slice(1, -1)
  } else {
    return []
  }
  const items: string[] = []
  const re = /"((?:\\.|[^"\\])*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(inner)) !== null) {
    items.push(unquoteGodotString(`"${m[1]!}"`))
  }
  return items
}

interface DelimiterState {
  inString: boolean
  escaped: boolean
  depth: number
}

function advanceDelimiterState(line: string, state: DelimiterState): void {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (state.inString) {
      if (state.escaped) {
        state.escaped = false
      } else if (ch === "\\") {
        state.escaped = true
      } else if (ch === '"') {
        state.inString = false
      }
      continue
    }
    if (ch === ";") break
    if (ch === '"') {
      state.inString = true
    } else if (ch === "{" || ch === "[" || ch === "(") {
      state.depth++
    } else if (ch === "}" || ch === "]" || ch === ")") {
      if (state.depth > 0) state.depth--
    }
  }
}

interface KeyValueEntry {
  key: string
  value: string
}

interface SectionBlock {
  header: string
  entries: KeyValueEntry[]
}

/**
 * Splits a Godot text resource or ConfigFile into sections (`[header]`) with balanced multi-line `key=value` entries.
 * Top-level entries before any `[section]` appear under header `""`.
 */
function parseGodotBlocks(text: string): SectionBlock[] {
  const blocks: SectionBlock[] = []
  let current: SectionBlock = { header: "", entries: [] }
  blocks.push(current)

  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/)
  let pendingKey: string | null = null
  let pendingValue = ""
  const state: DelimiterState = { inString: false, escaped: false, depth: 0 }

  const flushPending = () => {
    if (pendingKey !== null) {
      current.entries.push({ key: pendingKey, value: pendingValue.trim() })
      pendingKey = null
      pendingValue = ""
      state.inString = false
      state.escaped = false
      state.depth = 0
    }
  }

  for (const rawLine of lines) {
    if (pendingKey !== null) {
      pendingValue += `\n${rawLine}`
      advanceDelimiterState(rawLine, state)
      if (!state.inString && state.depth === 0) {
        flushPending()
      }
      continue
    }

    const trimmed = rawLine.trim()
    if (trimmed === "" || trimmed.startsWith(";")) continue

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      current = { header: trimmed.slice(1, -1).trim(), entries: [] }
      blocks.push(current)
      continue
    }

    const eqIdx = trimmed.indexOf("=")
    if (eqIdx <= 0) continue

    const key = trimmed.slice(0, eqIdx).trim()
    const valuePart = trimmed.slice(eqIdx + 1).trim()
    state.inString = false
    state.escaped = false
    state.depth = 0
    advanceDelimiterState(valuePart, state)

    if (!state.inString && state.depth === 0) {
      current.entries.push({ key, value: valuePart })
    } else {
      pendingKey = key
      pendingValue = valuePart
    }
  }

  flushPending()
  return blocks
}

/** Parses `[tag key="val" key2=123 key3=ExtResource("1")]` header content (without outer brackets). */
function parseHeaderTag(header: string): { tag: string; attrs: Record<string, string> } {
  const spaceIdx = header.search(/\s/)
  if (spaceIdx === -1) return { tag: header, attrs: {} }
  const tag = header.slice(0, spaceIdx)
  const rest = header.slice(spaceIdx + 1)
  const attrs: Record<string, string> = {}

  let i = 0
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i]!)) i++
    if (i >= rest.length) break

    const keyStart = i
    while (i < rest.length && rest[i] !== "=" && !/\s/.test(rest[i]!)) i++
    const key = rest.slice(keyStart, i)
    while (i < rest.length && /\s/.test(rest[i]!)) i++
    if (rest[i] !== "=") {
      while (i < rest.length && !/\s/.test(rest[i]!)) i++
      continue
    }
    i++ // skip '='
    while (i < rest.length && /\s/.test(rest[i]!)) i++

    const valStart = i
    let inString = false
    let escaped = false
    let depth = 0
    while (i < rest.length) {
      const ch = rest[i]!
      if (inString) {
        if (escaped) escaped = false
        else if (ch === "\\") escaped = true
        else if (ch === '"') inString = false
        i++
        continue
      }
      if (ch === '"') {
        inString = true
        i++
        continue
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++
        i++
        continue
      }
      if (ch === ")" || ch === "]" || ch === "}") {
        if (depth > 0) depth--
        i++
        continue
      }
      if (depth === 0 && /\s/.test(ch)) break
      i++
    }
    attrs[key] = rest.slice(valStart, i)
  }

  return { tag, attrs }
}

function extractExtResourceId(raw: string): string | undefined {
  const m = /^ExtResource\(\s*(?:"([^"]+)"|(\d+))\s*\)$/.exec(raw.trim())
  if (!m) return undefined
  return m[1] ?? m[2]
}

function parseIntAttr(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const n = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(n) ? n : undefined
}

function parseExtResourceAttrs(attrs: Record<string, string>): GodotExtResource | undefined {
  const id = attrs.id !== undefined ? unquoteGodotString(attrs.id) : undefined
  const type = attrs.type !== undefined ? unquoteGodotString(attrs.type) : undefined
  const resPath = attrs.path !== undefined ? unquoteGodotString(attrs.path) : undefined
  if (!id || !type || !resPath) return undefined
  const uid = attrs.uid !== undefined ? unquoteGodotString(attrs.uid) : undefined
  return {
    id,
    type,
    path: resPath,
    ...(uid ? { uid } : {}),
  }
}

/** Parse Godot's `project.godot` text into structured project configuration. */
export function parseProjectGodot(text: string): GodotProjectConfig {
  const blocks = parseGodotBlocks(text)
  const config: GodotProjectConfig = {
    autoloads: [],
    inputActions: [],
    enabledPlugins: [],
  }
  const seenActions = new Set<string>()

  for (const block of blocks) {
    if (block.header === "") {
      for (const { key, value } of block.entries) {
        if (key === "config_version") {
          const n = parseIntAttr(value)
          if (n !== undefined) config.configVersion = n
        }
      }
      continue
    }

    if (block.header === "application") {
      for (const { key, value } of block.entries) {
        if (key === "config/name") config.applicationName = unquoteGodotString(value)
        else if (key === "run/main_scene") config.mainScene = unquoteGodotString(value)
      }
      continue
    }

    if (block.header === "display") {
      for (const { key, value } of block.entries) {
        if (key === "window/size/viewport_width") {
          const n = parseIntAttr(value)
          if (n !== undefined) config.viewportWidth = n
        } else if (key === "window/size/viewport_height") {
          const n = parseIntAttr(value)
          if (n !== undefined) config.viewportHeight = n
        }
      }
      continue
    }

    if (block.header === "autoload") {
      for (const { key, value } of block.entries) {
        const unquoted = unquoteGodotString(value)
        const singleton = unquoted.startsWith("*")
        const resPath = singleton ? unquoted.slice(1) : unquoted
        config.autoloads.push({ name: key, path: resPath, singleton })
      }
      continue
    }

    if (block.header === "input") {
      for (const { key } of block.entries) {
        if (!seenActions.has(key)) {
          seenActions.add(key)
          config.inputActions.push(key)
        }
      }
      continue
    }

    if (block.header === "editor_plugins") {
      for (const { key, value } of block.entries) {
        if (key === "enabled") {
          config.enabledPlugins = parseGodotStringArray(value)
        }
      }
    }
  }

  return config
}

/** Parse a Godot `.tscn` scene file into external resources, node hierarchy, and signal connections. */
export function parseTscn(text: string): TscnScene {
  const blocks = parseGodotBlocks(text)
  const scene: TscnScene = {
    extResources: [],
    nodes: [],
    connections: [],
  }
  const extById = new Map<string, GodotExtResource>()

  for (const block of blocks) {
    if (!block.header) continue
    const { tag, attrs } = parseHeaderTag(block.header)

    if (tag === "gd_scene") {
      const format = parseIntAttr(attrs.format)
      const loadSteps = parseIntAttr(attrs.load_steps)
      const uid = attrs.uid !== undefined ? unquoteGodotString(attrs.uid) : undefined
      if (format !== undefined) scene.format = format
      if (loadSteps !== undefined) scene.loadSteps = loadSteps
      if (uid) scene.uid = uid
      continue
    }

    if (tag === "ext_resource") {
      const ext = parseExtResourceAttrs(attrs)
      if (ext) {
        scene.extResources.push(ext)
        extById.set(ext.id, ext)
      }
      continue
    }

    if (tag === "node") {
      const name = attrs.name !== undefined ? unquoteGodotString(attrs.name) : ""
      const type = attrs.type !== undefined ? unquoteGodotString(attrs.type) : undefined
      const parent = attrs.parent !== undefined ? unquoteGodotString(attrs.parent) : undefined
      const instanceRaw = attrs.instance
      let instance: string | undefined
      if (instanceRaw !== undefined) {
        const extId = extractExtResourceId(instanceRaw)
        instance = (extId ? extById.get(extId)?.path : undefined) ?? instanceRaw
      }
      const groups = attrs.groups !== undefined ? parseGodotStringArray(attrs.groups) : undefined

      let nodePath: string
      if (parent === undefined) {
        nodePath = "."
      } else if (parent === "." || parent === "") {
        nodePath = name
      } else {
        nodePath = `${parent}/${name}`
      }

      const properties: Record<string, string> = {}
      let script: string | undefined

      for (const { key, value } of block.entries) {
        if (key === "script") {
          const extId = extractExtResourceId(value)
          script = (extId ? extById.get(extId)?.path : undefined) ?? value
        } else {
          properties[key] = value
        }
      }

      const node: TscnNode = {
        name,
        ...(type !== undefined ? { type } : {}),
        ...(instance !== undefined ? { instance } : {}),
        ...(parent !== undefined ? { parent } : {}),
        path: nodePath,
        ...(script !== undefined ? { script } : {}),
        ...(groups && groups.length > 0 ? { groups } : {}),
        properties,
      }
      scene.nodes.push(node)
      continue
    }

    if (tag === "connection") {
      const signal = attrs.signal !== undefined ? unquoteGodotString(attrs.signal) : ""
      const from = attrs.from !== undefined ? unquoteGodotString(attrs.from) : ""
      const to = attrs.to !== undefined ? unquoteGodotString(attrs.to) : ""
      const method = attrs.method !== undefined ? unquoteGodotString(attrs.method) : ""
      const flags = parseIntAttr(attrs.flags)
      if (signal && method) {
        scene.connections.push({
          signal,
          from,
          to,
          method,
          ...(flags !== undefined ? { flags } : {}),
        })
      }
    }
  }

  return scene
}

/** Parse a Godot `.tres` resource header (`type`, `script_class`, `uid`, and `ext_resources`). */
export function parseTresHeader(text: string): TresResourceHeader {
  const blocks = parseGodotBlocks(text)
  let type = "Resource"
  let scriptClass: string | undefined
  let uid: string | undefined
  let format: number | undefined
  let loadSteps: number | undefined
  const extResources: GodotExtResource[] = []

  for (const block of blocks) {
    if (!block.header) continue
    const { tag, attrs } = parseHeaderTag(block.header)
    if (tag === "gd_resource") {
      if (attrs.type !== undefined) type = unquoteGodotString(attrs.type)
      if (attrs.script_class !== undefined) scriptClass = unquoteGodotString(attrs.script_class)
      if (attrs.uid !== undefined) uid = unquoteGodotString(attrs.uid)
      format = parseIntAttr(attrs.format)
      loadSteps = parseIntAttr(attrs.load_steps)
    } else if (tag === "ext_resource") {
      const ext = parseExtResourceAttrs(attrs)
      if (ext) extResources.push(ext)
    }
  }

  return {
    type,
    ...(scriptClass ? { scriptClass } : {}),
    ...(uid ? { uid } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(loadSteps !== undefined ? { loadSteps } : {}),
    extResources,
  }
}

function parseScriptHeader(resPath: string, text: string): GodotScriptSummary {
  let className: string | undefined
  let extendsType: string | undefined
  let isTool = false

  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === "" || line.startsWith("#")) continue
    if (line === "@tool") {
      isTool = true
      continue
    }
    const cls = /^class_name\s+([A-Za-z_]\w*)(?:\s+extends\s+("[^"]+"|[A-Za-z_][\w.]*))?/.exec(line)
    if (cls) {
      className = cls[1]
      if (cls[2]) extendsType = unquoteGodotString(cls[2])
      continue
    }
    const ext = /^extends\s+("[^"]+"|[A-Za-z_][\w.]*)/.exec(line)
    if (ext) {
      extendsType = unquoteGodotString(ext[1]!)
      continue
    }
    if (/^(?:func|var|const|signal|enum|static|@export|@onready|class)\b/.test(line)) {
      break
    }
  }

  return {
    path: resPath,
    ...(className ? { className } : {}),
    ...(extendsType ? { extends: extendsType } : {}),
    isTool,
  }
}

async function collectFiles(root: string, currentDir: string, out: string[]): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      await collectFiles(root, path.join(currentDir, entry.name), out)
    } else if (entry.isFile()) {
      out.push(path.join(currentDir, entry.name))
    }
  }
}

function toResPath(projectRoot: string, absFile: string): string {
  const rel = path.relative(projectRoot, absFile).replace(/\\/g, "/")
  return `res://${rel}`
}

/** Statically inspect a Godot 4 project directory without launching Godot. */
export async function inspectGodotProject(projectRoot: string): Promise<GodotProjectInspection> {
  const root = path.resolve(projectRoot)
  let config: GodotProjectConfig = {
    autoloads: [],
    inputActions: [],
    enabledPlugins: [],
  }

  try {
    const projectText = await readFile(path.join(root, "project.godot"), "utf8")
    config = parseProjectGodot(projectText)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== "ENOENT") throw err
  }

  const allFiles: string[] = []
  await collectFiles(root, root, allFiles)
  allFiles.sort((a, b) => toResPath(root, a).localeCompare(toResPath(root, b)))

  const scenes: GodotSceneSummary[] = []
  const scripts: GodotScriptSummary[] = []
  const resources: GodotResourceSummary[] = []

  for (const absFile of allFiles) {
    const ext = path.extname(absFile).toLowerCase()
    const resPath = toResPath(root, absFile)
    if (ext === ".tscn") {
      const text = await readFile(absFile, "utf8")
      scenes.push({ path: resPath, ...parseTscn(text) })
    } else if (ext === ".gd") {
      const text = await readFile(absFile, "utf8")
      scripts.push(parseScriptHeader(resPath, text))
    } else if (ext === ".tres") {
      const text = await readFile(absFile, "utf8")
      resources.push({ path: resPath, ...parseTresHeader(text) })
    }
  }

  return {
    root,
    ...(config.applicationName !== undefined ? { applicationName: config.applicationName } : {}),
    ...(config.mainScene !== undefined ? { mainScene: config.mainScene } : {}),
    ...(config.viewportWidth !== undefined ? { viewportWidth: config.viewportWidth } : {}),
    ...(config.viewportHeight !== undefined ? { viewportHeight: config.viewportHeight } : {}),
    autoloads: config.autoloads,
    inputActions: config.inputActions,
    enabledPlugins: config.enabledPlugins,
    scenes,
    scripts,
    resources,
  }
}
