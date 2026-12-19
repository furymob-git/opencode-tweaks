import { describe, expect, it } from "vitest"
import {
  bar,
  clampPage,
  formatContext,
  pageCount,
  pageSlice,
  partScale,
  signed,
} from "./team-ranking"

describe("ranking view helpers", () => {
  it("pages entries and clamps the page", () => {
    expect(pageCount(0)).toBe(1)
    expect(pageCount(9)).toBe(3)
    expect(pageCount(8, 2)).toBe(4)
    expect(clampPage(5, 9)).toBe(2)
    expect(clampPage(-1, 9)).toBe(0)
    expect(pageSlice([1, 2, 3, 4, 5, 6, 7, 8, 9], 2)).toEqual([9])
    expect(pageSlice([1, 2, 3], 9)).toEqual([1, 2, 3])
  })

  it("draws a fixed-width bar by magnitude", () => {
    expect(bar(5, 10, 10)).toBe("█████░░░░░")
    expect(bar(-10, 10, 4)).toBe("████")
    expect(bar(1, 0, 4)).toBe("░░░░")
    expect(bar(100, 10, 4)).toBe("████")
  })

  it("shares one scale across every part", () => {
    expect(partScale([{ a: 1, b: -3 }, { c: 2 }])).toBe(3)
    expect(partScale([])).toBe(0)
  })

  it("formats context, signs and prices", () => {
    expect(formatContext(0)).toBe("-")
    expect(formatContext(32_000)).toBe("32k")
    expect(formatContext(1_000_000)).toBe("1M")
    expect(formatContext(1_500_000)).toBe("1.5M")
    expect(signed(4.2)).toBe("+4.20")
    expect(signed(-0.4)).toBe("-0.40")
    expect(signed(0)).toBe("+0.00")
  })
})
