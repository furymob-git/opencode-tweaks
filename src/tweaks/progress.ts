import { defineTweak, type TweakSetting } from "./types"

/**
 * The progress strip reads the plan the agent already writes with `todowrite`.
 * It adds no model tool and no prompt text, so turning it on cannot make a
 * turn more expensive. When no plan exists, it shows the running activity and
 * elapsed time instead of inventing a percentage.
 */
export const progressTweak = defineTweak({
  id: "progress",
  title: "Progress",
  description: "Show a live progress bar for long turns without spending prompt tokens.",
  section: "Sessions",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description: "Show the progress strip and make /progress available.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "mode",
      title: "When to show",
      description:
        "On /progress keeps the strip hidden until you arm one turn. Every turn follows any running turn that has a todo plan.",
      category: "General",
      kind: "select",
      default: "command",
      values: ["command", "auto"],
      labels: ["On /progress", "Every turn"],
    },
    {
      id: "fallback",
      title: "Activity fallback",
      description:
        "In Every turn mode, show an indeterminate activity bar when the agent has no todo plan. /progress always forces it for one turn.",
      category: "General",
      kind: "boolean",
      default: false,
    },
    {
      id: "label",
      title: "Task label",
      description:
        "Show the current todo, or the running tool when there is no plan. This only changes the text; the bar always reads existing data and never asks the model for a label.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
    {
      id: "elapsed",
      title: "Elapsed time",
      description: "Show how long the running turn has taken.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
    {
      id: "animate",
      title: "Animation",
      description:
        "Use the native shimmer and smooth fill. Turn it off to snap between values without animation.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
  ],
})

/** One setting of the progress tweak, for the strip and the command. */
export function progressSetting(id: string): TweakSetting {
  const found = progressTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Progress setting "${id}" is missing`)
  return found
}
