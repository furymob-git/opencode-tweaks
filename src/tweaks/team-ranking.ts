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
  /** Effort variant the router would run, empty when none applies. */
  readonly variant: string
  /** Every variant the model offers, for the effort ladder. */
  readonly variantList: readonly string[]
  /** Effort the role asks for, 0..5. */
  readonly effort: number
  /** Whether this is the model the current team routes for the role. */
  readonly chosen: boolean
  /** Whether a benchmark profile exists, or capability is the neutral 0.5. */
  readonly benchmarked: boolean
}

export interface RankingReport {
  readonly role: string
  readonly title: string
  readonly profile: string
  readonly contextTarget: number
  readonly variantRouting: boolean
  readonly entries: readonly RankingEntry[]
}

/** One entry with its true rank (1 = best). */
export interface RankedEntry {
  readonly entry: RankingEntry
  readonly rank: number
}

/** Entries per page: each draws a facts line, a total and one bar per factor. */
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

/**
 * One page of the ranking, weakest page first. The server sends the best model
 * first, so the view reverses it: page 1 holds the weakest models and the last
 * page the strongest, which is the page the dialog opens on. Inside a page the
 * best model is on top, and `rank` keeps the true position (1 = best).
 */
export function pageEntries(
  entries: readonly RankingEntry[],
  page: number,
  size = RANKING_PAGE,
): RankedEntry[] {
  const ascending = [...entries].reverse()
  const start = clampPage(page, ascending.length, size) * size

  return ascending
    .slice(start, start + size)
    .map((entry, index) => ({ entry, rank: ascending.length - (start + index) }))
    .reverse()
}

/**
 * Cells a value fills on a track of `width`, 0..width. The view paints the
 * result as a solid background rectangle: exact widths, no block glyphs to
 * turn into ragged shapes.
 */
export function fill(value: number, max: number, width: number): number {
  const ratio = max > 0 ? Math.min(1, Math.abs(value) / max) : 0
  return Math.round(ratio * Math.max(0, width))
}

/** Five-row block glyphs for the poster's big number. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  ".": ["0", "0", "0", "0", "1"],
  "-": ["0", "0", "1", "0", "0"],
}

/** A number as five rows of block text, like the /stats poster. */
export function bigDigits(value: string): string[] {
  const glyphs: Array<readonly string[]> = []
  for (const char of value) {
    const glyph = GLYPHS[char]
    if (glyph) glyphs.push(glyph)
  }

  return Array.from({ length: 5 }, (_, row) =>
    glyphs
      .map((glyph) => (glyph[row] ?? "").replaceAll("1", "██").replaceAll("0", "  "))
      .join("  "),
  )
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
