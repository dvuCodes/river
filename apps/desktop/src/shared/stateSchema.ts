import type { StateSchema, VarDecl } from "@river/core"

const VALID_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export type SchemaValidationResult =
  | { ok: true; schema: StateSchema }
  | { ok: false; errors: string[] }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** Validate and normalize a StateSchema matching @river/core's VarDecl rules. */
export function validateStateSchema(raw: unknown): SchemaValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, errors: ["State schema must be a JSON object mapping variable names to declarations."] }
  }
  const errors: string[] = []
  const out: StateSchema = {}

  for (const [name, declRaw] of Object.entries(raw)) {
    if (!VALID_VAR_NAME.test(name)) {
      errors.push(`Invalid variable name "${name}": must start with a letter or underscore and use only letters, digits, and underscores.`)
      continue
    }
    if (!isRecord(declRaw)) {
      errors.push(`Variable "${name}" declaration must be an object.`)
      continue
    }
    const type = declRaw.type
    const engine = declRaw.engine === undefined ? undefined : Boolean(declRaw.engine)
    if (declRaw.engine !== undefined && typeof declRaw.engine !== "boolean") {
      errors.push(`Variable "${name}": engine must be a boolean.`)
      continue
    }

    switch (type) {
      case "number":
      case "int": {
        const min = declRaw.min
        const max = declRaw.max
        const initial = declRaw.initial
        let valid = true
        if (min !== undefined && (typeof min !== "number" || !Number.isFinite(min) || (type === "int" && !Number.isInteger(min)))) {
          errors.push(`Variable "${name}": min must be a valid ${type}.`)
          valid = false
        }
        if (max !== undefined && (typeof max !== "number" || !Number.isFinite(max) || (type === "int" && !Number.isInteger(max)))) {
          errors.push(`Variable "${name}": max must be a valid ${type}.`)
          valid = false
        }
        if (initial !== undefined && (typeof initial !== "number" || !Number.isFinite(initial) || (type === "int" && !Number.isInteger(initial)))) {
          errors.push(`Variable "${name}": initial must be a valid ${type}.`)
          valid = false
        }
        if (valid && typeof min === "number" && typeof max === "number" && min > max) {
          errors.push(`Variable "${name}": min (${min}) cannot exceed max (${max}).`)
          valid = false
        }
        if (valid && typeof initial === "number") {
          if (typeof min === "number" && initial < min) {
            errors.push(`Variable "${name}": initial (${initial}) is below min (${min}).`)
            valid = false
          }
          if (typeof max === "number" && initial > max) {
            errors.push(`Variable "${name}": initial (${initial}) is above max (${max}).`)
            valid = false
          }
        }
        if (valid) {
          const decl: VarDecl = {
            type,
            ...(typeof min === "number" ? { min } : {}),
            ...(typeof max === "number" ? { max } : {}),
            ...(typeof initial === "number" ? { initial } : {}),
            ...(engine ? { engine: true } : {}),
          }
          out[name] = decl
        }
        break
      }
      case "bool": {
        if (declRaw.initial !== undefined && typeof declRaw.initial !== "boolean") {
          errors.push(`Variable "${name}": initial must be true or false.`)
          break
        }
        out[name] = {
          type: "bool",
          ...(typeof declRaw.initial === "boolean" ? { initial: declRaw.initial } : {}),
          ...(engine ? { engine: true } : {}),
        }
        break
      }
      case "enum": {
        if (!Array.isArray(declRaw.values) || declRaw.values.length === 0 || !declRaw.values.every((v) => typeof v === "string" && v.trim() !== "")) {
          errors.push(`Variable "${name}": enum needs at least one non-empty value.`)
          break
        }
        const values = [...new Set((declRaw.values as string[]).map((v) => v.trim()))]
        if (declRaw.initial !== undefined) {
          if (typeof declRaw.initial !== "string" || !values.includes(declRaw.initial)) {
            errors.push(`Variable "${name}": initial ${JSON.stringify(declRaw.initial)} must be one of [${values.join(", ")}].`)
            break
          }
        }
        out[name] = {
          type: "enum",
          values,
          ...(typeof declRaw.initial === "string" ? { initial: declRaw.initial } : {}),
          ...(engine ? { engine: true } : {}),
        }
        break
      }
      case "string": {
        if (declRaw.initial !== undefined && typeof declRaw.initial !== "string") {
          errors.push(`Variable "${name}": initial must be a string.`)
          break
        }
        out[name] = {
          type: "string",
          ...(typeof declRaw.initial === "string" ? { initial: declRaw.initial } : {}),
          ...(engine ? { engine: true } : {}),
        }
        break
      }
      case "set": {
        if (declRaw.initial !== undefined && (!Array.isArray(declRaw.initial) || !declRaw.initial.every((v) => typeof v === "string"))) {
          errors.push(`Variable "${name}": set initial must be an array of strings.`)
          break
        }
        const initial = Array.isArray(declRaw.initial)
          ? [...new Set((declRaw.initial as string[]).map((v) => v.trim()).filter(Boolean))].sort()
          : undefined
        out[name] = {
          type: "set",
          ...(initial !== undefined ? { initial } : {}),
          ...(engine ? { engine: true } : {}),
        }
        break
      }
      default:
        errors.push(`Variable "${name}": unknown type ${JSON.stringify(type)}.`)
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, schema: out }
}

/** Deterministic filesystem-safe slug for new project folders or story files. */
export function projectSlug(name: string, fallback = "my-game"): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return slug || fallback
}

/** Normalize a user-supplied story filename so it stays a single `.twee` filename. */
export function defaultStoryFileName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/\.(twee|tw)$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!cleaned) return "chapter.twee"
  return `${cleaned}.twee`
}

/**
 * Derive default Godot `.tres` output path and `res://` texture path for a spritesheet.
 * If the Godot project lives in a subfolder (e.g. `game`), strips that prefix from `res://`.
 */
export function defaultSpriteFramesPath(
  textureRelPath: string,
  godotProjectRel = ".",
): { outRelPath: string; textureResPath: string } {
  const cleanTex = textureRelPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "")
  const dotIdx = cleanTex.lastIndexOf(".")
  const slashIdx = cleanTex.lastIndexOf("/")
  const stemPath = dotIdx > slashIdx ? cleanTex.slice(0, dotIdx) : cleanTex
  const outRelPath = `${stemPath}_frames.tres`

  const cleanGodot = godotProjectRel.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "")
  let resRel = cleanTex
  if (cleanGodot && cleanGodot !== "." && cleanTex.startsWith(`${cleanGodot}/`)) {
    resRel = cleanTex.slice(cleanGodot.length + 1)
  }
  return { outRelPath, textureResPath: `res://${resRel}` }
}
