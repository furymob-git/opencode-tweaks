import { describe, expect, it } from "vitest"
import { type CalibrationContext, calibrate, calibrationSources } from "./calibration-service"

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

const sources = [
  { path: "a.ts", text: "export const alpha = 1\nexport function beta() {}\n" },
  { path: "b.ts", text: "export const gamma = 2\n" },
]

function harness() {
  const asked: string[] = []
  const context: CalibrationContext = {
    location: { directory: "C:/repo" },
    model: { list: async () => ({ data: [freeModel, paidModel] }) },
    experimental: {
      generate: {
        text: async ({ prompt, model }) => {
          asked.push(`${model?.providerID}/${model?.id}`)
          if (prompt.includes("How many")) return { text: "2" }
          if (prompt.includes("Which file")) return { text: "a.ts" }
          return { text: "alpha" }
        },
      },
    },
  }
  return { context, asked }
}

describe("calibration service", () => {
  it("probes free models only and reports the paid ones as skipped", async () => {
    const test = harness()

    const report = await calibrate(test.context, { sources, tasks: 2 })

    expect(report.calls).toBe(2)
    expect(new Set(test.asked)).toEqual(new Set(["free-provider/free-big"]))
    expect(report.skipped).toEqual(["paid-provider/paid-fast"])
    expect(report.entries).toHaveLength(1)
    expect(report.entries[0]).toMatchObject({
      model: "free-provider/free-big",
      passed: 2,
      total: 2,
    })
  })

  it("returns nothing when no free model exists", async () => {
    const test = harness()

    const report = await calibrate(
      { ...test.context, model: { list: async () => ({ data: [paidModel] }) } },
      { sources, tasks: 2 },
    )

    expect(report.entries).toEqual([])
    expect(report.calls).toBe(0)
    expect(test.asked).toEqual([])
  })

  it("reads only files that exist", () => {
    const found = calibrationSources(
      "C:/repo",
      (path) => {
        if (path.endsWith("missing.ts")) throw new Error("missing")
        return "export const x = 1"
      },
      ["src/a.ts", "src/missing.ts"],
    )

    expect(found).toEqual([{ path: "src/a.ts", text: "export const x = 1" }])
  })
})
