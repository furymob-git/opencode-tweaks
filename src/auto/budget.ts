import { type ModelPrice, priceFor } from "../usage/cost"

/**
 * A conservative cost estimate for one delegated task, from the model's list
 * price. It assumes a full brief plus a few file excerpts and a short report.
 */
export function estimateTaskCost(
  model: { readonly prices: readonly ModelPrice[] } | undefined,
  options: {
    readonly files?: number
    readonly inputTokens?: number
    readonly outputTokens?: number
  } = {},
): number {
  if (!model) return 0

  const files = Math.max(0, options.files ?? 0)
  const inputTokens = (options.inputTokens ?? 20_000) + files * 2_000
  const outputTokens = options.outputTokens ?? 2_000
  const price = priceFor(model.prices, inputTokens)
  if (!price) return 0

  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000
}

/** Percent of the quota Auto never spends, so a turn cannot end rate-limited. */
export const QUOTA_RESERVE = 5

/** Dollars one turn may assume when no quota source can price it. */
export const DEFAULT_TURN_CAP = 2

export interface BudgetFacts {
  /** Already spent today across sessions, from the spend report. */
  readonly spentToday: number
  /** Lowest remaining quota across allowed providers, 0-100. */
  readonly quotaRemaining?: number
  /** Already spent in this turn. */
  readonly spentTurn?: number
}

export interface BudgetDecision {
  /** Dollars this turn may still spend. */
  readonly cap: number
  /** How much the quota throttles the budget, 0-1. */
  readonly quotaFactor: number
  readonly reason?: string
}

function finite(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback
}

/**
 * What a turn may still spend, derived from the quota the provider reports.
 * The dollar value of the remaining quota is estimated from today's spend and
 * how much of the window it consumed: at a constant price, the remaining
 * value is `spent * left / used`. Without quota data, a small default cap
 * keeps a paid provider bounded instead of running open.
 */
export function budgetDecision(facts: BudgetFacts): BudgetDecision {
  const spentToday = finite(facts.spentToday, 0)
  const spentTurn = finite(facts.spentTurn, 0)

  if (facts.quotaRemaining === undefined) {
    const cap = Math.max(0, DEFAULT_TURN_CAP - spentTurn)
    return { cap, quotaFactor: 1, ...(cap > 0 ? {} : { reason: "turn budget exhausted" }) }
  }

  const left = Math.max(0, Math.min(100, facts.quotaRemaining))
  const quotaFactor = left / 100
  if (left <= QUOTA_RESERVE) {
    return { cap: 0, quotaFactor, reason: "quota headroom is used up" }
  }

  const used = 100 - left
  const estimate = spentToday > 0 && used > 0 ? (spentToday * left) / used : undefined
  const cap = Math.max(0, (estimate ?? DEFAULT_TURN_CAP) - spentTurn)

  return {
    cap,
    quotaFactor,
    ...(cap > 0 ? {} : { reason: "quota budget estimate exhausted" }),
  }
}

/** Whether a planned cost fits in what is left. */
export function canAfford(decision: BudgetDecision, estimate: number): boolean {
  return estimate <= decision.cap
}

export interface BudgetTracker {
  /** Resets the turn spend and returns the fresh decision. */
  begin(): BudgetDecision
  /** Adds a real cost and returns the updated decision. */
  record(cost: number): BudgetDecision
  decision(): BudgetDecision
  canAfford(estimate: number): boolean
  /** Why the turn must stop, or undefined while it may continue. */
  stop(): string | undefined
}

/**
 * Tracks one turn's spend against the facts read at call time. The caller owns
 * where the facts come from (spend report, quota service).
 */
export function createBudgetTracker(facts: () => BudgetFacts): BudgetTracker {
  let spent = 0

  function evaluate(): BudgetDecision {
    return budgetDecision({ ...facts(), spentTurn: spent })
  }

  return {
    begin() {
      spent = 0
      return evaluate()
    },
    record(cost) {
      spent += finite(cost, 0)
      return evaluate()
    },
    decision: evaluate,
    canAfford(estimate) {
      return canAfford(evaluate(), estimate)
    },
    stop() {
      const decision = evaluate()
      return decision.cap > 0 ? undefined : (decision.reason ?? "budget exhausted")
    },
  }
}
