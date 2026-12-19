import { defineTweak, type TweakSetting } from "./types"

/**
 * Auto is a conductor, not a single model: it plans when the task deserves it,
 * picks a model per role and runs a small team in parallel. Everything is
 * opt-in, and the defaults derive from the task instead of asking the user.
 */
export const autoTweak = defineTweak({
  id: "auto",
  title: "Auto",
  description:
    "A conductor mode that plans, routes models per role and runs a team of subagents in parallel.",
  section: "Sessions",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description: "Register the Auto mode and its team of subagent roles.",
      category: "General",
      kind: "boolean",
      default: false,
    },
    {
      id: "profile",
      title: "Profile",
      description:
        "How much Auto spends. Free uses only zero-cost models, Eco the cheapest that fits, Result the best, Unlimited no cap, Balanced adapts to the task.",
      category: "General",
      kind: "select",
      values: ["free", "eco", "balanced", "result", "unlimited"],
      labels: ["Free", "Eco", "Balanced", "Result", "Unlimited"],
      default: "balanced",
    },
    {
      id: "planFirst",
      title: "Plan first",
      description:
        "Auto plans when the task is large or risky. Always plans every task, Never skips the planner.",
      category: "General",
      kind: "select",
      values: ["auto", "always", "never"],
      labels: ["Auto", "Always", "Never"],
      default: "auto",
    },
    {
      id: "maxParallel",
      title: "Max parallel workers",
      description:
        "How many workers may run at once. Auto derives it from the task and the budget.",
      category: "General",
      kind: "select",
      values: ["auto", 1, 2, 3, 4, 5, 6],
      labels: ["Auto", "1", "2", "3", "4", "5", "6"],
      default: "auto",
    },
    {
      id: "worktrees",
      title: "Worktree isolation",
      description:
        "Give each writing worker its own git worktree so parallel tasks never touch the same files. Auto isolates writers only, Always every role, Off runs everything in the workspace.",
      category: "General",
      kind: "select",
      values: ["auto", "always", "off"],
      labels: ["Auto", "Always", "Off"],
      default: "auto",
    },
    {
      id: "subagentHistory",
      title: "Subagent history",
      description:
        "Archive finished subagent sessions so they leave the conversation history but stay reachable from the team panel. Keep leaves them listed.",
      category: "General",
      kind: "select",
      values: ["archive", "keep"],
      labels: ["Archive", "Keep"],
      default: "archive",
    },
    {
      id: "showTeam",
      title: "Team panel",
      description:
        "Show the running subagents, their role, model and parallel count in the sidebar.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
  ],
})

/** One setting of the Auto tweak, for the panel and the command. */
export function autoSetting(id: string): TweakSetting {
  const found = autoTweak.settings.find((setting) => setting.id === id)
  if (!found) throw new Error(`Auto setting "${id}" is missing`)
  return found
}
