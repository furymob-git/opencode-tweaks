/** One candidate of the model ranking, as the Auto RPC returns it. */
export interface RankingEntry {
  readonly model: string
  readonly name: string
  readonly provider: string
  readonly total: number
  /** Weighted contribution per routing factor. */
  readonly parts: Readonly<Record<string, number>>
  readonly context: number
  readonly price: number
  readonly free: boolean
  readonly reasoning: boolean
  readonly variants: number
  readonly speed: number
}

export interface RankingReport {
  readonly role: string
  readonly title: string
  readonly entries: readonly RankingEntry[]
}

/** Entries per page: each draws a facts line and one bar per factor. */
export const RANKING_PAGE = 4

/** The order factors are drawn in, matching the routing weights. */
export const RANKING_FACTORS = [
  "capability",
  "context",
  "cost",
  "speed",
  "reasoning",
  "freshness",
  "variant",
] as const

export const FACTOR_TITLES: Readonly<Record<string, string>> = {
  capability: "capability",
  context: "context",
  cost: "cost",
  speed: "speed",
  reasoning: "reasoning",
  freshness: "freshness",
  variant: "variants",
}

export function pageCount(total: number, size = RANKING_PAGE): number {
  return Math.max(1, Math.ceil(total / Math.max(1, size)))
}

export function clampPage(page: number, total: number, size = RANKING_PAGE): number {
  return Math.max(0, Math.min(pageCount(total, size) - 1, Math.round(page)))
}

/** One page of entries, clamped to the last page. */
export function pageSlice<T>(entries: readonly T[], page: number, size = RANKING_PAGE): T[] {
  const start = clampPage(page, entries.length, size) * size
  return entries.slice(start, start + size)
}

/** A fixed-width bar of `value` against `max`, by magnitude. */
export function bar(value: number, max: number, width = 16): string {
  const ratio = max > 0 ? Math.min(1, Math.abs(value) / max) : 0
  const filled = Math.round(ratio * width)
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`
}

/** The largest magnitude across every part, so all bars share one scale. */
export function partScale(parts: readonly Readonly<Record<string, number>>[]): number {
  let max = 0
  for (const entry of parts) {
    for (const value of Object.values(entry)) max = Math.max(max, Math.abs(value))
  }
  return max
}

/** `400k`, `1M`, `1.5M`: a context size in the shortest readable form. */
export function formatContext(tokens: number): string {
  if (!(tokens > 0)) return "-"
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return String(Math.round(tokens))
}

/** `+4.20`, `-0.40`: a signed contribution with two decimals. */
export function signed(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}`
}
