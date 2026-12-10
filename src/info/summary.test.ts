import { describe, expect, it } from "vitest"
import {
  formatBytes,
  formatCompact,
  formatTimestamp,
  type ProjectSession,
  portableSummary,
  sameWorkspace,
  summarizeProject,
} from "./summary"

const tokens = {
  input: 100,
  output: 20,
  reasoning: 5,
  cache: { read: 1_000, write: 10 },
}

function session(overrides: Partial<ProjectSession> = {}): ProjectSession {
  return {
    id: "ses_one",
    location: { directory: "C:\\repo" },
    tokens,
    cost: 0.25,
    time: { updated: 10 },
    ...overrides,
  }
}

describe("sameWorkspace", () => {
  it("ignores slash direction and trailing separators", () => {
    expect(sameWorkspace("C:\\repo\\", "C:/repo", "win32")).toBe(true)
  })

  it("ignores case on Windows only", () => {
    expect(sameWorkspace("C:\\Repo", "c:\\repo", "win32")).toBe(true)
    expect(sameWorkspace("/Repo", "/repo", "linux")).toBe(false)
  })

  it("rejects a missing path", () => {
    expect(sameWorkspace(undefined, "/repo", "linux")).toBe(false)
    expect(sameWorkspace("", "/repo", "linux")).toBe(false)
  })
})

describe("summarizeProject", () => {
  it("keeps only the sessions in the workspace", () => {
    const sessions = [
      session(),
      session({ id: "ses_two", location: { directory: "C:/repo" }, cost: 0.5 }),
      session({ id: "ses_other", location: { directory: "C:\\other" } }),
    ]

    const summary = summarizeProject(sessions, "C:\\repo", (id) => id === "ses_two", "win32")

    expect(summary.sessions).toBe(2)
    expect(summary.running).toBe(1)
    expect(summary.tokens).toBe(2_270)
    expect(summary.cost).toBeCloseTo(0.75)
    expect(summary.lastUpdated).toBe(10)
  })

  it("survives a session the client cannot report yet", () => {
    const summary = summarizeProject(
      [session()],
      "C:\\repo",
      () => {
        throw new Error("not synced")
      },
      "win32",
    )

    expect(summary.sessions).toBe(1)
    expect(summary.running).toBe(0)
  })

  it("returns zeroes for an empty workspace", () => {
    expect(summarizeProject([], "C:\\repo", () => false, "win32")).toEqual({
      sessions: 0,
      running: 0,
      tokens: 0,
      cost: 0,
      lastUpdated: undefined,
    })
  })
})

describe("portableSummary", () => {
  it("counts files, locks, invalid entries, and total size", () => {
    expect(
      portableSummary([
        { entry: { size: 100, status: "ok" } },
        { entry: { size: 200, locked: true, status: "ok" } },
        { entry: { size: 300, status: "invalid" } },
      ]),
    ).toEqual({ files: 3, locked: 1, invalid: 1, size: 600 })
  })

  it("handles an empty workspace", () => {
    expect(portableSummary([])).toEqual({ files: 0, locked: 0, invalid: 0, size: 0 })
  })
})

describe("formatters", () => {
  it("compacts token counts", () => {
    expect(formatCompact(999)).toBe("999")
    expect(formatCompact(1_500)).toBe("1.5K")
    expect(formatCompact(-1)).toBe("0")
  })

  it("scales byte counts", () => {
    expect(formatBytes(512)).toBe("512 B")
    expect(formatBytes(1_024)).toBe("1.0 KB")
    expect(formatBytes(10 * 1_024)).toBe("10 KB")
    expect(formatBytes(1_024 ** 2)).toBe("1.0 MB")
  })

  it("shows a dash for a missing timestamp", () => {
    expect(formatTimestamp(undefined)).toBe("-")
    expect(formatTimestamp(Number.NaN)).toBe("-")
  })
})
