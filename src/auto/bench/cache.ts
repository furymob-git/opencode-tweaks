import type { BenchScore, BenchSourceId } from "./types"

/** Where the benchmark cache lives in the plugin storage. */
export const BENCH_CACHE_KEY = "auto-bench/cache.json"

const VERSION = 1
const DAY = 86_400_000
/** One source is capped so a runaway leaderboard cannot fill the storage. */
const MAX_SCORES = 6000

/** The storage calls the cache uses, declared structurally. */
export interface CacheStorage {
  get(key: string): Promise<unknown | undefined>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export interface CachedSource {
  readonly fetchedAt: number
  readonly scores: readonly BenchScore[]
}

export interface BenchCache {
  readonly version: number
  readonly savedAt: number
  readonly sources: Readonly<Partial<Record<BenchSourceId, CachedSource>>>
}

function isScore(value: unknown): value is BenchScore {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.system === "string" &&
    typeof entry.benchmark === "string" &&
    typeof entry.skill === "string" &&
    typeof entry.value === "number" &&
    Number.isFinite(entry.value) &&
    typeof entry.source === "string" &&
    typeof entry.kind === "string"
  )
}

/** A cache read never throws: corrupt or foreign data reads as missing. */
export async function readBenchCache(storage: CacheStorage): Promise<BenchCache | undefined> {
  try {
    const raw = await storage.get(BENCH_CACHE_KEY)
    if (typeof raw !== "string") return undefined

    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed.version !== VERSION || typeof parsed.savedAt !== "number") return undefined

    const sources: Partial<Record<BenchSourceId, CachedSource>> = {}
    const entries = parsed.sources
    if (typeof entries === "object" && entries !== null) {
      for (const [id, value] of Object.entries(entries)) {
        const entry = value as Record<string, unknown>
        if (typeof entry.fetchedAt !== "number" || !Array.isArray(entry.scores)) continue
        sources[id as BenchSourceId] = {
          fetchedAt: entry.fetchedAt,
          scores: entry.scores.filter(isScore),
        }
      }
    }

    return { version: VERSION, savedAt: parsed.savedAt, sources }
  } catch {
    return undefined
  }
}

/** Bounds one source and writes the whole cache. */
export async function writeBenchCache(
  storage: CacheStorage,
  sources: Readonly<Partial<Record<BenchSourceId, CachedSource>>>,
  now = Date.now(),
): Promise<void> {
  const bounded: Partial<Record<BenchSourceId, CachedSource>> = {}
  for (const [id, entry] of Object.entries(sources)) {
    if (!entry) continue
    bounded[id as BenchSourceId] = {
      fetchedAt: entry.fetchedAt,
      scores: entry.scores.slice(0, MAX_SCORES),
    }
  }

  const cache: BenchCache = { version: VERSION, savedAt: now, sources: bounded }
  await storage.set(BENCH_CACHE_KEY, JSON.stringify(cache))
}

/** Sources whose cache is older than the window, or missing. */
export function staleSources(
  cache: BenchCache | undefined,
  ids: readonly BenchSourceId[],
  days: number,
  now = Date.now(),
): BenchSourceId[] {
  const window = Math.max(1, days) * DAY
  return ids.filter((id) => {
    const entry = cache?.sources[id]
    if (!entry) return true
    return now - entry.fetchedAt > window
  })
}

/** Drops everything the benchmark system cached. */
export async function clearBenchCache(storage: CacheStorage): Promise<void> {
  await storage.remove(BENCH_CACHE_KEY)
}
