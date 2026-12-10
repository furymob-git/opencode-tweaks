import { describe, expect, it } from "vitest"
import { estimateSummary, parseEstimate, readEstimate } from "./estimate"

function assistant(
  id: string,
  text: string,
  created = 1_000,
  extra: Record<string, unknown> = {},
  partType = "text",
): Record<string, unknown> {
  return {
    id,
    type: "assistant",
    time: { created, completed: created + 1 },
    content: [{ type: partType, text, time: { completed: created + 1 } }],
    ...extra,
  }
}

function hidden(percent: number | string, answer = "Working"): string {
  return `[\u200B](\u200B "${percent}")\n${answer}`
}

describe("parseEstimate", () => {
  it("reads the percentage from the hidden link title", () => {
    expect(parseEstimate(hidden(67))).toBe(67)
    expect(parseEstimate(hidden(0))).toBe(0)
    expect(parseEstimate(hidden(100))).toBe(100)
    expect(parseEstimate(`[\u200B](\u200B '67')\nWorking`)).toBe(67)
    expect(parseEstimate(`[\u200B](\u200B (67))\nWorking`)).toBe(67)
  })

  it("ignores the old visible percentage lines", () => {
    expect(parseEstimate("%67\nWorking")).toBeUndefined()
    expect(parseEstimate("67%\nWorking")).toBeUndefined()
  })

  it("accepts a percent sign and an answer on the same line", () => {
    expect(parseEstimate(`[\u200B](\u200B "67%")\nWorking`)).toBe(67)
    expect(parseEstimate(`[\u200B](\u200B "67") Working`)).toBe(67)
    expect(parseEstimate(`[\u200B](\u200B"67")\nWorking`)).toBe(67)
  })

  it("ignores a link with no answer after its line", () => {
    expect(parseEstimate(`[\u200B](\u200B "67")`)).toBeUndefined()
    expect(parseEstimate(`[\u200B](\u200B "67")\n`)).toBeUndefined()
    expect(parseEstimate(`[\u200B](\u200B "67")\n   `)).toBeUndefined()
  })

  it("ignores a link that is not on the first line", () => {
    expect(parseEstimate(`Planning first.\n${hidden(67)}`)).toBeUndefined()
  })

  it("rejects a malformed link or a percentage outside 0-100", () => {
    expect(parseEstimate(`[](#67)\nWorking`)).toBeUndefined()
    expect(parseEstimate(`[\u200B](#67)\nWorking`)).toBeUndefined()
    expect(parseEstimate(`[\u200B](\u200B "101")\nWorking`)).toBeUndefined()
    expect(parseEstimate(`[\u200B](\u200B "6.5")\nWorking`)).toBeUndefined()
  })

  it("reads a complete link while the answer is still streaming", () => {
    expect(parseEstimate(`[\u200B](\u200B "67")\nW`)).toBe(67)
    expect(parseEstimate(`[\u200B](\u200B "67`)).toBeUndefined()
    expect(parseEstimate("")).toBeUndefined()
  })
})

describe("readEstimate", () => {
  it("keeps the last estimate of the current turn", () => {
    const messages = [
      assistant("old", hidden(10, "start"), 500),
      assistant("a", hidden(40, "step one"), 1_000, {}, "reasoning"),
      assistant("b", hidden(67, "step two"), 1_100),
    ]

    expect(readEstimate({ messages, startedAt: 900 })).toEqual({
      percent: 67,
      messageID: "b",
      createdAt: 1_100,
    })
  })

  it("ignores an estimate from a previous turn or past the revert boundary", () => {
    const messages = [
      assistant("a", hidden(40, "step"), 500),
      assistant("b", hidden(67, "step"), 1_000),
    ]

    expect(readEstimate({ messages, startedAt: 900 })?.percent).toBe(67)
    expect(readEstimate({ messages, startedAt: 900, boundary: "b" })).toBeUndefined()
  })

  it("reads a hidden link at the start of a reasoning step", () => {
    const messages = [assistant("a", hidden(42), 1_000, {}, "reasoning")]

    expect(readEstimate({ messages, startedAt: 1_000 })?.percent).toBe(42)
  })

  it("ignores a marker that is not at the start of a part", () => {
    const messages = [
      assistant("a", `Thinking first.\n${hidden(42)}`, 1_000, {}, "reasoning"),
      assistant("b", "%42\nWorking", 1_050),
    ]

    expect(readEstimate({ messages, startedAt: 1_000 })).toBeUndefined()
  })

  it("ignores a link-only text part", () => {
    const messages = [assistant("a", `[\u200B](\u200B "42")`, 1_000)]

    expect(readEstimate({ messages, startedAt: 1_000 })).toBeUndefined()
  })

  it("accepts a link-only status line before a tool call", () => {
    const messages = [
      {
        id: "a",
        type: "assistant",
        time: { created: 1_000, completed: 1_001 },
        content: [
          { type: "text", text: `[\u200B](\u200B "42")` },
          { type: "tool", name: "bash", state: { status: "running" } },
        ],
      },
    ]

    expect(readEstimate({ messages, startedAt: 1_000 })?.percent).toBe(42)
  })

  it("accepts a link-only reasoning step before a tool call", () => {
    const messages = [
      {
        id: "a",
        type: "assistant",
        time: { created: 1_000, completed: 1_001 },
        content: [
          { type: "reasoning", text: `[\u200B](\u200B "42")` },
          { type: "tool", name: "bash", state: { status: "running" } },
        ],
      },
    ]

    expect(readEstimate({ messages, startedAt: 1_000 })?.percent).toBe(42)
  })

  it("rejects a link-only part after the last tool call", () => {
    const messages = [
      {
        id: "a",
        type: "assistant",
        time: { created: 1_000, completed: 1_001 },
        content: [
          { type: "tool", name: "bash", state: { status: "running" } },
          { type: "text", text: `[\u200B](\u200B "42")` },
        ],
      },
    ]

    expect(readEstimate({ messages, startedAt: 1_000 })).toBeUndefined()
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

  it("completes a successful turn without inventing a count", () => {
    const done = estimateSummary({ percent: 67 }, true)

    expect(done.complete).toBe(true)
    expect(done.fraction).toBe(1)
    expect(done.count).toBeUndefined()
  })
})
