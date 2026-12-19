import { describe, expect, it } from "vitest"
import type { ModelProfile } from "./bench/types"
import {
  isFreeModel,
  modelPool,
  modelPrice,
  pickModel,
  rankModelScores,
  supports,
  toAutoModel,
  variantAt,
  variantFor,
} from "./models"
import { DEFAULT_ROUTING_WEIGHTS } from "./scoring"

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a model")
  return value
}

const freeBig = {
  providerID: "free-provider",
  id: "free-big",
  name: "Free Big",
  family: "free",
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  limit: { context: 200_000, output: 8_000 },
  variants: [],
  time: { released: 10 },
}

const paidFast = {
  providerID: "paid-provider",
  id: "paid-fast",
  name: "Paid Fast",
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0.2 } }],
  limit: { context: 32_000, output: 4_000 },
  variants: [{ id: "high" }],
  time: { released: 20 },
}

const paidVision = {
  providerID: "paid-provider",
  id: "paid-vision",
  name: "Paid Vision",
  capabilities: { tools: false, input: ["text", "image"], output: ["text"] },
  cost: [
    { input: 3, output: 6, cache: { read: 0.3, write: 0.6 } },
    {
      input: 6,
      output: 12,
      cache: { read: 0.6, write: 1.2 },
      tier: { type: "context", size: 100_000 },
    },
  ],
  limit: { context: 150_000, output: 8_000 },
  variants: [],
  time: { released: 5 },
}

describe("auto model pool", () => {
  it("narrows a catalog entry to what Auto reads", () => {
    const model = toAutoModel(paidVision)

    expect(model).toMatchObject({
      providerID: "paid-provider",
      id: "paid-vision",
      name: "Paid Vision",
      context: 150_000,
      maxOutput: 8_000,
      tools: false,
      input: ["text", "image"],
      output: ["text"],
      released: 5,
    })
    expect(model?.prices).toHaveLength(2)
    expect(modelPrice(required(model), 120_000)?.input).toBe(6)
    expect(modelPrice(required(model), 10_000)?.input).toBe(3)
  })

  it("drops invalid entries and keeps each model once", () => {
    const pool = modelPool([freeBig, freeBig, paidFast, { id: "no-provider" }, null, 42])

    expect(pool.map((model) => model.id)).toEqual(["free-big", "paid-fast"])
  })

  it("treats a model as free only when every rate, cache included, is zero", () => {
    expect(isFreeModel(required(toAutoModel(freeBig)))).toBe(true)
    expect(isFreeModel(required(toAutoModel(paidFast)))).toBe(false)
    expect(
      isFreeModel(
        required(
          toAutoModel({
            ...freeBig,
            cost: [{ input: 0, output: 0, cache: { read: 0, write: 0.1 } }],
          }),
        ),
      ),
    ).toBe(false)
  })

  it("infers reasoning from effort variants when the host says nothing", () => {
    expect(required(toAutoModel(paidFast)).reasoning).toBe(true)
    expect(required(toAutoModel(freeBig)).reasoning).toBe(false)
    expect(required(toAutoModel({ ...freeBig, variants: [{ id: "fast" }] })).reasoning).toBe(false)
    expect(
      required(
        toAutoModel({ ...freeBig, capabilities: { ...freeBig.capabilities, reasoning: true } }),
      ).reasoning,
    ).toBe(true)
  })

  it("checks hard requirements", () => {
    const vision = required(toAutoModel(paidVision))
    const tools = required(toAutoModel(paidFast))

    expect(supports(vision, { input: ["image"] })).toBe(true)
    expect(supports(vision, { tools: true })).toBe(false)
    expect(supports(tools, { context: 32_000 })).toBe(true)
    expect(supports(tools, { context: 33_000 })).toBe(false)
    expect(supports(tools, { variant: "high" })).toBe(true)
    expect(supports(tools, { variant: "max" })).toBe(false)
    expect(supports(tools, { output: ["image"] })).toBe(false)
  })
})

describe("auto model choice", () => {
  const pool = modelPool([freeBig, paidFast, paidVision])

  it("never picks a paid model in the Free profile", () => {
    const chosen = pickModel(pool, { tools: true }, { profile: "free" })
    expect(chosen?.id).toBe("free-big")

    // The only image reader is paid, so Free refuses instead of cheating.
    expect(pickModel(pool, { input: ["image"] }, { profile: "free" })).toBeUndefined()
  })

  it("takes the cheapest capable model in Eco", () => {
    expect(pickModel(pool, { tools: true }, { profile: "eco" })?.id).toBe("free-big")
    expect(pickModel(pool, { input: ["image"] }, { profile: "eco" })?.id).toBe("paid-vision")
  })

  it("prefers reasoning variants and context in Result", () => {
    expect(pickModel(pool, { tools: true }, { profile: "result" })?.id).toBe("paid-fast")
  })

  it("honours exclusions and returns nothing when no model fits", () => {
    expect(
      pickModel(pool, { tools: true }, { profile: "balanced", excluded: ["free-provider"] })?.id,
    ).toBe("paid-fast")

    expect(
      pickModel(pool, { tools: true, context: 500_000 }, { profile: "balanced" }),
    ).toBeUndefined()
  })
})

describe("benchmark-aware choice", () => {
  const smart = {
    ...paidFast,
    id: "smart",
    name: "Smart",
    limit: { context: 200_000, output: 8_000 },
    cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }],
    variants: [{ id: "low" }, { id: "high" }],
  }
  const huge = {
    ...paidFast,
    id: "huge",
    name: "Huge",
    limit: { context: 4_000_000, output: 8_000 },
    cost: [{ input: 10, output: 20, cache: { read: 0, write: 0 } }],
    variants: [],
  }
  const pool = modelPool([smart, huge])

  function profile(value: number): ModelProfile {
    return {
      model: "",
      name: "",
      skills: { coding: { value, confidence: 1, evidence: [] } },
      overall: value,
      confidence: 1,
      sources: ["tracker"],
    }
  }

  const profiles = new Map([
    ["paid-provider/smart", profile(0.55)],
    ["paid-provider/huge", profile(0.5)],
  ])

  it("prefers benchmarked capability when it clearly leads", () => {
    const chosen = pickModel(
      pool,
      { tools: true, skills: { coding: 1 } },
      {
        profile: "balanced",
        scoring: {
          weights: { ...DEFAULT_ROUTING_WEIGHTS, capability: 5, context: 1, cost: 0 },
          profiles: new Map([
            ["paid-provider/smart", profile(0.9)],
            ["paid-provider/huge", profile(0.1)],
          ]),
          now: 0,
        },
      },
    )
    expect(chosen?.id).toBe("smart")
  })

  it("still lets a huge window win when context dominates", () => {
    const chosen = pickModel(
      pool,
      { tools: true, skills: { coding: 1 } },
      {
        profile: "balanced",
        scoring: {
          weights: { ...DEFAULT_ROUTING_WEIGHTS, capability: 0.1, context: 10, cost: 0 },
          profiles,
          now: 0,
        },
      },
    )
    expect(chosen?.id).toBe("huge")
  })

  it("exposes the weighted parts behind a choice", () => {
    const scores = rankModelScores(
      pool,
      { tools: true, skills: { coding: 1 } },
      {
        profile: "balanced",
        scoring: {
          weights: { ...DEFAULT_ROUTING_WEIGHTS, capability: 2, context: 1, cost: 3 },
          profiles,
          now: 0,
        },
      },
    )

    expect(scores.length).toBe(2)
    for (const entry of scores) {
      const sum = Object.values(entry.parts).reduce((total, value) => total + value, 0)
      expect(entry.total).toBeCloseTo(sum, 6)
    }
    const smart = scores.find((entry) => entry.model.id === "smart")
    expect(smart?.parts.capability).toBeGreaterThan(0)
    expect(smart?.parts.cost).toBeLessThanOrEqual(0)
    expect(scores[0]?.total ?? 0).toBeGreaterThanOrEqual(scores.at(-1)?.total ?? 0)
  })

  it("returns no parts without benchmark scoring", () => {
    const [first] = rankModelScores(pool, { tools: true }, { profile: "balanced" })
    expect(Object.values(first?.parts ?? {}).every((value) => value === 0)).toBe(true)
  })

  it("never breaks the Free filter, whatever the profile says", () => {
    const free = modelPool([freeBig])
    const chosen = pickModel(
      free,
      { tools: true },
      {
        profile: "free",
        scoring: {
          profiles: new Map([["free-provider/free-big", profile(0.1)]]),
          now: 0,
        },
      },
    )
    expect(chosen?.id).toBe("free-big")
    expect(
      pickModel(
        pool,
        { tools: true },
        {
          profile: "free",
          scoring: { profiles, now: 0 },
        },
      ),
    ).toBeUndefined()
  })

  it("picks the effort variant the role deserves", () => {
    const model = required(toAutoModel(smart))
    expect(variantFor(model, { skills: { reasoning: 0.9 } })).toBe("high")
    expect(variantFor(model, { skills: { instruction: 0.1 } })).toBe("low")
    expect(variantFor(model, { skills: { reasoning: 0.9 } }, false)).toBeUndefined()
    expect(variantFor(required(toAutoModel(huge)), { skills: { reasoning: 0.9 } })).toBeUndefined()
  })

  it("picks the effort variant of an explicit task effort", () => {
    const model = required(toAutoModel(smart))
    expect(variantAt(model, 0)).toBe("low")
    expect(variantAt(model, 5)).toBe("high")
    expect(variantAt(model, 5, false)).toBeUndefined()
  })
})
