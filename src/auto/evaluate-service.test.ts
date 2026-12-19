import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { type EvaluationContext, evaluate } from "./evaluate-service"

const freeModel = {
  providerID: "free-provider",
  id: "free-big",
  name: "Free Big",
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  limit: { context: 200_000, output: 8_000 },
  variants: [],
  time: { released: 10 },
}

const paidModel = {
  ...freeModel,
  providerID: "paid-provider",
  id: "paid-fast",
  cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0.2 } }],
}

function harness() {
  const created: unknown[] = []
  const context: EvaluationContext = {
    model: { list: async () => ({ data: [paidModel, freeModel] }) },
    session: {
      create: async (input) => {
        created.push(input)
        return { id: `child-${created.length}` }
      },
      prompt: async () => {},
      wait: async () => {},
      interrupt: async () => {},
    },
  }
  return { context, created }
}

describe("evaluation service", () => {
  it("runs a golden case with the free model and the worker role", async () => {
    const test = harness()
    const root = mkdtempSync(join(tmpdir(), "auto-eval-service-"))

    const report = await evaluate(test.context, { root, cases: 1 })

    expect(report.model).toBe("free-provider/free-big")
    expect(report.total).toBe(1)
    expect(report.cost).toBe(0)
    expect(test.created).toHaveLength(1)
    expect(test.created[0]).toMatchObject({
      agent: "auto-worker",
      model: { providerID: "free-provider", id: "free-big" },
    })

    rmSync(root, { recursive: true, force: true })
  })

  it("refuses to run without a free model", async () => {
    const test = harness()

    await expect(
      evaluate(
        { ...test.context, model: { list: async () => ({ data: [paidModel] }) } },
        { root: tmpdir(), cases: 1 },
      ),
    ).rejects.toThrow("needs a free model")
    expect(test.created).toEqual([])
  })
})
