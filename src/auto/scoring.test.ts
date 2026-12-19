import { describe, expect, it } from "vitest"
import type { ModelProfile } from "./bench/types"
import {
  capabilityPart,
  capabilityScore,
  contextScore,
  DEFAULT_ROUTING_WEIGHTS,
  desiredEffort,
  effortRank,
  freshnessScore,
  pickVariant,
  speedScore,
  variantForEffort,
  variantScore,
  weightedScore,
  weightsFromList,
} from "./scoring"

function profile(skills: Record<string, { value: number; confidence?: number }>): ModelProfile {
  return {
    model: "p/m",
    name: "M",
    skills: Object.fromEntries(
      Object.entries(skills).map(([skill, entry]) => [
        skill,
        { value: entry.value, confidence: entry.confidence ?? 1, evidence: [] },
      ]),
    ),
    overall: 0.5,
    confidence: 1,
    sources: ["tracker"],
  }
}

describe("routing scores", () => {
  it("values context on both sides of the center", () => {
    expect(contextScore(50_000)).toBeLessThan(contextScore(128_000))
    expect(contextScore(128_000)).toBeLessThan(contextScore(200_000))
    expect(contextScore(200_000)).toBeLessThan(contextScore(300_000))
    expect(contextScore(300_000)).toBeCloseTo(1, 5)

    // More is still better past the center, but with heavy diminishing returns.
    expect(contextScore(500_000)).toBeGreaterThan(1)
    expect(contextScore(1_000_000)).toBeGreaterThan(contextScore(500_000))
    expect(contextScore(4_000_000)).toBeGreaterThan(contextScore(1_000_000))
    expect(contextScore(4_000_000)).toBeLessThan(1.7)
    expect(contextScore(0)).toBe(0)
  })

  it("centers the curve on the role's comfort point", () => {
    // A read-heavy role gets less value from a small window than a light one.
    expect(contextScore(128_000, 400_000)).toBeLessThan(contextScore(128_000, 200_000))
    expect(contextScore(400_000, 400_000)).toBeCloseTo(1, 5)
    expect(contextScore(1_000_000, 400_000)).toBeLessThan(contextScore(1_000_000, 300_000))
  })

  it("reads weights from the list setting and ignores bad entries", () => {
    const weights = weightsFromList({ capability: 8, cost: 0.5, context: 99, bogus: 3 })
    expect(weights.capability).toBe(8)
    expect(weights.cost).toBe(0.5)
    expect(weights.context).toBe(DEFAULT_ROUTING_WEIGHTS.context)
    expect(weights.speed).toBe(DEFAULT_ROUTING_WEIGHTS.speed)
  })

  it("centers capability on the neutral prior", () => {
    expect(capabilityPart(0.5, 5)).toBe(0)
    expect(capabilityPart(0.9, 5)).toBeCloseTo(2)
    expect(capabilityPart(0.2, 5)).toBeCloseTo(-1.5)
  })

  it("averages only the skills the role needs and the model has", () => {
    const found = profile({ coding: { value: 0.9 }, reasoning: { value: 0.3 } })
    expect(capabilityScore(found, { coding: 1 })).toBeCloseTo(0.9)
    expect(capabilityScore(found, { coding: 1, math: 1 })).toBeCloseTo(0.9)
    expect(capabilityScore(found, { coding: 1, reasoning: 1 })).toBeCloseTo(0.6)
    expect(capabilityScore(undefined, { coding: 1 })).toBe(0.5)
    expect(capabilityScore(found, {})).toBe(0.5)
  })

  it("normalizes speed against the fastest candidate", () => {
    expect(speedScore(undefined, 100)).toBe(0.5)
    expect(speedScore(50, 100)).toBe(0.5)
    expect(speedScore(100, 100)).toBe(1)
    expect(speedScore(200, 100)).toBe(1)
    expect(speedScore(10, 0)).toBe(0.5)
  })

  it("decays freshness and floors it", () => {
    const now = Date.UTC(2026, 11, 19)
    expect(freshnessScore(now, now)).toBe(1)
    expect(freshnessScore(now - 365 * 86_400_000, now)).toBeCloseTo(Math.exp(-1), 2)
    expect(freshnessScore(0, now)).toBe(0.3)
  })

  it("subtracts cost with the profile scale", () => {
    const parts = { capability: 1, cost: 1 }
    expect(weightedScore(parts, { ...DEFAULT_ROUTING_WEIGHTS, capability: 2, cost: 4 })).toBe(-2)
    expect(weightedScore(parts, { ...DEFAULT_ROUTING_WEIGHTS, capability: 2, cost: 4 }, 0)).toBe(2)
  })

  it("values a few variants, saturating at three", () => {
    expect(variantScore(0)).toBe(0)
    expect(variantScore(1)).toBeCloseTo(1 / 3)
    expect(variantScore(3)).toBe(1)
    expect(variantScore(9)).toBe(1)
  })
})

describe("effort variants", () => {
  const variants = ["minimal", "low", "medium", "high", "max"]

  it("recognizes effort names and ignores the rest", () => {
    expect(effortRank("high")).toBe(3)
    expect(effortRank("xHigh")).toBe(4)
    expect(effortRank("thinking-32k")).toBe(2)
    expect(effortRank("online")).toBeUndefined()
  })

  it("asks for a higher effort on a reasoning-heavy need", () => {
    expect(desiredEffort({ reasoning: 0.9 })).toBe(5)
    expect(desiredEffort({ coding: 0.2 })).toBe(1)
    expect(desiredEffort(undefined)).toBe(0)
  })

  it("picks the closest variant and nothing when disabled", () => {
    expect(pickVariant(variants, { reasoning: 0.9 })).toBe("max")
    expect(pickVariant(variants, { instruction: 0.2 })).toBe("minimal")
    expect(pickVariant(variants, { reasoning: 0.9 }, false)).toBeUndefined()
    expect(pickVariant(["online"], { reasoning: 0.9 })).toBeUndefined()
    expect(pickVariant([], { reasoning: 0.9 })).toBeUndefined()
  })

  it("picks a variant from an explicit task effort", () => {
    expect(variantForEffort(variants, 0)).toBe("minimal")
    expect(variantForEffort(variants, 3)).toBe("high")
    expect(variantForEffort(variants, 5)).toBe("max")
    expect(variantForEffort(variants, 9)).toBe("max")
    expect(variantForEffort(variants, 2, false)).toBeUndefined()
  })
})
