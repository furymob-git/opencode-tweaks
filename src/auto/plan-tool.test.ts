import { describe, expect, it } from "vitest"
import { createPlanStore, type PlanContext, planTool } from "./plan-tool"

const context: PlanContext = {
  session: {
    get: async ({ sessionID }) => {
      if (sessionID === "caller") return { id: "caller", agent: "auto" }
      if (sessionID === "caller2") return { id: "caller2", agent: "auto" }
      if (sessionID === "other") return { id: "other", agent: "build" }
      return undefined
    },
  },
}

function text(result: { content: ReadonlyArray<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}")
}

const graph = {
  goal: "Add refresh",
  size: "small",
  tasks: [
    { id: "a", title: "read", kind: "research" },
    { id: "b", title: "edit", files: ["src/x.ts"], deps: ["a"] },
  ],
}

describe("auto plan tool", () => {
  it("accepts a valid graph, stores it and returns its waves", async () => {
    const store = createPlanStore()
    const tool = planTool(context, store)

    const result = text(await tool.execute(graph, { sessionID: "caller" }))

    expect(result).toMatchObject({
      status: "accepted",
      goal: "Add refresh",
      waves: [
        { index: 0, tasks: ["a"] },
        { index: 1, tasks: ["b"] },
      ],
    })
    expect(store.get("caller")?.tasks).toHaveLength(2)
  })

  it("returns validation errors and stores nothing", async () => {
    const store = createPlanStore()
    const tool = planTool(context, store)

    const result = text(
      await tool.execute(
        {
          goal: "g",
          tasks: [
            { id: "a", title: "a", files: ["src/same.ts"] },
            { id: "b", title: "b", files: ["src/same.ts"] },
          ],
        },
        { sessionID: "caller" },
      ),
    )

    expect(result.status).toBe("rejected")
    expect(result.errors).toContain("src/same.ts shared by a, b without a dependency")
    expect(store.get("caller")).toBeUndefined()
  })

  it("rejects malformed input", async () => {
    const store = createPlanStore()
    const tool = planTool(context, store)

    expect(text(await tool.execute({ tasks: [] }, { sessionID: "caller" }))).toEqual({
      status: "rejected",
      errors: ["goal and at least one task with a title are required"],
    })
    expect(store.get("caller")).toBeUndefined()
  })

  it("reads the stored graph back", async () => {
    const store = createPlanStore()
    const tool = planTool(context, store)

    await tool.execute(graph, { sessionID: "caller" })
    const result = text(await tool.execute({ show: true }, { sessionID: "caller" }))

    expect(result).toMatchObject({ status: "stored", goal: "Add refresh" })
    expect(text(await tool.execute({ show: true }, { sessionID: "caller2" }))).toEqual({
      status: "empty",
      waves: [],
    })
  })

  it("refuses another agent", async () => {
    const store = createPlanStore()
    const tool = planTool(context, store)

    expect(text(await tool.execute(graph, { sessionID: "other" }))).toEqual({
      status: "rejected",
      error: "only the Auto conductor may plan",
    })
    expect(store.get("other")).toBeUndefined()
  })
})
