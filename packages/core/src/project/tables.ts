import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import type { Diagnostic } from "../story/types"
import { safePath } from "./safe-path"
import type { Project } from "./types"

export type DataTableFieldType = "string" | "number" | "int" | "bool" | "enum"

export interface DataTableColumnDef {
  type: DataTableFieldType
  required?: boolean
  values?: string[]
  min?: number
  max?: number
}

export type DataTableRow = Record<string, unknown> & { id: string }

export interface DataTableFile {
  schema: Record<string, DataTableColumnDef>
  rows: DataTableRow[]
}

export interface DataTable extends DataTableFile {
  /** Table name (filename without `.json`). */
  name: string
  /** Project-relative posix path, e.g. `data/tables/items.json`. */
  file: string
}

const VALID_TYPES = new Set<DataTableFieldType>(["string", "number", "int", "bool", "enum"])
const TABLES_REL = "data/tables"

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

async function listTableFiles(project: Project): Promise<{ name: string; rel: string; abs: string }[]> {
  const dir = safePath(project, TABLES_REL)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []
    throw err
  }
  return names
    .filter((n) => n.endsWith(".json") && !n.startsWith("."))
    .sort()
    .map((n) => {
      const rel = `${TABLES_REL}/${n}`
      return { name: n.slice(0, -".json".length), rel, abs: safePath(project, rel) }
    })
}

function validateRawTable(name: string, file: string, raw: unknown): Diagnostic[] {
  const out: Diagnostic[] = []
  const span = { file, line: 1, column: 1 }
  const err = (code: string, message: string) => out.push({ severity: "error", code, message: `${name}: ${message}`, span })

  if (!isRecord(raw)) {
    err("table-schema", "table file must be a JSON object with `schema` and `rows`")
    return out
  }
  if (!isRecord(raw.schema)) {
    err("table-schema", "`schema` must be an object mapping column names to field definitions")
  }
  if (!Array.isArray(raw.rows)) {
    err("table-schema", "`rows` must be an array of row objects")
  }
  if (!isRecord(raw.schema) || !Array.isArray(raw.rows)) return out

  const schema: Record<string, DataTableColumnDef> = {}
  for (const [col, defRaw] of Object.entries(raw.schema)) {
    if (!isRecord(defRaw)) {
      err("table-schema", `column "${col}" definition must be an object`)
      continue
    }
    const type = defRaw.type as DataTableFieldType
    if (!VALID_TYPES.has(type)) {
      err("table-schema", `column "${col}" has invalid type ${JSON.stringify(defRaw.type)}`)
      continue
    }
    if (type === "enum") {
      if (!Array.isArray(defRaw.values) || defRaw.values.length === 0 || !defRaw.values.every((v) => typeof v === "string")) {
        err("table-schema", `enum column "${col}" needs a non-empty string array "values"`)
        continue
      }
    }
    if (defRaw.min !== undefined && (typeof defRaw.min !== "number" || !Number.isFinite(defRaw.min))) {
      err("table-schema", `column "${col}" has invalid min ${JSON.stringify(defRaw.min)}`)
      continue
    }
    if (defRaw.max !== undefined && (typeof defRaw.max !== "number" || !Number.isFinite(defRaw.max))) {
      err("table-schema", `column "${col}" has invalid max ${JSON.stringify(defRaw.max)}`)
      continue
    }
    if (typeof defRaw.min === "number" && typeof defRaw.max === "number" && defRaw.min > defRaw.max) {
      err("table-schema", `column "${col}" has min (${defRaw.min}) greater than max (${defRaw.max})`)
      continue
    }
    schema[col] = {
      type,
      ...(defRaw.required !== undefined ? { required: Boolean(defRaw.required) } : {}),
      ...(Array.isArray(defRaw.values) ? { values: defRaw.values as string[] } : {}),
      ...(typeof defRaw.min === "number" ? { min: defRaw.min } : {}),
      ...(typeof defRaw.max === "number" ? { max: defRaw.max } : {}),
    }
  }

  const seenIds = new Set<string>()
  raw.rows.forEach((rowRaw, idx) => {
    if (!isRecord(rowRaw)) {
      err("table-row", `row ${idx} must be an object`)
      return
    }
    const id = rowRaw.id
    if (typeof id !== "string" || id.trim() === "") {
      err("table-missing-id", `row ${idx} is missing a non-empty string "id"`)
    } else if (seenIds.has(id)) {
      err("table-duplicate-id", `duplicate row id "${id}" (row ${idx})`)
    } else {
      seenIds.add(id)
    }
    const rowLabel = typeof id === "string" && id.trim() !== "" ? `row "${id}"` : `row ${idx}`

    for (const [col, def] of Object.entries(schema)) {
      const val = rowRaw[col]
      if (val === undefined || val === null) {
        if (def.required) err("table-required", `${rowLabel}: missing required field "${col}"`)
        continue
      }
      switch (def.type) {
        case "string":
          if (typeof val !== "string") err("table-type", `${rowLabel}: field "${col}" must be a string (got ${JSON.stringify(val)})`)
          break
        case "bool":
          if (typeof val !== "boolean") err("table-type", `${rowLabel}: field "${col}" must be a bool (got ${JSON.stringify(val)})`)
          break
        case "number":
        case "int":
          if (typeof val !== "number" || !Number.isFinite(val)) {
            err("table-type", `${rowLabel}: field "${col}" must be a ${def.type} (got ${JSON.stringify(val)})`)
          } else if (def.type === "int" && !Number.isInteger(val)) {
            err("table-type", `${rowLabel}: field "${col}" must be an int (got ${val})`)
          } else {
            if (def.min !== undefined && val < def.min) {
              err("table-bounds", `${rowLabel}: field "${col}" is ${val}, below min ${def.min}`)
            }
            if (def.max !== undefined && val > def.max) {
              err("table-bounds", `${rowLabel}: field "${col}" is ${val}, above max ${def.max}`)
            }
          }
          break
        case "enum":
          if (typeof val !== "string") {
            err("table-type", `${rowLabel}: field "${col}" must be an enum string (got ${JSON.stringify(val)})`)
          } else if (def.values && !def.values.includes(val)) {
            err("table-enum", `${rowLabel}: field "${col}" has value ${JSON.stringify(val)}, expected one of ${def.values.join(", ")}`)
          }
          break
      }
    }
  })

  return out
}

/** Validate a single in-memory `DataTable`, returning structured diagnostics. */
export function validateDataTable(table: DataTable): Diagnostic[] {
  return validateRawTable(table.name, table.file, { schema: table.schema, rows: table.rows })
}

/**
 * Load all optional typed game-data tables under `data/tables/*.json`.
 * Returns `[]` when `data/tables/` does not exist. Throws on invalid JSON or top-level structure.
 */
export async function loadDataTables(project: Project): Promise<DataTable[]> {
  const files = await listTableFiles(project)
  const out: DataTable[] = []
  for (const entry of files) {
    let parsed: unknown
    try {
      const text = await readFile(entry.abs, "utf8")
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""))
    } catch (e) {
      throw new Error(`data table at ${entry.abs} is not valid JSON: ${(e as Error).message}`)
    }
    if (!isRecord(parsed) || !isRecord(parsed.schema) || !Array.isArray(parsed.rows)) {
      throw new Error(`data table at ${path.normalize(entry.abs)} must be a JSON object with "schema" and "rows"`)
    }
    out.push({
      name: entry.name,
      file: entry.rel,
      schema: parsed.schema as Record<string, DataTableColumnDef>,
      rows: parsed.rows as DataTableRow[],
    })
  }
  return out
}

/**
 * Validate all optional typed game-data tables under `data/tables/*.json`.
 * Checks JSON syntax, schema definitions, duplicate row ids, required fields, types, enum values, and numeric bounds.
 */
export async function validateDataTables(project: Project): Promise<Diagnostic[]> {
  const files = await listTableFiles(project)
  const out: Diagnostic[] = []
  for (const entry of files) {
    let parsed: unknown
    try {
      const text = await readFile(entry.abs, "utf8")
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""))
    } catch (e) {
      out.push({
        severity: "error",
        code: "table-parse",
        message: `${entry.name}: invalid JSON: ${(e as Error).message}`,
        span: { file: entry.rel, line: 1, column: 1 },
      })
      continue
    }
    out.push(...validateRawTable(entry.name, entry.rel, parsed))
  }
  return out
}
