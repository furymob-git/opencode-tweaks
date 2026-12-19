import { describe, expect, it } from "vitest"
import { aggregateScores, leaders } from "./aggregate"
import type { IdentityModel } from "./identity"
import type { BenchScore, Skill } from "./types"

const catalog: IdentityModel[] = Array.from({ length: 6 }, (_, index) => ({
  ref: `a/m${index + 1}`,
  name: `Model ${index + 1}`,
}))

function entry(
  system: string,
  benchmark: string,
  skill: Skill,
  value: number,
  overrides: Partial<BenchScore> = {},
): BenchScore {
  return {
    system,
    benchmark,
    skill,
    value,
    scale: "percent",
    source: "tracker",
    kind: "official",
    ...overrides,
  }
}

describe("benchmark aggregation", () => {
  it("ranks a benchmark by percentile and shrinks thin evidence", () => {
    const scores = catalog.map((model, index) =>
      entry(model.name, "bench/x", "reasoning", (index + 1) * 10, {
        source: "lmarena",
        kind: "independent",
      }),
    )
    const result = aggregateScores(scores, catalog, { now: 0 })

    expect(result.resolved).toBe(6)
    expect(result.profiles[0]?.model).toBe("a/m6")
    const best = result.profiles[0]?.skills.reasoning
    const worst = result.profiles.at(-1)?.skills.reasoning
    expect(best?.value ?? 0).toBeGreaterThan(worst?.value ?? 0)
    expect(best?.value ?? 0).toBeLessThan(1)
    expect(best?.confidence).toBeCloseTo(0.175, 3)
    expect(best?.evidence).toEqual(["bench/x 60"])
  })

  it("drops a name it cannot place and counts it", () => {
    const scores = [
      ...catalog.map((model, index) => entry(model.name, "bench/x", "coding", index)),
      entry("Totally Unknown System", "bench/x", "coding", 99),
    ]
    const result = aggregateScores(scores, catalog, { now: 0 })

    expect(result.resolved).toBe(6)
    expect(result.unresolved).toBe(1)
  })

  it("falls back to the absolute scale when too few models are covered", () => {
    const scores = [
      entry("Model 1", "bench/small", "math", 80),
      entry("Model 2", "bench/small", "math", 40),
    ]
    const result = aggregateScores(scores, catalog, { now: 0 })
    const high = result.profiles.find((profile) => profile.model === "a/m1")
    const low = result.profiles.find((profile) => profile.model === "a/m2")

    expect(high?.skills.math?.value ?? 0).toBeGreaterThan(0.5)
    expect(low?.skills.math?.value ?? 0).toBeLessThan(0.5)
    expect(high?.skills.math?.confidence ?? 0).toBeLessThan(0.175)
  })

  it("trusts independent evidence over a self-reported number", () => {
    const scores: BenchScore[] = []
    for (let index = 0; index < 4; index++) {
      const name = `Model ${index + 1}`
      scores.push(
        entry(name, "bench/ind", "coding", 3 - index, { kind: "independent" }),
        entry(name, "bench/self", "coding", index, { kind: "self-reported" }),
      )
    }

    const result = aggregateScores(scores, catalog, { now: 0 })
    const first = result.profiles.find((profile) => profile.model === "a/m1")
    const last = result.profiles.find((profile) => profile.model === "a/m4")
    expect(first?.skills.coding?.value ?? 0).toBeGreaterThan(last?.skills.coding?.value ?? 0)
  })

  it("keeps one profile per model with its overall score and sources", () => {
    const scores = catalog
      .slice(0, 4)
      .map((model, index) => entry(model.name, "bench/x", "agentic", index, { source: "aider" }))
    const result = aggregateScores(scores, catalog, { now: 0 })
    const profile = result.profiles[0]

    expect(result.profiles).toHaveLength(4)
    expect(profile?.sources).toEqual(["aider"])
    expect(profile?.overall).toBeGreaterThan(0)
    expect(profile?.confidence).toBeGreaterThan(0)
  })

  it("names the best models per skill", () => {
    const scores = catalog.map((model, index) => entry(model.name, "bench/x", "math", index))
    const result = aggregateScores(scores, catalog, { now: 0 })
    const math = leaders(result.profiles).find((row) => row.skill === "math")

    expect(math?.models[0]).toBe("a/m6")
    expect(math?.models).toHaveLength(3)
  })
})
