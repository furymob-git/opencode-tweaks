/** One content part of a tool result; file parts are left untouched. */
export interface ToolContentPart {
  readonly type: string
  readonly text?: string
}

export interface ToolResultLike {
  readonly content?: string | readonly ToolContentPart[]
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** Rough token count of English, code and JSON text. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/**
 * Keeps the head and the tail of a long text and marks the cut. Errors and
 * totals usually sit at the end, so a head-only cut would hide them.
 */
export function pruneText(
  text: string,
  maxTokens: number,
): { readonly text: string; readonly omitted: number } {
  const budget = Math.max(1, Math.floor(maxTokens)) * 4
  if (text.length <= budget) return { text, omitted: 0 }

  const headSize = Math.floor(budget * 0.6)
  const tailSize = Math.max(0, budget - headSize - 80)
  const head = text.slice(0, headSize)
  const tail = tailSize > 0 ? text.slice(text.length - tailSize) : ""
  const middle = text.slice(headSize, text.length - tailSize)
  const lines = middle.split("\n").length
  const marker = `\n[... ${lines} lines omitted ...]\n`

  return { text: `${head}${marker}${tail}`, omitted: lines }
}

/**
 * Prunes every text part under one token budget and keeps the other parts as
 * they are. The budget is shared so a result with several parts stays bounded.
 */
export function pruneContent(
  content: string | readonly ToolContentPart[] | undefined,
  maxTokens: number,
): { readonly content: string | ToolContentPart[] | undefined; readonly omitted: number } {
  if (content === undefined) return { content, omitted: 0 }

  if (typeof content === "string") {
    const pruned = pruneText(content, maxTokens)
    return { content: pruned.text, omitted: pruned.omitted }
  }

  let remaining = Math.max(1, maxTokens)
  let omitted = 0
  const parts: ToolContentPart[] = []

  for (const part of content) {
    if (part.type !== "text" || typeof part.text !== "string") {
      parts.push(part)
      continue
    }

    const pruned = pruneText(part.text, remaining)
    remaining = Math.max(1, remaining - approxTokens(pruned.text))
    omitted += pruned.omitted
    parts.push({ ...part, text: pruned.text })
  }

  return { content: parts, omitted }
}

/** A copy of the result with a pruned body and the omission recorded. */
export function pruneResult(
  result: ToolResultLike,
  maxTokens: number,
): { readonly result: ToolResultLike; readonly omitted: number } {
  const pruned = pruneContent(result.content, maxTokens)
  if (pruned.omitted === 0) return { result, omitted: 0 }

  return {
    result: {
      ...result,
      content: pruned.content,
      metadata: { ...result.metadata, autoPruned: pruned.omitted },
    },
    omitted: pruned.omitted,
  }
}

/** The tool hook event Auto reads; `result` is replaced, never edited in place. */
export interface PruneEvent {
  readonly tool: string
  readonly sessionID: string
  readonly id: string
  readonly status: "completed" | "error"
  result?: ToolResultLike
}

export interface PruneContext {
  readonly tool: {
    hook(
      name: "execute.after",
      callback: (event: PruneEvent) => Promise<void> | void,
    ): Promise<{ dispose(): Promise<void> }>
  }
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown>
  }
}

export interface PruneOptions {
  enabled(): boolean
  maxTokens(): number
}

export interface AutoPruning {
  /** The untrimmed result of a call, for `auto_recall`. */
  recall(id: string): ToolResultLike | undefined
  dispose(): Promise<void>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/** Whether a session descends from an Auto turn. */
async function autoSession(context: PruneContext, sessionID: string): Promise<boolean> {
  let current = record(await context.session.get({ sessionID }))
  const seen = new Set<string>()

  while (current && !seen.has(String(current.id))) {
    if (current.agent === "auto") return true
    seen.add(String(current.id))
    const parentID = current.parentID
    if (typeof parentID !== "string") return false
    current = record(await context.session.get({ sessionID: parentID }))
  }

  return false
}

const MAX_ORIGINALS = 100

/**
 * Trims large tool outputs of Auto sessions so a long turn does not drown the
 * model. The original stays in memory for a later `auto_recall`; nothing is
 * written to disk and other sessions are never touched.
 */
export async function startAutoPruning(
  context: PruneContext,
  options: PruneOptions,
): Promise<AutoPruning> {
  const originals = new Map<string, ToolResultLike>()

  const remember = (id: string, result: ToolResultLike) => {
    originals.set(id, result)
    while (originals.size > MAX_ORIGINALS) {
      const oldest = originals.keys().next().value
      if (oldest === undefined) break
      originals.delete(oldest)
    }
  }

  const registration = await context.tool.hook("execute.after", async (event) => {
    if (!options.enabled() || event.status !== "completed" || !event.result) return
    if (!(await autoSession(context, event.sessionID))) return

    const pruned = pruneResult(event.result, options.maxTokens())
    if (pruned.omitted === 0) return

    remember(event.id, event.result)
    event.result = pruned.result
  })

  return {
    recall: (id) => originals.get(id),
    dispose: () => registration.dispose(),
  }
}
