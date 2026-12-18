import { describe, expect, it } from "vitest"
import { archiveAutoChild, type HistoryContext } from "./history-sync"

const root = {
  id: "root",
  agent: "auto",
  time: { created: 10, busy: 100 },
}
const child = {
  id: "child",
  parentID: "root",
  agent: "general",
  metadata: { keep: true },
  time: { created: 200 },
}
const grandchild = {
  id: "grand",
  parentID: "child",
  agent: "general",
  time: { created: 210 },
}
const otherRoot = { id: "other", agent: "build", time: { created: 10 } }
const otherChild = { id: "other-child", parentID: "other", agent: "general", time: { created: 20 } }
const sessions = [root, child, grandchild, otherRoot, otherChild]

function harness() {
  const updates: unknown[] = []
  const context: HistoryContext = {
    session: {
      get: async ({ sessionID }) => sessions.find((session) => session.id === sessionID),
      update: async (input) => {
        updates.push(input)
      },
    },
  }
  return { context, updates }
}

describe("auto history keeper", () => {
  it("archives a finished subagent of an Auto turn and tags it", async () => {
    const test = harness()

    expect(await archiveAutoChild(test.context, "child")).toBe(true)
    expect(test.updates).toEqual([
      {
        sessionID: "child",
        archived: true,
        metadata: { keep: true, auto: { root: "root" } },
      },
    ])
  })

  it("archives a nested subagent too", async () => {
    const test = harness()

    expect(await archiveAutoChild(test.context, "grand")).toBe(true)
    expect(test.updates).toHaveLength(1)
  })

  it("never archives the root or a session outside an Auto turn", async () => {
    const test = harness()

    expect(await archiveAutoChild(test.context, "root")).toBe(false)
    expect(await archiveAutoChild(test.context, "other-child")).toBe(false)
    expect(await archiveAutoChild(test.context, "missing")).toBe(false)
    expect(test.updates).toEqual([])
  })

  it("does nothing when history is kept", async () => {
    const test = harness()

    expect(await archiveAutoChild(test.context, "child", "keep")).toBe(false)
    expect(test.updates).toEqual([])
  })
})
