import { defineTweak, type TweakSetting } from "./types"

/**
 * A self-imposed guardrail: when the daily share of the longest quota window is
 * spent, the next turn started asks whether to keep going or stop it. It lives
 * outside the quota tweak so the panel can stay purely informational. `enabled`
 * gates every check, and each check keeps its own switch below it; the master
 * starts off because a check can stop a turn.
 */
export const limitsTweak = defineTweak({
  id: "limits",
  title: "Limits",
  description: "Check the daily budget when a turn starts and offer to stop it.",
  section: "Budget",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description:
        "Master switch for every limit check. Turning it off leaves the quota panel and its budget untouched.",
      category: "General",
      kind: "boolean",
      default: false,
    },
    {
      id: "daily",
      title: "Daily check",
      description:
        "Ask when a turn starts after the daily budget is spent, offering to keep going or stop that turn.",
      category: "General",
      kind: "boolean",
      default: true,
    },
  ],
})

/** One setting of the limits tweak, for the quota panel. */
export function limitsSetting(id: string): TweakSetting {
  const found = limitsTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Limits setting "${id}" is missing`)
  return found
}
