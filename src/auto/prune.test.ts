import { describe, expect, it } from "vitest"
import {
  approxTokens,
  type PruneContext,
  type PruneEvent,
  pruneContent,
  pruneResult,
  pruneText,
  startAutoPruning,
} from "./prune"

const longText = `${"line of output\n".repeat(2000)}FINAL ERROR: boom\n`

describe("pruning text", () => {
  it("counts tokens roughly", () => {
    expect(approxTokens("abcd")).toBe(1)
    expect(approxTokens("a".repeat(40))).toBe(10)
  })

  it("leaves a short text untouched", () => {
    expect(pruneText("short", 100)).toEqual({ text: "short", omitted: 0 })
  })

  it("keeps the head and the tail with a visible marker", () => {
    const pruned = pruneText(longText, 100)

    expect(pruned.omitted).toBeGreaterThan(0)
    expect(pruned.text).toContain("lines omitted")
    expect(pruned.text.startsWith("line of output")).toBe(true)
    expect(pruned.text.endsWith("FINAL ERROR: boom\n")).toBe(true)
    expect(pruned.text.length).toBeLessThan(longText.length)
  })

  it("handles a tiny budget", () => {
    expect(pruneText(longText, 1).text).toContain("lines omitted")
  })
})

describe("pruning content", () => {
  it("prunes text parts and leaves file parts alone", () => {
    const file = { type: "file", uri: "file:///a.png", mime: "image/png" }
    const pruned = pruneContent([{ type: "text", text: longText }, file], 100)

    expect(Array.isArray(pruned.content)).toBe(true)
    const parts = pruned.content as Array<{ type: string; text?: string }>
    expect(parts[0]?.text).toContain("lines omitted")
    expect(parts[1]).toEqual(file)
    expect(pruned.omitted).toBeGreaterThan(0)
  })

  it("keeps an undefined content undefined", () => {
    expect(pruneContent(undefined, 100)).toEqual({ content: undefined, omitted: 0 })
  })

  it("records the omission in the result metadata", () => {
    const pruned = pruneResult({ content: longText, metadata: { path: "a.ts" } }, 100)

    expect(pruned.omitted).toBeGreaterThan(0)
    expect(pruned.result.metadata).toMatchObject({ path: "a.ts", autoPruned: pruned.omitted })
    expect(String(pruned.result.content)).toContain("lines omitted")
  })

  it("returns the same result when nothing was cut", () => {
    const result = { content: "short" }
    expect(pruneResult(result, 100)).toEqual({ result, omitted: 0 })
  })
})

describe("the pruning hook", () => {
  function harness(options: { enabled?: boolean; maxTokens?: number } = {}) {
    let callback: ((event: PruneEvent) => Promise<void> | void) | undefined
    const sessions: Record<string, unknown> = {
      root: { id: "root", agent: "auto" },
      child: { id: "child", parentID: "root", agent: "auto-worker" },
      other: { id: "other", agent: "build" },
    }
    const disposed: string[] = []

    const context: PruneContext = {
      tool: {
        hook: async (name, handler) => {
          callback = handler
          return {
            dispose: async () => {
              disposed.push(name)
            },
          }
        },
      },
      session: { get: async ({ sessionID }) => sessions[sessionID] },
    }

    return {
      context,
      options: {
        enabled: () => options.enabled ?? true,
        maxTokens: () => options.maxTokens ?? 100,
      },
      dispatch: (event: PruneEvent) => callback?.(event),
      disposed,
    }
  }

  it("prunes an Auto subagent output and keeps the original", async () => {
    const test = harness()
    const pruning = await startAutoPruning(test.context, test.options)

    const event: PruneEvent = {
      tool: "read",
      sessionID: "child",
      id: "call1",
      status: "completed",
      result: { content: longText, metadata: { path: "a.ts" } },
    }
    await test.dispatch(event)

    expect(String(event.result?.content)).toContain("lines omitted")
    expect(event.result?.metadata).toMatchObject({ autoPruned: expect.any(Number) })
    expect(pruning.recall("call1")?.content).toBe(longText)

    await pruning.dispose()
    expect(test.disposed).toEqual(["execute.after"])
  })

  it("never touches a session outside Auto", async () => {
    const test = harness()
    await startAutoPruning(test.context, test.options)

    const event: PruneEvent = {
      tool: "read",
      sessionID: "other",
      id: "call2",
      status: "completed",
      result: { content: longText },
    }
    await test.dispatch(event)

    expect(event.result?.content).toBe(longText)
  })

  it("does nothing when disabled or when the call failed", async () => {
    const test = harness({ enabled: false })
    const pruning = await startAutoPruning(test.context, test.options)

    const event: PruneEvent = {
      tool: "read",
      sessionID: "child",
      id: "call3",
      status: "completed",
      result: { content: longText },
    }
    await test.dispatch(event)
    expect(event.result?.content).toBe(longText)
    expect(pruning.recall("call3")).toBeUndefined()

    const failed: PruneEvent = { ...event, id: "call4", status: "error" }
    await test.dispatch(failed)
    expect(pruning.recall("call4")).toBeUndefined()
  })
})
