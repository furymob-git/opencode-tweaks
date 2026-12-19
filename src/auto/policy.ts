import type { ListValue } from "../tweaks/types"
import { type AutoProfile, isAutoProfile } from "./models"
import { DEFAULT_CONTEXT_CLAMP } from "./scoring"

export type PlanFirst = "auto" | "always" | "never"
export type ParallelSetting = "auto" | 1 | 2 | 3 | 4 | 5 | 6
export type SubagentHistory = "keep" | "archive"
export type WorktreeSetting = "auto" | "always" | "off"
export type BestOfNSetting = "auto" | "off" | 2 | 3
export type ConductorModel = "auto" | "manual"

/** What the TUI last told the server about Auto. */
export interface AutoPolicy {
  readonly enabled: boolean
  readonly profile: AutoProfile
  /** Whether the conductor gets a routed model or keeps the user's /model. */
  readonly conductorModel: ConductorModel
  readonly planFirst: PlanFirst
  readonly maxParallel: ParallelSetting
  readonly bestOfN: BestOfNSetting
  /** Review-and-fix rounds before a worker's result is escalated. */
  readonly repairs: number
  readonly subagentHistory: SubagentHistory
  readonly worktrees: WorktreeSetting
  readonly pruning: boolean
  readonly toolOutputTokens: number
  readonly trace: boolean
  readonly traceDays: number
  /** Today's spend, sent by the TUI's spend report. */
  readonly spentToday: number
  /** Per-model toggles; an entry at `false` is excluded from the pool. */
  readonly modelPool: ListValue
  /** Per-provider toggles; an entry at `false` excludes the whole provider. */
  readonly providers: ListValue
  /** Whether public benchmark data may be fetched and used. */
  readonly benchmarks: "auto" | "off"
  readonly benchmarkDays: number
  /** Per-source toggles; an entry at `false` skips that source. */
  readonly benchmarkSources: ListValue
  /** Per-factor weights of the routing score. */
  readonly routingWeights: ListValue
  /** Context past this many tokens stops earning points. */
  readonly contextClamp: number
  /** Whether a role's effort variant follows its need. */
  readonly variantRouting: boolean
  /** Measured output speed per model, in tokens per second. */
  readonly modelSpeed: Readonly<Record<string, number>>
}

export function defaultPolicy(): AutoPolicy {
  return {
    enabled: false,
    profile: "balanced",
    conductorModel: "auto",
    planFirst: "auto",
    maxParallel: "auto",
    bestOfN: "auto",
    repairs: 3,
    subagentHistory: "archive",
    worktrees: "auto",
    pruning: true,
    toolOutputTokens: 4000,
    trace: true,
    traceDays: 7,
    spentToday: 0,
    modelPool: {},
    providers: {},
    benchmarks: "auto",
    benchmarkDays: 7,
    benchmarkSources: {},
    routingWeights: {},
    contextClamp: DEFAULT_CONTEXT_CLAMP,
    variantRouting: true,
    modelSpeed: {},
  }
}

/**
 * Whether a role gets its own worktree. In auto only writers are isolated:
 * readers share the workspace and cost nothing extra.
 */
export function wantWorktree(setting: WorktreeSetting, role: string): boolean {
  if (setting === "always") return true
  if (setting === "off") return false
  return role === "worker" || role === "integrator"
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function planFirstValue(value: unknown, fallback: PlanFirst): PlanFirst {
  return value === "auto" || value === "always" || value === "never" ? value : fallback
}

function conductorValue(value: unknown, fallback: ConductorModel): ConductorModel {
  return value === "auto" || value === "manual" ? value : fallback
}

function parallelValue(value: unknown, fallback: ParallelSetting): ParallelSetting {
  if (value === "auto") return "auto"
  const number = typeof value === "number" ? value : Number(value)
  return Number.isInteger(number) && number >= 1 && number <= 6
    ? (number as ParallelSetting)
    : fallback
}

function historyValue(value: unknown, fallback: SubagentHistory): SubagentHistory {
  return value === "keep" || value === "archive" ? value : fallback
}

function bestOfNValue(value: unknown, fallback: BestOfNSetting): BestOfNSetting {
  if (value === "auto" || value === "off") return value
  const number = typeof value === "number" ? value : Number(value)
  return number === 2 || number === 3 ? number : fallback
}

function repairsValue(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isInteger(number) && number >= 0 && number <= 5 ? number : fallback
}

function worktreeValue(value: unknown, fallback: WorktreeSetting): WorktreeSetting {
  return value === "auto" || value === "always" || value === "off" ? value : fallback
}

/** Applies an RPC input on top of the current policy, ignoring invalid values. */
export function applyPolicy(current: AutoPolicy, input: unknown): AutoPolicy {
  const value =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}

  return {
    enabled: booleanValue(value.enabled, current.enabled),
    profile: isAutoProfile(value.profile) ? value.profile : current.profile,
    conductorModel: conductorValue(value.conductorModel, current.conductorModel),
    planFirst: planFirstValue(value.planFirst, current.planFirst),
    maxParallel: parallelValue(value.maxParallel, current.maxParallel),
    bestOfN: bestOfNValue(value.bestOfN, current.bestOfN),
    repairs: repairsValue(value.repairs, current.repairs),
    subagentHistory: historyValue(value.subagentHistory, current.subagentHistory),
    worktrees: worktreeValue(value.worktrees, current.worktrees),
    pruning: booleanValue(value.pruning, current.pruning),
    toolOutputTokens: tokensValue(value.toolOutputTokens, current.toolOutputTokens),
    trace: booleanValue(value.trace, current.trace),
    traceDays: daysValue(value.traceDays, current.traceDays),
    spentToday: moneyValue(value.spentToday, current.spentToday),
    modelPool: listValue(value.modelPool, current.modelPool),
    providers: listValue(value.providers, current.providers),
    benchmarks: benchmarksValue(value.benchmarks, current.benchmarks),
    benchmarkDays: daysValue(value.benchmarkDays, current.benchmarkDays),
    benchmarkSources: listValue(value.benchmarkSources, current.benchmarkSources),
    routingWeights: listValue(value.routingWeights, current.routingWeights),
    contextClamp: clampValue(value.contextClamp, current.contextClamp),
    variantRouting: booleanValue(value.variantRouting, current.variantRouting),
    modelSpeed: speedValue(value.modelSpeed, current.modelSpeed),
  }
}

function benchmarksValue(value: unknown, fallback: "auto" | "off"): "auto" | "off" {
  return value === "auto" || value === "off" ? value : fallback
}

function clampValue(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isFinite(number) && number >= 8192 && number <= 2_000_000 ? number : fallback
}

function speedValue(
  value: unknown,
  fallback: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback

  const speeds: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    const number = typeof entry === "number" ? entry : Number(entry)
    if (Number.isFinite(number) && number > 0) speeds[key] = number
  }
  return speeds
}

function listValue(value: unknown, fallback: ListValue): ListValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback
  const entries = Object.entries(value)
  const valid = entries.every(
    ([, entry]) =>
      typeof entry === "boolean" || typeof entry === "number" || typeof entry === "string",
  )
  return valid ? (value as ListValue) : fallback
}

function moneyValue(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function daysValue(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value)
  return number === 1 || number === 7 || number === 30 ? number : fallback
}

function tokensValue(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isFinite(number) && number >= 500 && number <= 20_000 ? number : fallback
}

/** Workers a turn may run at once, from the setting and the ready task count. */
export function parallelWidth(setting: ParallelSetting, ready: number): number {
  const cap = setting === "auto" ? 3 : setting
  return Math.max(1, Math.min(cap, ready))
}

/**
 * Best-of-N candidates for a role. Only read-only roles fan out: writers would
 * collide on the same files. Auto asks for more when the profile rewards
 * quality, and Free or Eco never pays for extra calls.
 */
export function bestOfNCount(setting: BestOfNSetting, profile: AutoProfile, role: string): number {
  if (role !== "scout" && role !== "planner" && role !== "reviewer") return 1
  if (setting === "off") return 1
  if (setting === 2 || setting === 3) return setting
  if (profile === "result") return 3
  if (profile === "balanced" || profile === "unlimited") return 2
  return 1
}
