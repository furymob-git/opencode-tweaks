export type SpanKind = "agent" | "model" | "tool" | "merge" | "verify" | "plan"
export type SpanStatus = "ok" | "error" | "running"

/**
 * One recorded step. Field names follow the GenAI conventions of
 * OpenTelemetry where they apply, so a trace reads like any other agent trace.
 */
export interface TraceSpan {
  readonly ts: number
  readonly turn: string
  readonly id: string
  readonly parent?: string
  readonly name: string
  readonly kind: SpanKind
  readonly status: SpanStatus
  readonly durationMs?: number
  readonly sessionID?: string
  readonly role?: string
  readonly model?: string
  readonly attributes: Readonly<Record<string, string | number | boolean>>
  readonly input?: string
  readonly output?: string
  readonly error?: string
}

export type SpanInput = Omit<TraceSpan, "ts" | "input" | "output" | "error"> & {
  readonly input?: string
  readonly output?: string
  readonly error?: string
}

export const TRACE_PREFIX = "auto-traces/"
const MAX_TEXT = 2000

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[redacted private key]",
  ],
  [/sk-ant-[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [/sk-[A-Za-z0-9_-]{16,}/g, "[redacted]"],
  [/github_pat_[A-Za-z0-9_]{20,}/g, "[redacted]"],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted]"],
  [/AKIA[0-9A-Z]{16}/g, "[redacted]"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]"],
  [
    /((?:api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization)\s*[:=]\s*["']?(?:Bearer|Basic)?\s*)[^\s"',}]{6,}/gi,
    "$1[redacted]",
  ],
]

/** Removes credentials and the home directory from text bound for a trace. */
export function redact(text: string, home?: string): string {
  let result = text
  for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement)
  if (home && home.length > 2) result = result.split(home).join("~")
  return result
}

/** Keeps a trace field bounded, preserving the tail where errors live. */
export function bounded(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  const tail = Math.max(0, max - head - 40)
  return `${text.slice(0, head)}\n[... ${text.length - head - tail} chars omitted ...]\n${
    tail > 0 ? text.slice(text.length - tail) : ""
  }`
}

/** `auto-traces/<day>/<turn>.jsonl`, with the day in the key for retention. */
export function traceKey(ts: number, turn: string): string {
  const day = new Date(ts).toISOString().slice(0, 10)
  return `${TRACE_PREFIX}${day}/${turn.replace(/[^a-zA-Z0-9_-]/g, "-")}.jsonl`
}

export function traceDay(key: string): string | undefined {
  const match = /^auto-traces\/(\d{4}-\d{2}-\d{2})\//.exec(key)
  return match?.[1]
}

export function traceTurn(key: string): string | undefined {
  return /^auto-traces\/\d{4}-\d{2}-\d{2}\/(.+)\.jsonl$/.exec(key)?.[1]
}

/** Keys older than the retention window. Unreadable keys are kept. */
export function expiredTraces(keys: readonly string[], now: number, days: number): string[] {
  if (!(days > 0)) return [...keys]
  const cutoff = now - days * 86_400_000

  return keys.filter((key) => {
    const day = traceDay(key)
    if (!day) return false
    return Date.parse(`${day}T00:00:00.000Z`) < cutoff
  })
}

export function encodeSpan(span: TraceSpan): string {
  return `${JSON.stringify(span)}\n`
}

/** Valid spans from a trace file; malformed lines are skipped. */
export function decodeSpans(content: string): TraceSpan[] {
  const spans: TraceSpan[] = []
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as TraceSpan
      if (typeof value?.id === "string" && typeof value?.name === "string") spans.push(value)
    } catch {
      // A half-written line never hides the rest of the trace.
    }
  }
  return spans
}

/** The storage calls the recorder uses, declared structurally. */
export interface TraceStorage {
  get(key: string): Promise<unknown | undefined>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
  scan(options: {
    readonly prefix: string
    readonly after?: string
    readonly limit?: number
  }): Promise<{ readonly entries: ReadonlyArray<{ readonly key: string }>; readonly next?: string }>
}

export interface TraceOptions {
  enabled(): boolean
  days(): number
  /** Replaces the home directory in recorded text. */
  home?: string
  flushEvery?: number
}

export interface TraceEntry {
  readonly turn: string
  readonly day: string
  readonly key: string
}

export interface TraceRecorder {
  span(input: SpanInput): void
  /** Writes every buffered span. */
  flush(): Promise<void>
  /** Trace files, newest key last. */
  list(): Promise<TraceEntry[]>
  /** One trace's JSONL, the newest when no turn is given. */
  read(turn?: string): Promise<{ turn: string; content: string } | undefined>
  /** Removes files past the retention window and returns how many. */
  sweep(): Promise<number>
  dispose(): Promise<void>
}

/**
 * Buffers spans in memory and appends them to the plugin storage. Nothing
 * leaves the machine, and only Auto-owned spans are ever written.
 */
export function startAutoTrace(storage: TraceStorage, options: TraceOptions): TraceRecorder {
  const buffers = new Map<string, string[]>()
  let queue: Promise<void> = Promise.resolve()

  /** Runs storage work one at a time and keeps its result. */
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function keys(): Promise<string[]> {
    const found: string[] = []
    let after: string | undefined

    for (let page = 0; page < 20; page++) {
      const result = await storage.scan({ prefix: TRACE_PREFIX, after, limit: 200 })
      for (const entry of result.entries) found.push(entry.key)
      if (!result.next) break
      after = result.next
    }

    return found.sort()
  }

  function entriesFrom(all: readonly string[]): TraceEntry[] {
    return all.flatMap((key) => {
      const day = traceDay(key)
      const turn = traceTurn(key)
      return day && turn ? [{ turn, day, key }] : []
    })
  }

  async function flushKey(key: string): Promise<void> {
    const lines = buffers.get(key)
    if (!lines?.length) return
    buffers.delete(key)

    const existing = await storage.get(key)
    const text = typeof existing === "string" ? existing : ""
    await storage.set(key, text + lines.join(""))
  }

  function flushAll(): Promise<void> {
    return serialize(async () => {
      for (const key of [...buffers.keys()]) await flushKey(key)
    })
  }

  function sweepNow(): Promise<number> {
    return serialize(async () => {
      const expired = expiredTraces(await keys(), Date.now(), options.days())
      for (const key of expired) await storage.remove(key)
      return expired.length
    })
  }

  return {
    span(input) {
      if (!options.enabled()) return

      const span: TraceSpan = {
        ...input,
        ts: Date.now(),
        attributes: input.attributes ?? {},
        ...(input.input === undefined ? {} : { input: bounded(redact(input.input, options.home)) }),
        ...(input.output === undefined
          ? {}
          : { output: bounded(redact(input.output, options.home)) }),
        ...(input.error === undefined ? {} : { error: bounded(redact(input.error, options.home)) }),
      }

      const key = traceKey(span.ts, span.turn)
      const buffer = buffers.get(key) ?? []
      buffer.push(encodeSpan(span))
      buffers.set(key, buffer)
      if (buffer.length >= (options.flushEvery ?? 20)) void flushAll()
    },

    flush: flushAll,

    async list() {
      return entriesFrom(await keys())
    },

    async read(turn) {
      const entries = entriesFrom(await keys())
      const found = turn ? entries.findLast((entry) => entry.turn === turn) : entries.at(-1)
      if (!found) return undefined
      const content = await storage.get(found.key)
      return { turn: found.turn, content: typeof content === "string" ? content : "" }
    },

    sweep: sweepNow,

    dispose: flushAll,
  }
}
