import { charged } from "../usage/catalog"
import { type ModelPrice, priceFor } from "../usage/cost"
import type { ModelProfile, Skill } from "./bench/types"
import {
  capabilityPart,
  capabilityScore,
  pickVariant as chooseVariant,
  contextScore,
  DEFAULT_ROUTING_WEIGHTS,
  effortRank,
  freshnessScore,
  ROUTING_FACTORS,
  type RoutingFactor,
  type RoutingWeights,
  speedScore,
  variantForEffort,
  variantScore,
} from "./scoring"

/** The profiles Auto can follow. `free` is a hard filter, not a weight. */
export type AutoProfile = "free" | "eco" | "balanced" | "result" | "unlimited"

export const AUTO_PROFILES: readonly AutoProfile[] = [
  "free",
  "eco",
  "balanced",
  "result",
  "unlimited",
]

/** Whether a stored value names a profile. */
export function isAutoProfile(value: unknown): value is AutoProfile {
  return typeof value === "string" && (AUTO_PROFILES as readonly string[]).includes(value)
}

/**
 * One model from the host catalog, narrowed to what Auto reads. The host type
 * is not imported here so the router stays usable from tests and from the TUI.
 */
export interface AutoModel {
  readonly providerID: string
  readonly id: string
  readonly name: string
  readonly family?: string
  readonly context: number
  readonly maxOutput: number
  readonly tools: boolean
  readonly reasoning: boolean
  readonly input: readonly string[]
  readonly output: readonly string[]
  readonly variants: readonly string[]
  readonly prices: readonly ModelPrice[]
  readonly released: number
}

/** What a task needs from its model. Omitted fields are not constrained. */
export interface ModelNeed {
  readonly tools?: boolean
  readonly input?: readonly string[]
  readonly output?: readonly string[]
  readonly context?: number
  readonly variant?: string
  /** Benchmarked skills the role leans on, weighted 0..1. */
  readonly skills?: Partial<Record<Skill, number>>
  /** Context a role is comfortable with; the utility curve centers on it. */
  readonly contextTarget?: number
}

/** Benchmark data and weights that turn the picker cost-aware. */
export interface ScoringOptions {
  readonly weights?: RoutingWeights
  readonly profiles?: ReadonlyMap<string, ModelProfile>
  /** Measured output speed per `provider/model`, in tokens per second. */
  readonly speed?: Readonly<Record<string, number>>
  readonly now?: number
  readonly variantRouting?: boolean
}

export interface PickOptions {
  readonly profile: AutoProfile
  /** Model refs or provider IDs the user excluded. Matched as `provider/model`. */
  readonly excluded?: readonly string[]
  /** When set, only these model refs are candidates. */
  readonly allowed?: readonly string[]
  /** When set, the picker scores benchmarked capability, context, cost and speed. */
  readonly scoring?: ScoringOptions
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

function price(value: unknown): ModelPrice | undefined {
  const item = record(value)
  if (!item) return undefined

  const input = numberValue(item.input)
  const output = numberValue(item.output)
  if (input === undefined || output === undefined) return undefined

  const cache = record(item.cache)
  const tier = record(item.tier)
  const size = numberValue(tier?.size)

  return {
    input,
    output,
    cache: { read: numberValue(cache?.read) ?? 0, write: numberValue(cache?.write) ?? 0 },
    ...(size === undefined ? {} : { tier: { size } }),
  }
}

/** One catalog entry, or undefined when it lacks a provider and a model ID. */
export function toAutoModel(value: unknown): AutoModel | undefined {
  const item = record(value)
  if (!item) return undefined

  const providerID = stringValue(item.providerID)
  // The TUI catalog names it modelID; the server schema names it id.
  const id = stringValue(item.id) ?? stringValue(item.modelID)
  if (!providerID || !id) return undefined

  const capabilities = record(item.capabilities)
  const limit = record(item.limit)
  const time = record(item.time)

  const variants = Array.isArray(item.variants)
    ? item.variants
        .map((variant) => stringValue(record(variant)?.id))
        .filter((variant): variant is string => variant !== undefined)
    : []

  const prices = Array.isArray(item.cost)
    ? item.cost.map(price).filter((entry): entry is ModelPrice => entry !== undefined)
    : []

  return {
    providerID,
    id,
    name: stringValue(item.name) ?? id,
    family: stringValue(item.family),
    context: numberValue(limit?.context) ?? 0,
    maxOutput: numberValue(limit?.output) ?? 0,
    tools: capabilities?.tools === true,
    // The host catalog publishes no reasoning flag (only tools, modalities and
    // temperature). An effort-named variant is the evidence we do have: a model
    // that offers low/high/max can spend more thinking. A model with a fixed
    // hidden reasoning mode and no variants reads as non-reasoning, which is
    // the honest limit of the public data.
    reasoning:
      capabilities?.reasoning === true ||
      item.reasoning === true ||
      variants.some((variant) => effortRank(variant) !== undefined),
    input: stringList(capabilities?.input),
    output: stringList(capabilities?.output),
    variants,
    prices,
    released: numberValue(time?.released) ?? 0,
  }
}

/** Every valid model, once, in catalog order. */
export function modelPool(values: readonly unknown[]): AutoModel[] {
  const seen = new Set<string>()
  const models: AutoModel[] = []

  for (const value of values) {
    const model = toAutoModel(value)
    if (!model) continue

    const key = `${model.providerID}/${model.id}`
    if (seen.has(key)) continue

    seen.add(key)
    models.push(model)
  }

  return models
}

/** Whether the model costs nothing at any of its rates, cache included. */
export function isFreeModel(model: AutoModel): boolean {
  return !charged(model.prices) && model.prices.every((entry) => entry.cache.write === 0)
}

/** The list price that applies to a request of this size. */
export function modelPrice(model: AutoModel, context = 0): ModelPrice | undefined {
  return priceFor(model.prices, context)
}

/** Whether a model can serve a task's hard requirements. */
export function supports(model: AutoModel, need: ModelNeed): boolean {
  if (need.tools === true && !model.tools) return false

  for (const modality of need.input ?? []) {
    if (!model.input.includes(modality)) return false
  }
  for (const modality of need.output ?? []) {
    if (!model.output.includes(modality)) return false
  }

  if (need.context !== undefined && model.context < need.context) return false
  if (need.variant !== undefined && !model.variants.includes(need.variant)) return false

  return true
}

function excluded(model: AutoModel, list: readonly string[]): boolean {
  const key = `${model.providerID}/${model.id}`
  return list.some((entry) => entry === model.providerID || entry === key || entry === model.id)
}

function normalizedCost(model: AutoModel, context: number, ceiling: number): number {
  const price = modelPrice(model, context)
  if (!price) return 1
  const cost = price.input + price.output
  return ceiling > 0 ? Math.min(1, cost / ceiling) : 0
}

function contextFit(model: AutoModel, context: number | undefined): number {
  if (context !== undefined && context > 0) return Math.min(1, model.context / context)
  return Math.min(1, Math.log10(Math.max(1, model.context)) / 7)
}

/** How hard a profile weighs price. Free never pays, so its scale is moot. */
export function costScale(profile: AutoProfile): number {
  switch (profile) {
    case "free":
      return 0
    case "eco":
      return 2.5
    case "result":
      return 0.25
    case "unlimited":
      return 0
    default:
      return 1
  }
}

function modelKey(model: AutoModel): string {
  return `${model.providerID}/${model.id}`
}

/** The weighted contribution of each routing factor to a model's score. */
export type RoutingParts = Readonly<Record<RoutingFactor, number>>

/** One candidate with its total and its per-factor breakdown. */
export interface ModelScore {
  readonly model: AutoModel
  readonly total: number
  readonly parts: RoutingParts
}

const ZERO_PARTS: RoutingParts = {
  capability: 0,
  context: 0,
  cost: 0,
  speed: 0,
  reasoning: 0,
  freshness: 0,
  variant: 0,
}

/**
 * Every model that serves a need, best first, with the weighted part each
 * routing factor played. The breakdown is what the ranking view draws; the
 * selection itself only reads the total.
 *
 * With benchmark scoring it maximizes a weighted utility: capability for the
 * role's skills, context utility, speed, reasoning support, freshness and
 * variants, minus price. Without it, the historical profile heuristics apply.
 * Ties break on provider and model ID so a choice is reproducible.
 */
export function rankModelScores(
  models: readonly AutoModel[],
  need: ModelNeed,
  options: PickOptions,
): ModelScore[] {
  const excludedList = options.excluded ?? []
  const allowed = options.allowed
  const candidates = models.filter(
    (model) =>
      supports(model, need) &&
      !excluded(model, excludedList) &&
      (allowed === undefined || allowed.length === 0 || allowed.includes(modelKey(model))) &&
      (options.profile !== "free" || isFreeModel(model)),
  )
  if (candidates.length === 0) return []

  const context = need.context ?? 0
  const ceiling = Math.max(
    0,
    ...candidates.map((model) => {
      const price = modelPrice(model, context)
      return price ? price.input + price.output : 0
    }),
  )

  const scoring = options.scoring
  const weights = scoring?.weights ?? DEFAULT_ROUTING_WEIGHTS
  const now = scoring?.now ?? Date.now()
  const scale = costScale(options.profile)
  const bestSpeed = Math.max(
    0,
    ...candidates.map((model) => (scoring ? (scoring.speed?.[modelKey(model)] ?? 0) : 0)),
  )

  const score = (model: AutoModel): ModelScore => {
    const cost = normalizedCost(model, context, ceiling)
    if (!scoring) {
      const fit = contextFit(model, need.context)
      const variant = model.variants.length > 0 ? 1 : 0

      let total: number
      switch (options.profile) {
        case "free":
          total = fit * 2 + variant
          break
        case "eco":
          total = -cost * 4 + fit + variant
          break
        case "result":
          total = fit * 2 + variant * 2
          break
        case "unlimited":
          total = fit * 2 + variant * 2 - cost
          break
        default:
          total = fit + variant - cost * 2
      }
      return { model, total, parts: ZERO_PARTS }
    }

    const raw: Record<RoutingFactor, number> = {
      capability: capabilityScore(scoring.profiles?.get(modelKey(model)), need.skills),
      context: contextScore(model.context, need.contextTarget),
      cost,
      speed: speedScore(scoring.speed?.[modelKey(model)], bestSpeed),
      reasoning: model.reasoning ? 1 : 0,
      freshness: freshnessScore(model.released, now),
      variant: variantScore(model.variants.length),
    }
    const parts = Object.fromEntries(
      ROUTING_FACTORS.map((factor) => {
        if (factor === "cost") return [factor, -raw[factor] * weights[factor] * scale]
        // Capability is centered: a neutral prior must not read as a maximum.
        if (factor === "capability") return [factor, capabilityPart(raw[factor], weights[factor])]
        return [factor, raw[factor] * weights[factor]]
      }),
    ) as Record<RoutingFactor, number>
    const total = ROUTING_FACTORS.reduce((sum, factor) => sum + parts[factor], 0)

    return { model, total, parts }
  }

  return candidates
    .map(score)
    .sort(
      (a, b) =>
        b.total - a.total ||
        a.model.providerID.localeCompare(b.model.providerID) ||
        a.model.id.localeCompare(b.model.id),
    )
}

/** The ranked models alone, for selection. */
export function rankModels(
  models: readonly AutoModel[],
  need: ModelNeed,
  options: PickOptions,
): AutoModel[] {
  return rankModelScores(models, need, options).map((entry) => entry.model)
}

/**
 * The effort variant a role should run, when the model names one. A reasoning
 * role gets its highest effort; a cheap scout keeps the lowest.
 */
export function variantFor(model: AutoModel, need: ModelNeed, enabled = true): string | undefined {
  return chooseVariant(model.variants, need.skills, enabled)
}

/** The effort variant for an explicit task effort (0..5). */
export function variantAt(model: AutoModel, effort: number, enabled = true): string | undefined {
  return variantForEffort(model.variants, effort, enabled)
}

/** The best model for a need under a profile, or undefined when none fits. */
export function pickModel(
  models: readonly AutoModel[],
  need: ModelNeed,
  options: PickOptions,
): AutoModel | undefined {
  return rankModels(models, need, options)[0]
}
