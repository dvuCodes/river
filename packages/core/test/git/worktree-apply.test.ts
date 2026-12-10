import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { applyWorktreeChanges, diffJobWorktree, restoreCheckpoint } from "../../src/index"
import { git, initRepo, removeDir, tempDir } from "../project/helpers"

let top: string
beforeEach(() => {
  top = tempDir("river-wt-apply-")
  initRepo(top)
})
afterEach(() => removeDir(top))

const write = (dir: string, rel: string, data: string | Buffer) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  writeFileSync(path.join(dir, rel), data)
}
const readText = (dir: string, rel: string) => readFileSync(path.join(dir, rel), "utf8")

describe("diffJobWorktree & applyWorktreeChanges", { timeout: 60_000 }, () => {
  it("diffs added, modified, and deleted files and applies them atomically with a checkpoint", async () => {
    write(top, "river.json", '{"name":"demo"}\n')
    write(top, "scripts/player.gd", "var speed = 10\n")
    write(top, "data/old.json", '{"old":true}\n')
    write(top, ".river/brief.md", "original brief\n")
    git(top, "add", "-A")
    git(top, "commit", "-q", "-m", "base")

    git(top, "checkout", "-q", "-b", "river/job/j_apply1")
    write(top, "scripts/player.gd", "var speed = 25\n")
    write(top, "scripts/enemy.gd", "var hp = 5\n")
    rmSync(path.join(top, "data/old.json"))
    write(top, ".river/brief.md", "modified on branch\n")
    git(top, "add", "-A")
    git(top, "commit", "-q", "-m", "job changes")
    git(top, "checkout", "-q", "-")

    const changes = await diffJobWorktree(top, "river/job/j_apply1")
    expect(changes.map((c) => [c.path, c.status])).toEqual([
      [".river/brief.md", "modified"],
      ["data/old.json", "deleted"],
      ["scripts/enemy.gd", "added"],
      ["scripts/player.gd", "modified"],
    ])
    const playerDiff = changes.find((c) => c.path === "scripts/player.gd")!.diff
    expect(playerDiff).toContain("--- a/scripts/player.gd")
    expect(playerDiff).toContain("+++ b/scripts/player.gd")
    expect(playerDiff).toContain("-var speed = 10")
    expect(playerDiff).toContain("+var speed = 25")

    // Default apply leaves .river/ untouched and creates a checkpoint.
    const res = await applyWorktreeChanges(top, "river/job/j_apply1")
    expect(res.applied).toEqual(["scripts/enemy.gd", "scripts/player.gd"])
    expect(res.deleted).toEqual(["data/old.json"])
    expect(res.checkpoint).toMatch(/^refs\/river\/checkpoints\/\d+$/)
    expect(readText(top, "scripts/player.gd")).toBe("var speed = 25\n")
    expect(readText(top, "scripts/enemy.gd")).toBe("var hp = 5\n")
    expect(existsSync(path.join(top, "data/old.json"))).toBe(false)
    expect(readText(top, ".river/brief.md")).toBe("original brief\n")

    // Checkpoint restores working tree cleanly.
    await restoreCheckpoint(top, res.checkpoint!)
    expect(readText(top, "scripts/player.gd")).toBe("var speed = 10\n")
    expect(existsSync(path.join(top, "scripts/enemy.gd"))).toBe(false)
    expect(readText(top, "data/old.json")).toBe('{"old":true}\n')
  })

  it("enforces allowedGlobs, supports files subset, and allows .river/ only when explicitly permitted", async () => {
    write(top, "river.json", '{"name":"demo"}\n')
    write(top, "scripts/a.gd", "v1\n")
    write(top, "README.md", "v1\n")
    write(top, ".river/brief.md", "base brief\n")
    git(top, "add", "-A")
    git(top, "commit", "-q", "-m", "base")

    git(top, "checkout", "-q", "-b", "river/job/j_globs")
    write(top, "scripts/a.gd", "v2\n")
    write(top, "README.md", "v2\n")
    write(top, ".river/brief.md", "updated brief\n")
    git(top, "add", "-A")
    git(top, "commit", "-q", "-m", "edit")
    git(top, "checkout", "-q", "-")

    // Disallowed README.md causes refusal without writing scripts/a.gd.
    await expect(
      applyWorktreeChanges(top, "river/job/j_globs", { allowedGlobs: ["scripts/**"] }),
    ).rejects.toThrow(/not matched by allowedGlobs/)
    expect(readText(top, "scripts/a.gd")).toBe("v1\n")

    // Filtering by files lets scripts/a.gd pass allowedGlobs.
    const res = await applyWorktreeChanges(top, "river/job/j_globs", {
      files: ["scripts/a.gd"],
      allowedGlobs: ["scripts/**"],
    })
    expect(res.applied).toEqual(["scripts/a.gd"])
    expect(readText(top, "scripts/a.gd")).toBe("v2\n")
    expect(readText(top, "README.md")).toBe("v1\n")
    expect(readText(top, ".river/brief.md")).toBe("base brief\n")

    // Explicitly requesting .river/ without an explicit .river glob is refused.
    await expect(
      applyWorktreeChanges(top, "river/job/j_globs", { files: [".river/brief.md"] }),
    ).rejects.toThrow(/inside \.river\//)

    // Explicitly allowing .river/brief.md applies it.
    const riverRes = await applyWorktreeChanges(top, "river/job/j_globs", {
      files: [".river/brief.md"],
      allowedGlobs: [".river/brief.md"],
    })
    expect(riverRes.applied).toEqual([".river/brief.md"])
    expect(readText(top, ".river/brief.md")).toBe("updated brief\n")
  })

  it("rejects unsafe file paths and git symlink entries without writing anything", async () => {
    write(top, "river.json", '{"name":"demo"}\n')
    git(top, "add", "-A")
    git(top, "commit", "-q", "-m", "base")

    const hashObj = (type: string, input: Buffer) =>
      execFileSync("git", ["hash-object", "-t", type, "--literally", "-w", "--stdin"], { cwd: top, input }).toString().trim()
    const makeTree = (entries: [string, string, string][]) =>
      hashObj("tree", Buffer.concat(entries.flatMap(([mode, name, id]) => [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")])))

    // Create a branch commit containing a git symlink (mode 120000).
    const linkTarget = hashObj("blob", Buffer.from("../outside.txt"))
    const treeSha = makeTree([["120000", "escape_link", linkTarget]])
    const headSha = git(top, "rev-parse", "HEAD").trim()
    const commitSha = git(top, "commit-tree", treeSha, "-p", headSha, "-m", "symlink").trim()
    git(top, "branch", "river/job/j_symlink", commitSha)

    await expect(applyWorktreeChanges(top, "river/job/j_symlink")).rejects.toThrow(/not a plain file/)
    expect(existsSync(path.join(top, "escape_link"))).toBe(false)

    await expect(
      applyWorktreeChanges(top, "river/job/j_symlink", { files: ["../outside.txt"] }),
    ).rejects.toThrow(/unsafe path/)
  })
})
