import { describe, expect, it } from "vitest"
import {
  BENCH_CACHE_KEY,
  type CacheStorage,
  readBenchCache,
  staleSources,
  writeBenchCache,
} from "./cache"
import type { BenchScore } from "./types"

function memory(): CacheStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    async get(key) {
      return data.get(key)
    },
    async set(key, value) {
      data.set(key, value)
    },
    async remove(key) {
      data.delete(key)
    },
  }
}

function score(index: number): BenchScore {
  return {
    system: `Model ${index}`,
    benchmark: "bench/x",
    skill: "coding",
    value: index,
    scale: "percent",
    source: "tracker",
    kind: "official",
  }
}

const DAY = 86_400_000

describe("benchmark cache", () => {
  it("round-trips sources through storage", async () => {
    const storage = memory()
    await writeBenchCache(storage, { tracker: { fetchedAt: 100, scores: [score(1)] } }, 200)
    const cache = await readBenchCache(storage)

    expect(cache?.savedAt).toBe(200)
    expect(cache?.sources.tracker?.scores).toHaveLength(1)
    expect(cache?.sources.tracker?.fetchedAt).toBe(100)
  })

  it("reads corrupt or foreign data as missing", async () => {
    const storage = memory()
    expect(await readBenchCache(storage)).toBeUndefined()

    storage.data.set(BENCH_CACHE_KEY, "{not json")
    expect(await readBenchCache(storage)).toBeUndefined()

    storage.data.set(BENCH_CACHE_KEY, JSON.stringify({ version: 99, savedAt: 1, sources: {} }))
    expect(await readBenchCache(storage)).toBeUndefined()
  })

  it("drops invalid scores but keeps the source", async () => {
    const storage = memory()
    await writeBenchCache(storage, { tracker: { fetchedAt: 1, scores: [score(1)] } })
    const raw = JSON.parse(storage.data.get(BENCH_CACHE_KEY) ?? "{}")
    raw.sources.tracker.scores.push({ system: "bad" })
    storage.data.set(BENCH_CACHE_KEY, JSON.stringify(raw))

    const cache = await readBenchCache(storage)
    expect(cache?.sources.tracker?.scores).toHaveLength(1)
  })

  it("bounds one source so storage cannot grow forever", async () => {
    const storage = memory()
    const many = Array.from({ length: 6005 }, (_, index) => score(index))
    await writeBenchCache(storage, { tracker: { fetchedAt: 1, scores: many } })

    expect((await readBenchCache(storage))?.sources.tracker?.scores).toHaveLength(6000)
  })

  it("marks a source stale after the window and missing sources always", () => {
    const now = 10 * DAY
    const cache = {
      version: 1,
      savedAt: now,
      sources: {
        tracker: { fetchedAt: now - 6 * DAY, scores: [] },
        aider: { fetchedAt: now - 8 * DAY, scores: [] },
      },
    }

    expect(staleSources(cache, ["tracker", "aider", "livebench"], 7, now)).toEqual([
      "aider",
      "livebench",
    ])
    expect(staleSources(cache, ["tracker"], 30, now)).toEqual([])
    expect(staleSources(undefined, ["tracker"], 7, now)).toEqual(["tracker"])
  })
})
