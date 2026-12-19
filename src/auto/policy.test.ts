import { describe, expect, it } from "vitest"
import { applyPolicy, bestOfNCount, defaultPolicy, parallelWidth, wantWorktree } from "./policy"

describe("auto policy", () => {
  it("starts off and balanced", () => {
    expect(defaultPolicy()).toEqual({
      enabled: false,
      profile: "balanced",
      conductorModel: "auto",
      planFirst: "auto",
      maxParallel: "auto",
      bestOfN: "auto",
      repairs: 3,
      subagentHistory: "archive",
      worktrees: "auto",
      pruning: true,
      toolOutputTokens: 4000,
      trace: true,
      traceDays: 7,
      spentToday: 0,
      modelPool: {},
      providers: {},
      benchmarks: "auto",
      benchmarkDays: 7,
      benchmarkSources: {},
      routingWeights: {},
      variantRouting: true,
      modelSpeed: {},
    })
  })

  it("applies valid fields and ignores invalid ones", () => {
    const next = applyPolicy(defaultPolicy(), {
      enabled: true,
      profile: "free",
      conductorModel: "auto",
      planFirst: "always",
      maxParallel: 2,
      bestOfN: "auto",
      repairs: 3,
      subagentHistory: "keep",
      worktrees: "always",
      pruning: false,
      toolOutputTokens: 8000,
      trace: false,
      traceDays: 30,
      spentToday: 3,
      modelPool: { "p/fast": false },
      providers: { p: false },
    })

    expect(next).toEqual({
      enabled: true,
      profile: "free",
      conductorModel: "auto",
      planFirst: "always",
      maxParallel: 2,
      bestOfN: "auto",
      repairs: 3,
      subagentHistory: "keep",
      worktrees: "always",
      pruning: false,
      toolOutputTokens: 8000,
      trace: false,
      traceDays: 30,
      spentToday: 3,
      modelPool: { "p/fast": false },
      providers: { p: false },
      benchmarks: "auto",
      benchmarkDays: 7,
      benchmarkSources: {},
      routingWeights: {},
      variantRouting: true,
      modelSpeed: {},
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
      conductorModel: "auto",
      planFirst: "never",
      maxParallel: 4,
      bestOfN: "auto",
      repairs: 3,
      subagentHistory: "archive",
      worktrees: "auto",
      pruning: true,
      toolOutputTokens: 4000,
      trace: true,
      traceDays: 7,
      spentToday: 0,
      modelPool: {},
      providers: {},
      benchmarks: "auto",
      benchmarkDays: 7,
      benchmarkSources: {},
      routingWeights: {},
      variantRouting: true,
      modelSpeed: {},
    } as const
    expect(applyPolicy(current, { profile: "eco" })).toEqual({ ...current, profile: "eco" })
  })

  it("isolates a writer only when writers overlap", () => {
    expect(wantWorktree("auto", "worker")).toBe(false)
    expect(wantWorktree("auto", "worker", true)).toBe(true)
    expect(wantWorktree("auto", "integrator", true)).toBe(true)
    expect(wantWorktree("auto", "scout", true)).toBe(false)
    expect(wantWorktree("always", "scout")).toBe(true)
    expect(wantWorktree("off", "worker", true)).toBe(false)
  })

  it("widens the wave from the setting and the ready tasks", () => {
    expect(parallelWidth("auto", 5)).toBe(3)
    expect(parallelWidth("auto", 1)).toBe(1)
    expect(parallelWidth(4, 2)).toBe(2)
    expect(parallelWidth(4, 9)).toBe(4)
  })

  it("parses the best-of-N setting", () => {
    expect(applyPolicy(defaultPolicy(), { bestOfN: 3 }).bestOfN).toBe(3)
    expect(applyPolicy(defaultPolicy(), { bestOfN: "2" }).bestOfN).toBe(2)
    expect(applyPolicy(defaultPolicy(), { bestOfN: "off" }).bestOfN).toBe("off")
    expect(applyPolicy(defaultPolicy(), { bestOfN: 7 }).bestOfN).toBe("auto")
  })

  it("parses the conductor model choice", () => {
    expect(applyPolicy(defaultPolicy(), { conductorModel: "manual" }).conductorModel).toBe("manual")
    expect(applyPolicy(defaultPolicy(), { conductorModel: "bogus" }).conductorModel).toBe("auto")
  })

  it("bounds the repair rounds", () => {
    expect(applyPolicy(defaultPolicy(), { repairs: 5 }).repairs).toBe(5)
    expect(applyPolicy(defaultPolicy(), { repairs: 0 }).repairs).toBe(0)
    expect(applyPolicy(defaultPolicy(), { repairs: 9 }).repairs).toBe(3)
    expect(applyPolicy(defaultPolicy(), { repairs: "two" }).repairs).toBe(3)
  })

  it("parses the benchmark routing settings", () => {
    const next = applyPolicy(defaultPolicy(), {
      benchmarks: "off",
      benchmarkDays: 30,
      benchmarkSources: { aider: false },
      routingWeights: { capability: 8, bogus: 2 },
      variantRouting: false,
      modelSpeed: { "p/m": 42, bad: -1 },
    })

    expect(next.benchmarks).toBe("off")
    expect(next.benchmarkDays).toBe(30)
    expect(next.benchmarkSources).toEqual({ aider: false })
    expect(next.routingWeights).toEqual({ capability: 8, bogus: 2 })
    expect(next.variantRouting).toBe(false)
    expect(next.modelSpeed).toEqual({ "p/m": 42 })
  })

  it("keeps the current value for invalid routing settings", () => {
    const current = defaultPolicy()
    const next = applyPolicy(current, {
      benchmarks: "sometimes",
      benchmarkDays: 2,
      modelSpeed: "fast",
    })

    expect(next.benchmarks).toBe("auto")
    expect(next.benchmarkDays).toBe(7)
    expect(next.modelSpeed).toEqual({})
  })

  it("fans out only read-only roles and only when the profile pays for quality", () => {
    expect(bestOfNCount("auto", "result", "reviewer")).toBe(3)
    expect(bestOfNCount("auto", "balanced", "scout")).toBe(2)
    expect(bestOfNCount("auto", "free", "scout")).toBe(1)
    expect(bestOfNCount("auto", "eco", "planner")).toBe(1)
    expect(bestOfNCount("auto", "result", "worker")).toBe(1)
    expect(bestOfNCount("off", "result", "reviewer")).toBe(1)
    expect(bestOfNCount(2, "free", "reviewer")).toBe(2)
  })
})
