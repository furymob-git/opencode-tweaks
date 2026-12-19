export type TaskKind = "research" | "edit" | "verify" | "review"
export type TaskIsolation = "readonly" | "worktree"
export type GraphSize = "small" | "medium" | "large"

/** One unit of work the planner produced. */
export interface AutoTask {
  readonly id: string
  readonly title: string
  readonly kind: TaskKind
  readonly files: readonly string[]
  readonly deps: readonly string[]
  readonly role: string
  readonly acceptance: string
  readonly verify: readonly string[]
  readonly isolation: TaskIsolation
  /** Difficulty 0..5, which picks the effort variant of the model. */
  readonly effort?: number
}

export interface TaskGraph {
  readonly goal: string
  readonly size: GraphSize
  readonly needsPlan: boolean
  readonly tasks: readonly AutoTask[]
}

const KINDS = new Set<TaskKind>(["research", "edit", "verify", "review"])
const SIZES = new Set<GraphSize>(["small", "medium", "large"])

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
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
}

function task(value: unknown, index: number): AutoTask | undefined {
  const item = record(value)
  if (!item) return undefined

  const title = stringValue(item.title)?.trim()
  if (!title) return undefined

  const id = stringValue(item.id)?.trim() || `t${index + 1}`
  const kind = KINDS.has(item.kind as TaskKind) ? (item.kind as TaskKind) : "edit"
  const effort =
    typeof item.effort === "number" && Number.isFinite(item.effort)
      ? Math.max(0, Math.min(5, Math.round(item.effort)))
      : undefined

  return {
    id,
    title,
    kind,
    files: [...new Set(stringList(item.files))],
    deps: [...new Set(stringList(item.deps))].filter((dep) => dep !== id),
    role: stringValue(item.role)?.trim() || (kind === "review" ? "reviewer" : "worker"),
    acceptance: stringValue(item.acceptance)?.trim() ?? "",
    verify: stringList(item.verify),
    isolation:
      item.isolation === "readonly" || item.isolation === "worktree"
        ? item.isolation
        : kind === "research" || kind === "review" || kind === "verify"
          ? "readonly"
          : "worktree",
    ...(effort === undefined ? {} : { effort }),
  }
}

/**
 * Reads a planner's JSON. Invalid tasks are dropped, IDs are de-duplicated and
 * dependencies on missing tasks are removed, so a sloppy model output becomes
 * a usable graph instead of a crash. Structural errors are reported by
 * `validateGraph`.
 */
export function parseTaskGraph(value: unknown): TaskGraph | undefined {
  const item = record(value)
  if (!item) return undefined

  const goal = stringValue(item.goal)?.trim()
  if (!goal) return undefined

  const seen = new Set<string>()
  const tasks: AutoTask[] = []
  for (const [index, entry] of (Array.isArray(item.tasks) ? item.tasks : []).entries()) {
    const parsed = task(entry, index)
    if (!parsed || seen.has(parsed.id)) continue
    seen.add(parsed.id)
    tasks.push(parsed)
  }

  const ids = new Set(tasks.map((entry) => entry.id))
  return {
    goal,
    size: SIZES.has(item.size as GraphSize) ? (item.size as GraphSize) : "small",
    needsPlan: item.needsPlan !== false,
    tasks: tasks.map((entry) => ({
      ...entry,
      deps: entry.deps.filter((dep) => ids.has(dep)),
    })),
  }
}

/** Ids reachable by following dependencies from a task. */
function ancestors(graph: TaskGraph, id: string): Set<string> {
  const byID = new Map(graph.tasks.map((entry) => [entry.id, entry]))
  const seen = new Set<string>()
  const queue = [...(byID.get(id)?.deps ?? [])]

  while (queue.length > 0) {
    const next = queue.shift()
    if (!next || seen.has(next)) continue
    seen.add(next)
    queue.push(...(byID.get(next)?.deps ?? []))
  }

  return seen
}

/**
 * Problems that make a graph unsafe to run: unknown dependencies, cycles,
 * duplicate IDs, and two tasks that share a file without one depending on the
 * other. The last one is what prevents two workers from editing the same file.
 */
export function validateGraph(graph: TaskGraph): string[] {
  const errors: string[] = []
  const ids = new Set<string>()

  for (const entry of graph.tasks) {
    if (ids.has(entry.id)) errors.push(`duplicate task ${entry.id}`)
    ids.add(entry.id)
  }
  if (graph.tasks.length === 0) errors.push("no tasks")

  for (const entry of graph.tasks) {
    for (const dep of entry.deps) {
      if (!ids.has(dep)) errors.push(`${entry.id} depends on missing ${dep}`)
    }
  }

  // A cycle is a task that reaches itself through its dependencies.
  for (const entry of graph.tasks) {
    if (ancestors(graph, entry.id).has(entry.id)) errors.push(`cycle at ${entry.id}`)
  }

  const owners = new Map<string, string[]>()
  for (const entry of graph.tasks) {
    for (const file of entry.files) {
      owners.set(file, [...(owners.get(file) ?? []), entry.id])
    }
  }
  for (const [file, tasks] of owners) {
    if (tasks.length < 2) continue
    const ordered = tasks.every((a) =>
      tasks.every((b) => a === b || ancestors(graph, b).has(a) || ancestors(graph, a).has(b)),
    )
    if (!ordered) errors.push(`${file} shared by ${tasks.join(", ")} without a dependency`)
  }

  return errors
}

/**
 * Tasks grouped into waves: everything in a wave is ready at the same time and
 * may run in parallel. Returns undefined when the graph has a cycle.
 */
export function topologicalWaves(graph: TaskGraph): AutoTask[][] | undefined {
  const remaining = new Map(graph.tasks.map((entry) => [entry.id, entry]))
  const done = new Set<string>()
  const waves: AutoTask[][] = []

  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((entry) =>
      entry.deps.every((dep) => done.has(dep) || !remaining.has(dep)),
    )
    if (ready.length === 0) return undefined

    waves.push(ready)
    for (const entry of ready) {
      remaining.delete(entry.id)
      done.add(entry.id)
    }
  }

  return waves
}

/** Files a task may edit, keyed by the single task that owns them. */
export function fileOwners(graph: TaskGraph): Map<string, string> {
  const owners = new Map<string, string>()
  for (const entry of graph.tasks) {
    for (const file of entry.files) {
      if (!owners.has(file)) owners.set(file, entry.id)
    }
  }
  return owners
}
