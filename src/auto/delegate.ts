export type DelegateRole = "scout" | "planner" | "worker" | "reviewer" | "integrator"

export const DELEGATE_ROLES: readonly DelegateRole[] = [
  "scout",
  "planner",
  "worker",
  "reviewer",
  "integrator",
]

/** A structured brief the conductor sends to one subagent. */
export interface DelegateInput {
  readonly role: DelegateRole
  readonly brief: string
  readonly title?: string
  readonly files: readonly string[]
  readonly acceptance?: string
  readonly verify: readonly string[]
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export interface DelegateResult {
  readonly sessionID: string
  readonly role: DelegateRole
  readonly status: "done" | "failed" | "rejected"
  readonly report?: string
  readonly data?: unknown
  readonly error?: string
}

export interface DelegateSessionContext {
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown>
    create(input: {
      readonly parentID: string
      readonly agent: string
      readonly title?: string
      readonly model?: ModelRef
      readonly location?: { readonly directory: string }
    }): Promise<unknown>
    prompt(input: { readonly sessionID: string; readonly text: string }): Promise<unknown>
    wait(input: { readonly sessionID: string }): Promise<unknown>
    context(input: { readonly sessionID: string }): Promise<readonly unknown[]>
    interrupt(input: { readonly sessionID: string }): Promise<unknown>
  }
}

export interface DelegateOptions {
  readonly agentFor: (role: DelegateRole) => string
  readonly modelFor: (role: DelegateRole) => ModelRef | undefined
  /** Deepest session allowed to delegate. Auto is 0, its worker 1. */
  readonly maxDepth?: number
  readonly timeoutMs?: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
}

export function isDelegateRole(value: unknown): value is DelegateRole {
  return typeof value === "string" && (DELEGATE_ROLES as readonly string[]).includes(value)
}

/** Reads a tool call. The brief is the only required field; role defaults to worker. */
export function parseDelegateInput(value: unknown): DelegateInput | undefined {
  const item = record(value)
  const brief = stringValue(item?.brief)?.trim()
  if (!item || !brief) return undefined

  return {
    role: isDelegateRole(item.role) ? item.role : "worker",
    brief,
    title: stringValue(item.title)?.trim(),
    files: stringList(item.files),
    acceptance: stringValue(item.acceptance)?.trim(),
    verify: stringList(item.verify),
  }
}

/** The message the child receives. Everything variable stays at the end. */
export function briefText(input: DelegateInput): string {
  const lines = [`Goal: ${input.brief}`]
  if (input.files.length > 0) lines.push(`Owned files: ${input.files.join(", ")}`)
  if (input.acceptance) lines.push(`Acceptance: ${input.acceptance}`)
  if (input.verify.length > 0) lines.push(`Verify with: ${input.verify.join(" && ")}`)
  lines.push(
    'Return only JSON: {"status":"done|blocked","summary":"...","files":["..."],"tests":{"command":"...","passed":true},"blockers":["..."]}',
  )
  return lines.join("\n")
}

/** The last assistant text of a child conversation, with its JSON when it is one. */
export function lastReport(
  messages: readonly unknown[],
): { readonly text: string; readonly data?: unknown } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "assistant") continue

    const content = message.content
    if (!Array.isArray(content)) continue

    for (let part = content.length - 1; part >= 0; part--) {
      const item = record(content[part])
      if (item?.type !== "text") continue

      const text = stringValue(item.text)?.trim()
      if (!text) continue

      if (text.startsWith("{")) {
        try {
          return { text, data: JSON.parse(text) }
        } catch {
          // A truncated or prose-wrapped object still counts as a report.
        }
      }
      return { text }
    }
  }

  return undefined
}

/** How many parents a session has. Auto is 0, its direct child 1. */
export async function sessionDepth(
  context: DelegateSessionContext,
  sessionID: string,
): Promise<number> {
  let depth = 0
  const seen = new Set<string>()
  let current = record(await context.session.get({ sessionID }))

  while (current && typeof current.parentID === "string" && !seen.has(current.parentID)) {
    seen.add(current.parentID)
    depth++
    current = record(await context.session.get({ sessionID: current.parentID }))
  }

  return depth
}

async function waitFor(
  work: Promise<unknown>,
  timeoutMs: number,
  onTimeout: () => Promise<void>,
): Promise<"done" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs)
  })

  const outcome = await Promise.race([work.then(() => "done" as const), timeout])
  if (timer) clearTimeout(timer)
  if (outcome === "timeout") await onTimeout()
  return outcome
}

/**
 * Runs one role in a child session and returns its report. The child gets an
 * explicit agent and model, so a task never changes the model of the session
 * that spawned it. Only an `auto` conductor may delegate, and depth is capped.
 */
export async function delegateTask(
  context: DelegateSessionContext,
  options: DelegateOptions,
  callerSessionID: string,
  input: DelegateInput,
): Promise<DelegateResult> {
  const caller = record(await context.session.get({ sessionID: callerSessionID }))
  if (!caller) {
    return {
      sessionID: "",
      role: input.role,
      status: "rejected",
      error: "caller session not found",
    }
  }
  if (caller.agent !== "auto") {
    return {
      sessionID: "",
      role: input.role,
      status: "rejected",
      error: "only the Auto conductor may delegate",
    }
  }

  const depth = await sessionDepth(context, callerSessionID)
  if (depth >= (options.maxDepth ?? 2)) {
    return {
      sessionID: "",
      role: input.role,
      status: "rejected",
      error: `delegation depth ${depth} is the maximum`,
    }
  }

  const agent = options.agentFor(input.role)
  const model = options.modelFor(input.role)
  const location = record(caller.location)
  const directory = stringValue(location?.directory)

  let childID = ""
  try {
    const created = record(
      await context.session.create({
        parentID: callerSessionID,
        agent,
        title: input.title ?? `${input.role}: ${input.brief.slice(0, 60)}`,
        ...(model ? { model } : {}),
        ...(directory ? { location: { directory } } : {}),
      }),
    )

    childID = stringValue(created?.id) ?? ""
    if (!childID) throw new Error("the child session has no id")

    await context.session.prompt({ sessionID: childID, text: briefText(input) })

    const outcome = await waitFor(
      context.session.wait({ sessionID: childID }),
      options.timeoutMs ?? 10 * 60_000,
      async () => {
        await context.session.interrupt({ sessionID: childID }).catch(() => {})
      },
    )
    if (outcome === "timeout") throw new Error("the subagent timed out")

    const report = lastReport(await context.session.context({ sessionID: childID }))
    return {
      sessionID: childID,
      role: input.role,
      status: "done",
      report: report?.text,
      data: report?.data,
    }
  } catch (error) {
    return {
      sessionID: childID,
      role: input.role,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** The JSON schema of the tool input. */
export const DELEGATE_INPUT = {
  type: "object",
  properties: {
    role: { type: "string", enum: [...DELEGATE_ROLES] },
    brief: { type: "string" },
    title: { type: "string" },
    files: { type: "array", items: { type: "string" } },
    acceptance: { type: "string" },
    verify: { type: "array", items: { type: "string" } },
  },
  required: ["brief"],
  additionalProperties: false,
} as const
