import { describe, expect, it } from "vitest"
import { classifyProjectPath } from "../src/main/watch"

describe("classifyProjectPath", () => {
  const stateRel = "stories/state.json"

  it("classifies manifest, brief, voice, captures, and assets paths", () => {
    expect(classifyProjectPath("river.json", stateRel)).toBe("manifest")
    expect(classifyProjectPath(".river/brief.md", stateRel)).toBe("brief")
    expect(classifyProjectPath(".river/voice.md", stateRel)).toBe("voice")
    expect(classifyProjectPath(".river/captures/intro/001.png", stateRel)).toBe("captures")
    expect(classifyProjectPath(".river/assets/sess_1/session.json", stateRel)).toBe("assets")
    expect(classifyProjectPath("assets/generated/hero.png", stateRel)).toBe("assets")
    expect(classifyProjectPath("art/sprites/hero.png", stateRel, "art/sprites")).toBe("assets")
  })

  it("classifies stories, state, reviews, plans, boards, and jobs with Windows or POSIX separators", () => {
    expect(classifyProjectPath("stories\\main.twee", stateRel)).toBe("story")
    expect(classifyProjectPath("stories/state.json", stateRel)).toBe("state")
    expect(classifyProjectPath(".river\\review\\thread_1.json", stateRel)).toBe("review")
    expect(classifyProjectPath(".river/plans/plan_1.json", stateRel)).toBe("plans")
    expect(classifyProjectPath(".river/boards/main/cards/c_abc.json", stateRel)).toBe("board")
    expect(classifyProjectPath(".river/jobs/j_123.json", stateRel)).toBe("job")
  })

  it("ignores temp dotfiles, .git internals, escapes, and unrelated paths", () => {
    expect(classifyProjectPath(".river/assets/.tmp_session.json", stateRel)).toBeUndefined()
    expect(classifyProjectPath("assets/.DS_Store", stateRel)).toBeUndefined()
    expect(classifyProjectPath(".river/boards/main/cards/.tmp.json", stateRel)).toBeUndefined()
    expect(classifyProjectPath(".git/HEAD", stateRel)).toBeUndefined()
    expect(classifyProjectPath("../outside/story.twee", stateRel)).toBeUndefined()
    expect(classifyProjectPath("/etc/passwd", stateRel)).toBeUndefined()
    expect(classifyProjectPath("C:/outside/story.twee", stateRel)).toBeUndefined()
    expect(classifyProjectPath("README.md", stateRel)).toBeUndefined()
  })
})
