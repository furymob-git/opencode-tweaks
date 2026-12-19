import { describe, expect, it } from "vitest"
import {
  anchor,
  type CalibrationModel,
  checkTask,
  consensus,
  microTasks,
  posterior,
  rankModels,
  runCalibration,
} from "./calibrate"

const sources = [
  { path: "a.ts", text: "export const alpha = 1\nexport function beta() {}\n" },
  { path: "b.ts", text: "export const gamma = 2\n" },
]

describe("micro tasks", () => {
  it("builds verifiable questions from real files", () => {
    const tasks = microTasks(sources)

    expect(tasks.map((task) => task.id)).toEqual([
      "symbol:a.ts",
      "count:a.ts",
      "path:alpha",
      "symbol:b.ts",
      "count:b.ts",
      "path:gamma",
    ])
    expect(tasks[1]).toMatchObject({ kind: "count", expected: ["2"] })
  })

  it("only asks for a path when the symbol has one owner", () => {
    const tasks = microTasks([
      { path: "a.ts", text: "export const shared = 1\n" },
      { path: "b.ts", text: "export const shared = 2\n" },
    ])

    expect(tasks.some((task) => task.kind === "path")).toBe(false)
  })

  it("bounds the probe", () => {
    expect(microTasks(sources, 2)).toHaveLength(2)
    expect(microTasks([], 5)).toEqual([])
  })

  it("counts the excerpt it shows, not the whole file", () => {
    const long = {
      path: "long.ts",
      text: `export const first = 1\n${"// filler\n".repeat(500)}export const second = 2\n`,
    }

    const count = microTasks([long]).find((task) => task.kind === "count")
    expect(count?.expected).toEqual(["1"])
    expect(count?.prompt).toContain("export const first")
  })
})

describe("checks", () => {
  const [symbolTask, countTask, pathTask] = microTasks(sources)

  it("accepts any exported symbol, whatever the case or punctuation", () => {
    if (!symbolTask) throw new Error("missing task")
    expect(checkTask(symbolTask, "`Alpha`")).toBe(true)
    expect(checkTask(symbolTask, "alpha is exported")).toBe(true)
    expect(checkTask(symbolTask, "beta")).toBe(true)
    expect(checkTask(symbolTask, "gamma")).toBe(false)
  })

  it("reads a count from prose but rejects a wrong one", () => {
    if (!countTask) throw new Error("missing task")
    expect(checkTask(countTask, "2")).toBe(true)
    expect(checkTask(countTask, "There are 2 exports.")).toBe(true)
    expect(checkTask(countTask, "two")).toBe(false)
    expect(checkTask(countTask, "3")).toBe(false)
  })

  it("compares paths whatever the separator", () => {
    if (!pathTask) throw new Error("missing task")
    expect(checkTask(pathTask, "src\\a.ts")).toBe(true)
    expect(checkTask(pathTask, "./a.ts")).toBe(true)
    expect(checkTask(pathTask, "b.ts")).toBe(false)
  })
})

describe("consensus and anchoring", () => {
  it("scores agreement with the majority and skips ties", () => {
    const scores = consensus([
      { taskID: "t1", model: "m1", answer: "x" },
      { taskID: "t1", model: "m2", answer: "x" },
      { taskID: "t1", model: "m3", answer: "y" },
      { taskID: "t2", model: "m1", answer: "a" },
      { taskID: "t2", model: "m2", answer: "b" },
    ])

    expect([...scores]).toEqual([
      ["m1", 1],
      ["m2", 1],
    ])
  })

  it("moves the posterior with real outcomes", () => {
    const neutral = { model: "m", successes: 0, failures: 0 }
    expect(posterior(neutral)).toBe(0.5)
    expect(posterior(anchor(neutral, true))).toBeCloseTo(2 / 3)
    expect(posterior(anchor(neutral, false))).toBeCloseTo(1 / 3)
  })

  it("ranks best first", () => {
    const ranked = rankModels([
      { model: "b", successes: 0, failures: 2 },
      { model: "a", successes: 3, failures: 0 },
      { model: "c", successes: 0, failures: 0 },
    ])

    expect(ranked.map((prior) => prior.model)).toEqual(["a", "c", "b"])
  })
})

describe("calibration run", () => {
  const models: CalibrationModel[] = [
    { providerID: "free", id: "good", free: true },
    { providerID: "free", id: "ok", free: true },
    { providerID: "free", id: "bad", free: true },
    { providerID: "paid", id: "never", free: false },
  ]

  it("calls free models only and ranks them", async () => {
    const asked: string[] = []
    const tasks = microTasks(sources, 2)

    const report = await runCalibration({
      tasks,
      models,
      ask: async (model, task) => {
        asked.push(`${model.providerID}/${model.id}`)
        if (model.id === "good") return task.includes("number") ? "2" : "alpha"
        if (model.id === "ok") return task.includes("number") ? "2" : "alpha"
        return "nope"
      },
    })

    expect(asked).toHaveLength(6)
    expect(asked).not.toContain("paid/never")
    expect(report.skipped).toEqual(["paid/never"])
    expect(report.calls).toBe(6)

    expect(report.entries.map((entry) => entry.model)).toEqual(["free/good", "free/ok", "free/bad"])
    expect(report.entries[0]).toMatchObject({ passed: 2, total: 2, agreement: 2 })
    expect(report.entries[2]).toMatchObject({ passed: 0, total: 2 })
  })

  it("drops a model that cannot answer instead of scoring it zero", async () => {
    const report = await runCalibration({
      tasks: microTasks(sources, 2),
      models: [
        { providerID: "free", id: "works", free: true },
        { providerID: "free", id: "limited", free: true },
      ],
      ask: async (model, task) => {
        if (model.id === "limited") throw new Error("rate limited")
        return task.includes("number") ? "2" : "alpha"
      },
    })

    expect(report.entries.map((entry) => entry.model)).toEqual(["free/works"])
    expect(report.skipped).toEqual(["free/limited"])
    expect(report.calls).toBe(3)
  })

  it("returns nothing when no free model exists", async () => {
    const report = await runCalibration({
      tasks: microTasks(sources),
      models: [{ providerID: "paid", id: "only", free: false }],
      ask: async () => {
        throw new Error("must not be called")
      },
    })

    expect(report.entries).toEqual([])
    expect(report.calls).toBe(0)
    expect(report.skipped).toEqual(["paid/only"])
  })
})
