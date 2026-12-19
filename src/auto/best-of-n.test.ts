import { describe, expect, it } from "vitest"
import { type CandidateResult, ideaPrompt, runBestOfN, selectCandidate } from "./best-of-n"

const candidate = (
  overrides: Partial<CandidateResult> & Pick<CandidateResult, "id">,
): CandidateResult => ({
  testsPassed: false,
  reviewScore: 0,
  diffLines: 10,
  ...overrides,
})

describe("best-of-N selection", () => {
  it("prefers passing tests over a better review", () => {
    const selection = selectCandidate([
      candidate({ id: "pretty", reviewScore: 9, diffLines: 5 }),
      candidate({ id: "green", testsPassed: true, reviewScore: 1, diffLines: 40 }),
    ])

    expect(selection?.chosen.id).toBe("green")
    expect(selection?.reason).toBe("passing tests")
  })

  it("breaks a tie on the review, then the diff, then the id", () => {
    expect(
      selectCandidate([
        candidate({ id: "b", reviewScore: 2, diffLines: 5 }),
        candidate({ id: "a", reviewScore: 2, diffLines: 5 }),
        candidate({ id: "c", reviewScore: 3, diffLines: 50 }),
      ])?.chosen.id,
    ).toBe("c")

    expect(
      selectCandidate([
        candidate({ id: "big", diffLines: 50 }),
        candidate({ id: "small", diffLines: 5 }),
      ])?.chosen.id,
    ).toBe("small")

    expect(selectCandidate([candidate({ id: "b" }), candidate({ id: "a" })])?.chosen.id).toBe("a")
  })

  it("returns nothing without candidates", () => {
    expect(selectCandidate([])).toBeUndefined()
  })

  it("tells the chosen worker what the others did", () => {
    const selection = selectCandidate([
      candidate({ id: "green", testsPassed: true, summary: "fixed the cache key" }),
      candidate({ id: "red", summary: "renamed the helper" }),
    ])
    if (!selection) throw new Error("expected a selection")

    const prompt = ideaPrompt(selection)
    expect(prompt).toContain("Keep your patch green")
    expect(prompt).toContain("red: renamed the helper")
  })

  it("runs the candidates in parallel and selects", async () => {
    const spawned: number[] = []
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const running = runBestOfN(
      {
        spawn: async (index) => {
          spawned.push(index)
          if (spawned.length === 3) release?.()
          await gate
          return candidate({ id: `c${index}`, testsPassed: index === 1 })
        },
      },
      5,
    )

    expect(spawned).toEqual([0, 1, 2])
    const selection = await running
    expect(selection?.chosen.id).toBe("c1")
  })
})
