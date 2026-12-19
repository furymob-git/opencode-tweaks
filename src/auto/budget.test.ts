import { describe, expect, it } from "vitest"
import {
  budgetDecision,
  canAfford,
  createBudgetTracker,
  DEFAULT_TURN_CAP,
  estimateTaskCost,
  QUOTA_RESERVE,
} from "./budget"

describe("budget decision", () => {
  it("keeps a small default cap when no quota is published", () => {
    expect(budgetDecision({ spentToday: 0 })).toEqual({
      cap: DEFAULT_TURN_CAP,
      quotaFactor: 1,
    })
    expect(budgetDecision({ spentToday: 999 })).toMatchObject({ cap: DEFAULT_TURN_CAP })
  })

  it("estimates the remaining quota value from today's spend", () => {
    // One dollar consumed half the window, so the rest is worth one dollar.
    expect(budgetDecision({ spentToday: 1, quotaRemaining: 50 })).toMatchObject({
      cap: 1,
      quotaFactor: 0.5,
    })
    // 0.9 dollar consumed 90%: about 0.1 dollar is left.
    expect(budgetDecision({ spentToday: 0.9, quotaRemaining: 10 }).cap).toBeCloseTo(0.1)
  })

  it("falls back to the default cap before anything was spent", () => {
    expect(budgetDecision({ spentToday: 0, quotaRemaining: 50 })).toMatchObject({
      cap: DEFAULT_TURN_CAP,
    })
  })

  it("stops at the reserve", () => {
    expect(budgetDecision({ spentToday: 1, quotaRemaining: QUOTA_RESERVE })).toMatchObject({
      cap: 0,
      reason: "quota headroom is used up",
    })
  })

  it("subtracts what the turn already spent", () => {
    expect(budgetDecision({ spentToday: 1, quotaRemaining: 50, spentTurn: 0.6 })).toMatchObject({
      cap: 0.4,
    })
  })

  it("still lets a free task through at zero cap", () => {
    const decision = budgetDecision({ spentToday: 1, quotaRemaining: 0 })

    expect(canAfford(decision, 0)).toBe(true)
    expect(canAfford(decision, 0.01)).toBe(false)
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
    const tracker = createBudgetTracker(() => ({ spentToday: 1, quotaRemaining: 50 }))

    expect(tracker.begin()).toMatchObject({ cap: 1 })
    expect(tracker.canAfford(0.6)).toBe(true)

    expect(tracker.record(0.6)).toMatchObject({ cap: 0.4 })
    expect(tracker.canAfford(0.5)).toBe(false)

    expect(tracker.record(0.4)).toMatchObject({ cap: 0 })
    expect(tracker.stop()).toBe("quota budget estimate exhausted")
  })

  it("reads the facts at call time", () => {
    let quotaRemaining = 50
    const tracker = createBudgetTracker(() => ({ spentToday: 1, quotaRemaining }))

    expect(tracker.begin()).toMatchObject({ cap: 1 })
    quotaRemaining = 10
    expect(tracker.decision().cap).toBeCloseTo(1 / 9)
    expect(tracker.stop()).toBeUndefined()
  })
})
