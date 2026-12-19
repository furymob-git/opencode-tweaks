import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { autoSetting } from "./auto"

// The sync reads settings by ID; a missing definition throws at runtime, and
// that only shows up when the TUI enables Auto. Reading its source keeps the
// two lists honest without duplicating them.
const syncSource = readFileSync(new URL("./auto-sync.ts", import.meta.url), "utf8")

describe("auto settings", () => {
  it("defines every setting the TUI syncs to the server", () => {
    const ids = [...syncSource.matchAll(/(?:setting|toggles)\("([^"]+)"\)/g)]
      .map((match) => match[1])
      .filter((id): id is string => id !== undefined)

    expect(ids.length).toBeGreaterThan(10)
    for (const id of ids) {
      expect(() => autoSetting(id), id).not.toThrow()
    }
  })

  it("offers the best-of-N choice", () => {
    expect(autoSetting("bestOfN")).toMatchObject({
      kind: "select",
      values: ["auto", "off", 2, 3],
      default: "auto",
    })
  })
})
