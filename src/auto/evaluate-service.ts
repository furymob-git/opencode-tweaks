import { tmpdir } from "node:os"
import {
  autoSolver,
  type EvaluationReport,
  evaluateCases,
  GOLDEN_CASES,
  type SolverSessionContext,
} from "./evaluate"
import { isFreeModel, modelPool } from "./models"

/** The host pieces the evaluation RPC uses, declared structurally. */
export interface EvaluationContext extends SolverSessionContext {
  readonly model: { list(): Promise<{ readonly data: readonly unknown[] }> }
}

export interface EvaluationOptions {
  /** How many golden cases to run, from the first. Defaults to one. */
  readonly cases?: number
  readonly timeoutMs?: number
  readonly root?: string
  readonly agent?: string
}

export interface RealEvaluationReport extends EvaluationReport {
  /** The free model that solved the cases. */
  readonly model: string
}

/**
 * Runs the golden cases for real in temporary checkouts. Only a zero-cost model
 * with tools is ever used, so an evaluation cannot spend money, and the report
 * names the model so a red run is attributable.
 */
export async function evaluate(
  context: EvaluationContext,
  options: EvaluationOptions = {},
): Promise<RealEvaluationReport> {
  const pool = modelPool((await context.model.list()).data)
  const model = pool.find((entry) => isFreeModel(entry) && entry.tools)
  if (!model) throw new Error("evaluation needs a free model with tools")

  const count = Math.max(1, Math.min(GOLDEN_CASES.length, Math.floor(options.cases ?? 1)))
  const report = await evaluateCases({
    root: options.root ?? tmpdir(),
    cases: GOLDEN_CASES.slice(0, count),
    keep: "failed",
    solve: autoSolver(context, model, {
      agent: options.agent ?? "auto-worker",
      timeoutMs: options.timeoutMs,
    }),
  })

  return { ...report, model: `${model.providerID}/${model.id}` }
}
