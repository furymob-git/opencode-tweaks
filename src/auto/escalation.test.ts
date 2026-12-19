import { describe, expect, it } from "vitest"
import { buildLadder, escalate } from "./escalation"

const ladder = buildLadder([
  { model: "strong", quality: 0.9, cost: 10 },
  { model: "cheap", quality: 0.3, cost: 1 },
  { model: "mid", quality: 0.6, cost: 3 },
])

describe("escalation ladder", () => {
  it("orders cheapest and weakest first", () => {
    expect(ladder.map((entry) => entry.model)).toEqual(["cheap", "mid", "strong"])
  })

  it("starts at the first rung", () => {
    expect(escalate(ladder, { tried: [], failures: 0 })).toEqual({ model: "cheap" })
  })

  it("walks up after a failure", () => {
    expect(escalate(ladder, { tried: ["cheap"], failures: 1 })).toEqual({ model: "mid" })
    expect(escalate(ladder, { tried: ["cheap", "mid"], failures: 2 })).toEqual({
      stop: "max escalations (2) reached",
    })
  })

  it("stops when nothing stronger is left", () => {
    expect(escalate(ladder, { tried: ["cheap", "mid", "strong"], failures: 1 })).toEqual({
      stop: "no stronger model left",
    })
  })

  it("never walks back down the ladder", () => {
    expect(escalate(ladder, { tried: ["cheap", "mid"], failures: 1 }, 5)).toEqual({
      model: "strong",
    })
    expect(escalate(ladder, { tried: ["strong"], failures: 1 }, 5)).toEqual({
      stop: "no stronger model left",
    })
  })
})
