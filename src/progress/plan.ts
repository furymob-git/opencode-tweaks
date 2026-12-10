export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled"

export interface Todo {
  readonly content: string
  readonly status: TodoStatus
}

/** The plan the model already wrote with `todowrite`, before the revert boundary. */
export interface Plan {
  readonly todos: readonly Todo[]
  readonly messageID?: string
  readonly createdAt?: number
  /** True when the plan was written during the current turn. */
  readonly fresh: boolean
}

export interface PlanOptions {
  readonly messages: readonly unknown[]
  readonly startedAt?: number
  readonly boundary?: string
}

export type ProgressMode = "command" | "auto"

/** How long the finished bar stays by default, so a completion is visible. */
export const DEFAULT_COMPLETION_LINGER_MS = 2500

/** A hold after a turn ends: a delay in milliseconds, or until the next turn. */
export type CompletionLinger = number | "never"

/**
 * The configured hold after a completed turn. `never` keeps the finished bar
 * until the next turn starts; an unknown value falls back to the default.
 */
export function completionLinger(value: unknown): CompletionLinger {
  if (value === "never") return "never"

  const milliseconds =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN

  return Number.isFinite(milliseconds) && milliseconds >= 0
    ? milliseconds
    : DEFAULT_COMPLETION_LINGER_MS
}

export interface PlanSummary {
  readonly total: number
  readonly completed: number
  readonly fraction: number
  readonly current?: Todo
  readonly complete: boolean
}

/** What the strip renders, whichever source produced it. */
export interface ProgressSummary {
  readonly source: "plan" | "estimate"
  readonly fraction: number
  readonly complete: boolean
  /** The `3/5` or `67%` count; absent when a turn finishes without one. */
  readonly count?: string
  readonly current?: Todo
}

export interface VisibilityInput {
  readonly enabled: boolean
  readonly mode: ProgressMode
  readonly running: boolean
  readonly armed: boolean
  readonly hasPlan: boolean
  /** The current turn already reported a model estimate. */
  readonly hasEstimate?: boolean
  readonly fallback: boolean
}

export interface EstimateRequestInput {
  readonly enabled: boolean
  readonly estimate: boolean
  readonly mode: ProgressMode
  readonly armed: boolean
}

const TODO_STATUSES = new Set<TodoStatus>(["pending", "in_progress", "completed", "cancelled"])

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function messageCreated(message: Record<string, unknown>): number | undefined {
  const time = record(message.time)
  return time ? numberValue(time.created) : undefined
}

function partCreated(part: Record<string, unknown>): number | undefined {
  const time = record(part.time)
  return time ? numberValue(time.created) : undefined
}

function partCompleted(part: Record<string, unknown>): boolean {
  const time = record(part.time)
  return time ? numberValue(time.completed) !== undefined : false
}

interface TodoCall {
  readonly todos: unknown
  readonly created?: number
}

interface LastTodoCall extends TodoCall {
  readonly messageID?: string
  readonly createdAt?: number
}

function todoCall(part: unknown): TodoCall | undefined {
  const item = record(part)
  if (item?.type !== "tool" || item.name !== "todowrite") return undefined

  const state = record(item.state)
  if (state?.status !== "completed") return undefined

  const input = record(state.input)
  if (!input) return undefined

  return { todos: input.todos, created: partCreated(item) }
}

/** The input of the latest completed `todowrite` call before the revert boundary. */
function lastTodoCall(messages: readonly unknown[], boundary?: string): LastTodoCall | undefined {
  let end = messages.length
  if (boundary) {
    const index = messages.findIndex((message) => stringValue(record(message)?.id) === boundary)
    if (index >= 0) end = index
  }

  let latest: LastTodoCall | undefined
  for (let index = 0; index < end; index++) {
    const message = record(messages[index])
    if (message?.type !== "assistant") continue

    const content = message.content
    if (!Array.isArray(content)) continue

    const created = messageCreated(message)
    for (const part of content) {
      const call = todoCall(part)
      if (!call) continue
      latest = {
        ...call,
        messageID: stringValue(message.id),
        createdAt: call.created ?? created,
      }
    }
  }

  return latest
}

/** Reads the todo array from a tool input, dropping entries the UI cannot show. */
export function parseTodos(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []

  const todos: Todo[] = []
  for (const item of value) {
    const todo = record(item)
    if (!todo) continue

    const content = stringValue(todo.content)
    if (!content) continue

    const status = TODO_STATUSES.has(todo.status as TodoStatus)
      ? (todo.status as TodoStatus)
      : "pending"
    todos.push({ content, status })
  }

  return todos
}

/**
 * The plan the bar should show. A plan written during this turn is always
 * used. An older plan is used only while it still has work open: a completed
 * plan from a previous turn must not make the next turn look finished.
 */
export function readPlan(options: PlanOptions): Plan | undefined {
  const latest = lastTodoCall(options.messages, options.boundary)
  if (!latest) return undefined

  const todos = parseTodos(latest.todos)
  if (todos.length === 0) return undefined

  const open = todos.some((todo) => todo.status === "pending" || todo.status === "in_progress")
  const started = numberValue(options.startedAt)
  const fresh =
    started !== undefined && latest.createdAt !== undefined
      ? latest.createdAt >= started
      : started === undefined || open

  if (!fresh && !open) return undefined

  return {
    todos,
    messageID: latest.messageID,
    createdAt: latest.createdAt,
    fresh,
  }
}

/** Completed and total non-cancelled todos, plus the task the agent is on. */
export function planSummary(plan: Plan): PlanSummary {
  const todos = plan.todos.filter((todo) => todo.status !== "cancelled")
  const total = todos.length
  const completed = todos.filter((todo) => todo.status === "completed").length
  const current =
    todos.find((todo) => todo.status === "in_progress") ??
    todos.find((todo) => todo.status === "pending") ??
    todos.findLast((todo) => todo.status === "completed")

  return {
    total,
    completed,
    fraction: total > 0 ? completed / total : 0,
    current,
    complete: total > 0 && completed === total,
  }
}

/** The plan summary in the shape the strip renders, with its `3/5` count. */
export function planProgress(plan: Plan): ProgressSummary {
  const summary = planSummary(plan)
  return {
    source: "plan",
    fraction: summary.fraction,
    complete: summary.complete,
    count: `${summary.completed}/${summary.total}`,
    current: summary.current,
  }
}

/**
 * The start of the running execution. The server records it as soon as the
 * turn starts, so arming the bar late still reports the real elapsed time.
 */
export function turnStartedAt(
  busy: number | undefined,
  messages: readonly unknown[],
): number | undefined {
  const started = numberValue(busy)
  if (started !== undefined && started > 0) return started

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "user") continue
    const created = messageCreated(message)
    if (created !== undefined) return created
  }

  return undefined
}

/**
 * The line between this turn and the previous one. The busy timestamp is the
 * real start; a newer user message means the session record has not caught up
 * with a turn that just started. A steering message also moves the line
 * forward, which only makes the end check stricter.
 */
export function turnBoundary(
  startedAt: number | undefined,
  messages: readonly unknown[],
): number | undefined {
  let latestUser: number | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "user") continue
    latestUser = messageCreated(message)
    break
  }

  const started = numberValue(startedAt)
  if (started === undefined) return latestUser
  if (latestUser === undefined) return started
  return Math.max(started, latestUser)
}

/**
 * Whether the turn that started before `boundary` has ended. The client writes
 * an `idle` message when an execution finishes, before the session status
 * refresh lands. That marker lets the strip hide even when the status store
 * still reports the old turn as running.
 */
export function turnEnded(messages: readonly unknown[], boundary?: number): boolean {
  const end = numberValue(boundary)
  if (end === undefined) return false

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "idle") continue
    const created = messageCreated(message)
    return created !== undefined && created >= end
  }

  return false
}

/**
 * The session clock flips to idle when an execution ends. Only compare the
 * timestamps while the recorded busy start is still the boundary; once a newer
 * user message exists, the session record belongs to the previous turn.
 */
export function turnEndedByClock(
  times: { readonly busy?: number; readonly idle?: number } | undefined,
  boundary?: number,
): boolean {
  const busy = numberValue(times?.busy)
  const idle = numberValue(times?.idle)
  if (busy === undefined || idle === undefined) return false
  if (numberValue(boundary) !== busy) return false
  return idle >= busy
}

function toolLabel(name: string, preparing: boolean): string {
  switch (name) {
    case "bash":
    case "shell":
      return preparing ? "Preparing command" : "Running command"
    case "execute":
      return preparing ? "Preparing code" : "Running code"
    case "edit":
    case "write":
    case "patch":
      return "Editing"
    case "read":
    case "grep":
    case "glob":
    case "list":
      return "Reading"
    case "task":
      return preparing ? "Preparing subagent" : "Running subagent"
    default:
      return name ? `${preparing ? "Preparing" : "Running"} ${name}` : "Working"
  }
}

/** What the running turn is doing, read from the parts the model already streams. */
export function activityLabel(messages: readonly unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index])
    if (message?.type !== "assistant") continue

    const content = message.content
    if (!Array.isArray(content)) continue

    const completed = record(message.time)?.completed !== undefined
    for (let partIndex = content.length - 1; partIndex >= 0; partIndex--) {
      const part = record(content[partIndex])
      if (!part) continue

      if (part.type === "tool") {
        const state = record(part.state)
        const status = state?.status
        if (status === "running" || status === "streaming") {
          return toolLabel(stringValue(part.name) ?? "", status === "streaming")
        }
      }

      if (part.type === "reasoning" && !completed && !partCompleted(part)) return "Thinking"
      if (part.type === "text" && !completed) return "Writing"
    }
  }

  return "Working"
}

/** `42s`, `12m 34s`, `1h 04m`. */
export function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60) return `${seconds}s`

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest === 0 ? `${minutes}m` : `${minutes}m ${String(rest).padStart(2, "0")}s`
  }

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h ${String(rest).padStart(2, "0")}m`
}

/**
 * Whether the strip belongs on screen this frame. The command arms one turn;
 * auto mode follows any turn that has a plan or a model estimate, or any turn
 * when fallback is enabled. An armed turn always shows, so `/progress` can
 * force the activity bar when the model never wrote a plan.
 */
export function progressVisible(input: VisibilityInput): boolean {
  if (!input.enabled || !input.running) return false
  if (input.armed) return true
  if (input.mode !== "auto") return false
  return input.hasPlan || input.hasEstimate === true || input.fallback
}

/**
 * Whether the model estimate instruction can drive a visible strip this turn.
 * The command mode only arms one turn, so an unarmed turn must not spend the
 * prompt tokens. Auto mode may show an estimate on any turn.
 */
export function estimateRequested(input: EstimateRequestInput): boolean {
  if (!input.enabled || !input.estimate) return false
  return input.mode === "auto" || input.armed
}
