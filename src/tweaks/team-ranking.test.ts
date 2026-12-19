import { describe, expect, it } from "vitest"
import {
  bar,
  bigDigits,
  chunk,
  clampPage,
  formatContext,
  pageCount,
  pageEntries,
  partScale,
  type RankingEntry,
  signed,
} from "./team-ranking"

const entry = (model: string): RankingEntry => ({ model }) as RankingEntry

describe("ranking view helpers", () => {
  it("pages entries and clamps the page", () => {
    expect(pageCount(0)).toBe(1)
    expect(pageCount(9)).toBe(3)
    expect(pageCount(8, 2)).toBe(4)
    expect(clampPage(5, 9)).toBe(2)
    expect(clampPage(-1, 9)).toBe(0)
    expect(clampPage(9, 3)).toBe(0)
  })

  it("pages from the weakest page, with the best model on top of each", () => {
    const entries = ["a", "b", "c", "d", "e"].map(entry)

    expect(pageEntries(entries, 0, 2).map((row) => [row.entry.model, row.rank])).toEqual([
      ["d", 4],
      ["e", 5],
    ])
    expect(pageEntries(entries, 1, 2).map((row) => [row.entry.model, row.rank])).toEqual([
      ["b", 2],
      ["c", 3],
    ])
    expect(pageEntries(entries, 2, 2).map((row) => [row.entry.model, row.rank])).toEqual([["a", 1]])
    expect(pageEntries(entries, 99, 2).map((row) => row.entry.model)).toEqual(["a"])
  })

  it("draws a fixed-width solid bar by magnitude", () => {
    expect(bar(5, 10, 10)).toBe("█████     ")
    expect(bar(-10, 10, 4)).toBe("████")
    expect(bar(1, 0, 4)).toBe("    ")
    expect(bar(100, 10, 4)).toBe("████")
  })

  it("adds a half block when the fraction earns one", () => {
    expect(bar(2, 3, 4)).toBe("██▌ ")
    expect(bar(1, 3, 4)).toBe("█   ")
  })

  it("splits factors into rows", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
    expect(chunk([1, 2], 0)).toEqual([[1], [2]])
  })

  it("draws a number as block rows", () => {
    expect(bigDigits("1")).toEqual(["  ██  ", "████  ", "  ██  ", "  ██  ", "██████"])
    expect(bigDigits(".")).toEqual(["  ", "  ", "  ", "  ", "██"])
    expect(bigDigits("-")).toEqual(["  ", "  ", "██", "  ", "  "])
    expect(bigDigits("x")).toEqual(["", "", "", "", ""])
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
