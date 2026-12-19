import { aggregateScores, leaders } from "./aggregate"
import {
  type BenchCache,
  type CachedSource,
  type CacheStorage,
  readBenchCache,
  staleSources,
  writeBenchCache,
} from "./cache"
import { type IdentityModel, quoteFilter } from "./identity"
import {
  parseAider,
  parseLiveBench,
  parseLmArena,
  parseSweBench,
  parseTracker,
  parseUltraBench,
} from "./sources"
import {
  type BenchReport,
  type BenchScore,
  type BenchSourceId,
  emptyReport,
  type ModelProfile,
  type SourceReport,
} from "./types"

export type Fetcher = (
  url: string,
  init?: { readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal },
) => Promise<string>

export const ALL_SOURCES: readonly BenchSourceId[] = [
  "lmarena",
  "swe-bench",
  "aider",
  "tracker",
  "livebench",
  "ultrabench",
]

export const SOURCE_TITLES: Readonly<Record<BenchSourceId, string>> = {
  lmarena: "LMArena",
  "swe-bench": "SWE-bench",
  aider: "Aider Polyglot",
  tracker: "LLM Benchmarks Tracker",
  livebench: "LiveBench",
  ultrabench: "ULTRABENCH",
  calibration: "Local calibration",
}

/** The policy fields the benchmark service reads. */
export interface BenchPolicy {
  readonly enabled: boolean
  readonly days: number
  readonly sources: ReadonlySet<BenchSourceId>
}

const HF_FILTER =
  "https://datasets-server.huggingface.co/filter?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest"
const LMARENA_CATEGORIES = ["overall", "coding", "math"] as const
/** 431 models per board, 100 rows per page, with room for growth. */
const LMARENA_PAGES = 6

const SWE_BENCH =
  "https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json"
const AIDER =
  "https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml"
const TRACKER = "https://alloevil.github.io/llm-benchmarks-tracker/api/v1/results"
const LIVEBENCH_CONTENTS =
  "https://api.github.com/repos/LiveBench/livebench.github.io/contents/public"
const LIVEBENCH_RAW = "https://raw.githubusercontent.com/LiveBench/livebench.github.io/main/public"
const ULTRABENCH = "https://ultrabench.ai/v1/leaderboard"

/**
 * Benchmarks pulled from the tracker. They span every skill and every source
 * kind: math contests, agentic tasks, tool use, instruction following and
 * knowledge, so one weak source cannot decide a model's profile alone.
 */
export const TRACKER_BENCHMARKS: readonly string[] = [
  "aime-2025",
  "gpqa-diamond",
  "bbh",
  "hle",
  "mmlu-pro",
  "ifeval",
  "bfcl",
  "swe-bench-verified",
  "terminal-bench",
  "tau-bench",
  "livecodebench",
  "humaneval",
  "gsm8k",
  "math",
  "simpleqa",
  "arc-agi-2",
  "agentbench",
  "osworld",
  "frontiermath",
  "ruler",
]

/** The real HTTP fetcher: public GETs only, a plugin user agent, no credentials. */
export const httpFetch: Fetcher = async (url, init) => {
  const response = await fetch(url, {
    headers: { "user-agent": "opencode-tweaks", ...init?.headers },
    signal: init?.signal,
  })
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`)
  }
  return response.text()
}

/** LMArena boards are paged; three categories cover preference, code and math. */
export async function fetchLmArena(fetchText: Fetcher): Promise<BenchScore[]> {
  const boards = await Promise.all(
    LMARENA_CATEGORIES.map(async (category) => {
      const rows: unknown[] = []
      const where = `"category"=${quoteFilter(category)}`

      for (let page = 0; page < LMARENA_PAGES; page++) {
        const url = `${HF_FILTER}&where=${encodeURIComponent(where)}&offset=${page * 100}&length=100`
        const parsed = JSON.parse(await fetchText(url)) as { rows?: unknown[] }
        const pageRows = parsed.rows ?? []
        rows.push(...pageRows)
        if (pageRows.length < 100) break
      }
      return rows
    }),
  )

  return parseLmArena(boards.flat())
}

/** The latest LiveBench table, discovered from the repository listing. */
export async function fetchLiveBench(fetchText: Fetcher): Promise<BenchScore[]> {
  const listing = JSON.parse(
    await fetchText(LIVEBENCH_CONTENTS, {
      headers: { accept: "application/vnd.github+json" },
    }),
  ) as Array<{ name?: string }>

  const tables = listing
    .flatMap((entry) => (entry.name ? [entry.name] : []))
    .filter((name) => /^table_\d{4}_\d{2}_\d{2}\.csv$/.test(name))
    .sort()
  const latest = tables.at(-1)
  if (!latest) throw new Error("no LiveBench table found")

  const csv = await fetchText(`${LIVEBENCH_RAW}/${latest}`)
  const date = latest.match(/(\d{4})_(\d{2})_(\d{2})/)
  return parseLiveBench(csv, date ? `${date[1]}-${date[2]}-${date[3]}` : undefined)
}

/** One source's fetch, keyed by ID. */
export function sourceLoader(
  id: BenchSourceId,
  fetchText: Fetcher,
): (() => Promise<BenchScore[]>) | undefined {
  switch (id) {
    case "lmarena":
      return () => fetchLmArena(fetchText)
    case "swe-bench":
      return async () => parseSweBench(JSON.parse(await fetchText(SWE_BENCH)))
    case "aider":
      return async () => parseAider(await fetchText(AIDER))
    case "tracker":
      return async () => {
        const scores: BenchScore[] = []
        for (const benchmark of TRACKER_BENCHMARKS) {
          try {
            const data = JSON.parse(await fetchText(`${TRACKER}/${benchmark}.json`))
            scores.push(...parseTracker(benchmark, data))
          } catch {
            // One missing benchmark file must not lose the other 19.
          }
        }
        if (scores.length === 0) throw new Error("no tracker benchmark answered")
        return scores
      }
    case "livebench":
      return () => fetchLiveBench(fetchText)
    case "ultrabench":
      return async () => parseUltraBench(JSON.parse(await fetchText(ULTRABENCH)))
    default:
      return undefined
  }
}

export interface AutoBenchOptions {
  readonly storage: CacheStorage
  readonly fetch?: Fetcher
  readonly now?: () => number
  readonly timeoutMs?: number
}

export interface RefreshInput {
  readonly force?: boolean
  readonly catalog: readonly IdentityModel[]
  readonly policy: BenchPolicy
}

export interface AutoBench {
  /** Reads the cache once. No network, safe on every configure. */
  load(): Promise<void>
  /** Whether any enabled source is missing or past its window. No network. */
  stale(policy: BenchPolicy): boolean
  /** Fetches stale or forced sources, then aggregates for the catalog. */
  refresh(input: RefreshInput): Promise<BenchReport>
  /** Re-aggregates the cache for a catalog and policy. No network. */
  routing(
    catalog: readonly IdentityModel[],
    sources?: ReadonlySet<BenchSourceId>,
  ): ReadonlyMap<string, ModelProfile>
  /** The cached profiles, keyed by catalog reference. */
  profiles(): ReadonlyMap<string, ModelProfile>
  report(): BenchReport
  /** Whether the benchmark cache has anything for a source. */
  cached(id: BenchSourceId): boolean
  dispose(): void
}

function enabledScores(
  cache: BenchCache | undefined,
  sources: ReadonlySet<BenchSourceId>,
): BenchScore[] {
  if (!cache) return []
  return [...sources].flatMap((id) => cache.sources[id]?.scores ?? [])
}

function statusFromCache(
  cache: BenchCache | undefined,
  sources: readonly BenchSourceId[],
): SourceReport[] {
  return sources.map((id) => {
    const entry = cache?.sources[id]
    return {
      id,
      title: SOURCE_TITLES[id],
      ok: entry !== undefined,
      models: new Set(entry?.scores.map((score) => score.system) ?? []).size,
      scores: entry?.scores.length ?? 0,
      ...(entry ? { fetchedAt: entry.fetchedAt } : {}),
    }
  })
}

/**
 * Owns the public benchmark data: a local cache, public GETs when a refresh is
 * asked for, and the per-model profiles the router reads. Nothing is fetched
 * while the tweak is off, and a failed source keeps its last good cache.
 */
export function startAutoBench(options: AutoBenchOptions): AutoBench {
  const now = options.now ?? Date.now
  const fetchText = options.fetch ?? httpFetch
  const timeout = options.timeoutMs ?? 20_000

  let cache: BenchCache | undefined
  let loaded = false
  let profiles: readonly ModelProfile[] = []
  let byRef = new Map<string, ModelProfile>()
  let report: BenchReport = emptyReport()
  let statuses: SourceReport[] = []
  let queue: Promise<BenchReport> = Promise.resolve(report)

  // A source that just failed is not retried on every turn: the next Auto
  // configuration would otherwise hammer an offline endpoint.
  const failedAt = new Map<BenchSourceId, number>()
  const RETRY_MS = 15 * 60_000

  const withTimeout: Fetcher = (url, init) =>
    fetchText(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeout) })

  async function ensureLoaded(): Promise<void> {
    if (loaded) return
    cache = await readBenchCache(options.storage)
    loaded = true
  }

  /** Sources to fetch now: missing or expired, minus the recent failures. */
  function pending(policy: BenchPolicy, force = false): BenchSourceId[] {
    const ids = ALL_SOURCES.filter((id) => policy.sources.has(id))
    if (force) return ids
    return staleSources(cache, ids, policy.days, now()).filter(
      (id) => now() - (failedAt.get(id) ?? Number.NEGATIVE_INFINITY) > RETRY_MS,
    )
  }

  function recompute(catalog: readonly IdentityModel[], sources: ReadonlySet<BenchSourceId>): void {
    const result = aggregateScores(enabledScores(cache, sources), catalog, { now: now() })
    profiles = result.profiles
    byRef = new Map(profiles.map((profile) => [profile.model, profile]))

    const coverage = catalog.length > 0 ? result.resolved / catalog.length : 0
    const current =
      statuses.length > 0
        ? statuses.filter((entry) => sources.has(entry.id))
        : statusFromCache(cache, [...sources])
    report = {
      // The data's age, not the moment of re-aggregation: the dialog says when
      // the sources were last fetched.
      generatedAt: Math.max(0, ...current.map((entry) => entry.fetchedAt ?? 0)),
      sources: current,
      models: result.resolved,
      profiles: profiles.length,
      coverage: Number(Math.min(1, coverage).toFixed(3)),
      leaders: leaders(profiles),
    }
  }

  async function runRefresh(input: RefreshInput): Promise<BenchReport> {
    await ensureLoaded()

    if (!input.policy.enabled) {
      profiles = []
      byRef = new Map()
      statuses = []
      report = emptyReport()
      return report
    }

    const ids = ALL_SOURCES.filter((id) => input.policy.sources.has(id))
    const stale = pending(input.policy, input.force === true)

    if (stale.length > 0) {
      const next: Partial<Record<BenchSourceId, CachedSource>> = { ...(cache?.sources ?? {}) }
      const outcomes = await Promise.allSettled(
        stale.map(async (id) => {
          const load = sourceLoader(id, withTimeout)
          if (!load) throw new Error("unsupported source")
          return { id, scores: await load() }
        }),
      )

      statuses = ids.map((id) => {
        const index = stale.indexOf(id)
        const outcome = index >= 0 ? outcomes[index] : undefined
        const previous = cache?.sources[id]

        if (outcome?.status === "fulfilled") {
          failedAt.delete(id)
          next[id] = { fetchedAt: now(), scores: outcome.value.scores }
          return {
            id,
            title: SOURCE_TITLES[id],
            ok: true,
            models: new Set(outcome.value.scores.map((score) => score.system)).size,
            scores: outcome.value.scores.length,
            fetchedAt: now(),
          }
        }

        if (outcome?.status === "rejected") failedAt.set(id, now())

        return {
          id,
          title: SOURCE_TITLES[id],
          ok: false,
          models: new Set(previous?.scores.map((score) => score.system) ?? []).size,
          scores: previous?.scores.length ?? 0,
          ...(previous ? { fetchedAt: previous.fetchedAt } : {}),
          ...(outcome?.status === "rejected"
            ? {
                error:
                  outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
              }
            : {}),
        }
      })

      cache = { version: 1, savedAt: now(), sources: next }
      try {
        await writeBenchCache(options.storage, next, now())
      } catch {
        // A read-only storage still routes from the in-memory cache.
      }
    } else {
      statuses = statusFromCache(cache, ids)
    }

    recompute(input.catalog, new Set(ids))
    return report
  }

  return {
    async load() {
      await ensureLoaded()
    },

    stale(policy) {
      return policy.enabled && pending(policy).length > 0
    },

    refresh(input) {
      queue = queue.then(
        () => runRefresh(input),
        () => runRefresh(input),
      )
      return queue
    },

    routing(catalog, sources) {
      if (cache) recompute(catalog, sources ?? new Set(ALL_SOURCES))
      return byRef
    },

    profiles: () => byRef,

    report: () => report,

    cached(id) {
      return cache?.sources[id] !== undefined
    },

    dispose() {
      // No timers or subscriptions: the cache is written after each refresh.
    },
  }
}
