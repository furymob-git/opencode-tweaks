import { defineTweak, type TweakSetting } from "./types"

/**
 * A self-imposed guardrail: when the daily share of the longest quota window is
 * spent, the next turn started asks whether to keep going or stop it. It lives
 * outside the quota tweak so the panel can stay purely informational, and it is
 * off by default because it can stop a turn.
 */
export const limitsTweak = defineTweak({
  id: "limits",
  title: "Limits",
  description: "Check the daily budget when a turn starts and offer to stop it.",
  category: "Limits",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description:
        "Ask when a turn starts after the daily budget is spent, offering to keep going or stop that turn.",
      category: "General",
      kind: "boolean",
      default: false,
    },
  ],
})

/** One setting of the limits tweak, for the quota panel. */
export function limitsSetting(id: string): TweakSetting {
  const found = limitsTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Limits setting "${id}" is missing`)
  return found
}
