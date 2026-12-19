import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  autoSolver,
  evaluateCases,
  GOLDEN_CASES,
  type GoldenCase,
  type SolverSessionContext,
} from "./evaluate"
import type { AutoModel } from "./models"

function golden(id: string): GoldenCase {
  const found = GOLDEN_CASES.find((entry) => entry.id === id)
  if (!found) throw new Error(`missing golden case ${id}`)
  return found
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "auto-eval-test-"))
}

const freeModel: AutoModel = {
  providerID: "free-provider",
  id: "free-big",
  name: "Free Big",
  context: 200_000,
  maxOutput: 8_000,
  tools: true,
  reasoning: true,
  input: ["text"],
  output: ["text"],
  variants: [],
  prices: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  released: 0,
}

const paidModel: AutoModel = {
  ...freeModel,
  providerID: "paid-provider",
  id: "paid-fast",
  prices: [{ input: 1, output: 2, cache: { read: 0.1, write: 0.2 } }],
}

describe("golden evaluation", () => {
  it("runs every case and reports which pass", async () => {
    const root = tempRoot()

    const report = await evaluateCases({
      root,
      cases: GOLDEN_CASES,
      solve: async (test, directory) => {
        if (test.id === "bugfix-sum") {
          writeFileSync(join(directory, "math.mjs"), "export const add = (a, b) => a + b\n")
        }
        if (test.id === "feature-slug") {
          writeFileSync(
            join(directory, "text.mjs"),
            'export const upper = (text) => text.toUpperCase()\nexport const slug = (text) => text.toLowerCase().replaceAll(" ", "-")\n',
          )
        }
      },
    })

    expect(report.total).toBe(3)
    expect(report.passed).toBe(2)
    expect(report.cost).toBe(0)
    expect(report.results.map((result) => [result.id, result.passed])).toEqual([
      ["bugfix-sum", true],
      ["feature-slug", true],
      ["negative-control", false],
    ])

    // Only the failed case is kept by default.
    const keptDirs = readdirSync(root)
    expect(keptDirs).toHaveLength(1)
    expect(keptDirs[0]).toContain("negative-control")

    rmSync(root, { recursive: true, force: true })
  })

  it("keeps nothing when asked", async () => {
    const root = tempRoot()

    const report = await evaluateCases({
      root,
      cases: [golden("negative-control")],
      solve: async () => {},
      keep: "never",
    })

    expect(report.results[0]?.passed).toBe(false)
    expect(report.results[0]?.directory).toBeUndefined()
    expect(readdirSync(root)).toEqual([])

    rmSync(root, { recursive: true, force: true })
  })

  it("reports a solver error instead of crashing", async () => {
    const root = tempRoot()

    const report = await evaluateCases({
      root,
      cases: [golden("bugfix-sum")],
      solve: async () => {
        throw new Error("solver exploded")
      },
      keep: "never",
    })

    expect(report.results[0]).toMatchObject({ passed: false, error: "solver exploded" })
    rmSync(root, { recursive: true, force: true })
  })
})

describe("auto solver", () => {
  function harness(options: { wait?: () => Promise<unknown> } = {}) {
    const created: unknown[] = []
    const prompts: unknown[] = []
    const interrupted: string[] = []

    const context: SolverSessionContext = {
      session: {
        create: async (input) => {
          created.push(input)
          return { id: "child" }
        },
        prompt: async (input) => {
          prompts.push(input)
        },
        wait: options.wait ?? (async () => {}),
        interrupt: async ({ sessionID }) => {
          interrupted.push(sessionID)
        },
      },
    }

    return { context, created, prompts, interrupted }
  }

  it("refuses a paid model before creating a session", async () => {
    const test = harness()

    expect(() => autoSolver(test.context, paidModel)).toThrow("needs a free model")
    expect(test.created).toEqual([])
  })

  it("starts an Auto session in the fixture with the free model", async () => {
    const test = harness()

    await autoSolver(test.context, freeModel)(golden("bugfix-sum"), "C:/fixture")

    expect(test.created).toEqual([
      {
        agent: "auto",
        title: "golden bugfix-sum",
        model: { providerID: "free-provider", id: "free-big" },
        location: { directory: "C:/fixture" },
      },
    ])
    expect(String((test.prompts[0] as { text: string }).text)).toContain(
      "Verify with: node check.mjs",
    )
  })

  it("interrupts a session that never finishes", async () => {
    const test = harness({ wait: () => new Promise(() => {}) })

    await expect(
      autoSolver(test.context, freeModel, { timeoutMs: 5 })(golden("bugfix-sum"), "C:/fixture"),
    ).rejects.toThrow("timed out")
    expect(test.interrupted).toEqual(["child"])
  })
})
