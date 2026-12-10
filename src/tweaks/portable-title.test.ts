import { describe, expect, it } from "vitest"
import { markPortableTitle, unmarkPortableTitle } from "./portable-title"

describe("portable titles", () => {
  it("marks a title once", () => {
    expect(markPortableTitle("Fix the menu")).toBe("◆ Fix the menu")
    expect(markPortableTitle("◆ Fix the menu")).toBe("◆ Fix the menu")
  })

  it("keeps empty titles empty", () => {
    expect(markPortableTitle(undefined)).toBeUndefined()
    expect(markPortableTitle("   ")).toBeUndefined()
  })

  it("removes one marker and keeps the title", () => {
    expect(unmarkPortableTitle("◆ Fix the menu")).toBe("Fix the menu")
    expect(unmarkPortableTitle("◆ ◆ Fix the menu")).toBe("◆ Fix the menu")
  })

  it("leaves a normal title alone", () => {
    expect(unmarkPortableTitle("Fix the menu")).toBe("Fix the menu")
    expect(unmarkPortableTitle(undefined)).toBeUndefined()
    expect(unmarkPortableTitle("   ")).toBeUndefined()
  })

  it("drops a title that only held the marker", () => {
    expect(unmarkPortableTitle("◆ ")).toBeUndefined()
  })
})
