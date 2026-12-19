import { describe, expect, it } from "vitest"
import type { DelegateSessionContext } from "./delegate"
import { type AutoTool, type AutoToolEditor, delegateTool, startAutoTools } from "./tools"

const context: DelegateSessionContext = {
  session: {
    get: async ({ sessionID }) =>
      sessionID === "caller"
        ? { id: "caller", agent: "auto", location: { directory: "C:/repo" } }
        : sessionID === "child"
          ? { id: "child", parentID: "caller", agent: "auto-worker" }
          : undefined,
    create: async () => ({ id: "child" }),
    prompt: async () => {},
    wait: async () => {},
    context: async () => [
      { type: "assistant", content: [{ type: "text", text: '{"status":"done"}' }] },
    ],
    interrupt: async () => {},
    move: async () => {},
  },
}

describe("auto tools", () => {
  it("returns the delegate report as JSON text", async () => {
    const tool = delegateTool(context, {
      agentFor: (role) => `auto-${role}`,
      modelFor: () => undefined,
    })

    const result = await tool.execute({ role: "worker", brief: "do it" }, { sessionID: "caller" })

    expect(JSON.parse(String((result.content[0] as { text: string }).text))).toMatchObject({
      sessionID: "child",
      status: "done",
      data: { status: "done" },
    })
  })

  it("rejects a call without a brief", async () => {
    const tool = delegateTool(context, {
      agentFor: (role) => `auto-${role}`,
      modelFor: () => undefined,
    })

    const result = await tool.execute({}, { sessionID: "caller" })
    expect(JSON.parse(String((result.content[0] as { text: string }).text))).toEqual({
      status: "rejected",
      error: "a brief is required",
    })
  })

  it("refuses a task the budget cannot afford", async () => {
    const tool = delegateTool(
      {
        session: {
          ...context.session,
          create: async () => {
            throw new Error("must not spawn")
          },
        },
      },
      {
        agentFor: (role) => `auto-${role}`,
        modelFor: () => undefined,
        budget: async () => ({
          cap: 0.1,
          remainingToday: 0.1,
          quotaFactor: 1,
          reason: "daily budget exhausted",
        }),
        estimateFor: () => 1,
      },
    )

    const result = await tool.execute({ role: "worker", brief: "do it" }, { sessionID: "caller" })
    expect(JSON.parse(String((result.content[0] as { text: string }).text))).toMatchObject({
      status: "rejected",
      error: "daily budget exhausted",
      cap: 0.1,
      estimate: 1,
    })
  })

  it("runs a task the budget allows", async () => {
    const tool = delegateTool(context, {
      agentFor: (role) => `auto-${role}`,
      modelFor: () => undefined,
      budget: async () => ({ cap: 5, remainingToday: 5, quotaFactor: 1 }),
      estimateFor: () => 1,
    })

    const result = await tool.execute({ role: "worker", brief: "do it" }, { sessionID: "caller" })
    expect(JSON.parse(String((result.content[0] as { text: string }).text))).toMatchObject({
      status: "done",
    })
  })

  it("charges a best-of-N fan-out as several tasks", async () => {
    const tool = delegateTool(context, {
      agentFor: (role) => `auto-${role}`,
      modelFor: () => undefined,
      budget: async () => ({ cap: 2, remainingToday: 2, quotaFactor: 1, reason: "turn cap" }),
      estimateFor: () => 1,
      candidatesFor: () => 3,
    })

    const result = await tool.execute(
      { role: "reviewer", brief: "review" },
      { sessionID: "caller" },
    )
    expect(JSON.parse(String((result.content[0] as { text: string }).text))).toMatchObject({
      status: "rejected",
      estimate: 3,
      cap: 2,
    })
  })

  it("adds the tool when Auto is enabled and removes it when disabled", async () => {
    const calls: string[] = []
    const tool: AutoTool = {
      name: "auto_delegate",
      description: "d",
      input: {},
      execute: async () => ({ content: [] }),
    }
    const editor: AutoToolEditor = {
      add: (value) => {
        calls.push(`add:${(value as AutoTool).name}`)
      },
      remove: (id) => {
        calls.push(`remove:${id}`)
      },
    }

    const tools = startAutoTools(
      {
        tool: {
          transform: async (callback) => {
            callback(editor)
            return { dispose: async () => {} }
          },
        },
      },
      [tool],
    )

    await tools.apply(true)
    await tools.apply(false)

    expect(calls).toEqual(["remove:auto_delegate", "add:auto_delegate", "remove:auto_delegate"])
    await tools.dispose()
  })
})
