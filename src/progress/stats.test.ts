import { describe, expect, it } from "vitest"
import {
  emptyProgressStats,
  projectStats,
  recordCommand,
  recordEnd,
  recordPlan,
  recordShown,
} from "./stats"

describe("progress stats", () => {
  it("starts empty and fills missing fields from older files", () => {
    expect(projectStats(emptyProgressStats(), "/repo")).toEqual({
      bars: 0,
      plans: 0,
      commands: 0,
      trackedMs: 0,
      completed: 0,
      lastAt: undefined,
    })

    const stats = emptyProgressStats()
    stats.projects["/repo"] = {
      bars: 2,
      plans: 1,
      commands: 3,
      trackedMs: 4_000,
      completed: 1,
      lastAt: 10,
    }

    expect(projectStats(stats, "/repo").bars).toBe(2)
    expect(projectStats(stats, "/other").bars).toBe(0)
  })

  it("records one project without touching another", () => {
    const stats = emptyProgressStats()
    recordShown(stats, "/one", 10)
    recordShown(stats, "/one", 20)
    recordPlan(stats, "/one", 10)
    recordCommand(stats, "/one", 20)
    recordEnd(stats, "/one", 1_500, true, 30)

    expect(projectStats(stats, "/one")).toEqual({
      bars: 2,
      plans: 1,
      commands: 1,
      trackedMs: 1_500,
      completed: 1,
      lastAt: 30,
    })
    expect(projectStats(stats, "/two").bars).toBe(0)
  })

  it("does not add a negative or non-finite duration", () => {
    const stats = emptyProgressStats()
    recordEnd(stats, "/repo", -100, false, 1)
    recordEnd(stats, "/repo", Number.NaN, false, 2)
    expect(projectStats(stats, "/repo").trackedMs).toBe(0)
    expect(projectStats(stats, "/repo").completed).toBe(0)
  })
})
