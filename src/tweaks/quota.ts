import { defineTweak, type TweakSetting } from "./types"

/**
 * The quota sidebar is the first tweak. Its settings land before the panel so
 * `/tweaks` has a real definition to manage from day one.
 */
export const quotaTweak = defineTweak({
  id: "quota",
  title: "Quota",
  description: "Show provider quota and reset times in the session sidebar.",
  category: "Quota",
  settings: [
    {
      id: "enabled",
      title: "Enabled",
      description: "Show the quota panel in the session sidebar.",
      category: "General",
      kind: "boolean",
      default: true,
    },
    {
      id: "barWidth",
      title: "Bar width",
      description: "Width of the usage bars in columns, or auto to use the available width.",
      category: "Display",
      kind: "select",
      default: "auto",
      values: ["auto", 10, 15, 20, 25, 30, 35, 40],
    },
    {
      id: "percent",
      title: "Percentage",
      description: "Show the quota that remains or the quota that was used.",
      category: "Display",
      kind: "select",
      default: "remaining",
      values: ["remaining", "used"],
      labels: ["remaining", "used"],
    },
    {
      id: "percentDecimals",
      title: "Percent decimals",
      description:
        "Decimals after the percent. Providers that report a finer share move the figure between whole points.",
      category: "Display",
      kind: "select",
      default: 1,
      values: [0, 1, 2],
      labels: ["0 decimals", "1 decimal", "2 decimals"],
    },
    {
      id: "showReset",
      title: "Reset times",
      description: "Show when each quota window resets.",
      category: "Display",
      kind: "boolean",
      default: true,
    },
    {
      id: "providerAlign",
      title: "Provider name",
      description: "Where the provider name sits on its line.",
      category: "Provider",
      kind: "select",
      default: "right",
      values: ["left", "center", "right"],
    },
    {
      id: "providerTab",
      title: "One tab per provider",
      description: "Put the provider name on the Quota line and collapse the rows under it.",
      category: "Provider",
      kind: "boolean",
      default: true,
    },
    {
      id: "onlyCurrentModel",
      title: "Current provider only",
      description:
        "Follow the selected model and hide quotas from other providers. Turn it off to show every quota the plugin can read.",
      category: "Provider",
      kind: "boolean",
      default: true,
    },
    {
      id: "dailyBudget",
      title: "Daily budget",
      description:
        "Add a bar for the share of the longest window you may spend today, spread over the remaining workdays.",
      category: "Budget",
      kind: "boolean",
      default: true,
    },
    {
      id: "reserve",
      title: "Reserve",
      description:
        "Percent of the longest window kept for the end of the quota, outside the daily budget.",
      category: "Budget",
      kind: "number",
      default: 0,
      min: 0,
      max: 50,
      step: 1,
    },
    {
      id: "budgetCheck",
      title: "Budget check",
      description:
        "Ask when a turn starts after the daily budget is spent, offering to keep going or stop that turn.",
      category: "Budget",
      kind: "boolean",
      default: false,
    },
    {
      id: "workMon",
      title: "Monday",
      description: "Budget a working day on Monday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workTue",
      title: "Tuesday",
      description: "Budget a working day on Tuesday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workWed",
      title: "Wednesday",
      description: "Budget a working day on Wednesday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workThu",
      title: "Thursday",
      description: "Budget a working day on Thursday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workFri",
      title: "Friday",
      description: "Budget a working day on Friday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workSat",
      title: "Saturday",
      description: "Budget a working day on Saturday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "workSun",
      title: "Sunday",
      description: "Budget a working day on Sunday.",
      category: "Workdays",
      kind: "boolean",
      default: true,
    },
    {
      id: "history",
      title: "Daily history",
      description: "Record one quota reading per day and report it with /quota.",
      category: "History",
      kind: "boolean",
      default: true,
    },
    {
      id: "historyWeek",
      title: "Week view",
      description:
        "Start the report on Monday and end it on Sunday, instead of the seven days ending today.",
      category: "History",
      kind: "boolean",
      default: true,
    },
  ],
})

/** One setting of the quota tweak, for the panel and the report. */
export function quotaSetting(id: string): TweakSetting {
  const found = quotaTweak.settings.find((item) => item.id === id)
  if (!found) throw new Error(`Quota setting "${id}" is missing`)
  return found
}
