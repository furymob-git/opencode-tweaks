import { isFreeModel, toAutoModel } from "../auto/models"
import { formatRate, priceFor } from "../usage/cost"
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
      id: "bestOfN",
      title: "Best of N",
      description:
        "Run several read-only candidates (scout, planner, reviewer) and keep the best. Auto decides from the profile; writers never fan out.",
      category: "General",
      kind: "select",
      values: ["auto", "off", 2, 3],
      labels: ["Auto", "Off", "2", "3"],
      default: "auto",
    },
    {
      id: "repairs",
      title: "Repairs",
      description:
        "Review-and-fix rounds after a worker finishes, before escalating to a stronger model. 0 disables the review.",
      category: "General",
      kind: "number",
      default: 3,
      min: 0,
      max: 5,
      step: 1,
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
      id: "modelPool",
      title: "Models",
      description:
        "Models Auto may route to. Turn one off to exclude it from every role; OpenCode still offers it.",
      category: "Models",
      kind: "list",
      default: {},
      entries: (source) => {
        const models = source.models.flatMap((value) => {
          const model = toAutoModel(value)
          return model ? [model] : []
        })

        return models.map((model) => {
          const price = priceFor(model.prices, 0)
          const cost = price
            ? `${formatRate(price.input)}/M in · ${formatRate(price.output)}/M out`
            : "no price"
          const modalities = [
            model.input.length > 0 ? model.input.join("/") : "text",
            model.tools ? "tools" : "no tools",
          ]
          return {
            id: `${model.providerID}/${model.id}`,
            label: model.name,
            detail: `${model.providerID} · ${cost} · ${modalities.join(" · ")}${
              isFreeModel(model) ? " · free" : ""
            }`,
            control: { kind: "toggle" as const, default: true },
          }
        })
      },
    },
    {
      id: "providers",
      title: "Providers",
      description: "Providers Auto may use. Turn one off to exclude all of its models.",
      category: "Models",
      kind: "list",
      default: {},
      entries: (source) => {
        const counts = new Map<string, number>()
        for (const value of source.models) {
          const model = toAutoModel(value)
          if (!model) continue
          counts.set(model.providerID, (counts.get(model.providerID) ?? 0) + 1)
        }

        return [...counts]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([provider, count]) => ({
            id: provider,
            label: provider,
            detail: `${count} model${count === 1 ? "" : "s"}`,
            control: { kind: "toggle" as const, default: true },
          }))
      },
    },
    {
      id: "budgetMode",
      title: "Budget",
      description:
        "Auto throttles the daily budget by the remaining quota. Turn or Day uses one cap only, None removes the cap.",
      category: "Budget",
      kind: "select",
      values: ["auto", "day", "turn", "none"],
      labels: ["Auto", "Day", "Turn", "None"],
      default: "auto",
    },
    {
      id: "budgetTurn",
      title: "Turn cap",
      description: "Dollars a single Auto turn may spend.",
      category: "Budget",
      kind: "number",
      default: 2,
      min: 0,
      max: 100,
      step: 0.5,
    },
    {
      id: "budgetDay",
      title: "Daily cap",
      description: "Dollars Auto may spend per day across turns.",
      category: "Budget",
      kind: "number",
      default: 10,
      min: 0,
      max: 500,
      step: 1,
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
    {
      id: "pruning",
      title: "Tool output pruning",
      description:
        "Trim and summarize the large tool outputs of Auto sessions. Other sessions keep their full output.",
      category: "Display",
      kind: "select",
      values: ["auto", "off"],
      labels: ["Auto", "Off"],
      default: "auto",
    },
    {
      id: "toolOutputTokens",
      title: "Tool output budget",
      description: "Tokens kept from one tool output before it is trimmed.",
      category: "Display",
      kind: "number",
      default: 4000,
      min: 500,
      max: 20000,
      step: 500,
    },
    {
      id: "trace",
      title: "Trace",
      description:
        "Write a local trace of every Auto turn. Redacted keeps a trimmed, redacted copy of the content; Metadata keeps spans only.",
      category: "Display",
      kind: "select",
      values: ["redacted", "metadata", "off"],
      labels: ["Redacted", "Metadata", "Off"],
      default: "redacted",
    },
    {
      id: "traceDays",
      title: "Trace retention",
      description: "How long local traces are kept before they are swept.",
      category: "Display",
      kind: "select",
      values: [1, 7, 30],
      labels: ["1 day", "7 days", "30 days"],
      default: 7,
    },
  ],
})

/** One setting of the Auto tweak, for the panel and the command. */
export function autoSetting(id: string): TweakSetting {
  const found = autoTweak.settings.find((setting) => setting.id === id)
  if (!found) throw new Error(`Auto setting "${id}" is missing`)
  return found
}
