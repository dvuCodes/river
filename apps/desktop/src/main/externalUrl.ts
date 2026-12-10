/** Validate that an external URL is a well-formed https:// URL before handing it to shell.openExternal. */
export function validateExternalUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("URL must be a string.")
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("URL cannot be empty.")
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid URL: ${JSON.stringify(trimmed.slice(0, 120))}`)
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("Only https:// URLs can be opened externally.")
  }
  return parsed.toString()
}
