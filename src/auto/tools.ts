import { type BudgetDecision, canAfford } from "./budget"
import {
  briefText,
  DELEGATE_INPUT,
  type DelegateInput,
  type DelegateOptions,
  type DelegateSessionContext,
  delegateTask,
  parseDelegateInput,
  plannedCandidates,
} from "./delegate"
import type { SpanInput } from "./trace"

/** One tool Auto contributes to the host registry. */
export interface AutoTool {
  readonly name: string
  readonly description: string
  readonly input: unknown
  readonly execute: (
    input: unknown,
    context: { readonly sessionID: string },
  ) => Promise<{
    readonly output?: unknown
    readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  }>
}

export interface AutoToolEditor {
  /** The host narrows the tool itself; this module keeps its own shape. */
  add(tool: unknown): void
  remove(id: string): void
}

export interface AutoToolContext {
  readonly tool: {
    transform(callback: (editor: AutoToolEditor) => void): Promise<{ dispose(): Promise<void> }>
  }
}

function reply(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] }
}

export interface DelegateToolOptions extends DelegateOptions {
  readonly trace?: (span: SpanInput) => void
  /** The budget decision of the moment, checked before spawning. */
  readonly budget?: () => Promise<BudgetDecision>
  /** Estimated cost of one task, from the routed model. */
  readonly estimateFor?: (role: string, files: number) => number
}

/**
 * The `auto_delegate` tool: the conductor hands one task to one role and gets
 * the child's report back. The child runs in its own session with an explicit
 * model, so the parent's model and cache never change.
 */
export function delegateTool(
  context: DelegateSessionContext,
  options: DelegateToolOptions,
): AutoTool {
  return {
    name: "auto_delegate",
    description:
      "Run one role of the Auto team (scout, planner, worker, reviewer, integrator) in an isolated child session and return its JSON report. Give a precise brief with owned files, acceptance criteria and verification commands. `effort` (0..5) raises the model's effort variant for a hard task; the role's own need is the default. For a worker, `files` is enforced: editing is limited to those paths. `limits.deny` blocks tool actions and `limits.commands` allows only those shell prefixes (verification commands are always allowed). Only the Auto conductor may call it.",
    input: DELEGATE_INPUT,
    execute: async (raw, toolContext) => {
      const input: DelegateInput | undefined = parseDelegateInput(raw)
      if (!input) return reply({ status: "rejected", error: "a brief is required" })

      const started = Date.now()
      const model = options.modelFor(input.role, input.effort)
      const estimate =
        (options.estimateFor?.(input.role, input.files.length) ?? 0) *
        plannedCandidates(options, input.role)
      const decision = await options.budget?.()

      if (decision && !canAfford(decision, estimate)) {
        const rejected = {
          status: "rejected",
          error: decision.reason ?? "budget exhausted",
          cap: decision.cap,
          estimate,
        }
        options.trace?.({
          turn: toolContext.sessionID,
          id: `delegate-${started}`,
          name: "auto.delegate",
          kind: "agent",
          status: "error",
          durationMs: Date.now() - started,
          role: input.role,
          attributes: {
            "auto.role": input.role,
            "auto.status": "rejected",
            "auto.cap": decision.cap,
            "auto.estimate": estimate,
          },
          input: briefText(input),
          error: rejected.error,
        })
        return reply(rejected)
      }

      const result = await delegateTask(context, options, toolContext.sessionID, input)

      options.trace?.({
        turn: toolContext.sessionID,
        id: `delegate-${started}`,
        name: "auto.delegate",
        kind: "agent",
        status: result.status === "done" ? "ok" : "error",
        durationMs: Date.now() - started,
        role: input.role,
        ...(model ? { model: `${model.providerID}/${model.id}` } : {}),
        ...(result.sessionID ? { sessionID: result.sessionID } : {}),
        attributes: {
          "auto.role": input.role,
          "auto.status": result.status,
          "auto.worktree": result.worktree !== undefined,
          "auto.committed": result.committed === true,
          "auto.attempts": result.attempts ?? 1,
          "auto.models": result.models?.length ?? (model ? 1 : 0),
          ...(result.selection ? { "auto.selection": result.selection.reason } : {}),
        },
        input: briefText(input),
        ...(result.report ? { output: result.report } : {}),
        ...(result.error ? { error: result.error } : {}),
      })

      return reply(result)
    },
  }
}

export interface AutoTools {
  /** Adds or removes the Auto tools. Serialized, last call wins. */
  apply(enabled: boolean): Promise<void>
  dispose(): Promise<void>
}

/** Keeps the Auto tools in the host registry while Auto is enabled. */
export function startAutoTools(context: AutoToolContext, tools: readonly AutoTool[]): AutoTools {
  let registration: { dispose(): Promise<void> } | undefined
  let pending: Promise<void> = Promise.resolve()

  async function applyNow(enabled: boolean): Promise<void> {
    await registration?.dispose()
    registration = undefined

    registration = await context.tool.transform((editor) => {
      for (const tool of tools) editor.remove(tool.name)
      if (enabled) for (const tool of tools) editor.add(tool)
    })
  }

  return {
    apply(enabled) {
      pending = pending.then(() => applyNow(enabled)).catch(() => {})
      return pending
    },
    async dispose() {
      await registration?.dispose()
      registration = undefined
    },
  }
}
