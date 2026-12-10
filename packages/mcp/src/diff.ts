import { unifiedDiff as coreUnifiedDiff } from "@river/core"

/** Unified diff of two texts. Returns "" when they are equal (line endings ignored). */
export function unifiedDiff(oldText: string, newText: string, file = "file", context = 3): string {
  return coreUnifiedDiff(oldText, newText, file, context)
}
