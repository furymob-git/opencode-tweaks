import type { ListValue } from "../tweaks/types"
import type { ModelProfile, Skill } from "./bench/types"

/** The factors a routing score is made of, each weighted in the settings. */
export const ROUTING_FACTORS = [
  "capability",
  "context",
  "cost",
  "speed",
  "reasoning",
  "freshness",
  "variant",
] as const

export type RoutingFactor = (typeof ROUTING_FACTORS)[number]
export type RoutingWeights = Readonly<Record<RoutingFactor, number>>

/**
 * Defaults tuned for a coding agent: benchmarked capability dominates, cost
 * is a strong second, then context, and the rest are tie-breakers. Every one
 * is configurable, so a profile can be made as quality- or price-driven as
 * the user wants.
 */
export const DEFAULT_ROUTING_WEIGHTS: RoutingWeights = {
  capability: 5,
  context: 1.5,
  cost: 2,
  speed: 1,
  reasoning: 1,
  freshness: 0.5,
  variant: 0.5,
}

/**
 * The context at which the curve reaches full value. Grounded in the catalog:
 * the median model offers 1M and the 25th percentile 256k, while an Auto task
 * rarely needs more than a few hundred thousand tokens, so 300k is where a
 * window stops being a constraint.
 */
export const CONTEXT_CENTER = 300_000

/** Left-side spread in log space: half the center is ~0.57, a tenth ~0.02. */
const CONTEXT_SPREAD = 0.65
/** Right-side bonus at saturation: a huge window is better, but not twice. */
const CONTEXT_BONUS = 0.6
/** Right-side slope in log space; smaller decays the bonus faster. */
const CONTEXT_SLOPE = 1.1

/** Reads the weights from a list setting, keeping defaults for missing entries. */
export function weightsFromList(value: ListValue): RoutingWeights {
  const weights: Record<RoutingFactor, number> = { ...DEFAULT_ROUTING_WEIGHTS }
  for (const factor of ROUTING_FACTORS) {
    const entry = value[factor]
    if (typeof entry === "number" && Number.isFinite(entry) && entry >= 0 && entry <= 10) {
      weights[factor] = entry
    }
  }
  return weights
}

/**
 * Context utility, two-sided around a center:
 * - below it, an exponential in log space: 50k is a real handicap, 128k is
 *   workable, 200k nearly there;
 * - above it, the same exponential inverted: 500k earns a little, 1M a bit
 *   more, and 4M saturates near 1.55 instead of dominating.
 *
 * The center defaults to the general comfort point and is lowered for roles
 * that keep their own context small, raised for read-heavy ones.
 */
export function contextScore(context: number, center = CONTEXT_CENTER): number {
  if (!(context > 0)) return 0
  const ratio = context / Math.max(1, center)
  if (ratio <= 1) {
    return Math.exp(-(Math.log(ratio) ** 2) / (2 * CONTEXT_SPREAD ** 2))
  }
  return 1 + CONTEXT_BONUS * (1 - Math.exp(-Math.log(ratio) / CONTEXT_SLOPE))
}

/**
 * Capability's weighted contribution, centered on the neutral prior: a model
 * with no evidence contributes nothing, a measured model above the prior
 * contributes positively, below it negatively. Centering keeps a constant
 * prior from looking like a maximum and from dominating every bar's scale.
 */
export function capabilityPart(value: number, weight: number): number {
  return (value - 0.5) * weight
}

/** 0..1 benchmarked capability for a need, or a neutral 0.5 with no evidence. */
export function capabilityScore(
  profile: ModelProfile | undefined,
  skills: Partial<Record<Skill, number>> | undefined,
): number {
  const entries = Object.entries(skills ?? {}) as Array<[Skill, number]>
  if (!profile) return 0.5

  let sum = 0
  let used = 0
  for (const [skill, weight] of entries) {
    const found = profile.skills[skill]
    if (!found || weight <= 0) continue
    sum += found.value * weight
    used += weight
  }

  return used > 0 ? sum / used : 0.5
}

/** 0..1 speed relative to the fastest candidate; neutral without a measure. */
export function speedScore(speed: number | undefined, best: number): number {
  if (speed === undefined || speed <= 0 || best <= 0) return 0.5
  return Math.min(1, speed / best)
}

/** 0..1 recency, halving roughly every year; unknown release dates stay low. */
export function freshnessScore(released: number, now = Date.now()): number {
  if (!released) return 0.3
  const age = Math.max(0, now - released) / 86_400_000
  return Math.max(0.1, Math.exp(-age / 365))
}

/** 0..1 value of having tunable variants: three is as good as many. */
export function variantScore(variants: number): number {
  return variants <= 0 ? 0 : Math.min(1, variants / 3)
}

/** Weighted sum of the parts, cost subtracted. */
export function weightedScore(
  parts: Partial<Record<RoutingFactor, number>>,
  weights: RoutingWeights,
  costScale = 1,
): number {
  return (
    (parts.capability ?? 0) * weights.capability +
    (parts.context ?? 0) * weights.context +
    (parts.speed ?? 0) * weights.speed +
    (parts.reasoning ?? 0) * weights.reasoning +
    (parts.freshness ?? 0) * weights.freshness +
    (parts.variant ?? 0) * weights.variant -
    (parts.cost ?? 0) * weights.cost * costScale
  )
}

const EFFORT: Readonly<Record<string, number>> = {
  minimal: 0,
  low: 1,
  medium: 2,
  thinking: 2,
  high: 3,
  max: 4,
  xhigh: 4,
  ultra: 5,
}

/** The effort level a variant name implies, if it names one. */
export function effortRank(variant: string): number | undefined {
  const key = variant.toLowerCase()
  if (key in EFFORT) return EFFORT[key]
  const match = key.match(/(minimal|low|medium|thinking|high|xhigh|max|ultra)/)
  return match?.[1] ? EFFORT[match[1]] : undefined
}

/** The effort a need deserves, from its heaviest reasoning-like skill. */
export function desiredEffort(skills: Partial<Record<Skill, number>> | undefined): number {
  const reasoning = Math.max(
    skills?.reasoning ?? 0,
    (skills?.coding ?? 0) * 0.8,
    (skills?.agentic ?? 0) * 0.8,
    (skills?.math ?? 0) * 0.9,
  )
  return Math.round(Math.max(0, Math.min(1, reasoning)) * 5)
}

/**
 * The variant closest to a wanted effort. Variants that do not name an effort
 * are ignored: picking one blindly could change the model's behavior in ways
 * the router cannot price.
 */
function closestVariant(variants: readonly string[], desired: number): string | undefined {
  const ranked = variants
    .map((variant) => ({ variant, rank: effortRank(variant) }))
    .filter((entry): entry is { variant: string; rank: number } => entry.rank !== undefined)

  if (ranked.length === 0) return undefined
  ranked.sort((a, b) => Math.abs(a.rank - desired) - Math.abs(b.rank - desired) || b.rank - a.rank)
  return ranked[0]?.variant
}

/** The variant closest to the effort a role's skills deserve. */
export function pickVariant(
  variants: readonly string[],
  skills: Partial<Record<Skill, number>> | undefined,
  enabled = true,
): string | undefined {
  if (!enabled || variants.length === 0) return undefined
  return closestVariant(variants, desiredEffort(skills))
}

/** The variant closest to an explicit effort (0..5), for a task's own need. */
export function variantForEffort(
  variants: readonly string[],
  effort: number,
  enabled = true,
): string | undefined {
  if (!enabled || variants.length === 0) return undefined
  return closestVariant(variants, Math.max(0, Math.min(5, Math.round(effort))))
}
