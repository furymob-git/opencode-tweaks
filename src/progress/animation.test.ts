import { describe, expect, it } from "vitest"
import {
  clamp,
  coast,
  FILL_DURATION,
  fillAt,
  fillCells,
  intensityAt,
  SWEEP_DURATION,
  smootherstep,
  sweepFronts,
} from "./animation"

describe("clamp and easing", () => {
  it("keeps values inside the unit range", () => {
    expect(clamp(-1)).toBe(0)
    expect(clamp(0.4)).toBe(0.4)
    expect(clamp(2)).toBe(1)
  })

  it("uses flat-edged easing so a sweeping head does not pop", () => {
    expect(smootherstep(0)).toBe(0)
    expect(smootherstep(0.5)).toBeCloseTo(0.5)
    expect(smootherstep(1)).toBe(1)
  })

  it("coasts in and out of a sweep", () => {
    expect(coast(0)).toBe(0)
    expect(coast(0.5)).toBeCloseTo(0.5)
    expect(coast(1)).toBe(1)
    expect(coast(0.1)).toBeLessThan(0.1)
    expect(coast(0.9)).toBeGreaterThan(0.9)
  })
})

describe("intensityAt", () => {
  it("peaks on the front and fades on both sides", () => {
    expect(intensityAt(30, 30, 4, 18)).toBe(1)
    expect(intensityAt(32, 30, 4, 18)).toBeLessThan(1)
    expect(intensityAt(20, 30, 4, 18)).toBeLessThan(1)
  })

  it("is dark far from the front", () => {
    expect(intensityAt(0, 100, 4, 18)).toBe(0)
  })
})

describe("sweepFronts", () => {
  it("starts both fronts outside the left edge", () => {
    expect(sweepFronts(0, 40)).toEqual([-4, -4])
  })

  it("spaces the second front half a cycle behind the first", () => {
    const [first, second] = sweepFronts(SWEEP_DURATION * 0.5, 40)
    expect(first).toBeGreaterThan(second)
  })

  it("hands the sweep from one front to the other at the end of the cycle", () => {
    const end = sweepFronts(SWEEP_DURATION - 1, 40)[1]
    const start = sweepFronts(SWEEP_DURATION, 40)[1]
    expect(Math.abs(end - start)).toBeLessThan(1)
  })
})

describe("fillCells", () => {
  it("maps a fraction to whole cells", () => {
    expect(fillCells(0, 10)).toBe(0)
    expect(fillCells(0.5, 10)).toBe(5)
    expect(fillCells(1, 10)).toBe(10)
  })

  it("clamps and survives a zero width", () => {
    expect(fillCells(-1, 10)).toBe(0)
    expect(fillCells(2, 10)).toBe(10)
    expect(fillCells(0.5, 0)).toBe(0)
  })
})

describe("fillAt", () => {
  it("eases between the old and new fraction", () => {
    expect(fillAt(0, 1, 0)).toBe(0)
    expect(fillAt(0, 1, FILL_DURATION / 2)).toBeCloseTo(0.5)
    expect(fillAt(0, 1, FILL_DURATION)).toBe(1)
    expect(fillAt(0, 1, FILL_DURATION * 2)).toBe(1)
  })
})
