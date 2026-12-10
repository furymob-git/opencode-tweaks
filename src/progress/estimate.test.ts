import { describe, expect, it } from "vitest"
import { estimateSummary, parseEstimate, readEstimate } from "./estimate"

function assistant(
  id: string,
  text: string,
  created = 1_000,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    type: "assistant",
    time: { created, completed: created + 1 },
    content: [{ type: "text", text, time: { completed: created + 1 } }],
    ...extra,
  }
}

describe("parseEstimate", () => {
  it("reads the percentage on the first line", () => {
    expect(parseEstimate("%67\nWorking on the parser", true)).toBe(67)
    expect(parseEstimate("  67%  \nnext", true)).toBe(67)
    expect(parseEstimate("%100\nDone", true)).toBe(100)
    expect(parseEstimate("%0\n", true)).toBe(0)
  })

  it("ignores a partial first line while the text streams", () => {
    expect(parseEstimate("%6", false)).toBeUndefined()
    expect(parseEstimate("%67", false)).toBeUndefined()
    expect(parseEstimate("%67", true)).toBe(67)
  })

  it("rejects a line that is not a whole percentage", () => {
    expect(parseEstimate("hello\n%50", true)).toBeUndefined()
    expect(parseEstimate("%101\nnext", true)).toBeUndefined()
    expect(parseEstimate("%6.5\nnext", true)).toBeUndefined()
    expect(parseEstimate("%67 done\nnext", true)).toBeUndefined()
    expect(parseEstimate("", true)).toBeUndefined()
  })
})

describe("readEstimate", () => {
  it("keeps the last estimate of the current turn", () => {
    const messages = [
      assistant("old", "%10\nstart", 500),
      assistant("a", "%40\nstep one", 1_000),
      assistant("b", "%67\nstep two", 1_100),
    ]

    expect(readEstimate({ messages, startedAt: 900 })).toEqual({
      percent: 67,
      messageID: "b",
      createdAt: 1_100,
    })
  })

  it("ignores an estimate from a previous turn or past the revert boundary", () => {
    const messages = [assistant("a", "%40\nstep", 500), assistant("b", "%67\nstep", 1_000)]

    expect(readEstimate({ messages, startedAt: 900 })?.percent).toBe(67)
    expect(readEstimate({ messages, startedAt: 900, boundary: "b" })).toBeUndefined()
  })

  it("reads a marker in a reasoning block too", () => {
    const messages = [
      {
        id: "a",
        type: "assistant",
        time: { created: 1_000, completed: 1_001 },
        content: [
          { type: "reasoning", text: "%42\nplanning", time: { completed: 1_001 } },
          { type: "text", text: "Working", time: { completed: 1_001 } },
        ],
      },
    ]

    expect(readEstimate({ messages, startedAt: 1_000 })?.percent).toBe(42)
  })

  it("skips the text part while its first line is still streaming", () => {
    const message = {
      id: "a",
      type: "assistant",
      time: { created: 1_000 },
      content: [{ type: "text", text: "%6", time: {} }],
    }

    expect(readEstimate({ messages: [message], startedAt: 1_000 })).toBeUndefined()
    const part = message.content[0]
    if (part) part.time = { completed: 1_000 }
    expect(readEstimate({ messages: [message], startedAt: 1_000 })?.percent).toBe(6)
  })
})

describe("estimateSummary", () => {
  it("renders the percentage as the strip count", () => {
    expect(estimateSummary({ percent: 67 })).toEqual({
      source: "estimate",
      fraction: 0.67,
      complete: false,
      count: "67%",
    })
    expect(estimateSummary({ percent: 100 }).complete).toBe(true)
  })
})
