import { charged } from "../usage/catalog"
import { type ModelPrice, priceFor } from "../usage/cost"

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
}

export interface PickOptions {
  readonly profile: AutoProfile
  /** Model refs or provider IDs the user excluded. Matched as `provider/model`. */
  readonly excluded?: readonly string[]
  /** When set, only these model refs are candidates. */
  readonly allowed?: readonly string[]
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

/**
 * Every model that serves a need, best first. Free and Eco sort by cost first;
 * Result prefers reasoning variants and context; Balanced trades both.
 * Ties break on provider and model ID so a choice is reproducible.
 */
export function rankModels(
  models: readonly AutoModel[],
  need: ModelNeed,
  options: PickOptions,
): AutoModel[] {
  const excludedList = options.excluded ?? []
  const allowed = options.allowed
  const candidates = models.filter(
    (model) =>
      supports(model, need) &&
      !excluded(model, excludedList) &&
      (allowed === undefined ||
        allowed.length === 0 ||
        allowed.includes(`${model.providerID}/${model.id}`)) &&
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

  const score = (model: AutoModel): number => {
    const fit = contextFit(model, need.context)
    const variant = model.variants.length > 0 ? 1 : 0
    const cost = normalizedCost(model, context, ceiling)

    switch (options.profile) {
      case "free":
        return fit * 2 + variant
      case "eco":
        return -cost * 4 + fit + variant
      case "result":
        return fit * 2 + variant * 2
      case "unlimited":
        return fit * 2 + variant * 2 - cost
      default:
        return fit + variant - cost * 2
    }
  }

  return [...candidates].sort(
    (a, b) =>
      score(b) - score(a) || a.providerID.localeCompare(b.providerID) || a.id.localeCompare(b.id),
  )
}

/** The best model for a need under a profile, or undefined when none fits. */
export function pickModel(
  models: readonly AutoModel[],
  need: ModelNeed,
  options: PickOptions,
): AutoModel | undefined {
  return rankModels(models, need, options)[0]
}
