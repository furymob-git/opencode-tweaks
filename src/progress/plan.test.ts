import { describe, expect, it } from "vitest"
import {
  activityLabel,
  completionLinger,
  DEFAULT_COMPLETION_LINGER_MS,
  estimateRequested,
  formatElapsed,
  parseTodos,
  planProgress,
  planSummary,
  progressVisible,
  readPlan,
  type Todo,
  turnBoundary,
  turnEnded,
  turnEndedByClock,
  turnStartedAt,
} from "./plan"

type AnyMessage = Record<string, unknown>

function assistant(
  id: string,
  content: readonly unknown[],
  created = 1_000,
  extra: Record<string, unknown> = {},
): AnyMessage {
  return { id, type: "assistant", time: { created }, content, ...extra }
}

function todoCall(
  todos: readonly Todo[],
  status: "completed" | "running" = "completed",
  created = 1_000,
): AnyMessage {
  return {
    type: "tool",
    name: "todowrite",
    state: { status, input: { todos } },
    time: { created },
  }
}

const openTodos: Todo[] = [
  { content: "Write the parser", status: "completed" },
  { content: "Draw the bar", status: "in_progress" },
  { content: "Update the docs", status: "pending" },
]

describe("parseTodos", () => {
  it("keeps valid entries and defaults an unknown status to pending", () => {
    expect(
      parseTodos([
        { content: "One", status: "completed" },
        { content: "Two", status: "weird" },
        { content: "", status: "pending" },
        { status: "pending" },
        "nope",
      ]),
    ).toEqual([
      { content: "One", status: "completed" },
      { content: "Two", status: "pending" },
    ])
  })

  it("rejects anything that is not an array", () => {
    expect(parseTodos(undefined)).toEqual([])
    expect(parseTodos({ todos: [] })).toEqual([])
  })
})

describe("readPlan", () => {
  it("reads the latest completed todowrite before the revert boundary", () => {
    const messages = [
      assistant("a", [todoCall([{ content: "Old", status: "completed" }], "completed", 500)], 500),
      assistant("b", [todoCall(openTodos)], 1_000),
    ]

    const plan = readPlan({ messages, startedAt: 900 })
    expect(plan?.todos).toEqual(openTodos)
    expect(plan?.messageID).toBe("b")
    expect(plan?.fresh).toBe(true)

    // Crossing the boundary leaves only the old, already finished plan.
    expect(readPlan({ messages, startedAt: 900, boundary: "b" })).toBeUndefined()
  })

  it("ignores a todowrite that is still running", () => {
    const plan = readPlan({
      messages: [assistant("a", [todoCall(openTodos, "running")])],
      startedAt: 900,
    })
    expect(plan).toBeUndefined()
  })

  it("reuses an old plan while it still has work open", () => {
    const plan = readPlan({
      messages: [assistant("a", [todoCall(openTodos, "completed", 500)], 500)],
      startedAt: 900,
    })
    expect(plan?.fresh).toBe(false)
    expect(plan?.todos).toEqual(openTodos)
  })

  it("ignores an old plan that is already complete", () => {
    const done: Todo[] = [
      { content: "One", status: "completed" },
      { content: "Two", status: "cancelled" },
    ]
    expect(
      readPlan({
        messages: [assistant("a", [todoCall(done, "completed", 500)], 500)],
        startedAt: 900,
      }),
    ).toBeUndefined()
  })

  it("uses a plan written during the turn even when every task is done", () => {
    const done: Todo[] = [{ content: "One", status: "completed" }]
    const plan = readPlan({ messages: [assistant("a", [todoCall(done)], 1_000)], startedAt: 900 })
    expect(plan?.fresh).toBe(true)
  })
})

describe("planSummary", () => {
  it("counts completed tasks without cancelled ones", () => {
    const summary = planSummary({
      todos: [
        { content: "One", status: "completed" },
        { content: "Two", status: "in_progress" },
        { content: "Three", status: "cancelled" },
      ],
      fresh: true,
    })

    expect(summary.total).toBe(2)
    expect(summary.completed).toBe(1)
    expect(summary.fraction).toBe(0.5)
    expect(summary.current?.content).toBe("Two")
    expect(summary.complete).toBe(false)
  })

  it("falls back to the last completed task once every task is done", () => {
    const summary = planSummary({
      todos: [
        { content: "One", status: "completed" },
        { content: "Two", status: "completed" },
      ],
      fresh: true,
    })

    expect(summary.complete).toBe(true)
    expect(summary.current?.content).toBe("Two")
    expect(summary.fraction).toBe(1)
  })

  it("does not call an empty plan complete", () => {
    const summary = planSummary({ todos: [], fresh: true })
    expect(summary.complete).toBe(false)
    expect(summary.fraction).toBe(0)
  })

  it("renders the plan as a progress summary with a task count", () => {
    expect(
      planProgress({
        todos: [
          { content: "One", status: "completed" },
          { content: "Two", status: "in_progress" },
        ],
        fresh: true,
      }),
    ).toEqual({
      source: "plan",
      fraction: 0.5,
      complete: false,
      count: "1/2",
      current: { content: "Two", status: "in_progress" },
    })
  })
})

describe("turnStartedAt", () => {
  it("prefers the busy timestamp the host recorded", () => {
    expect(turnStartedAt(5_000, [])).toBe(5_000)
  })

  it("falls back to the last user message", () => {
    const messages = [
      { type: "user", time: { created: 100 } },
      { type: "assistant", time: { created: 200 }, content: [] },
      { type: "user", time: { created: 300 } },
    ]
    expect(turnStartedAt(undefined, messages)).toBe(300)
  })

  it("returns undefined without either source", () => {
    expect(turnStartedAt(undefined, [])).toBeUndefined()
  })
})

describe("turnBoundary", () => {
  const messages = [
    { type: "user", time: { created: 1_000 } },
    { type: "assistant", time: { created: 1_100 }, content: [] },
    { type: "user", time: { created: 2_000 } },
  ]

  it("uses a newer user message over a stale busy timestamp", () => {
    expect(turnBoundary(1_500, messages)).toBe(2_000)
  })

  it("keeps the recorded start when the user message is older", () => {
    expect(turnBoundary(3_000, messages)).toBe(3_000)
  })

  it("falls back to whichever source exists", () => {
    expect(turnBoundary(undefined, messages)).toBe(2_000)
    expect(turnBoundary(1_000, [])).toBe(1_000)
    expect(turnBoundary(undefined, [])).toBeUndefined()
  })
})

describe("turnEnded", () => {
  it("detects the idle marker written after the turn started", () => {
    const messages = [
      { type: "user", time: { created: 1_000 } },
      { type: "assistant", time: { created: 1_100 }, content: [] },
      { type: "idle", time: { created: 2_000 } },
    ]
    expect(turnEnded(messages, 1_000)).toBe(true)
  })

  it("ignores an idle marker from the previous turn", () => {
    const messages = [
      { type: "idle", time: { created: 900 } },
      { type: "user", time: { created: 1_000 } },
      { type: "assistant", time: { created: 1_100 }, content: [] },
    ]
    expect(turnEnded(messages, 1_000)).toBe(false)
  })

  it("does not override a turn without an idle marker", () => {
    expect(turnEnded([{ type: "user", time: { created: 1_000 } }], 1_000)).toBe(false)
  })

  it("needs a start time to compare against", () => {
    expect(turnEnded([{ type: "idle", time: { created: 2_000 } }], undefined)).toBe(false)
  })
})

describe("turnEndedByClock", () => {
  it("sees an execution whose idle time reached its busy time", () => {
    expect(turnEndedByClock({ busy: 1_000, idle: 2_000 }, 1_000)).toBe(true)
    expect(turnEndedByClock({ busy: 1_000, idle: 1_000 }, 1_000)).toBe(true)
  })

  it("keeps a running turn alive while idle is still older", () => {
    expect(turnEndedByClock({ busy: 2_000, idle: 1_000 }, 2_000)).toBe(false)
  })

  it("does not trust a stale session record", () => {
    expect(turnEndedByClock({ busy: 1_000, idle: 2_000 }, 3_000)).toBe(false)
  })

  it("needs both timestamps", () => {
    expect(turnEndedByClock({ busy: 1_000 }, 1_000)).toBe(false)
    expect(turnEndedByClock(undefined, 1_000)).toBe(false)
  })
})

describe("activityLabel", () => {
  it("names the running tool", () => {
    expect(
      activityLabel([
        assistant("a", [
          {
            type: "tool",
            name: "bash",
            state: { status: "running", input: {}, metadata: {} },
          },
        ]),
      ]),
    ).toBe("Running command")
  })

  it("distinguishes a streamed tool input from a running one", () => {
    expect(
      activityLabel([
        assistant("a", [
          { type: "tool", name: "execute", state: { status: "streaming", input: "" } },
        ]),
      ]),
    ).toBe("Preparing code")
  })

  it("reports reasoning and text from the open assistant message", () => {
    expect(
      activityLabel([assistant("a", [{ type: "reasoning", text: "hmm", time: { created: 1 } }])]),
    ).toBe("Thinking")

    expect(activityLabel([assistant("a", [{ type: "text", text: "hello" }])])).toBe("Writing")
  })

  it("ignores a finished message and reports the generic state", () => {
    expect(
      activityLabel([
        assistant(
          "a",
          [{ type: "reasoning", text: "done", time: { created: 1, completed: 2 } }],
          1,
          {
            time: { created: 1, completed: 2 },
          },
        ),
      ]),
    ).toBe("Working")
  })
})

describe("formatElapsed", () => {
  it("stays short at every scale", () => {
    expect(formatElapsed(0)).toBe("0s")
    expect(formatElapsed(42_400)).toBe("42s")
    expect(formatElapsed(754_000)).toBe("12m 34s")
    expect(formatElapsed(3_600_000)).toBe("1h")
    expect(formatElapsed(3_840_000)).toBe("1h 04m")
  })
})

describe("completionLinger", () => {
  it("defaults to 2.5 seconds and accepts a never hold", () => {
    expect(DEFAULT_COMPLETION_LINGER_MS).toBe(2500)
    expect(completionLinger(undefined)).toBe(2500)
    expect(completionLinger("1500")).toBe(1500)
    expect(completionLinger("2500")).toBe(2500)
    expect(completionLinger(5000)).toBe(5000)
    expect(completionLinger("never")).toBe("never")
  })

  it("falls back on an unknown or negative value", () => {
    expect(completionLinger("soon")).toBe(2500)
    expect(completionLinger(-1)).toBe(2500)
    expect(completionLinger(true)).toBe(2500)
  })
})

describe("estimateRequested", () => {
  const base = {
    enabled: true,
    estimate: true,
    mode: "command" as const,
    armed: false,
  }

  it("only asks while the strip can use the estimate", () => {
    expect(estimateRequested(base)).toBe(false)
    expect(estimateRequested({ ...base, armed: true })).toBe(true)
    expect(estimateRequested({ ...base, mode: "auto" })).toBe(true)
    expect(estimateRequested({ ...base, enabled: false })).toBe(false)
    expect(estimateRequested({ ...base, estimate: false })).toBe(false)
  })
})

describe("progressVisible", () => {
  const base = {
    enabled: true,
    mode: "command" as const,
    running: true,
    armed: false,
    hasPlan: true,
    fallback: false,
  }

  it("hides an unarmed turn in command mode", () => {
    expect(progressVisible(base)).toBe(false)
    expect(progressVisible({ ...base, armed: true })).toBe(true)
  })

  it("follows a planned turn in auto mode", () => {
    expect(progressVisible({ ...base, mode: "auto" })).toBe(true)
    expect(progressVisible({ ...base, mode: "auto", hasPlan: false })).toBe(false)
    expect(progressVisible({ ...base, mode: "auto", hasPlan: false, fallback: true })).toBe(true)
  })

  it("follows a model estimate without a plan", () => {
    expect(progressVisible({ ...base, mode: "auto", hasPlan: false, hasEstimate: true })).toBe(true)
    expect(progressVisible({ ...base, mode: "auto", hasEstimate: true, running: false })).toBe(
      false,
    )
  })

  it("never shows while idle or disabled", () => {
    expect(progressVisible({ ...base, armed: true, running: false })).toBe(false)
    expect(progressVisible({ ...base, armed: true, enabled: false })).toBe(false)
  })
})
