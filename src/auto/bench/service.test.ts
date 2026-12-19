import { describe, expect, it } from "vitest"
import type { CacheStorage } from "./cache"
import type { IdentityModel } from "./identity"
import { ALL_SOURCES, type BenchPolicy, type Fetcher, startAutoBench } from "./service"

function memory(): CacheStorage {
  const data = new Map<string, string>()
  return {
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

const catalog: IdentityModel[] = [1, 2, 3, 4].map((index) => ({
  ref: `p/m${index}`,
  name: `Model ${index}`,
}))

const policy = (overrides: Partial<BenchPolicy> = {}): BenchPolicy => ({
  enabled: true,
  days: 7,
  sources: new Set(ALL_SOURCES),
  ...overrides,
})

interface FakeState {
  readonly calls: string[]
  failSwe: boolean
}

function fakeFetch(options: { failSwe?: boolean } = {}): { fetch: Fetcher; state: FakeState } {
  const state: FakeState = {
    calls: [],
    failSwe: options.failSwe ?? false,
  }

  const fetch = async (url: string): Promise<string> => {
    state.calls.push(url)

    if (url.includes("datasets-server.huggingface.co/filter")) {
      return JSON.stringify({
        rows: [
          {
            row: {
              model_name: "Model 1",
              category: "overall",
              rating: 1500,
              vote_count: 900,
            },
          },
        ],
      })
    }
    if (url.includes("swe-bench.github.io")) {
      if (state.failSwe) throw new Error("swe-bench is down")
      return JSON.stringify({
        leaderboards: [
          {
            name: "Verified",
            results: [{ model_display: "Model 1", resolved: 50 }],
          },
        ],
      })
    }
    if (url.includes("polyglot_leaderboard.yml")) {
      return ["- dirname: a", "  model: Model 2", "  pass_rate_1: 40"].join("\n")
    }
    if (url.includes("llm-benchmarks-tracker")) {
      return JSON.stringify({
        results: [{ system: "Model 3", value: 60, source: { kind: "official" } }],
      })
    }
    if (url.includes("ultrabench.ai")) {
      return JSON.stringify({
        data: {
          models: [{ display_name: "Model 4", scores: { mmlu_pro: { raw: 80, trust: 3 } } }],
        },
      })
    }
    if (url.includes("api.github.com")) {
      return JSON.stringify([{ name: "table_2026_01_08.csv" }])
    }
    if (url.includes("table_2026_01_08.csv")) {
      return "model,python\nModel 4,70"
    }
    throw new Error(`unexpected ${url}`)
  }

  return { fetch, state }
}

describe("benchmark service", () => {
  it("fetches every enabled source once and aggregates the profiles", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })

    await bench.load()
    const report = await bench.refresh({ catalog, policy: policy() })

    expect(report.sources).toHaveLength(6)
    expect(report.sources.every((source) => source.ok)).toBe(true)
    expect(report.profiles).toBe(4)
    expect(report.coverage).toBe(1)
    expect(fake.state.calls.length).toBeGreaterThan(4)
    expect(bench.profiles().get("p/m3")?.sources).toContain("tracker")
  })

  it("reuses fresh sources without touching the network", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })
    await bench.refresh({ catalog, policy: policy() })
    const calls = fake.state.calls.length

    await bench.refresh({ catalog, policy: policy() })
    expect(fake.state.calls.length).toBe(calls)
  })

  it("keeps the last good cache when one source fails", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })
    await bench.refresh({ catalog, policy: policy() })

    fake.state.failSwe = true
    const report = await bench.refresh({ catalog, policy: policy(), force: true })
    const swe = report.sources.find((source) => source.id === "swe-bench")

    expect(swe?.ok).toBe(false)
    expect(swe?.error).toContain("swe-bench is down")
    expect(swe?.scores).toBeGreaterThan(0)
    expect(report.sources.find((source) => source.id === "aider")?.ok).toBe(true)
  })

  it("does nothing while benchmarks are off", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })
    const report = await bench.refresh({ catalog, policy: policy({ enabled: false }) })

    expect(fake.state.calls).toHaveLength(0)
    expect(report.sources).toHaveLength(0)
    expect(report.profiles).toBe(0)
  })

  it("skips a source the user turned off", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })
    const report = await bench.refresh({
      catalog,
      policy: policy({ sources: new Set(["aider"]) }),
    })

    expect(report.sources.map((source) => source.id)).toEqual(["aider"])
    expect(fake.state.calls.every((url) => url.includes("polyglot"))).toBe(true)
  })

  it("reconstructs profiles from the cache without a fetch", async () => {
    const storage = memory()
    const first = startAutoBench({ storage, fetch: fakeFetch().fetch, now: () => 1000 })
    await first.refresh({ catalog, policy: policy() })

    const second = startAutoBench({
      storage,
      fetch: async () => {
        throw new Error("should not fetch")
      },
      now: () => 1000,
    })
    await second.load()
    const profiles = second.routing(catalog, new Set(ALL_SOURCES))

    expect(profiles.size).toBe(4)
    expect(second.report().profiles).toBe(4)
  })

  it("reports when a source is missing or past its window", async () => {
    const storage = memory()
    const start = startAutoBench({ storage, fetch: fakeFetch().fetch, now: () => 1000 })
    await start.load()
    expect(start.stale(policy())).toBe(true)
    await start.refresh({ catalog, policy: policy() })
    expect(start.stale(policy())).toBe(false)
    expect(start.stale(policy({ enabled: false }))).toBe(false)

    const day = 86_400_000
    const later = startAutoBench({ storage, fetch: fakeFetch().fetch, now: () => 1000 + 8 * day })
    await later.load()
    expect(later.stale(policy())).toBe(true)
    expect(later.stale(policy({ days: 30 }))).toBe(false)
  })

  it("backs off a failed source instead of retrying every turn", async () => {
    let time = 1000
    const fake = fakeFetch({ failSwe: true })
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => time })
    const only = policy({ sources: new Set(["swe-bench"]) })

    await bench.refresh({ catalog, policy: only })
    expect(bench.stale(only)).toBe(false)

    time += 16 * 60_000
    expect(bench.stale(only)).toBe(true)
  })

  it("serializes concurrent refreshes", async () => {
    const fake = fakeFetch()
    const bench = startAutoBench({ storage: memory(), fetch: fake.fetch, now: () => 1000 })
    const [a, b] = await Promise.all([
      bench.refresh({ catalog, policy: policy() }),
      bench.refresh({ catalog, policy: policy() }),
    ])

    expect(a.sources).toHaveLength(6)
    expect(b.sources).toHaveLength(6)
  })
})
