import { describe, expect, it } from "vitest"
import { infoSections } from "./info-sections"

describe("info sections", () => {
  it("lists the read-only groups in the order the menu draws them", () => {
    const ids = infoSections.map((section) => section.id)

    expect(ids).toEqual(["project", "progress", "portable", "tweaks", "prompt"])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("gives every group a title and a description", () => {
    for (const section of infoSections) {
      expect(section.title.length).toBeGreaterThan(0)
      expect(section.description.length).toBeGreaterThan(0)
    }
  })
})
