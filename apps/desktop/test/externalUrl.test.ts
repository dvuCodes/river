import { describe, expect, it } from "vitest"
import { validateExternalUrl } from "../src/main/externalUrl"

describe("validateExternalUrl", () => {
  it("accepts well-formed https URLs", () => {
    expect(validateExternalUrl("https://code.claude.com/docs/en/setup")).toBe("https://code.claude.com/docs/en/setup")
    expect(validateExternalUrl("  https://example.com/path?a=1#b  ")).toBe("https://example.com/path?a=1#b")
  })

  it("rejects non-https protocols and invalid values", () => {
    expect(() => validateExternalUrl("http://code.claude.com/docs/en/setup")).toThrow(/https:\/\//)
    expect(() => validateExternalUrl("file:///C:/Windows/System32/calc.exe")).toThrow(/https:\/\//)
    expect(() => validateExternalUrl("javascript:alert(1)")).toThrow(/https:\/\//)
    expect(() => validateExternalUrl("data:text/html,hi")).toThrow(/https:\/\//)
    expect(() => validateExternalUrl("not a url")).toThrow(/Invalid URL/)
    expect(() => validateExternalUrl("")).toThrow(/empty/)
    expect(() => validateExternalUrl(123)).toThrow(/string/)
  })
})
