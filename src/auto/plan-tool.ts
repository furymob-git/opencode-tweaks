import { parseTaskGraph, type TaskGraph, topologicalWaves, validateGraph } from "./task-graph"
import type { AutoTool } from "./tools"

/** The accepted graph of a session, kept in memory for the turn. */
export interface PlanStore {
  get(sessionID: string): TaskGraph | undefined
  set(sessionID: string, graph: TaskGraph): void
  clear(sessionID: string): void
}

export function createPlanStore(): PlanStore {
  const graphs = new Map<string, TaskGraph>()
  return {
    get: (sessionID) => graphs.get(sessionID),
    set: (sessionID, graph) => {
      graphs.set(sessionID, graph)
    },
    clear: (sessionID) => {
      graphs.delete(sessionID)
    },
  }
}

export interface PlanContext {
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown>
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

export const PLAN_INPUT = {
  type: "object",
  properties: {
    goal: { type: "string" },
    size: { type: "string", enum: ["small", "medium", "large"] },
    needsPlan: { type: "boolean" },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          kind: { type: "string", enum: ["research", "edit", "verify", "review"] },
          files: { type: "array", items: { type: "string" } },
          deps: { type: "array", items: { type: "string" } },
          role: { type: "string" },
          acceptance: { type: "string" },
          verify: { type: "array", items: { type: "string" } },
          isolation: { type: "string", enum: ["readonly", "worktree"] },
          effort: { type: "number" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    show: { type: "boolean" },
  },
  additionalProperties: false,
} as const

function reply(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] }
}

/** The graph in the shape the conductor reads back. */
export function describeGraph(graph: TaskGraph): unknown {
  const waves = topologicalWaves(graph) ?? []
  return {
    goal: graph.goal,
    size: graph.size,
    needsPlan: graph.needsPlan,
    tasks: graph.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      role: task.role,
      kind: task.kind,
      files: task.files,
      deps: task.deps,
      isolation: task.isolation,
      ...(task.effort === undefined ? {} : { effort: task.effort }),
    })),
    waves: waves.map((wave, index) => ({
      index,
      tasks: wave.map((task) => task.id),
    })),
  }
}

/**
 * The `auto_plan` tool: the conductor stores the planner's graph after
 * validation, or gets the exact errors back to fix it. The accepted graph is
 * kept per session so later steps can read the waves.
 */
export function planTool(context: PlanContext, store: PlanStore): AutoTool {
  return {
    name: "auto_plan",
    description:
      "Store the planner's task graph for this Auto turn after validating it. Send goal, size, needsPlan and tasks; on invalid input the exact errors come back, on success the waves are returned so you can delegate them in order. Send { show: true } to read the stored graph again. Only the Auto conductor may call it.",
    input: PLAN_INPUT,
    execute: async (raw, toolContext) => {
      const caller = record(await context.session.get({ sessionID: toolContext.sessionID }))
      if (caller?.agent !== "auto") {
        return reply({ status: "rejected", error: "only the Auto conductor may plan" })
      }

      const input = record(raw) ?? {}
      if (input.show === true) {
        const stored = store.get(toolContext.sessionID)
        return reply(
          stored
            ? { status: "stored", ...(describeGraph(stored) as object) }
            : { status: "empty", waves: [] },
        )
      }

      const graph = parseTaskGraph(input)
      if (!graph) {
        return reply({
          status: "rejected",
          errors: ["goal and at least one task with a title are required"],
        })
      }

      const errors = validateGraph(graph)
      if (errors.length > 0) return reply({ status: "rejected", errors })

      store.set(toolContext.sessionID, graph)
      return reply({ status: "accepted", ...(describeGraph(graph) as object) })
    },
  }
}
