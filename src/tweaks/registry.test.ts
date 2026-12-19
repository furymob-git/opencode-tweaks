import { describe, expect, it } from "vitest"
import { tweaks } from "./registry"

describe("tweaks registry", () => {
  it("orders the menu sections and their rows", () => {
    expect(tweaks.map((tweak) => [tweak.id, tweak.section])).toEqual([
      ["quota", "Budget"],
      ["limits", "Budget"],
      ["spend", "Budget"],
      ["tokens", "Usage"],
      ["cost", "Usage"],
      ["model", "Usage"],
      ["progress", "Sessions"],
      ["portable", "Sessions"],
      ["auto", "Sessions"],
    ])
  })
})
