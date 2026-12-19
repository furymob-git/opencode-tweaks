import { type CommandRunner, gitMergeOps, processRunner } from "./git-merge"
import { type MergeCandidate, runMergeQueue } from "./merge"
import type { AutoTool } from "./tools"
import type { SpanInput } from "./trace"

/** The host pieces the integrate tool reads, declared structurally. */
export interface IntegrateContext {
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<unknown>
  }
}

export interface IntegrateOptions {
  /** Injected in tests; the real tool runs git directly. */
  readonly runner?: CommandRunner
  /** Default checks when the call does not pass any. */
  readonly verify?: readonly string[]
  readonly trace?: (span: SpanInput) => void
}

export interface IntegrateInput {
  readonly candidates: readonly MergeCandidate[]
  readonly verify: readonly string[]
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

/** Reads the candidates and checks, dropping malformed candidates. */
export function parseIntegrateInput(value: unknown): IntegrateInput | undefined {
  const item = record(value)
  if (!item || !Array.isArray(item.candidates)) return undefined

  const candidates: MergeCandidate[] = []
  for (const entry of item.candidates) {
    const candidate = record(entry)
    const id = stringValue(candidate?.id)?.trim()
    const branch = stringValue(candidate?.branch)?.trim()
    if (!id || !branch) continue
    candidates.push({
      id,
      branch,
      files: stringList(candidate?.files),
      ...(stringValue(candidate?.worktree) ? { worktree: stringValue(candidate?.worktree) } : {}),
    })
  }

  if (candidates.length === 0) return undefined
  return { candidates, verify: stringList(item.verify) }
}

export const INTEGRATE_INPUT = {
  type: "object",
  properties: {
    candidates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          branch: { type: "string" },
          files: { type: "array", items: { type: "string" } },
          worktree: { type: "string" },
        },
        required: ["id", "branch"],
        additionalProperties: false,
      },
    },
    verify: { type: "array", items: { type: "string" } },
  },
  required: ["candidates"],
  additionalProperties: false,
} as const

function reply(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] }
}

/**
 * The `auto_integrate` tool: the integrator hands the finished branches to the
 * merge queue, which only advances the base when a candidate is clean and its
 * checks pass. Only the Auto conductor or integrator may call it.
 */
export function integrateTool(context: IntegrateContext, options: IntegrateOptions = {}): AutoTool {
  return {
    name: "auto_integrate",
    description:
      "Merge finished Auto task branches into the current integration base, one at a time. It previews conflicts with merge-tree, rebases in the task worktree, regenerates lockfiles, runs the given checks, and fast-forwards only when the result is green. Pass each candidate's branch, changed files and worktree. Only the Auto conductor or integrator may call it.",
    input: INTEGRATE_INPUT,
    execute: async (raw, toolContext) => {
      const input = parseIntegrateInput(raw)
      if (!input) return reply({ status: "rejected", error: "candidates are required" })

      const caller = record(await context.session.get({ sessionID: toolContext.sessionID }))
      if (caller?.agent !== "auto" && caller?.agent !== "auto-integrator") {
        return reply({
          status: "rejected",
          error: "only the Auto conductor or integrator may integrate",
        })
      }

      const directory = stringValue(record(caller.location)?.directory)
      if (!directory) return reply({ status: "rejected", error: "the caller has no directory" })

      const started = Date.now()
      const report = await runMergeQueue(
        gitMergeOps({
          run: options.runner ?? processRunner(),
          baseDirectory: directory,
          base: "HEAD",
          worktreeFor: (candidate) => candidate.worktree,
          verify: input.verify.length > 0 ? input.verify : options.verify,
        }),
        input.candidates,
      )

      options.trace?.({
        turn: toolContext.sessionID,
        id: `integrate-${started}`,
        name: "auto.integrate",
        kind: "merge",
        status: report.failed ? "error" : "ok",
        durationMs: Date.now() - started,
        attributes: {
          "auto.merged": report.merged.length,
          "auto.failed": report.failed?.id ?? "",
        },
        input: input.candidates.map((candidate) => candidate.id).join(", "),
        output: report.log.join("\n"),
        ...(report.failed ? { error: report.failed.detail } : {}),
      })

      return reply(report)
    },
  }
}
