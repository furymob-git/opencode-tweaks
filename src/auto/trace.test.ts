import { afterEach, describe, expect, it, vi } from "vitest"
import {
  bounded,
  decodeSpans,
  encodeSpan,
  expiredTraces,
  redact,
  startAutoTrace,
  type TraceSpan,
  type TraceStorage,
  traceDay,
  traceKey,
  traceTurn,
} from "./trace"

afterEach(() => {
  vi.useRealTimers()
})

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const storage: TraceStorage = {
    get: async (key) => data.get(key),
    set: async (key, value) => {
      data.set(key, value)
    },
    remove: async (key) => {
      data.delete(key)
    },
    scan: async ({ prefix, after, limit }) => {
      const keys = [...data.keys()].filter((key) => key.startsWith(prefix)).sort()
      const start = after ? keys.findIndex((key) => key > after) : 0
      const slice = keys.slice(Math.max(0, start), Math.max(0, start) + (limit ?? 200))
      const rest = keys.length > Math.max(0, start) + slice.length
      return {
        entries: slice.map((key) => ({ key })),
        ...(rest ? { next: slice.at(-1) } : {}),
      }
    },
  }
  return { storage, data }
}

const span = {
  turn: "ses_turn",
  id: "s1",
  name: "auto.delegate",
  kind: "agent" as const,
  status: "ok" as const,
  attributes: { "auto.role": "worker" },
  input: "brief",
  output: "report",
}

describe("trace redaction", () => {
  it("removes credentials", () => {
    const text = [
      "key sk-abcdefghijklmnopqrstuvwx",
      "ghp_abcdefghijklmnopqrstuvwxyz",
      "Authorization: Bearer abc.def.ghi",
      "password=hunter2secret",
      "-----BEGIN RSA PRIVATE KEY-----",
      "abc",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n")

    const clean = redact(text)
    expect(clean).not.toContain("sk-abc")
    expect(clean).not.toContain("ghp_abc")
    expect(clean).not.toContain("hunter2secret")
    expect(clean).not.toContain("BEGIN RSA")
    expect(clean).toContain("Bearer [redacted]")
  })

  it("keeps code and replaces the home directory", () => {
    const code = "const value = compute(input)\nreturn value"
    expect(redact(code, "C:/Users/Someone")).toBe(code)
    expect(redact("path C:/Users/Someone/repo", "C:/Users/Someone")).toBe("path ~/repo")
  })

  it("bounds long text and keeps its tail", () => {
    const text = `${"a".repeat(5000)}FINAL ERROR`
    const result = bounded(text, 1000)

    expect(result).toContain("chars omitted")
    expect(result.endsWith("FINAL ERROR")).toBe(true)
    expect(result.length).toBeLessThan(text.length)
    expect(bounded("short", 1000)).toBe("short")
  })
})

describe("trace keys", () => {
  it("round-trips a key", () => {
    const ts = Date.parse("2026-12-19T10:00:00.000Z")
    const key = traceKey(ts, "ses_abc/def")

    expect(key).toBe("auto-traces/2026-12-19/ses_abc-def.jsonl")
    expect(traceDay(key)).toBe("2026-12-19")
    expect(traceTurn(key)).toBe("ses_abc-def")
  })

  it("expires old days and keeps unreadable keys", () => {
    const now = Date.parse("2026-12-19T12:00:00.000Z")
    const keys = [
      "auto-traces/2026-12-01/old.jsonl",
      "auto-traces/2026-12-18/recent.jsonl",
      "auto-traces/2026-12-19/today.jsonl",
      "auto-traces/not-a-day/x.jsonl",
    ]

    expect(expiredTraces(keys, now, 7)).toEqual(["auto-traces/2026-12-01/old.jsonl"])
    expect(expiredTraces(keys, now, 0)).toEqual(keys)
  })
})

describe("span encoding", () => {
  const full: TraceSpan = {
    ts: 1,
    ...span,
    attributes: {},
  }

  it("round-trips a span", () => {
    expect(decodeSpans(encodeSpan(full))).toEqual([full])
  })

  it("skips a broken line and keeps the rest", () => {
    expect(decodeSpans(`${encodeSpan(full)}{broken\n${encodeSpan(full)}`)).toHaveLength(2)
  })
})

describe("trace recorder", () => {
  it("buffers spans, flushes them and reads the trace back", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"))
    const test = fakeStorage()
    const trace = startAutoTrace(test.storage, { enabled: () => true, days: () => 7 })

    trace.span(span)
    expect(test.data.size).toBe(0)

    await trace.flush()
    const key = "auto-traces/2026-12-19/ses_turn.jsonl"
    expect(decodeSpans(test.data.get(key) ?? "")).toHaveLength(1)

    expect(await trace.list()).toEqual([{ turn: "ses_turn", day: "2026-12-19", key }])
    expect(await trace.read("ses_turn")).toMatchObject({ turn: "ses_turn" })
    expect(await trace.read("missing")).toBeUndefined()

    trace.span({ ...span, id: "s2" })
    await trace.dispose()
    expect(decodeSpans(test.data.get(key) ?? "")).toHaveLength(2)
  })

  it("writes nothing when traces are off", async () => {
    const test = fakeStorage()
    const trace = startAutoTrace(test.storage, { enabled: () => false, days: () => 7 })

    trace.span(span)
    await trace.flush()

    expect(test.data.size).toBe(0)
  })

  it("sweeps files past the retention window", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"))
    const test = fakeStorage({
      "auto-traces/2026-12-01/old.jsonl": "{}\n",
      "auto-traces/2026-12-18/recent.jsonl": "{}\n",
    })
    const trace = startAutoTrace(test.storage, { enabled: () => true, days: () => 7 })

    expect(await trace.sweep()).toBe(1)
    expect([...test.data.keys()]).toEqual(["auto-traces/2026-12-18/recent.jsonl"])
  })
})
