import { defineTweak, type TweakSetting } from "./types"

/**
 * The progress strip reads the plan the agent already writes with `todowrite`.
 * The default paths add no model tool and no prompt text. The optional model
 * estimate asks the model for an invisible completion link and costs a few
 * tokens per reply; while it is off, turning the strip on cannot make a turn
 * more expensive.
 */
export const progressTweak = defineTweak({
  id: "progress",
  title: "Progress",
  description:
    "Show a live progress bar for long turns. Free with a todo plan; the optional model estimate costs a few tokens.",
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
      id: "estimate",
      title: "Model estimate",
      description:
        "Ask the model for an invisible completion link in its reply. Only sent while the strip can use it, with no extra request; the strip falls back to activity when the model has no estimate.",
      category: "Display",
      kind: "boolean",
      default: false,
    },
    {
      id: "updates",
      title: "Estimate updates",
      description:
        "Where the model writes the progress marker. Before tools adds a short visible status line before each tool call, useful when the strip follows the estimate instead of a todo plan.",
      category: "Display",
      kind: "select",
      values: ["replies", "tools"],
      labels: ["Replies only", "Before tools"],
      default: "replies",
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
    {
      id: "linger",
      title: "Keep after completion",
      description:
        "How long the finished bar stays on screen. Never keeps it until the next turn starts.",
      category: "Display",
      kind: "select",
      values: ["1500", "2500", "5000", "never"],
      labels: ["1.5 s", "2.5 s", "5 s", "Never"],
      default: "2500",
    },
  ],
})

/** One setting of the progress tweak, for the strip and the command. */
export function progressSetting(id: string): TweakSetting {
  const found = progressTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Progress setting "${id}" is missing`)
  return found
}
