import { isFreeModel, toAutoModel } from "../auto/models"
import { DEFAULT_ROUTING_WEIGHTS } from "../auto/scoring"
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
      id: "benchmarks",
      title: "Benchmarks",
      description:
        "Route models with public benchmark data (LMArena, SWE-bench, Aider, LiveBench and the LLM Benchmarks Tracker). Off ignores the cache and never fetches.",
      category: "Routing",
      kind: "select",
      values: ["auto", "off"],
      labels: ["Auto", "Off"],
      default: "auto",
    },
    {
      id: "benchmarkSources",
      title: "Benchmark sources",
      description:
        "Which public sources Auto may read. Everything is a free, keyless GET; turn a source off to skip it.",
      category: "Routing",
      kind: "list",
      default: {},
      entries: () => [
        {
          id: "lmarena",
          label: "LMArena",
          detail: "Human preference, coding and math",
          control: { kind: "toggle" as const, default: true },
        },
        {
          id: "swe-bench",
          label: "SWE-bench",
          detail: "Official coding-agent leaderboards",
          control: { kind: "toggle" as const, default: true },
        },
        {
          id: "aider",
          label: "Aider Polyglot",
          detail: "Multi-language coding",
          control: { kind: "toggle" as const, default: true },
        },
        {
          id: "tracker",
          label: "LLM Benchmarks Tracker",
          detail: "20 normalized benchmarks across every skill",
          control: { kind: "toggle" as const, default: true },
        },
        {
          id: "livebench",
          label: "LiveBench",
          detail: "Contamination-free task suite",
          control: { kind: "toggle" as const, default: true },
        },
      ],
    },
    {
      id: "benchmarkDays",
      title: "Benchmark cache",
      description: "How long fetched benchmark data is reused before a refresh fetches it again.",
      category: "Routing",
      kind: "select",
      values: [1, 7, 30],
      labels: ["1 day", "7 days", "30 days"],
      default: 7,
    },
    {
      id: "contextClamp",
      title: "Context clamp",
      description:
        "Context past this size stops earning points. A 4M window is not four times more useful than 1M, so the score saturates.",
      category: "Routing",
      kind: "select",
      values: [32000, 128000, 200000, 400000, 1000000],
      labels: ["32k", "128k", "200k", "400k", "1M"],
      default: 200000,
    },
    {
      id: "variantRouting",
      title: "Variant routing",
      description:
        "Give each role the effort variant its task deserves: a planner runs the highest effort, a scout the lowest. Off keeps the provider default.",
      category: "Routing",
      kind: "boolean",
      default: true,
    },
    {
      id: "routingWeights",
      title: "Routing weights",
      description:
        "How much each factor counts when picking a model. Capability comes from the benchmarks, context saturates at the clamp, cost is scaled by the profile.",
      category: "Routing",
      kind: "list",
      default: {},
      entries: () => [
        {
          id: "capability",
          label: "Capability",
          detail: "Benchmarked fit for the role's skills",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.capability,
          },
        },
        {
          id: "context",
          label: "Context",
          detail: "Window size, with diminishing returns",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.context,
          },
        },
        {
          id: "cost",
          label: "Cost",
          detail: "Price penalty, scaled by the profile",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.cost,
          },
        },
        {
          id: "speed",
          label: "Speed",
          detail: "Measured output tokens per second",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.speed,
          },
        },
        {
          id: "reasoning",
          label: "Reasoning",
          detail: "Whether the model exposes reasoning",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.reasoning,
          },
        },
        {
          id: "freshness",
          label: "Freshness",
          detail: "Newer releases get a small edge",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.freshness,
          },
        },
        {
          id: "variant",
          label: "Variants",
          detail: "Whether the model has tunable effort variants",
          control: {
            kind: "number" as const,
            min: 0,
            max: 10,
            step: 0.5,
            default: DEFAULT_ROUTING_WEIGHTS.variant,
          },
        },
      ],
    },
    {
      id: "conductorModel",
      title: "Conductor model",
      description:
        "Auto picks the conductor's model from the pool. Manual keeps the model you chose with /model. The role subagents are always routed.",
      category: "Models",
      kind: "select",
      values: ["auto", "manual"],
      labels: ["Auto", "Manual"],
      default: "auto",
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
