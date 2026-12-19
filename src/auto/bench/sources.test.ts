import { describe, expect, it } from "vitest"
import {
  parseAider,
  parseLiveBench,
  parseLmArena,
  parseSweBench,
  parseTracker,
  parseUltraBench,
} from "./sources"

describe("benchmark source adapters", () => {
  it("reads LMArena rows, keeps known categories and weights by votes", () => {
    const scores = parseLmArena([
      {
        row: {
          model_name: "GPT-6.3 Astra (Max)",
          category: "coding",
          rating: 1500,
          vote_count: 8000,
          leaderboard_publish_date: "2026-12-18 00:00:00",
        },
      },
      { row: { model_name: "X", category: "korean", rating: 1200, vote_count: 10 } },
      { row: { model_name: "Y", category: "math", rating: 1400, vote_count: 100 } },
    ])

    expect(scores.map((score) => score.skill)).toEqual(["coding", "math"])
    expect(scores[0]?.scale).toBe("elo")
    expect(scores[0]?.weight).toBeGreaterThan(scores[1]?.weight ?? 0)
    expect(scores[0]?.date).toBe("2026-12-18")
  })

  it("reads SWE-bench boards and prefers the model tag over the agent name", () => {
    const scores = parseSweBench({
      leaderboards: [
        {
          name: "Verified",
          results: [
            {
              name: "Sonar Agent + Claude 4.5 Opus",
              model_display: "Claude 4.5 Opus",
              resolved: 79.2,
              agent: "Sonar",
              reasoning_effort: "high",
              tags: ["Model: claude-opus-4-5"],
            },
          ],
        },
      ],
    })

    expect(scores).toHaveLength(2)
    expect(scores[0]).toMatchObject({
      system: "claude-opus-4-5",
      benchmark: "swe-bench/verified",
      value: 79.2,
      kind: "official",
    })
    expect(scores[0]?.conditions).toMatchObject({ agent: "Sonar", reasoning_effort: "high" })
    expect(scores.map((score) => score.skill)).toEqual(["coding", "agentic"])
  })

  it("reads Aider YAML and keeps the best entry per model", () => {
    const yaml = [
      "- dirname: a",
      "  model: gpt-5.5",
      "  edit_format: diff",
      "  pass_rate_1: 40.0",
      "  test_cases: 225",
      "- dirname: b",
      "  model: gpt-5.5",
      "  edit_format: whole",
      "  pass_rate_1: 55.5",
      "- dirname: c",
      "  model: gemini-4-carbon",
      "  pass_rate_2: 61.2",
    ].join("\n")

    const scores = parseAider(yaml)
    expect(scores).toHaveLength(2)
    expect(scores.find((score) => score.system === "gpt-5.5")?.value).toBe(55.5)
    expect(scores.find((score) => score.system === "gemini-4-carbon")?.value).toBe(61.2)
    expect(scores[0]?.benchmark).toBe("aider/polyglot")
  })

  it("reads tracker results with their source kind and conditions", () => {
    const scores = parseTracker("aime-2025", {
      results: [
        {
          system: "DeepSeek-R1",
          value: 70,
          date: "2025-02-12",
          source: { kind: "independent-evaluation" },
          conditions: { tools: false, pass_k: 1 },
        },
        { system: "Broken", value: "n/a" },
      ],
    })

    expect(scores).toHaveLength(1)
    expect(scores[0]).toMatchObject({
      system: "DeepSeek-R1",
      skill: "math",
      kind: "independent",
      value: 70,
    })
    expect(scores[0]?.conditions).toEqual({ tools: false, pass_k: 1 })
  })

  it("maps an unknown tracker benchmark to low-weight reasoning", () => {
    const scores = parseTracker("mystery-bench", {
      results: [{ system: "A", value: 1, source: { kind: "self-reported" } }],
    })
    expect(scores[0]).toMatchObject({ skill: "reasoning", kind: "self-reported", weight: 0.5 })
  })

  it("reads ULTRABENCH scores with their trust grade", () => {
    const scores = parseUltraBench({
      data: {
        models: [
          {
            id: "gpt-6.2-astra",
            display_name: "GPT-6.2 Astra",
            scores: {
              gpqa_diamond: { raw: 97, trust: 1, config: "no tools" },
              swe_bench_verified: { raw: 70, trust: 3, measured_date: "2026-11-20" },
              unknown_bench: { raw: 50, trust: 3 },
            },
          },
          { id: "no-scores" },
          { id: "bad", scores: { gpqa_diamond: { raw: "n/a" } } },
        ],
      },
    })

    // GPQA feeds knowledge and reasoning, SWE-bench coding and agentic.
    expect(scores).toHaveLength(4)
    expect(scores.every((score) => score.system === "GPT-6.2 Astra")).toBe(true)
    expect(scores.find((score) => score.benchmark === "ultrabench/gpqa_diamond")?.kind).toBe(
      "self-reported",
    )
    expect(
      scores.find((score) => score.benchmark === "ultrabench/swe_bench_verified"),
    ).toMatchObject({ kind: "official", date: "2026-11-20" })
  })

  it("reads the LiveBench table, ignoring unknown columns and empty cells", () => {
    const csv = [
      "model,python,math_comp,unknown_column",
      "gpt-5.5-high,80.5,90.25,12",
      "bad-row",
      "claude-opus-4.6,,77.5,3",
    ].join("\n")

    const scores = parseLiveBench(csv, "2026-06-25")
    expect(scores.map((score) => `${score.system}:${score.skill}`)).toEqual([
      "gpt-5.5-high:coding",
      "gpt-5.5-high:math",
      "claude-opus-4.6:math",
    ])
    expect(scores[0]?.date).toBe("2026-06-25")
  })
})
