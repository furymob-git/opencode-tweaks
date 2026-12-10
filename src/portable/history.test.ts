import { describe, expect, it } from "vitest"
import type { PortableTransfer } from "./format"
import { trimToLastSummary } from "./history"

function transfer(messages: unknown[]): PortableTransfer {
  return {
    info: {
      id: "ses_test",
      projectID: "project",
      time: { updated: 1 },
      location: { directory: "/workspace" },
    },
    messages,
  }
}

function message(id: string, type = "user"): Record<string, unknown> {
  return { id, type, text: id }
}

function summary(id: string, keepID: string | undefined, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "compaction",
    status: "completed",
    summary: "The summary",
    ...(keepID === undefined ? {} : { metadata: { keepID } }),
    ...extra,
  }
}

function ids(data: PortableTransfer): unknown[] {
  return data.messages.map((item) => (item as { id: string }).id)
}

describe("portable history", () => {
  it("keeps everything without a compaction", () => {
    const data = transfer([message("a"), message("b")])
    expect(trimToLastSummary(data)).toBe(data)
  })

  it("starts at the message kept verbatim by the last summary", () => {
    const data = transfer([
      message("a"),
      message("b"),
      message("c"),
      summary("s1", "b"),
      message("d", "assistant"),
      summary("s2", "c"),
      message("e"),
    ])

    expect(ids(trimToLastSummary(data))).toEqual(["c", "s1", "d", "s2", "e"])
  })

  it("uses the last completed summary", () => {
    const data = transfer([
      message("a"),
      summary("s1", "a"),
      message("b"),
      summary("s2", "b"),
      message("c"),
    ])

    expect(ids(trimToLastSummary(data))).toEqual(["b", "s2", "c"])
  })

  it("keeps everything when the last summary has no keepID", () => {
    const data = transfer([message("a"), message("b"), summary("s1", undefined), message("c")])
    expect(trimToLastSummary(data)).toBe(data)
  })

  it("keeps everything when keepID is missing from the export", () => {
    const data = transfer([message("a"), message("b"), summary("s1", "gone")])
    expect(trimToLastSummary(data)).toBe(data)
  })

  it("keeps everything for a native or empty summary", () => {
    const native = transfer([message("a"), summary("s1", "a", { summary: "" })])
    expect(trimToLastSummary(native)).toBe(native)

    const running = transfer([message("a"), summary("s1", "a", { status: "running" })])
    expect(trimToLastSummary(running)).toBe(running)
  })

  it("keeps everything when a later compaction cannot be used", () => {
    const data = transfer([
      message("a"),
      summary("s1", "a"),
      message("b"),
      summary("s2", "b", { status: "failed", summary: "" }),
      message("c"),
    ])

    expect(trimToLastSummary(data)).toBe(data)
  })

  it("keeps everything when the kept message is already first", () => {
    const data = transfer([message("a"), message("b"), summary("s1", "a")])
    expect(trimToLastSummary(data)).toBe(data)
  })
})
