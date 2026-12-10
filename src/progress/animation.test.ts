import { describe, expect, it } from "vitest"
import {
  clamp,
  completionAt,
  createSpring,
  fillCells,
  RAIL_COMPLETION_MS,
  RAIL_GLOW_RADIUS,
  RAIL_MAX_STEP_MS,
  railBrightness,
  railGlowCenter,
  railGlowLevel,
  railTravelPeriod,
  smoothstep,
  springAtRest,
  springStep,
} from "./animation"

describe("clamp and easing", () => {
  it("keeps values inside the unit range", () => {
    expect(clamp(-1)).toBe(0)
    expect(clamp(0.4)).toBe(0.4)
    expect(clamp(2)).toBe(1)
    expect(clamp(Number.NaN)).toBe(0)
  })

  it("uses the footer's flat-edged smoothing", () => {
    expect(smoothstep(0)).toBe(0)
    expect(smoothstep(0.5)).toBeCloseTo(0.5)
    expect(smoothstep(1)).toBe(1)
  })
})

describe("spring", () => {
  it("starts at rest on its value", () => {
    const spring = createSpring(0.4)
    expect(spring).toEqual({ value: 0.4, velocity: 0 })
    expect(springAtRest(spring, 0.4)).toBe(true)
    expect(springAtRest(spring, 1)).toBe(false)
  })

  it("glides to the target without bouncing past it", () => {
    const spring = createSpring(0)
    let peak = 0
    let moving = true
    for (let frame = 0; frame < 300 && moving; frame++) {
      moving = springStep(spring, 1, 1_000 / 60)
      peak = Math.max(peak, spring.value)
    }
    expect(moving).toBe(false)
    expect(spring.value).toBe(1)
    expect(peak).toBeLessThan(1.01)
  })

  it("caps a long frame at the footer's 32 ms step", () => {
    const slow = createSpring(0)
    const fast = createSpring(0)
    springStep(slow, 1, RAIL_MAX_STEP_MS)
    springStep(fast, 1, 1_000)
    expect(fast.value).toBeCloseTo(slow.value, 12)
  })

  it("settles back down after a plan shrinks", () => {
    const spring = createSpring(1)
    let moving = true
    for (let frame = 0; frame < 300 && moving; frame++) {
      moving = springStep(spring, 0, 1_000 / 60)
    }
    expect(spring.value).toBe(0)
    expect(spring.velocity).toBe(0)
  })
})

describe("rail glow", () => {
  it("starts just outside the left edge and leaves by the right", () => {
    expect(railGlowCenter(0, 10)).toBe(-RAIL_GLOW_RADIUS)
    expect(railGlowCenter(0.5, 10)).toBeCloseTo(5)
    expect(railGlowCenter(0.999, 10)).toBeGreaterThan(15)
  })

  it("peaks on the center and reaches zero at the radius", () => {
    expect(railGlowLevel(20, 20)).toBe(1)
    expect(railGlowLevel(17, 20)).toBeCloseTo(0.25)
    expect(railGlowLevel(14, 20)).toBe(0)
    expect(railGlowLevel(26, 20)).toBe(0)
  })

  it("widens the glow when given a larger radius", () => {
    expect(railGlowCenter(0, 10, 8)).toBe(-8)
    expect(railGlowLevel(24, 20, 8)).toBeCloseTo(0.25)
    expect(railGlowLevel(12, 20, 8)).toBe(0)
    expect(railGlowLevel(28, 20, 8)).toBe(0)
    expect(railTravelPeriod(30, 8)).toBeGreaterThan(railTravelPeriod(30, 6))
  })

  it("quantizes brightness to the footer's 32-step palette", () => {
    expect(railBrightness(0)).toBe(0)
    expect(railBrightness(1)).toBe(1)
    expect(railBrightness(0.3)).toBe(0.3125)
    expect(railBrightness(2)).toBe(1)
  })

  it("keeps the footer's cell speed on a full-width track", () => {
    expect(railTravelPeriod(30)).toBe(900)
    expect(railTravelPeriod(100)).toBeCloseTo(2_400)
    expect(railTravelPeriod(0)).toBe(900)
  })
})

describe("rail fill and completion", () => {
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

  it("washes the rail to success over 420 ms", () => {
    expect(completionAt(0)).toBe(0)
    expect(completionAt(RAIL_COMPLETION_MS / 2)).toBeCloseTo(0.5)
    expect(completionAt(RAIL_COMPLETION_MS)).toBe(1)
    expect(completionAt(RAIL_COMPLETION_MS * 2)).toBe(1)
  })
})
