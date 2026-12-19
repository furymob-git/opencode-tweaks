import { describe, expect, it } from "vitest"
import { fileOwners, parseTaskGraph, topologicalWaves, validateGraph } from "./task-graph"

const raw = {
  goal: "Add token refresh",
  size: "medium",
  needsPlan: true,
  tasks: [
    {
      id: "t1",
      title: "Read the auth client",
      kind: "research",
      files: [],
      deps: [],
      role: "scout",
      acceptance: "list the refresh path",
      verify: ["rg refresh src/auth"],
    },
    {
      id: "t2",
      title: "Implement refresh",
      kind: "edit",
      files: ["src/auth/client.ts"],
      deps: ["t1"],
      role: "worker",
      acceptance: "expired token refreshes once",
      verify: ["npm test -- auth"],
    },
    {
      id: "t3",
      title: "Review the diff",
      kind: "review",
      files: [],
      deps: ["t2"],
      role: "reviewer",
      acceptance: "no blockers",
      verify: [],
    },
    {
      id: "t4",
      title: "Add a test",
      kind: "edit",
      files: ["src/auth/client.test.ts"],
      deps: ["t2"],
      role: "worker",
      acceptance: "test covers expiry",
      verify: ["npm test -- auth"],
    },
  ],
}

describe("task graph parsing", () => {
  it("reads a planner JSON and derives defaults", () => {
    const graph = parseTaskGraph(raw)
    expect(graph).toBeDefined()
    expect(graph?.goal).toBe("Add token refresh")
    expect(graph?.tasks).toHaveLength(4)
    expect(graph?.tasks[0]).toMatchObject({ kind: "research", isolation: "readonly" })
    expect(graph?.tasks[1]).toMatchObject({ kind: "edit", isolation: "worktree" })
  })

  it("drops invalid tasks, duplicates and missing dependencies", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { id: "a", title: "one", deps: ["missing"] },
        { id: "a", title: "duplicate" },
        { title: "two" },
        { id: "c" },
        "nope",
      ],
    })

    expect(graph?.tasks.map((task) => task.id)).toEqual(["a", "t3"])
    expect(graph?.tasks[0]?.deps).toEqual([])
    expect(graph?.tasks[1]?.title).toBe("two")
  })

  it("rejects input without a goal", () => {
    expect(parseTaskGraph({ tasks: [] })).toBeUndefined()
    expect(parseTaskGraph(null)).toBeUndefined()
  })

  it("keeps a bounded task effort", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { title: "a", effort: 9 },
        { title: "b", effort: 2.6 },
        { title: "c", effort: "high" },
        { title: "d", effort: -3 },
      ],
    })

    expect(graph?.tasks.map((task) => task.effort)).toEqual([5, 3, undefined, 0])
  })
})

describe("task graph validation", () => {
  it("accepts a well formed graph", () => {
    const graph = parseTaskGraph(raw)
    expect(graph && validateGraph(graph)).toEqual([])
  })

  it("reports unknown dependencies and cycles", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { id: "a", title: "a", deps: ["b"] },
        { id: "b", title: "b", deps: ["a"] },
      ],
    })

    expect(graph && validateGraph(graph)).toContain("cycle at a")
  })

  it("rejects two tasks that share a file without a dependency", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { id: "a", title: "a", files: ["src/shared.ts"] },
        { id: "b", title: "b", files: ["src/shared.ts"] },
      ],
    })

    expect(graph && validateGraph(graph)).toContain(
      "src/shared.ts shared by a, b without a dependency",
    )
  })

  it("accepts a shared file when one task depends on the other", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { id: "a", title: "a", files: ["src/shared.ts"] },
        { id: "b", title: "b", files: ["src/shared.ts"], deps: ["a"] },
      ],
    })

    expect(graph && validateGraph(graph)).toEqual([])
  })
})

describe("task graph scheduling", () => {
  it("groups ready tasks into waves", () => {
    const graph = parseTaskGraph(raw)
    const waves = graph ? topologicalWaves(graph) : undefined

    expect(waves?.map((wave) => wave.map((task) => task.id))).toEqual([
      ["t1"],
      ["t2"],
      ["t3", "t4"],
    ])
  })

  it("returns nothing on a cycle", () => {
    const graph = parseTaskGraph({
      goal: "g",
      tasks: [
        { id: "a", title: "a", deps: ["b"] },
        { id: "b", title: "b", deps: ["a"] },
      ],
    })

    expect(graph && topologicalWaves(graph)).toBeUndefined()
  })

  it("names one owner per file", () => {
    const graph = parseTaskGraph(raw)
    expect(graph && [...fileOwners(graph)]).toEqual([
      ["src/auth/client.ts", "t2"],
      ["src/auth/client.test.ts", "t4"],
    ])
  })
})
