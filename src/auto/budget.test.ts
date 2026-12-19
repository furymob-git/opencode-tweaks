import { describe, expect, it } from "vitest"
import { budgetDecision, canAfford, createBudgetTracker, estimateTaskCost } from "./budget"

const limits = { mode: "auto" as const, turn: 2, day: 10 }

describe("budget decision", () => {
  it("never blocks when the budget is off", () => {
    expect(budgetDecision({ ...limits, mode: "none" }, { spentToday: 999 })).toEqual({
      cap: Number.POSITIVE_INFINITY,
      remainingToday: Number.POSITIVE_INFINITY,
      quotaFactor: 1,
    })
  })

  it("uses the turn cap alone", () => {
    expect(
      budgetDecision({ ...limits, mode: "turn" }, { spentToday: 9, spentTurn: 0.5 }),
    ).toMatchObject({
      cap: 1.5,
    })
  })

  it("uses the day cap in day mode", () => {
    expect(budgetDecision({ ...limits, mode: "day" }, { spentToday: 4 })).toMatchObject({
      cap: 6,
      remainingToday: 6,
    })
  })

  it("throttles the daily budget by the remaining quota in auto", () => {
    expect(budgetDecision(limits, { spentToday: 4, quotaRemaining: 20 })).toMatchObject({
      cap: 2,
      remainingToday: 6,
      quotaFactor: 0.2,
    })

    expect(budgetDecision(limits, { spentToday: 0, quotaRemaining: 50 })).toMatchObject({
      cap: 5,
      quotaFactor: 0.5,
    })
  })

  it("ignores the quota when the provider publishes none", () => {
    expect(budgetDecision(limits, { spentToday: 0 })).toMatchObject({
      cap: 10,
      quotaFactor: 1,
    })
  })

  it("subtracts what the turn already spent", () => {
    expect(
      budgetDecision(limits, { spentToday: 0, quotaRemaining: 50, spentTurn: 4 }),
    ).toMatchObject({ cap: 1 })
  })

  it("explains a stop", () => {
    expect(budgetDecision(limits, { spentToday: 10 }).reason).toBe("daily budget exhausted")
    expect(budgetDecision(limits, { spentToday: 0, quotaRemaining: 0 }).reason).toBe(
      "quota headroom is used up",
    )
    expect(
      budgetDecision({ ...limits, mode: "turn" }, { spentToday: 0, spentTurn: 2 }).reason,
    ).toBe("turn budget exhausted")
  })

  it("compares an estimate with the cap", () => {
    const decision = budgetDecision(limits, { spentToday: 9 })
    expect(canAfford(decision, 1)).toBe(true)
    expect(canAfford(decision, 1.5)).toBe(false)
  })
})

describe("task cost estimate", () => {
  const prices = [{ input: 3, output: 6, cache: { read: 0.3, write: 0.6 } }]

  it("is zero without a model or with a free one", () => {
    expect(estimateTaskCost(undefined)).toBe(0)
    expect(
      estimateTaskCost({ prices: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] }),
    ).toBe(0)
  })

  it("grows with the brief and the files", () => {
    const base = estimateTaskCost({ prices })
    expect(base).toBeCloseTo((20_000 * 3 + 2_000 * 6) / 1_000_000)
    expect(estimateTaskCost({ prices }, { files: 5 })).toBeGreaterThan(base)
    expect(estimateTaskCost({ prices }, { inputTokens: 100_000 })).toBeGreaterThan(base)
  })
})

describe("budget tracker", () => {
  it("accumulates the turn spend and stops at the cap", () => {
    const tracker = createBudgetTracker(
      () => ({ mode: "turn", turn: 1, day: 10 }),
      () => ({ spentToday: 0 }),
    )

    expect(tracker.begin()).toMatchObject({ cap: 1 })
    expect(tracker.canAfford(0.6)).toBe(true)

    expect(tracker.record(0.6)).toMatchObject({ cap: 0.4 })
    expect(tracker.canAfford(0.5)).toBe(false)

    expect(tracker.record(0.4)).toMatchObject({ cap: 0 })
    expect(tracker.stop()).toBe("turn budget exhausted")
  })

  it("reads the facts at call time", () => {
    let spentToday = 0
    const tracker = createBudgetTracker(
      () => limits,
      () => ({ spentToday, quotaRemaining: 100 }),
    )

    expect(tracker.begin()).toMatchObject({ cap: 10 })
    spentToday = 9
    expect(tracker.decision()).toMatchObject({ cap: 1 })
    expect(tracker.stop()).toBeUndefined()
  })
})
