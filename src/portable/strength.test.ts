import { describe, expect, it } from "vitest"
import { estimatePasswordBits, passwordStrength } from "./strength"

describe("password strength", () => {
  it("keeps an empty password at zero", () => {
    expect(passwordStrength("")).toEqual({
      bits: 0,
      percent: 0,
      level: "empty",
      label: "Empty",
    })
  })

  it("rates repeated, common, and sequential strings as very weak", () => {
    expect(passwordStrength("aaaaaaaaaaaa").level).toBe("very-weak")
    expect(passwordStrength("password1234").level).toBe("very-weak")
    expect(passwordStrength("abcdefghijkl").level).toBe("very-weak")
    expect(passwordStrength("qwertyuiop12").level).toBe("very-weak")
  })

  it("grows with length and character classes", () => {
    const simple = passwordStrength("kqmwfhdjslaq")
    const mixed = passwordStrength("Kq7mwfhdjslaq")
    const rich = passwordStrength("Kq7mw#hdjsL!aqZ")

    expect(simple.bits).toBe(52)
    expect(simple.level).toBe("fair")
    expect(mixed.bits).toBeGreaterThan(simple.bits)
    expect(mixed.level).toBe("strong")
    expect(rich.bits).toBeGreaterThan(mixed.bits)
    expect(rich.level).toBe("very-strong")
  })

  it("fills the bar at one hundred bits and keeps it full above that", () => {
    const long = passwordStrength("Kq7mw#hdjsL!aqZ2pR9v")
    expect(long.bits).toBeGreaterThan(100)
    expect(long.percent).toBe(100)
  })

  it("never counts a repeated character as new choice", () => {
    expect(estimatePasswordBits("aaaaaaaaaaaa")).toBeLessThanOrEqual(Math.round(Math.log2(26)))
  })
})
