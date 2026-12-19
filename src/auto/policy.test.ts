import { describe, expect, it } from "vitest"
import { applyPolicy, defaultPolicy, parallelWidth } from "./policy"

describe("auto policy", () => {
  it("starts off and balanced", () => {
    expect(defaultPolicy()).toEqual({
      enabled: false,
      profile: "balanced",
      planFirst: "auto",
      maxParallel: "auto",
      subagentHistory: "archive",
      worktrees: "auto",
      pruning: true,
      toolOutputTokens: 4000,
      trace: true,
      traceDays: 7,
    })
  })

  it("applies valid fields and ignores invalid ones", () => {
    const next = applyPolicy(defaultPolicy(), {
      enabled: true,
      profile: "free",
      planFirst: "always",
      maxParallel: 2,
      subagentHistory: "keep",
      worktrees: "always",
      pruning: false,
      toolOutputTokens: 8000,
      trace: false,
      traceDays: 30,
    })

    expect(next).toEqual({
      enabled: true,
      profile: "free",
      planFirst: "always",
      maxParallel: 2,
      subagentHistory: "keep",
      worktrees: "always",
      pruning: false,
      toolOutputTokens: 8000,
      trace: false,
      traceDays: 30,
    })

    expect(
      applyPolicy(next, {
        profile: "nope",
        planFirst: "sometimes",
        maxParallel: 9,
        enabled: "yes",
        pruning: "yes",
        toolOutputTokens: 1,
      }),
    ).toEqual(next)
  })

  it("keeps the current value for omitted fields", () => {
    const current = {
      enabled: true,
      profile: "result",
      planFirst: "never",
      maxParallel: 4,
      subagentHistory: "archive",
      worktrees: "auto",
      pruning: true,
      toolOutputTokens: 4000,
      trace: true,
      traceDays: 7,
    } as const
    expect(applyPolicy(current, { profile: "eco" })).toEqual({ ...current, profile: "eco" })
  })

  it("widens the wave from the setting and the ready tasks", () => {
    expect(parallelWidth("auto", 5)).toBe(3)
    expect(parallelWidth("auto", 1)).toBe(1)
    expect(parallelWidth(4, 2)).toBe(2)
    expect(parallelWidth(4, 9)).toBe(4)
  })
})
