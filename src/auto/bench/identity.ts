/** One catalog model, narrowed to what identity resolution reads. */
export interface IdentityModel {
  /** Catalog reference, `provider/model`. */
  readonly ref: string
  readonly name: string
  readonly family?: string
}

/** A resolved catalog model and how sure the match is. */
export interface IdentityMatch {
  readonly ref: string
  readonly confidence: number
}

/**
 * Resolves a source's model name to the catalog. `all` returns every catalog
 * copy of one logical model (the same name served by several providers), so a
 * benchmark result can feed all of them; calling the resolver returns the
 * single best match, or undefined when the name is ambiguous.
 */
export type Resolver = ((system: string) => IdentityMatch | undefined) & {
  all(system: string): readonly IdentityMatch[]
}

/**
 * Tokens that name an evaluation variant rather than a model. They are
 * dropped before matching: `o1 (high)` and `o1` are the same model, and the
 * effort is already recorded in the score's conditions.
 */
const VARIANT_TOKENS = new Set([
  "high",
  "low",
  "medium",
  "max",
  "xhigh",
  "ultra",
  "thinking",
  "think",
  "reasoning",
  "non",
  "no",
  "effort",
  "preview",
  "latest",
  "instruct",
  "chat",
  "base",
  "free",
  "online",
])

const EXTRA_VARIANTS = new Set(["exp", "experimental", "no"])

/**
 * Suffixes that name a different model, not a variant: `mini` and `pro` are
 * distinct models. When one side has such a token and the other does not, the
 * match is penalized instead of silently collapsing them.
 */
const SIGNIFICANT_TOKENS = new Set([
  "mini",
  "nano",
  "micro",
  "small",
  "medium",
  "large",
  "pro",
  "plus",
  "flash",
  "lite",
  "air",
  "turbo",
  "max",
  "ultra",
])

const DATE = /\b(?:19|20)\d{2}[-_/]\d{1,2}[-_/]\d{1,2}\b/g
const YEAR = /\b(19|20)\d{2}\b/g
const COMPACT_DATE = /\b\d{8}\b/g
const PARENTHESES = /\(([^)]*)\)/g
/** Parenthesized text that names the model rather than a configuration. */
const KEEP_IN_PARENTHESES = /\b\d+(?:\.\d+)?b\b|instruct|chat|base|\bit\b/i
const URL = /^https?:\/\//i

function fromUrl(name: string): string {
  if (!URL.test(name.trim())) return name
  const path = name
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
  return path.split("/").pop() ?? name
}

/**
 * Drops a configuration in parentheses: effort, context length, dates and
 * serving tags. A parenthesized parameter size or model class is kept.
 */
function stripParentheses(name: string): string {
  return name.replace(PARENTHESES, (_, inner: string) =>
    KEEP_IN_PARENTHESES.test(inner) ? ` ${inner} ` : " ",
  )
}

/**
 * `DeepSWE` and `deep swe` should agree, but `32B` must stay one token: only a
 * lower-case letter starts a new word.
 */
function splitCamel(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, "$1 $2")
}

/** Lower-cased words of a model name, stripped of dates, org and variants. */
export function nameTokens(name: string): string[] {
  const cleaned = splitCamel(stripParentheses(fromUrl(name)))
    .toLowerCase()
    .replace(DATE, " ")
    .replace(COMPACT_DATE, " ")
    .replace(YEAR, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  return cleaned
    .split(" ")
    .map((token) => token.replace(/^v(?=\d)/, ""))
    .filter(
      (token) =>
        token.length > 0 &&
        !VARIANT_TOKENS.has(token) &&
        !EXTRA_VARIANTS.has(token) &&
        // A bare 4- or 6-digit token is a release stamp (`1206`, `202506`),
        // not a size: sizes carry their `b`.
        !/^\d{4}$/.test(token) &&
        !/^\d{6}$/.test(token),
    )
}

/** The canonical form used for exact comparisons. */
export function normalizeName(name: string): string {
  return nameTokens(name).join(" ")
}

function hasSizeMismatch(a: readonly string[], b: readonly string[]): boolean {
  const size = (tokens: readonly string[]) => tokens.filter((token) => /^\d+b$/.test(token))
  const left = size(a)
  const right = size(b)
  if (left.length === 0 || right.length === 0) return false
  return left.some((token) => !right.includes(token))
}

function hasSignificantMismatch(a: readonly string[], b: readonly string[]): boolean {
  const left = a.filter((token) => SIGNIFICANT_TOKENS.has(token))
  const right = b.filter((token) => SIGNIFICANT_TOKENS.has(token))
  if (left.length === 0 && right.length === 0) return false
  return (
    left.some((token) => !right.includes(token)) || right.some((token) => !left.includes(token))
  )
}

/**
 * 0..1 similarity between two token lists. Exact sets score 1; one name
 * containing the other keeps a high score; a differing parameter size or a
 * model-class suffix cuts it hard so `llama 4 70b` never becomes `llama 4 8b`.
 */
export function similarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  if (a.join(" ") === b.join(" ")) return 1

  const left = new Set(a)
  const right = new Set(b)
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  if (shared === 0) return 0

  const union = left.size + right.size - shared
  const jaccard = shared / union
  const containment = shared / Math.min(left.size, right.size)
  let score = Math.max(jaccard, containment * 0.9)

  if (hasSizeMismatch(a, b)) score *= 0.45
  if (hasSignificantMismatch(a, b)) score *= 0.55

  return score
}

interface EntryGroup {
  readonly refs: readonly string[]
  readonly name: readonly string[]
  readonly family: readonly string[]
}

/**
 * Builds a resolver over the catalog. Entries that normalize to the same name
 * are one logical model served by several providers: a match on it returns
 * every copy. Fuzzy matches must clear the threshold and beat the runner-up,
 * so an ambiguous name resolves to nothing instead of a guess.
 */
export function createResolver(models: readonly IdentityModel[], threshold = 0.78): Resolver {
  const grouped = new Map<string, { refs: string[]; name: string[]; family: string[] }>()
  for (const model of models) {
    const name = nameTokens(model.name)
    if (name.length === 0) continue
    const key = name.join(" ")
    const group = grouped.get(key) ?? {
      refs: [],
      name,
      family: model.family ? nameTokens(model.family) : [],
    }
    group.refs.push(model.ref)
    if (group.family.length === 0 && model.family) group.family = nameTokens(model.family)
    grouped.set(key, group)
  }

  const entries: EntryGroup[] = [...grouped.values()]
  const cache = new Map<string, readonly IdentityMatch[]>()

  function resolveAll(system: string): readonly IdentityMatch[] {
    const tokens = nameTokens(system)
    if (tokens.length === 0) return []
    const key = tokens.join(" ")
    const cached = cache.get(key)
    if (cached) return cached

    const matches = (result: readonly IdentityMatch[]) => {
      cache.set(key, result)
      return result
    }

    const exact = entries.filter((entry) => entry.name.join(" ") === key)
    if (exact.length > 0) {
      return matches(exact.flatMap((entry) => entry.refs.map((ref) => ({ ref, confidence: 1 }))))
    }

    const family = entries.filter(
      (entry) => entry.family.length > 0 && entry.family.join(" ") === key,
    )
    if (family.length > 0) {
      return matches(
        family.flatMap((entry) => entry.refs.map((ref) => ({ ref, confidence: 0.95 }))),
      )
    }

    // Past the exact and family checks, one word is not evidence: any Gemini
    // would match any Gemini.
    if (tokens.length < 2) return matches([])

    const scored = entries
      .map((entry) => ({
        entry,
        score: Math.max(
          similarity(tokens, entry.name),
          // A one-word family ("gemini") would swallow every Gemini variant,
          // so the family only counts when it names something specific.
          entry.family.length >= 2 ? similarity(tokens, entry.family) * 0.95 : 0,
        ),
      }))
      .filter((candidate) => candidate.score >= threshold)
      .sort((a, b) => b.score - a.score)

    const best = scored[0]
    if (!best) return matches([])

    // On a near-tie, the candidate closest to the queried name wins: a base
    // model beats a generic group that happens to share a word. Two equally
    // close names, or a base and its extension at the same distance, resolve
    // only when one is a strict subset of the other; otherwise nothing.
    let winner = best
    const second = scored[1]
    if (second && best.score - second.score < 0.05) {
      const distance = (a: readonly string[], b: readonly string[]) => {
        const left = new Set(a)
        const right = new Set(b)
        let diff = 0
        for (const token of left) if (!right.has(token)) diff++
        for (const token of right) if (!left.has(token)) diff++
        return diff
      }

      const bestDiff = distance(tokens, best.entry.name)
      const secondDiff = distance(tokens, second.entry.name)
      if (secondDiff < bestDiff) {
        winner = second
      } else if (secondDiff === bestDiff) {
        const left = new Set(best.entry.name)
        const right = new Set(second.entry.name)
        const subset = (small: Set<string>, large: Set<string>) =>
          [...small].every((token) => large.has(token))

        if (subset(left, right)) winner = best
        else if (subset(right, left)) winner = second
        else return matches([])
      }
    }

    // A single shared word is not enough evidence, however well it scores.
    // A single shared word is not enough evidence, however well it scores:
    // a catalog entry named just `Gemini` must not swallow every Gemini name.
    // The 0.4 overlap is the empirical balance: lower starts matching
    // unrelated NVIDIA Nemotron sizes, higher loses real catalog matches.
    const shared = new Set(tokens.filter((token) => winner.entry.name.includes(token))).size
    if (shared < Math.min(2, tokens.length)) return matches([])
    if (shared / Math.max(tokens.length, winner.entry.name.length) < 0.4) return matches([])

    return matches(
      winner.entry.refs.map((ref) => ({
        ref,
        confidence: Number(winner.score.toFixed(3)),
      })),
    )
  }

  function resolve(system: string): IdentityMatch | undefined {
    return [...resolveAll(system)].sort(
      (a, b) => b.confidence - a.confidence || a.ref.localeCompare(b.ref),
    )[0]
  }

  return Object.assign(resolve, { all: resolveAll })
}

/** Escapes a value for a SQL-like filter expression. */
export function quoteFilter(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}
