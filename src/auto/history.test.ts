import { describe, expect, it } from "vitest"
import { autoOwner, historyAction, rootOf, toHistorySession } from "./history"

const root = { id: "root", agent: "auto", created: 10, busy: 100 }
const child = { id: "child", parentID: "root", agent: "general", created: 200 }
const grandchild = { id: "grand", parentID: "child", agent: "general", created: 210 }
const oldChild = { id: "old", parentID: "root", agent: "general", created: 50 }
const otherRoot = { id: "other", agent: "build", created: 10, busy: 100 }
const otherChild = { id: "other-child", parentID: "other", agent: "general", created: 200 }

const sessions = [root, child, grandchild, oldChild, otherRoot, otherChild].map((entry) => ({
  ...entry,
  time: {
    created: entry.created,
    ...("busy" in entry && entry.busy ? { busy: entry.busy } : {}),
  },
}))

function session(value: unknown) {
  const parsed = toHistorySession(value)
  if (!parsed) throw new Error("expected a session")
  return parsed
}

describe("auto history ownership", () => {
  it("reads only the fields it needs", () => {
    expect(toHistorySession(sessions[0])).toEqual({
      id: "root",
      parentID: undefined,
      agent: "auto",
      created: 10,
      busy: 100,
      idle: undefined,
    })
    expect(toHistorySession({ id: "x" })?.created).toBe(0)
    expect(toHistorySession({ time: { created: 1 } })).toBeUndefined()
    expect(toHistorySession(null)).toBeUndefined()
  })

  it("finds the highest loaded ancestor", () => {
    const map = new Map(sessions.map((entry) => [entry.id, session(entry)]))
    expect(rootOf(map, "grand")).toBe("root")
    expect(rootOf(map, "root")).toBe("root")
    expect(rootOf(map, "missing")).toBeUndefined()
  })

  it("owns only descendants of an Auto root", () => {
    const parsed = sessions.map(session)

    expect(autoOwner(parsed, "child")).toEqual({ root: "root" })
    expect(autoOwner(parsed, "grand")).toEqual({ root: "root" })
    expect(autoOwner(parsed, "old")).toEqual({ root: "root" })

    // The root itself and another agent's child are never owned.
    expect(autoOwner(parsed, "root")).toBeUndefined()
    expect(autoOwner(parsed, "other-child")).toBeUndefined()
    expect(autoOwner(parsed, "missing")).toBeUndefined()
  })

  it("defaults to archiving", () => {
    expect(historyAction("keep")).toBe("keep")
    expect(historyAction("archive")).toBe("archive")
    expect(historyAction(undefined)).toBe("archive")
    expect(historyAction("delete")).toBe("archive")
  })
})
