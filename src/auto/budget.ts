import { type ModelPrice, priceFor } from "../usage/cost"

export type BudgetMode = "auto" | "none" | "turn" | "day"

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

export interface BudgetLimits {
  readonly mode: BudgetMode
  /** Dollars allowed for one turn. */
  readonly turn: number
  /** Dollars allowed for one day. */
  readonly day: number
}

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
  readonly remainingToday: number
  /** How much the quota throttles the daily budget, 0-1. */
  readonly quotaFactor: number
  readonly reason?: string
}

function finite(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback
}

/**
 * What a turn may still spend. Auto is the only mode that throttles the daily
 * budget by the remaining quota: a provider at 20% leaves 20% of the day's cap.
 */
export function budgetDecision(limits: BudgetLimits, facts: BudgetFacts): BudgetDecision {
  if (limits.mode === "none") {
    return {
      cap: Number.POSITIVE_INFINITY,
      remainingToday: Number.POSITIVE_INFINITY,
      quotaFactor: 1,
    }
  }

  const day = finite(limits.day, 0)
  const spentToday = finite(facts.spentToday, 0)
  const spentTurn = finite(facts.spentTurn, 0)
  const remainingToday = Math.max(0, day - spentToday)
  const quotaFactor =
    facts.quotaRemaining === undefined ? 1 : Math.min(1, Math.max(0, facts.quotaRemaining / 100))

  let cap: number
  switch (limits.mode) {
    case "turn":
      cap = finite(limits.turn, 0)
      break
    case "day":
      cap = remainingToday
      break
    default:
      cap = Math.min(remainingToday, day * quotaFactor)
      break
  }

  const left = Math.max(0, cap - spentTurn)
  const reason =
    left > 0
      ? undefined
      : remainingToday <= 0
        ? "daily budget exhausted"
        : quotaFactor < 1
          ? "quota headroom is used up"
          : "turn budget exhausted"

  return { cap: left, remainingToday, quotaFactor, ...(reason ? { reason } : {}) }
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
 * Tracks one turn's spend against limits and facts read at call time. The
 * caller owns where the facts come from (spend report, quota service).
 */
export function createBudgetTracker(
  limits: () => BudgetLimits,
  facts: () => BudgetFacts,
): BudgetTracker {
  let spent = 0

  function evaluate(): BudgetDecision {
    return budgetDecision(limits(), { ...facts(), spentTurn: spent })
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
