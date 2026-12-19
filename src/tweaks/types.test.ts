import { describe, expect, it } from "vitest"
import { costTweak } from "./cost"
import { limitsTweak } from "./limits"
import { modelTweak } from "./model"
import { portableTweak } from "./portable"
import { progressTweak } from "./progress"
import { quotaTweak } from "./quota"
import { spendTweak } from "./spend"
import { tokensTweak } from "./tokens"
import {
  choicesFor,
  cycleEntry,
  defineTweak,
  displayValue,
  entryLabel,
  entryValue,
  isSettingValue,
  type ListEntry,
  listEntries,
  listSummary,
  listValues,
  nextValue,
  setEntry,
  type Tweak,
  type TweakSetting,
} from "./types"

const toggle: TweakSetting = {
  id: "enabled",
  title: "Enabled",
  description: "Enable it.",
  category: "General",
  kind: "boolean",
  default: true,
}

const level: TweakSetting = {
  id: "level",
  title: "Level",
  description: "Pick a level.",
  category: "Display",
  kind: "select",
  default: "medium",
  values: ["low", "medium", "high"],
  labels: ["Low", "Medium", "High"],
}

const width: TweakSetting = {
  id: "width",
  title: "Width",
  description: "Bar width.",
  category: "Display",
  kind: "number",
  default: 10,
  min: 8,
  max: 12,
  step: 2,
}

function tweak(settings: readonly TweakSetting[]): Tweak {
  return {
    id: "demo",
    title: "Demo",
    description: "A test tweak.",
    section: "Demo",
    settings,
  }
}

describe("defineTweak", () => {
  it("accepts a valid definition", () => {
    expect(defineTweak(tweak([toggle, level, width])).id).toBe("demo")
  })

  it("rejects duplicate setting ids", () => {
    expect(() => defineTweak(tweak([toggle, toggle]))).toThrow("Duplicate setting")
  })

  it("rejects a select default outside its values", () => {
    expect(() => defineTweak(tweak([{ ...level, default: "huge" }]))).toThrow(
      "default outside its values",
    )
  })

  it("rejects labels that do not match values", () => {
    expect(() => defineTweak(tweak([{ ...level, labels: ["Low"] }]))).toThrow("mismatched labels")
  })

  it("rejects a number default outside its range", () => {
    expect(() => defineTweak(tweak([{ ...width, default: 20 }]))).toThrow(
      "default outside its range",
    )
  })

  it("rejects a legacy mapping for a setting that does not exist", () => {
    expect(() =>
      defineTweak({
        ...tweak([toggle]),
        legacy: { id: "old", settings: { missing: "enabled" } },
      }),
    ).toThrow("Legacy setting")
  })
})

describe("displayValue", () => {
  it("uses boolean labels", () => {
    expect(displayValue({ ...toggle, labels: ["off", "on"] }, true)).toBe("on")
    expect(displayValue({ ...toggle, labels: ["off", "on"] }, false)).toBe("off")
  })

  it("falls back to on and off", () => {
    expect(displayValue(toggle, true)).toBe("on")
    expect(displayValue(toggle, false)).toBe("off")
  })

  it("uses select labels", () => {
    expect(displayValue(level, "high")).toBe("High")
  })

  it("uses a formatter when one is set", () => {
    expect(displayValue({ ...width, format: (value) => `${value} cols` }, 10)).toBe("10 cols")
  })
})

describe("choicesFor", () => {
  it("lists booleans", () => {
    expect(choicesFor(toggle)).toEqual([
      { value: false, label: "off" },
      { value: true, label: "on" },
    ])
  })

  it("lists select values with labels", () => {
    expect(choicesFor(level).map((choice) => choice.label)).toEqual(["Low", "Medium", "High"])
  })

  it("walks a number range by step", () => {
    expect(choicesFor(width).map((choice) => choice.value)).toEqual([8, 10, 12])
  })
})

describe("nextValue", () => {
  it("toggles booleans", () => {
    expect(nextValue(toggle, false, 1)).toBe(true)
    expect(nextValue(toggle, true, 1)).toBe(false)
    expect(nextValue(toggle, false, -1)).toBe(true)
  })

  it("wraps select values", () => {
    expect(nextValue(level, "high", 1)).toBe("low")
    expect(nextValue(level, "low", -1)).toBe("high")
  })

  it("walks number ranges", () => {
    expect(nextValue(width, 10, 1)).toBe(12)
    expect(nextValue(width, 8, -1)).toBe(12)
  })
})

describe("isSettingValue", () => {
  it("checks the kind and range", () => {
    expect(isSettingValue(toggle, true)).toBe(true)
    expect(isSettingValue(toggle, "on")).toBe(false)
    expect(isSettingValue(width, 9)).toBe(true)
    expect(isSettingValue(width, 14)).toBe(false)
    expect(isSettingValue(level, "high")).toBe(true)
    expect(isSettingValue(level, "urgent")).toBe(false)
  })
})

describe("quotaTweak", () => {
  it("registers the expected settings", () => {
    expect(quotaTweak.settings.map((setting) => setting.id)).toEqual([
      "enabled",
      "barWidth",
      "percent",
      "percentDecimals",
      "showReset",
      "providerAlign",
      "providerTab",
      "onlyCurrentModel",
      "dailyBudget",
      "reserve",
      "workMon",
      "workTue",
      "workWed",
      "workThu",
      "workFri",
      "workSat",
      "workSun",
      "history",
      "historyWeek",
    ])
  })

  it("budgets on weekdays and keeps no reserve by default", () => {
    const budget = quotaTweak.settings.find((setting) => setting.id === "dailyBudget")
    const reserve = quotaTweak.settings.find((setting) => setting.id === "reserve")
    expect(budget?.default).toBe(true)
    expect(reserve?.default).toBe(0)

    const decimals = quotaTweak.settings.find((setting) => setting.id === "percentDecimals")
    expect(decimals?.kind).toBe("select")
    expect(decimals?.values).toEqual([0, 1, 2])
    expect(decimals?.default).toBe(1)

    const workdays = quotaTweak.settings
      .filter((setting) => setting.id.startsWith("work"))
      .map((setting) => [setting.id, setting.default])
    expect(workdays).toEqual([
      ["workMon", true],
      ["workTue", true],
      ["workWed", true],
      ["workThu", true],
      ["workFri", true],
      ["workSat", true],
      ["workSun", true],
    ])
  })

  it("aligns the provider name from the settings menu", () => {
    const align = quotaTweak.settings.find((setting) => setting.id === "providerAlign")
    expect(align?.kind).toBe("select")
    expect(align?.default).toBe("right")
    expect(align?.values).toEqual(["left", "center", "right"])
  })

  it("keeps the provider name on the Quota line by default", () => {
    const tab = quotaTweak.settings.find((setting) => setting.id === "providerTab")
    expect(tab?.kind).toBe("boolean")
    expect(tab?.default).toBe(true)
  })

  it("shows the panel by default", () => {
    const enabled = quotaTweak.settings.find((setting) => setting.id === "enabled")
    expect(enabled?.default).toBe(true)
  })

  it("lets the quota bar use the available width", () => {
    const width = quotaTweak.settings.find((setting) => setting.id === "barWidth")
    expect(width?.kind).toBe("select")
    expect(width?.values).toContain("auto")
    expect(width?.default).toBe("auto")
  })

  it("reports the current week by default", () => {
    const history = quotaTweak.settings.find((setting) => setting.id === "history")
    const week = quotaTweak.settings.find((setting) => setting.id === "historyWeek")
    expect(history?.kind).toBe("boolean")
    expect(history?.default).toBe(true)
    expect(week?.kind).toBe("boolean")
    expect(week?.default).toBe(true)
  })
})

describe("limitsTweak", () => {
  it("stays off until its master switch is on, with the daily check ready", () => {
    const defaults = Object.fromEntries(
      limitsTweak.settings.map((setting) => [setting.id, setting.default]),
    )
    expect(defaults).toEqual({ enabled: false, daily: true })

    const enabled = limitsTweak.settings.find((setting) => setting.id === "enabled")
    const daily = limitsTweak.settings.find((setting) => setting.id === "daily")
    expect(enabled?.kind).toBe("boolean")
    expect(daily?.kind).toBe("boolean")
  })
})

describe("spendTweak", () => {
  it("reports a week with the split and cache rate by default", () => {
    const defaults = Object.fromEntries(
      spendTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      days: 7,
      models: true,
      cache: true,
    })

    const days = spendTweak.settings.find((setting) => setting.id === "days")
    expect(days?.kind).toBe("select")
    expect(days?.values).toEqual([7, 14, 30])
  })
})

describe("tokensTweak", () => {
  it("turns every count on by default", () => {
    const defaults = Object.fromEntries(
      tokensTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      prompt: true,
      total: true,
      format: "compact",
      ttft: false,
      count: "generated",
      subagents: true,
    })
  })

  it("keeps no cost setting", () => {
    expect(tokensTweak.settings.map((setting) => setting.id)).not.toContain("promptCost")
  })
})

describe("costTweak", () => {
  it("turns every figure on by default", () => {
    const defaults = Object.fromEntries(
      costTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      prompt: true,
      total: true,
      digits: "auto",
      windows: true,
      estimate: true,
    })
  })

  it("reads the choices stored under the token tweak", () => {
    expect(costTweak.legacy).toEqual({
      id: "tokens",
      settings: {
        prompt: "promptCost",
        total: "totalCost",
        digits: "costDigits",
        estimate: "estimateCost",
      },
    })
  })
})

describe("modelTweak", () => {
  it("shows every rate and the peak state by default", () => {
    const defaults = Object.fromEntries(
      modelTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      input: true,
      output: true,
      cache: true,
      peak: true,
      peakOnly: false,
      align: "right",
      free: "reference",
    })
  })
})

describe("progressTweak", () => {
  it("stays out of the way until a turn is armed, with display defaults on", () => {
    const defaults = Object.fromEntries(
      progressTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      mode: "command",
      fallback: false,
      label: true,
      estimate: false,
      updates: "replies",
      elapsed: true,
      animate: true,
      linger: "2500",
    })

    const mode = progressTweak.settings.find((setting) => setting.id === "mode")
    expect(mode?.kind).toBe("select")
    expect(mode?.values).toEqual(["command", "auto"])

    const updates = progressTweak.settings.find((setting) => setting.id === "updates")
    expect(updates?.kind).toBe("select")
    expect(updates?.values).toEqual(["replies", "tools"])
    expect(updates?.default).toBe("replies")

    const linger = progressTweak.settings.find((setting) => setting.id === "linger")
    expect(linger?.kind).toBe("select")
    expect(linger?.values).toEqual(["1500", "2500", "5000", "never"])
    expect(linger?.default).toBe("2500")
  })
})

describe("portableTweak", () => {
  it("imports, exports, keeps portables in tabs, and marks titles by default", () => {
    const defaults = Object.fromEntries(
      portableTweak.settings.map((setting) => [setting.id, setting.default]),
    )

    expect(defaults).toEqual({
      enabled: true,
      startup: true,
      auto: true,
      autoUpdate: true,
      sinceSummary: true,
      anonymize: true,
      keepUnlocked: true,
      vault: true,
      marker: true,
      tabs: true,
    })
  })
})

describe("list settings", () => {
  const modelEntry: ListEntry = { id: "p/fast", label: "Fast", control: { kind: "toggle" } }
  const levelEntry: ListEntry = {
    id: "p/big",
    label: "Big",
    control: { kind: "select", values: ["low", "high"], labels: ["Low", "High"] },
  }
  const widthEntry: ListEntry = {
    id: "p/wide",
    label: "Wide",
    control: { kind: "number", min: 0, max: 10, step: 2, default: 4 },
  }
  const list: TweakSetting = {
    id: "models",
    title: "Models",
    description: "Pick models.",
    category: "Models",
    kind: "list",
    default: {},
    entries: () => [modelEntry, levelEntry, widthEntry],
  }

  it("accepts an object default and rejects a primitive one", () => {
    expect(() =>
      defineTweak({ id: "t", title: "T", description: "d", section: "s", settings: [list] }),
    ).not.toThrow()
    expect(() =>
      defineTweak({
        id: "t",
        title: "T",
        description: "d",
        section: "s",
        settings: [{ ...list, default: true }],
      }),
    ).toThrow("needs an object default")
  })

  it("validates the record shape", () => {
    expect(isSettingValue(list, {})).toBe(true)
    expect(isSettingValue(list, { "p/fast": false, "p/wide": 6 })).toBe(true)
    expect(isSettingValue(list, [])).toBe(false)
    expect(isSettingValue(list, "all")).toBe(false)
    expect(isSettingValue(list, { "p/fast": {} })).toBe(false)
  })

  it("resolves entries and falls back to each control's default", () => {
    expect(listEntries(list, { models: [], providers: [] })).toHaveLength(3)
    expect(entryValue(modelEntry, {})).toBe(true)
    expect(entryValue(levelEntry, {})).toBe("low")
    expect(entryValue(widthEntry, {})).toBe(4)
    expect(entryValue(modelEntry, { "p/fast": false })).toBe(false)
  })

  it("labels entries", () => {
    expect(entryLabel(modelEntry, {})).toBe("on")
    expect(entryLabel(modelEntry, { "p/fast": false })).toBe("off")
    expect(entryLabel(levelEntry, { "p/big": "high" })).toBe("High")
    expect(entryLabel(widthEntry, {})).toBe("4")
  })

  it("cycles each control", () => {
    expect(cycleEntry(modelEntry, true, 1)).toBe(false)
    expect(cycleEntry(levelEntry, "low", 1)).toBe("high")
    expect(cycleEntry(levelEntry, "low", -1)).toBe("high")
    expect(cycleEntry(widthEntry, 4, 1)).toBe(6)
    expect(cycleEntry(widthEntry, 10, 1)).toBe(10)
    expect(cycleEntry(widthEntry, 0, -1)).toBe(0)
  })

  it("stores one entry and summarizes the list", () => {
    const values = setEntry({}, "p/fast", false)
    expect(values).toEqual({ "p/fast": false })
    expect(listValues(values)).toEqual(values)
    expect(listValues("nope")).toEqual({})
    expect(listSummary([modelEntry, levelEntry], {})).toBe("2/2 on")
    expect(listSummary([modelEntry, levelEntry], values)).toBe("1/2 on")
    expect(listSummary([], { a: true })).toBe("1 entries")
  })
})
